use std::collections::HashMap;
use std::convert::Infallible;
use std::net::{SocketAddr, TcpListener as StdTcpListener};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::{
    extract::{Path as AxumPath, Query, State as AxumState},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{
        sse::{Event as SseEvent, KeepAlive},
        IntoResponse, Response, Sse,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc};
use tower_http::cors::{Any, CorsLayer};
use uuid::Uuid;

use crate::db::{
    agent_append_to_page, agent_create_folder, agent_create_page, agent_delete_page_or_block,
    agent_get_page_markdown, agent_list_workspace_structure, agent_search_knowledge,
    agent_semantic_search_knowledge, agent_update_page_markdown, list_agent_pages, DbState,
};
use crate::models::{
    AgentCreateFolderArgs, AgentServerStatusDto, AppendToPageArgs, BlocksChangedEventPayload,
    CreatePageArgs, DeletePageOrBlockArgs, GetPageMarkdownArgs, ListWorkspaceStructureArgs,
    McpServerConfig, SearchKnowledgeArgs, SemanticSearchKnowledgeArgs, UpdateMcpAuthInput,
    UpdatePageMarkdownArgs,
};

pub const DEFAULT_MCP_PORT: u16 = 27124;
pub const TAURI_BLOCKS_CHANGED_EVENT: &str = "db:blocks-changed";

pub type BlocksChangedCallback = Arc<dyn Fn(BlocksChangedEventPayload) + Send + Sync>;

#[derive(Clone)]
pub struct AgentServerState {
    pub config: Arc<RwLock<McpServerConfig>>,
    pub config_path: PathBuf,
    pub bound_port: u16,
    pub running: bool,
}

#[derive(Clone)]
pub struct AgentRouterContext {
    pub db: DbState,
    pub config: Arc<RwLock<McpServerConfig>>,
    pub bound_port: u16,
    pub sse_sessions: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<SseOutboundMessage>>>>,
    pub streamable_sessions: Arc<Mutex<HashMap<String, i64>>>,
    pub notify_tx: broadcast::Sender<String>,
    pub on_blocks_changed: Option<BlocksChangedCallback>,
    pub vault: Option<crate::vault::VaultState>,
}

#[derive(Debug, Clone)]
pub struct SseOutboundMessage {
    pub event_name: &'static str,
    pub data: String,
}

struct SseSessionCleanup {
    session_id: String,
    registry: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<SseOutboundMessage>>>>,
}

impl Drop for SseSessionCleanup {
    fn drop(&mut self) {
        if let Ok(mut map) = self.registry.lock() {
            map.remove(&self.session_id);
        }
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct AuthAndSessionQuery {
    pub token: Option<String>,
    pub api_key: Option<String>,
    #[serde(rename = "sessionId", alias = "session_id")]
    pub session_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RestSearchQuery {
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
    pub limit: Option<usize>,
    #[serde(alias = "spaceId")]
    pub space_id: Option<String>,
    pub mode: Option<String>,
    pub token: Option<String>,
    pub api_key: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RestAppendBody {
    #[serde(alias = "markdownContent")]
    pub markdown_content: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct RestWorkspaceQuery {
    #[serde(alias = "spaceId")]
    pub space_id: Option<String>,
    pub token: Option<String>,
    pub api_key: Option<String>,
}

pub fn generate_api_token() -> String {
    format!("xtc_{}", Uuid::new_v4().simple())
}

pub fn load_or_init_mcp_config(config_file: &Path) -> Result<McpServerConfig, String> {
    if let Some(parent) = config_file.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create config directory {}: {e}", parent.display()))?;
    }

    let mut cfg = if config_file.exists() {
        let raw = std::fs::read_to_string(config_file)
            .map_err(|e| format!("Failed to read {}: {e}", config_file.display()))?;
        serde_json::from_str::<McpServerConfig>(&raw).unwrap_or_else(|_| McpServerConfig {
            port: DEFAULT_MCP_PORT,
            api_token: generate_api_token(),
            auth_enabled: true,
        })
    } else {
        McpServerConfig {
            port: DEFAULT_MCP_PORT,
            api_token: generate_api_token(),
            auth_enabled: true,
        }
    };

    if cfg.api_token.trim().is_empty() {
        cfg.api_token = generate_api_token();
    }
    if cfg.port == 0 {
        cfg.port = DEFAULT_MCP_PORT;
    }

    // Allow explicit environment variable overrides for CI / custom Agent launches
    if let Ok(env_port) = std::env::var("XT_CRAFT_MCP_PORT") {
        if let Ok(parsed) = env_port.trim().parse::<u16>() {
            if parsed > 0 {
                cfg.port = parsed;
            }
        }
    }
    if let Ok(env_token) = std::env::var("XT_CRAFT_API_TOKEN") {
        let trimmed = env_token.trim();
        if !trimmed.is_empty() {
            cfg.api_token = trimmed.to_string();
        }
    }

    persist_mcp_config(config_file, &cfg)?;
    Ok(cfg)
}

pub fn persist_mcp_config(config_file: &Path, cfg: &McpServerConfig) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(config_file, serialized)
        .map_err(|e| format!("Failed to write {}: {e}", config_file.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(config_file, std::fs::Permissions::from_mode(0o600));
    }

    Ok(())
}

impl AgentServerState {
    pub fn snapshot_status(&self) -> Result<AgentServerStatusDto, String> {
        let cfg = self
            .config
            .read()
            .map_err(|_| "Failed to acquire MCP config lock".to_string())?;
        let base_url = format!("http://127.0.0.1:{}", self.bound_port);
        Ok(AgentServerStatusDto {
            running: self.running,
            host: "127.0.0.1".to_string(),
            port: self.bound_port,
            mcp_streamable_url: format!("{base_url}/mcp"),
            mcp_sse_url: format!("{base_url}/sse"),
            rest_base_url: format!("{base_url}/api/v1"),
            base_url,
            auth_enabled: cfg.auth_enabled,
            api_token: cfg.api_token.clone(),
            config_path: self.config_path.to_string_lossy().into_owned(),
        })
    }

    pub fn update_auth(&self, input: UpdateMcpAuthInput) -> Result<AgentServerStatusDto, String> {
        {
            let mut cfg = self
                .config
                .write()
                .map_err(|_| "Failed to acquire MCP config write lock".to_string())?;
            if let Some(enabled) = input.auth_enabled {
                cfg.auth_enabled = enabled;
            }
            if input.rotate_token.unwrap_or(false) {
                cfg.api_token = generate_api_token();
            } else if let Some(custom_token) = input.api_token {
                let clean = custom_token.trim();
                if clean.len() < 8 {
                    return Err("API Token 长度至少需要 8 个字符".to_string());
                }
                cfg.api_token = clean.to_string();
            }
            persist_mcp_config(&self.config_path, &cfg)?;
        }
        self.snapshot_status()
    }
}

/// Binds a non-blocking loopback `127.0.0.1` listener, falling back across `preferred..=preferred+10`
/// if `preferred` is occupied by another local dev instance.
pub fn bind_loopback_listener(preferred_port: u16) -> Result<(StdTcpListener, u16), String> {
    let pinned_by_env = std::env::var("XT_CRAFT_MCP_PORT")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .is_some();

    let max_offset = if pinned_by_env { 0 } else { 10 };
    let mut last_err = String::new();

    for offset in 0..=max_offset {
        let candidate = preferred_port.saturating_add(offset);
        let addr = SocketAddr::from(([127, 0, 0, 1], candidate));
        match StdTcpListener::bind(addr) {
            Ok(listener) => {
                listener
                    .set_nonblocking(true)
                    .map_err(|e| format!("Failed to set loopback listener nonblocking: {e}"))?;
                let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(candidate);
                return Ok((listener, actual_port));
            }
            Err(err) => {
                last_err = format!("127.0.0.1:{candidate}: {err}");
            }
        }
    }

    Err(format!("Failed to bind local Agent server ({last_err})"))
}

pub fn build_agent_router(ctx: AgentRouterContext) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            HeaderName::from_static("x-api-key"),
            HeaderName::from_static("x-craft-token"),
            HeaderName::from_static("mcp-session-id"),
            HeaderName::from_static("mcp-protocol-version"),
        ])
        .expose_headers([HeaderName::from_static("mcp-session-id")]);

    Router::new()
        // Public Loopback Health Check (no knowledge content exposed)
        .route("/health", get(handle_health))
        .route("/api/v1/health", get(handle_health))
        // MCP Streamable HTTP (2025-03-26 / 2025-06-18)
        .route(
            "/mcp",
            post(handle_mcp_streamable_post)
                .get(handle_mcp_streamable_get)
                .delete(handle_mcp_streamable_delete),
        )
        // MCP Legacy HTTP + SSE (2024-11-05)
        .route("/sse", get(handle_mcp_sse_connect))
        .route("/mcp/message", post(handle_mcp_sse_message))
        // Clean REST HTTP API for custom Agents / Scripts / Shortcuts
        .route(
            "/api/v1/pages",
            get(handle_rest_list_pages).post(handle_rest_create_page),
        )
        .route("/api/v1/search", get(handle_rest_search_get))
        .route("/api/v1/semantic-search", get(handle_rest_semantic_search_get))
        .route(
            "/api/v1/pages/{page_id}/markdown",
            get(handle_rest_get_page_markdown),
        )
        .route(
            "/api/v1/pages/{page_id}/append",
            post(handle_rest_append_by_path),
        )
        .route(
            "/api/v1/tools/search_knowledge",
            post(handle_rest_search_post),
        )
        .route(
            "/api/v1/tools/semantic_search_knowledge",
            post(handle_rest_semantic_search_post),
        )
        .route(
            "/api/v1/tools/get_page_markdown",
            post(handle_rest_get_markdown_post),
        )
        .route("/api/v1/tools/create_page", post(handle_rest_create_page))
        .route(
            "/api/v1/tools/append_to_page",
            post(handle_rest_append_post),
        )
        .route("/api/v1/workspace", get(handle_rest_workspace_structure_get))
        .route(
            "/api/v1/tools/list_workspace_structure",
            post(handle_rest_list_workspace_structure_post),
        )
        .route(
            "/api/v1/tools/update_page_markdown",
            post(handle_rest_update_page_markdown_post),
        )
        .route(
            "/api/v1/tools/delete_page_or_block",
            post(handle_rest_delete_page_or_block_post),
        )
        .route(
            "/api/v1/tools/create_folder",
            post(handle_rest_create_folder_post),
        )
        .with_state(ctx.clone())
        .nest(
            "/api/v1/kb",
            crate::vault::server::kb_routes(crate::vault::server::KbServerState {
                vault: ctx.vault,
                config: Arc::clone(&ctx.config),
            }),
        )
        .layer(cors)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuthSource {
    Disabled,
    Header,
    QueryToken,
}

fn verify_request_auth(
    ctx: &AgentRouterContext,
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> Result<AuthSource, Box<Response>> {
    let (auth_enabled, expected_token) = {
        let cfg = ctx
            .config
            .read()
            .map_err(|_| Box::new(unauthorized_response("Internal config lock error")))?;
        (cfg.auth_enabled, cfg.api_token.clone())
    };

    if !auth_enabled {
        return Ok(AuthSource::Disabled);
    }

    // 1. Check `Authorization: Bearer <token>`
    if let Some(auth_val) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        let trimmed = auth_val.trim();
        let bearer = if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            trimmed[7..].trim()
        } else {
            trimmed
        };
        if constant_time_eq(bearer.as_bytes(), expected_token.as_bytes()) {
            return Ok(AuthSource::Header);
        }
    }

    // 2. Check `X-API-Key` or `X-Craft-Token`
    for header_name in ["x-api-key", "x-craft-token"] {
        if let Some(val) = headers.get(header_name).and_then(|v| v.to_str().ok()) {
            if constant_time_eq(val.trim().as_bytes(), expected_token.as_bytes()) {
                return Ok(AuthSource::Header);
            }
        }
    }

    // 3. Check `?token=` / `?api_key=` query parameter (for EventSource / SSE configs)
    if let Some(qtok) = query_token {
        if constant_time_eq(qtok.trim().as_bytes(), expected_token.as_bytes()) {
            return Ok(AuthSource::QueryToken);
        }
    }

    Err(Box::new(unauthorized_response(
        "Unauthorized: missing or invalid XT Craft API Token. Pass `Authorization: Bearer <token>`, `X-API-Key: <token>`, or `?token=<token>`.",
    )))
}

fn unauthorized_response(message: &str) -> Response {
    let mut resp = (
        StatusCode::UNAUTHORIZED,
        Json(json!({
            "ok": false,
            "error": message
        })),
    )
        .into_response();
    resp.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"xt-craft-local\""),
    );
    resp
}

fn json_error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({
            "ok": false,
            "error": message.into()
        })),
    )
        .into_response()
}

fn emit_live_sync_change(ctx: &AgentRouterContext, payload: BlocksChangedEventPayload) {
    if let Some(ref cb) = ctx.on_blocks_changed {
        cb(payload);
    }
    let mcp_notification = json!({
        "jsonrpc": "2.0",
        "method": "notifications/resources/list_changed"
    })
    .to_string();
    let _ = ctx.notify_tx.send(mcp_notification);
}

// ============================================================================
// Health & REST HTTP Endpoints (`/health`, `/api/v1/...`)
// ============================================================================

async fn handle_health(AxumState(ctx): AxumState<AgentRouterContext>) -> impl IntoResponse {
    let auth_enabled = ctx
        .config
        .read()
        .map(|c| c.auth_enabled)
        .unwrap_or(true);
    Json(json!({
        "ok": true,
        "service": "xt-craft-agent-server",
        "version": env!("CARGO_PKG_VERSION"),
        "host": "127.0.0.1",
        "port": ctx.bound_port,
        "authEnabled": auth_enabled,
        "mcpProtocols": ["2025-06-18", "2025-03-26", "2024-11-05"],
        "endpoints": {
            "mcpStreamableHttp": format!("http://127.0.0.1:{}/mcp", ctx.bound_port),
            "mcpSse": format!("http://127.0.0.1:{}/sse", ctx.bound_port),
            "restApi": format!("http://127.0.0.1:{}/api/v1", ctx.bound_port)
        }
    }))
}

async fn handle_rest_list_pages(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match list_agent_pages(&conn) {
        Ok(pages) => Json(json!({ "ok": true, "pages": pages })).into_response(),
        Err(err) => json_error_response(StatusCode::INTERNAL_SERVER_ERROR, err),
    }
}

async fn handle_rest_search_get(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(q): Query<RestSearchQuery>,
) -> Response {
    let q_tok = q.token.as_deref().or(q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let query_str = q.q.or(q.query).unwrap_or_default();
    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_search_knowledge(
        &conn,
        SearchKnowledgeArgs {
            query: query_str,
            limit: q.limit,
            space_id: q.space_id,
        },
    ) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_search_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(args): Json<SearchKnowledgeArgs>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_search_knowledge(&conn, args) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_semantic_search_get(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(q): Query<RestSearchQuery>,
) -> Response {
    let q_tok = q.token.as_deref().or(q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let query_str = q.q.or(q.query).unwrap_or_default();
    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_semantic_search_knowledge(
        &conn,
        SemanticSearchKnowledgeArgs {
            query: query_str,
            limit: q.limit,
            space_id: q.space_id,
            mode: q.mode,
        },
    ) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_semantic_search_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    body: axum::body::Bytes,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let args: SemanticSearchKnowledgeArgs = match serde_json::from_slice(&body) {
        Ok(a) => a,
        Err(err) => {
            return json_error_response(
                StatusCode::BAD_REQUEST,
                format!("Invalid JSON body: {err}"),
            )
        }
    };

    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_semantic_search_knowledge(&conn, args) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_get_page_markdown(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    AxumPath(page_id): AxumPath<String>,
    Query(auth_q): Query<AuthAndSessionQuery>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_get_page_markdown(&conn, GetPageMarkdownArgs { page_id }) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::NOT_FOUND, err),
    }
}

async fn handle_rest_get_markdown_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(args): Json<GetPageMarkdownArgs>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_get_page_markdown(&conn, args) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::NOT_FOUND, err),
    }
}

async fn handle_rest_create_page(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(args): Json<CreatePageArgs>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let res = {
        let conn = match ctx.db.conn.lock() {
            Ok(g) => g,
            Err(_) => {
                return json_error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SQLite mutex poisoned",
                )
            }
        };
        agent_create_page(&conn, args, "agent-http")
    };

    match res {
        Ok((out, event)) => {
            emit_live_sync_change(&ctx, event);
            (StatusCode::CREATED, Json(json!({ "ok": true, "data": out }))).into_response()
        }
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_append_by_path(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    AxumPath(page_id): AxumPath<String>,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(body): Json<RestAppendBody>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let res = {
        let conn = match ctx.db.conn.lock() {
            Ok(g) => g,
            Err(_) => {
                return json_error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SQLite mutex poisoned",
                )
            }
        };
        agent_append_to_page(
            &conn,
            AppendToPageArgs {
                page_id,
                markdown_content: body.markdown_content,
            },
            "agent-http",
        )
    };

    match res {
        Ok((out, event)) => {
            emit_live_sync_change(&ctx, event);
            Json(json!({ "ok": true, "data": out })).into_response()
        }
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_append_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(args): Json<AppendToPageArgs>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let res = {
        let conn = match ctx.db.conn.lock() {
            Ok(g) => g,
            Err(_) => {
                return json_error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SQLite mutex poisoned",
                )
            }
        };
        agent_append_to_page(&conn, args, "agent-http")
    };

    match res {
        Ok((out, event)) => {
            emit_live_sync_change(&ctx, event);
            Json(json!({ "ok": true, "data": out })).into_response()
        }
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_workspace_structure_get(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(q): Query<RestWorkspaceQuery>,
) -> Response {
    let q_tok = q.token.as_deref().or(q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_list_workspace_structure(&conn, ListWorkspaceStructureArgs { space_id: q.space_id })
    {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::NOT_FOUND, err),
    }
}

async fn handle_rest_list_workspace_structure_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    body: axum::body::Bytes,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let args: ListWorkspaceStructureArgs = if body.is_empty() {
        ListWorkspaceStructureArgs::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(a) => a,
            Err(err) => return json_error_response(StatusCode::BAD_REQUEST, format!("Invalid JSON body: {err}")),
        }
    };
    let conn = match ctx.db.conn.lock() {
        Ok(g) => g,
        Err(_) => {
            return json_error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "SQLite mutex poisoned",
            )
        }
    };

    match agent_list_workspace_structure(&conn, args) {
        Ok(out) => Json(json!({ "ok": true, "data": out })).into_response(),
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_update_page_markdown_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    body: axum::body::Bytes,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let args: UpdatePageMarkdownArgs = match serde_json::from_slice(&body) {
        Ok(a) => a,
        Err(err) => return json_error_response(StatusCode::BAD_REQUEST, format!("Invalid JSON body: {err}")),
    };

    let res = {
        let conn = match ctx.db.conn.lock() {
            Ok(g) => g,
            Err(_) => {
                return json_error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SQLite mutex poisoned",
                )
            }
        };
        agent_update_page_markdown(&conn, args, "agent-http")
    };

    match res {
        Ok((out, event)) => {
            emit_live_sync_change(&ctx, event);
            Json(json!({ "ok": true, "data": out })).into_response()
        }
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_delete_page_or_block_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    body: axum::body::Bytes,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let args: DeletePageOrBlockArgs = match serde_json::from_slice(&body) {
        Ok(a) => a,
        Err(err) => return json_error_response(StatusCode::BAD_REQUEST, format!("Invalid JSON body: {err}")),
    };

    let res = {
        let conn = match ctx.db.conn.lock() {
            Ok(g) => g,
            Err(_) => {
                return json_error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SQLite mutex poisoned",
                )
            }
        };
        agent_delete_page_or_block(&conn, args, "agent-http")
    };

    match res {
        Ok((out, event)) => {
            emit_live_sync_change(&ctx, event);
            Json(json!({ "ok": true, "data": out })).into_response()
        }
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

async fn handle_rest_create_folder_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    body: axum::body::Bytes,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let args: AgentCreateFolderArgs = match serde_json::from_slice(&body) {
        Ok(a) => a,
        Err(err) => return json_error_response(StatusCode::BAD_REQUEST, format!("Invalid JSON body: {err}")),
    };

    let res = {
        let conn = match ctx.db.conn.lock() {
            Ok(g) => g,
            Err(_) => {
                return json_error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "SQLite mutex poisoned",
                )
            }
        };
        agent_create_folder(&conn, args, "agent-http")
    };

    match res {
        Ok((out, event)) => {
            emit_live_sync_change(&ctx, event);
            (StatusCode::CREATED, Json(json!({ "ok": true, "data": out }))).into_response()
        }
        Err(err) => json_error_response(StatusCode::BAD_REQUEST, err),
    }
}

// ============================================================================
// MCP Transports: Streamable HTTP (`/mcp`) & HTTP+SSE (`/sse` + `/mcp/message`)
// ============================================================================

async fn handle_mcp_streamable_post(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(payload): Json<Value>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let incoming_session_id = headers
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned);

    let (response_opt, assigned_session_id) =
        dispatch_mcp_jsonrpc_payload(&ctx, payload, incoming_session_id);

    match response_opt {
        None => {
            // Pure JSON-RPC notification / response -> 202 Accepted per MCP Streamable HTTP spec
            let mut resp = StatusCode::ACCEPTED.into_response();
            if let Some(sid) = assigned_session_id {
                if let Ok(hv) = HeaderValue::from_str(&sid) {
                    resp.headers_mut()
                        .insert(HeaderName::from_static("mcp-session-id"), hv);
                }
            }
            resp
        }
        Some(resp_json) => {
            let mut resp = (StatusCode::OK, Json(resp_json)).into_response();
            if let Some(sid) = assigned_session_id {
                if let Ok(hv) = HeaderValue::from_str(&sid) {
                    resp.headers_mut()
                        .insert(HeaderName::from_static("mcp-session-id"), hv);
                }
            }
            resp
        }
    }
}

async fn handle_mcp_streamable_get(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let rx = ctx.notify_tx.subscribe();
    let stream = stream::unfold(rx, |mut receiver| async move {
        loop {
            match receiver.recv().await {
                Ok(msg) => {
                    let ev = SseEvent::default().event("message").data(msg);
                    return Some((Ok::<SseEvent, Infallible>(ev), receiver));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });

    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))
        .into_response()
}

async fn handle_mcp_streamable_delete(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    if let Some(sid) = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()) {
        if let Ok(mut map) = ctx.streamable_sessions.lock() {
            map.remove(sid);
        }
    }
    StatusCode::OK.into_response()
}

async fn handle_mcp_sse_connect(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    let auth_source = match verify_request_auth(&ctx, &headers, q_tok) {
        Ok(src) => src,
        Err(resp) => return *resp,
    };

    let session_id = Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::unbounded_channel::<SseOutboundMessage>();

    if let Ok(mut map) = ctx.sse_sessions.lock() {
        map.insert(session_id.clone(), tx.clone());
    }

    // Emit mandatory initial `endpoint` SSE event (MCP 2024-11-05 HTTP+SSE transport)
    let endpoint_uri = if auth_source == AuthSource::QueryToken {
        if let Some(tok) = q_tok {
            format!("/mcp/message?sessionId={session_id}&token={tok}")
        } else {
            format!("/mcp/message?sessionId={session_id}")
        }
    } else {
        format!("/mcp/message?sessionId={session_id}")
    };

    let _ = tx.send(SseOutboundMessage {
        event_name: "endpoint",
        data: endpoint_uri,
    });

    // Forward server-side broadcast notifications (e.g. `notifications/resources/list_changed`) to this SSE client
    let mut broadcast_rx = ctx.notify_tx.subscribe();
    let tx_for_notify = tx;
    tokio::spawn(async move {
        while let Ok(msg) = broadcast_rx.recv().await {
            if tx_for_notify
                .send(SseOutboundMessage {
                    event_name: "message",
                    data: msg,
                })
                .is_err()
            {
                break;
            }
        }
    });

    let cleanup = SseSessionCleanup {
        session_id,
        registry: Arc::clone(&ctx.sse_sessions),
    };

    let sse_stream = stream::unfold((rx, cleanup), |(mut receiver, guard)| async move {
        receiver.recv().await.map(|outbound| {
            let ev = SseEvent::default()
                .event(outbound.event_name)
                .data(outbound.data);
            (Ok::<SseEvent, Infallible>(ev), (receiver, guard))
        })
    });

    Sse::new(sse_stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("keep-alive"))
        .into_response()
}

async fn handle_mcp_sse_message(
    AxumState(ctx): AxumState<AgentRouterContext>,
    headers: HeaderMap,
    Query(auth_q): Query<AuthAndSessionQuery>,
    Json(payload): Json<Value>,
) -> Response {
    let q_tok = auth_q.token.as_deref().or(auth_q.api_key.as_deref());
    if let Err(resp) = verify_request_auth(&ctx, &headers, q_tok) {
        return *resp;
    }

    let (response_opt, _) =
        dispatch_mcp_jsonrpc_payload(&ctx, payload, auth_q.session_id.clone());

    if let Some(ref sid) = auth_q.session_id {
        let sender_opt = ctx
            .sse_sessions
            .lock()
            .ok()
            .and_then(|map| map.get(sid).cloned());
        if let Some(tx) = sender_opt {
            if let Some(resp_json) = response_opt {
                if let Ok(serialized) = serde_json::to_string(&resp_json) {
                    let _ = tx.send(SseOutboundMessage {
                        event_name: "message",
                        data: serialized,
                    });
                }
            }
            return StatusCode::ACCEPTED.into_response();
        }
    }

    match response_opt {
        Some(resp_json) => (StatusCode::OK, Json(resp_json)).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}

// ============================================================================
// MCP JSON-RPC 2.0 Protocol Engine & Tool Definitions
// ============================================================================

fn dispatch_mcp_jsonrpc_payload(
    ctx: &AgentRouterContext,
    payload: Value,
    existing_session_id: Option<String>,
) -> (Option<Value>, Option<String>) {
    let mut session_id = existing_session_id;

    if let Some(batch) = payload.as_array() {
        let mut responses = Vec::new();
        for item in batch {
            let (resp_opt, maybe_sid) = handle_single_jsonrpc_message(ctx, item, session_id.clone());
            if maybe_sid.is_some() {
                session_id = maybe_sid;
            }
            if let Some(r) = resp_opt {
                responses.push(r);
            }
        }
        if responses.is_empty() {
            (None, session_id)
        } else {
            (Some(Value::Array(responses)), session_id)
        }
    } else {
        handle_single_jsonrpc_message(ctx, &payload, session_id)
    }
}

fn handle_single_jsonrpc_message(
    ctx: &AgentRouterContext,
    msg: &Value,
    existing_session_id: Option<String>,
) -> (Option<Value>, Option<String>) {
    let id_opt = msg.get("id").cloned();
    let method = match msg.get("method").and_then(Value::as_str) {
        Some(m) => m,
        None => {
            // JSON-RPC client response acknowledgment (no `method`)
            return (None, existing_session_id);
        }
    };
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications do not include an `id` and must not receive a JSON-RPC response
    let Some(req_id) = id_opt else {
        return (None, existing_session_id);
    };

    let mut out_session_id = existing_session_id;

    let result: Result<Value, (i64, String)> = match method {
        "initialize" => {
            let requested_version = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("2025-03-26");
            let negotiated_version = match requested_version {
                "2025-06-18" | "2025-03-26" | "2024-11-05" => requested_version,
                _ => "2025-03-26",
            };

            let sid = out_session_id
                .clone()
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            if let Ok(mut map) = ctx.streamable_sessions.lock() {
                map.insert(sid.clone(), chrono::Utc::now().timestamp_millis());
            }
            out_session_id = Some(sid);

            Ok(json!({
                "protocolVersion": negotiated_version,
                "capabilities": {
                    "tools": {
                        "listChanged": false
                    },
                    "resources": {
                        "subscribe": false,
                        "listChanged": true
                    },
                    "prompts": {
                        "listChanged": false
                    }
                },
                "serverInfo": {
                    "name": "xt-craft-local-kb",
                    "title": "XT Craft Local-First Knowledge Base",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "XT Craft 本地优先知识库 MCP 服务。提供 9 个核心工具：`search_knowledge` 毫秒级 FTS5 全文检索，`semantic_search_knowledge` 本地 SQLite 256 维向量 + FTS5 RRF 混合语义检索，`list_workspace_structure` 检视空间/文件夹/页面拓扑，`get_page_markdown` 读取页面或 \"today\" 今日随记，`create_page` 创建页面或嵌套子卡片，`append_to_page` 追加块，`update_page_markdown` 原子覆盖更新页面正文，`delete_page_or_block` 移入或恢复废纸篓，`create_folder` 新建文件夹（所有写操作自动同步向量索引并触发前台 Craft UI 实时热更新）。"
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({
            "tools": mcp_tool_definitions()
        })),
        "tools/call" => execute_mcp_tool_call(ctx, &params),
        "resources/list" => handle_mcp_resources_list(ctx),
        "resources/read" => handle_mcp_resources_read(ctx, &params),
        "prompts/list" => Ok(json!({ "prompts": [] })),
        _ => Err((-32601, format!("Method '{method}' not found"))),
    };

    let rpc_resp = match result {
        Ok(res_val) => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": res_val
        }),
        Err((code, err_msg)) => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": code,
                "message": err_msg
            }
        }),
    };

    (Some(rpc_resp), out_session_id)
}

fn mcp_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "search_knowledge",
            "description": "基于 SQLite FTS5 全文检索引擎搜索 XT Craft 本地知识库中的页面、嵌套子卡片与段落块，返回结构化摘要、`page_id` 与 `block_id`（支持中英文检索；传入空字符串可列出最近编辑页面）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "检索关键词（支持中英文词组；传空字符串 \"\" 返回最近编辑的页面与卡片列表）"
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 60,
                        "description": "返回结果最大条数（默认 15）"
                    },
                    "space_id": {
                        "type": "string",
                        "description": "可选：限定空间 ID（如 \"space-personal\" 或 \"space-agent\"）"
                    }
                },
                "required": ["query"]
            },
            "annotations": {
                "title": "Search Craft Knowledge Base",
                "readOnlyHint": true,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "semantic_search_knowledge",
            "description": "基于本地 SQLite 256 维多语种向量索引（xt-local-hash-v1）与 FTS5 的 Reciprocal Rank Fusion (RRF) 混合语义检索引擎，支持按 `hybrid`（默认混合召回）、`semantic`（纯向量余弦相似度）或 `fts`（纯全文匹配）模式召回中英文相关知识块，返回归一化相关度分数 `score` 与召回来源 `match_source`。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "自然语言查询或关键词短语（支持中英文语义与词形召回；传空字符串 \"\" 返回最近编辑页面）"
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 60,
                        "description": "返回结果最大条数（默认 15）"
                    },
                    "space_id": {
                        "type": "string",
                        "description": "可选：限定空间 ID（如 \"space-personal\" 或 \"space-agent\"）"
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["hybrid", "semantic", "fts"],
                        "description": "可选：检索模式，默认 \"hybrid\"（FTS5 + 向量 RRF 融合），也可指定 \"semantic\" 或 \"fts\""
                    }
                },
                "required": ["query"]
            },
            "annotations": {
                "title": "Hybrid Semantic Search Knowledge Base",
                "readOnlyHint": true,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "get_page_markdown",
            "description": "将指定的 XT Craft 页面或嵌套子卡片序列化为干净、结构化的 Markdown 供 Agent 阅读。`page_id` 可传入页面 ID、子卡片 ID，或传入 \"today\" / \"daily\" 直接读取今日 Daily Note。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "page_id": {
                        "type": "string",
                        "description": "目标页面或子卡片 ID（如 \"doc-craft-architecture\"），或传入 \"today\" / \"daily\" 读取今日随记"
                    }
                },
                "required": ["page_id"]
            },
            "annotations": {
                "title": "Read Page as Markdown",
                "readOnlyHint": true,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "create_page",
            "description": "在 XT Craft 本地知识库中创建新页面（或嵌套子卡片），自动将传入的 Markdown 解析为标准内部 Block 树写入 SQLite 并实时热刷新前台 UI。若 `parent_id` 留空则创建顶层页面；传入文件夹 ID 则创建在该文件夹下；传入已有页面/卡片 ID 则在其内部创建可点击 Hero 展开的嵌套子卡片（Card）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "parent_id": {
                        "type": "string",
                        "description": "可选：父级容器 ID（已有 Page/Card ID 将创建嵌套子卡片；Folder ID 如 \"folder-mcp\" 或 Space ID 如 \"space-agent\" 将创建对应位置顶层页面；留空创建在默认空间）"
                    },
                    "title": {
                        "type": "string",
                        "description": "新页面或嵌套子卡片的主标题"
                    },
                    "markdown_content": {
                        "type": "string",
                        "description": "页面正文 Markdown（支持标题 #/##/###、待办 - [ ] / - [x]、无序/有序列表、引用 >、提示框 > [!NOTE]/[!TIP]、代码块 ```lang、分割线 ---、图片、嵌套子卡片 :::card Title ... ::: 及行内加粗/斜体/代码/链接）"
                    },
                    "subtitle": {
                        "type": "string",
                        "description": "可选：页面副标题或一句话摘要"
                    },
                    "icon": {
                        "type": "string",
                        "description": "可选：页面 Emoji 图标（如 \"🤖\"、\"📐\"、\"📝\"）"
                    }
                },
                "required": ["title", "markdown_content"]
            },
            "annotations": {
                "title": "Create Craft Page or Card",
                "readOnlyHint": false,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "append_to_page",
            "description": "向指定的 XT Craft 页面、嵌套子卡片或今日 Daily Note 末尾无损追加 Markdown 块，并实时触发前台 UI 热刷新。传入 `page_id: \"today\"` 或 `\"daily\"` 可自动定位（若不存在则自动创建）今日 Daily Note 并追加内容。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "page_id": {
                        "type": "string",
                        "description": "目标页面/子卡片 ID，或传入 \"today\" / \"daily\" 追加至今日 Daily Note"
                    },
                    "markdown_content": {
                        "type": "string",
                        "description": "待追加的 Markdown 内容（自动解析为标准 Craft Block 追加至末尾）"
                    }
                },
                "required": ["page_id", "markdown_content"]
            },
            "annotations": {
                "title": "Append Blocks to Craft Page",
                "readOnlyHint": false,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "list_workspace_structure",
            "description": "检视 XT Craft 本地知识库的完整空间、文件夹与活跃页面/嵌套子卡片层级拓扑，供 Agent 规划整理或定位目标文件夹与页面。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "space_id": {
                        "type": "string",
                        "description": "可选：仅返回指定空间 ID（如 \"space-personal\" 或 \"space-agent\"）的拓扑结构"
                    }
                }
            },
            "annotations": {
                "title": "List Workspace Structure",
                "readOnlyHint": true,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "update_page_markdown",
            "description": "以原子事务方式使用新的 Markdown 内容替换指定页面或嵌套子卡片的所有子块（完整保留原有 page_id、空间/文件夹归属与页面视觉样式），可选同步更新 title/subtitle，并立即广播 `db:blocks-changed` 实时热刷新前台画布。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "page_id": {
                        "type": "string",
                        "description": "目标页面或子卡片 ID（也支持传入 \"today\" / \"daily\" 更新今日 Daily Note）"
                    },
                    "markdown_content": {
                        "type": "string",
                        "description": "用于替换该页面/卡片正文的新 Markdown 内容（自动解析为标准 Craft Block 树）"
                    },
                    "title": {
                        "type": "string",
                        "description": "可选：新的页面或子卡片主标题"
                    },
                    "subtitle": {
                        "type": "string",
                        "description": "可选：新的页面副标题或摘要"
                    }
                },
                "required": ["page_id", "markdown_content"]
            },
            "annotations": {
                "title": "Replace Page Content from Markdown",
                "readOnlyHint": false,
                "destructiveHint": false
            }
        }),
        json!({
            "name": "delete_page_or_block",
            "description": "将指定的页面、嵌套子卡片或单个块子树软删除移入废纸篓（传入 `restore: true` 可从废纸篓恢复），并立即广播 `db:blocks-changed` 同步前台 UI。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": {
                        "type": "string",
                        "description": "目标页面、子卡片或块 ID"
                    },
                    "restore": {
                        "type": "boolean",
                        "description": "可选：设为 true 时从废纸篓恢复该页面/块子树；默认 false 表示软删除移入废纸篓"
                    }
                },
                "required": ["id"]
            },
            "annotations": {
                "title": "Soft-Delete or Restore Page/Block",
                "readOnlyHint": false,
                "destructiveHint": true
            }
        }),
        json!({
            "name": "create_folder",
            "description": "在 XT Craft 知识库中新建文件夹（支持指定空间与嵌套父文件夹），写入 SQLite 并立即广播 `db:blocks-changed` 刷新侧边栏目录树。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "新文件夹名称"
                    },
                    "space_id": {
                        "type": "string",
                        "description": "可选：所属空间 ID（留空时若指定了 parent_id 则继承父文件夹空间，否则默认写入首个空间）"
                    },
                    "parent_id": {
                        "type": "string",
                        "description": "可选：父文件夹 ID（留空创建顶层文件夹）"
                    },
                    "icon": {
                        "type": "string",
                        "description": "可选：Lucide 图标名（如 \"Folder\"、\"Layers\"、\"Sparkles\"、\"BookOpen\"、\"Cpu\"）"
                    },
                    "accent_color": {
                        "type": "string",
                        "description": "可选：十六进制主题色（如 \"#0087FF\"、\"#10B981\"、\"#8B5CF6\"）"
                    }
                },
                "required": ["name"]
            },
            "annotations": {
                "title": "Create Workspace Folder",
                "readOnlyHint": false,
                "destructiveHint": false
            }
        }),
    ]
}

fn mcp_tool_error(message: impl Into<String>) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": message.into()
            }
        ],
        "isError": true
    })
}

fn execute_mcp_tool_call(
    ctx: &AgentRouterContext,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let tool_name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| (-32602, "Missing tool `name` in tools/call".to_string()))?;
    let raw_args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    match tool_name {
        "search_knowledge" => {
            let args: SearchKnowledgeArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => return Ok(mcp_tool_error(format!("Invalid arguments for search_knowledge: {e}"))),
            };
            let conn = ctx
                .db
                .conn
                .lock()
                .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;

            match agent_search_knowledge(&conn, args) {
                Ok(out) => {
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "semantic_search_knowledge" => {
            let args: SemanticSearchKnowledgeArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => {
                    return Ok(mcp_tool_error(format!(
                        "Invalid arguments for semantic_search_knowledge: {e}"
                    )))
                }
            };
            let conn = ctx
                .db
                .conn
                .lock()
                .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;

            match agent_semantic_search_knowledge(&conn, args) {
                Ok(out) => {
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "get_page_markdown" => {
            let args: GetPageMarkdownArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => return Ok(mcp_tool_error(format!("Invalid arguments for get_page_markdown: {e}"))),
            };
            let conn = ctx
                .db
                .conn
                .lock()
                .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;

            match agent_get_page_markdown(&conn, args) {
                Ok(out) => {
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let header_meta = format!(
                        "<!-- page_id: {} | type: {} | space_id: {} | blocks: {} -->\n\n{}",
                        out.page_id, out.container_type, out.space_id, out.block_count, out.markdown
                    );
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": header_meta
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "create_page" => {
            let args: CreatePageArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => return Ok(mcp_tool_error(format!("Invalid arguments for create_page: {e}"))),
            };
            let res = {
                let conn = ctx
                    .db
                    .conn
                    .lock()
                    .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;
                agent_create_page(&conn, args, "agent-mcp")
            };

            match res {
                Ok((out, event)) => {
                    emit_live_sync_change(ctx, event);
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "append_to_page" => {
            let args: AppendToPageArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => return Ok(mcp_tool_error(format!("Invalid arguments for append_to_page: {e}"))),
            };
            let res = {
                let conn = ctx
                    .db
                    .conn
                    .lock()
                    .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;
                agent_append_to_page(&conn, args, "agent-mcp")
            };

            match res {
                Ok((out, event)) => {
                    emit_live_sync_change(ctx, event);
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "list_workspace_structure" => {
            let args: ListWorkspaceStructureArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => {
                    return Ok(mcp_tool_error(format!(
                        "Invalid arguments for list_workspace_structure: {e}"
                    )))
                }
            };
            let conn = ctx
                .db
                .conn
                .lock()
                .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;

            match agent_list_workspace_structure(&conn, args) {
                Ok(out) => {
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "update_page_markdown" => {
            let args: UpdatePageMarkdownArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => {
                    return Ok(mcp_tool_error(format!(
                        "Invalid arguments for update_page_markdown: {e}"
                    )))
                }
            };
            let res = {
                let conn = ctx
                    .db
                    .conn
                    .lock()
                    .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;
                agent_update_page_markdown(&conn, args, "agent-mcp")
            };

            match res {
                Ok((out, event)) => {
                    emit_live_sync_change(ctx, event);
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "delete_page_or_block" => {
            let args: DeletePageOrBlockArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => {
                    return Ok(mcp_tool_error(format!(
                        "Invalid arguments for delete_page_or_block: {e}"
                    )))
                }
            };
            let res = {
                let conn = ctx
                    .db
                    .conn
                    .lock()
                    .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;
                agent_delete_page_or_block(&conn, args, "agent-mcp")
            };

            match res {
                Ok((out, event)) => {
                    emit_live_sync_change(ctx, event);
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        "create_folder" => {
            let args: AgentCreateFolderArgs = match serde_json::from_value(raw_args) {
                Ok(a) => a,
                Err(e) => {
                    return Ok(mcp_tool_error(format!(
                        "Invalid arguments for create_folder: {e}"
                    )))
                }
            };
            let res = {
                let conn = ctx
                    .db
                    .conn
                    .lock()
                    .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;
                agent_create_folder(&conn, args, "agent-mcp")
            };

            match res {
                Ok((out, event)) => {
                    emit_live_sync_change(ctx, event);
                    let structured = serde_json::to_value(&out).unwrap_or_else(|_| json!({}));
                    let pretty = serde_json::to_string_pretty(&out).unwrap_or_default();
                    Ok(json!({
                        "content": [
                            {
                                "type": "text",
                                "text": pretty
                            }
                        ],
                        "structuredContent": structured,
                        "isError": false
                    }))
                }
                Err(err) => Ok(mcp_tool_error(err)),
            }
        }
        other => Err((-32602, format!("Unknown MCP tool '{other}'"))),
    }
}

fn handle_mcp_resources_list(ctx: &AgentRouterContext) -> Result<Value, (i64, String)> {
    let conn = ctx
        .db
        .conn
        .lock()
        .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;

    let pages = list_agent_pages(&conn).map_err(|e| (-32603, e))?;
    let resources: Vec<Value> = pages
        .into_iter()
        .map(|p| {
            json!({
                "uri": format!("craft://page/{}", p.page_id),
                "name": format!("{} {}", p.icon, p.title),
                "description": p.subtitle,
                "mimeType": "text/markdown"
            })
        })
        .collect();

    Ok(json!({ "resources": resources }))
}

fn handle_mcp_resources_read(
    ctx: &AgentRouterContext,
    params: &Value,
) -> Result<Value, (i64, String)> {
    let uri = params
        .get("uri")
        .and_then(Value::as_str)
        .ok_or_else(|| (-32602, "Missing `uri` in resources/read".to_string()))?;

    let page_id = uri
        .strip_prefix("craft://page/")
        .unwrap_or(uri)
        .trim()
        .to_string();

    let conn = ctx
        .db
        .conn
        .lock()
        .map_err(|_| (-32603, "SQLite mutex poisoned".to_string()))?;

    let out = agent_get_page_markdown(&conn, GetPageMarkdownArgs { page_id })
        .map_err(|e| (-32602, e))?;

    Ok(json!({
        "contents": [
            {
                "uri": uri,
                "mimeType": "text/markdown",
                "text": out.markdown
            }
        ]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use rusqlite::Connection;
    use tower::ServiceExt;

    fn build_test_context(token: &str) -> (AgentRouterContext, Arc<Mutex<Vec<BlocksChangedEventPayload>>>) {
        let tmp_db = std::env::temp_dir().join(format!("xt_craft_mcp_test_{}.db", Uuid::new_v4()));
        let db = crate::db::init_database(&tmp_db).unwrap();
        let _ = std::fs::remove_file(&tmp_db);
        // Keep an in-memory seeded connection for hermetic fast testing
        let mem_conn = Connection::open_in_memory().unwrap();
        // Copy schema & seed via init_database's connection replacement:
        drop(db);
        let tmp_dir = std::env::temp_dir().join(format!("xt_craft_mcp_dir_{}", Uuid::new_v4()));
        let db_file = tmp_dir.join("test.db");
        let db_state = crate::db::init_database(&db_file).unwrap();
        drop(mem_conn);

        let events: Arc<Mutex<Vec<BlocksChangedEventPayload>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);

        let (notify_tx, _) = broadcast::channel(32);
        let ctx = AgentRouterContext {
            db: db_state,
            config: Arc::new(RwLock::new(McpServerConfig {
                port: 27124,
                api_token: token.to_string(),
                auth_enabled: true,
            })),
            bound_port: 27124,
            sse_sessions: Arc::new(Mutex::new(HashMap::new())),
            streamable_sessions: Arc::new(Mutex::new(HashMap::new())),
            notify_tx,
            on_blocks_changed: Some(Arc::new(move |ev| {
                events_clone.lock().unwrap().push(ev);
            })),
            vault: None,
        };
        (ctx, events)
    }

    #[tokio::test]
    async fn enforces_api_token_and_executes_mcp_tools_with_live_events() {
        let (ctx, events) = build_test_context("xtc_secret_token_12345");
        let app = build_agent_router(ctx);

        // 1. Unauthenticated MCP POST -> 401 Unauthorized
        let unauth_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "tools/list"
                })
                .to_string(),
            ))
            .unwrap();
        let unauth_resp = app.clone().oneshot(unauth_req).await.unwrap();
        assert_eq!(unauth_resp.status(), StatusCode::UNAUTHORIZED);

        // 2. Authenticated MCP `initialize` -> 200 OK + `mcp-session-id` header
        let init_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("authorization", "Bearer xtc_secret_token_12345")
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-03-26",
                        "capabilities": {},
                        "clientInfo": { "name": "claude-desktop", "version": "1.0.0" }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let init_resp = app.clone().oneshot(init_req).await.unwrap();
        assert_eq!(init_resp.status(), StatusCode::OK);
        assert!(init_resp.headers().contains_key("mcp-session-id"));

        // 3. Authenticated MCP `tools/call` -> `create_page` -> triggers `db:blocks-changed`
        let create_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("authorization", "Bearer xtc_secret_token_12345")
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/call",
                    "params": {
                        "name": "create_page",
                        "arguments": {
                            "title": "Claude 自动研究笔记",
                            "markdown_content": "## 核心结论\n- 支持 **MCP over Streamable HTTP**\n- 具备实时热更新"
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let create_resp = app.clone().oneshot(create_req).await.unwrap();
        assert_eq!(create_resp.status(), StatusCode::OK);
        let body_bytes = to_bytes(create_resp.into_body(), 1024 * 64).await.unwrap();
        let parsed: Value = serde_json::from_slice(&body_bytes).unwrap();
        let created_page_id = parsed["result"]["structuredContent"]["page_id"]
            .as_str()
            .unwrap()
            .to_string();

        assert_eq!(events.lock().unwrap().len(), 1);
        assert_eq!(events.lock().unwrap()[0].action, "create_page");

        // 4. `append_to_page` via REST API -> broadcasts `parent_id = Some(created_page_id)`
        let append_req = Request::builder()
            .method("POST")
            .uri(format!("/api/v1/pages/{created_page_id}/append"))
            .header("content-type", "application/json")
            .header("x-api-key", "xtc_secret_token_12345")
            .body(Body::from(
                json!({
                    "markdown_content": "- [x] 追加了一条新的待办事项 UniqueSyncMarker99"
                })
                .to_string(),
            ))
            .unwrap();
        let append_resp = app.clone().oneshot(append_req).await.unwrap();
        assert_eq!(append_resp.status(), StatusCode::OK);
        assert_eq!(events.lock().unwrap().len(), 2);
        assert_eq!(
            events.lock().unwrap()[1].parent_id.as_deref(),
            Some(created_page_id.as_str())
        );

        // 5. `search_knowledge` & `get_page_markdown` verify full persistence
        let get_md_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/v1/pages/{created_page_id}/markdown?token=xtc_secret_token_12345"
            ))
            .body(Body::empty())
            .unwrap();
        let get_md_resp = app.oneshot(get_md_req).await.unwrap();
        assert_eq!(get_md_resp.status(), StatusCode::OK);
        let md_bytes = to_bytes(get_md_resp.into_body(), 1024 * 64).await.unwrap();
        let md_json: Value = serde_json::from_slice(&md_bytes).unwrap();
        let md_str = md_json["data"]["markdown"].as_str().unwrap();
        assert!(md_str.contains("UniqueSyncMarker99"));
        assert!(md_str.contains("**MCP over Streamable HTTP**"));
    }

    #[tokio::test]
    async fn mcp_sse_transport_emits_endpoint_and_delivers_jsonrpc_responses() {
        use futures_util::StreamExt;

        let (ctx, _events) = build_test_context("xtc_sse_secret_8888");
        let app = build_agent_router(ctx);

        // 1. Open `GET /sse?token=...`
        let sse_req = Request::builder()
            .method("GET")
            .uri("/sse?token=xtc_sse_secret_8888")
            .body(Body::empty())
            .unwrap();
        let sse_resp = app.clone().oneshot(sse_req).await.unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);

        let mut body_stream = sse_resp.into_body().into_data_stream();

        // First SSE frame must be `event: endpoint` with `/mcp/message?sessionId=...&token=...`
        let first_chunk = body_stream.next().await.unwrap().unwrap();
        let first_text = String::from_utf8_lossy(&first_chunk);
        assert!(first_text.contains("event: endpoint"));
        let endpoint_line = first_text
            .lines()
            .find_map(|l| l.strip_prefix("data: "))
            .unwrap()
            .trim()
            .to_string();
        assert!(endpoint_line.starts_with("/mcp/message?sessionId="));
        assert!(endpoint_line.contains("token=xtc_sse_secret_8888"));

        // 2. POST `tools/call` (`search_knowledge`) to the advertised `endpoint` URI
        let post_req = Request::builder()
            .method("POST")
            .uri(&endpoint_line)
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 42,
                    "method": "tools/call",
                    "params": {
                        "name": "search_knowledge",
                        "arguments": {
                            "query": "毛玻璃",
                            "limit": 5
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let post_resp = app.oneshot(post_req).await.unwrap();
        assert_eq!(post_resp.status(), StatusCode::ACCEPTED);

        // 3. Read the JSON-RPC response pushed over the open SSE stream!
        let second_chunk = body_stream.next().await.unwrap().unwrap();
        let second_text = String::from_utf8_lossy(&second_chunk);
        assert!(second_text.contains("event: message"));
        let json_line = second_text
            .lines()
            .find_map(|l| l.strip_prefix("data: "))
            .unwrap();
        let rpc_payload: Value = serde_json::from_str(json_line).unwrap();
        assert_eq!(rpc_payload["id"], 42);
        let hits = rpc_payload["result"]["structuredContent"]["hits"]
            .as_array()
            .unwrap();
        assert!(!hits.is_empty());
    }

    #[tokio::test]
    async fn exposes_all_nine_tools_and_executes_new_mcp_and_rest_maintenance_tools() {
        let token = "xtc_maint_secret_9999";
        let (ctx, events) = build_test_context(token);
        let app = build_agent_router(ctx);

        // 1. Verify `tools/list` exposes all 9 tools
        let list_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 10,
                    "method": "tools/list"
                })
                .to_string(),
            ))
            .unwrap();
        let list_resp = app.clone().oneshot(list_req).await.unwrap();
        assert_eq!(list_resp.status(), StatusCode::OK);
        let list_bytes = to_bytes(list_resp.into_body(), 1024 * 64).await.unwrap();
        let list_json: Value = serde_json::from_slice(&list_bytes).unwrap();
        let tool_names: Vec<&str> = list_json["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(tool_names.len(), 9);
        for expected in [
            "search_knowledge",
            "semantic_search_knowledge",
            "get_page_markdown",
            "create_page",
            "append_to_page",
            "list_workspace_structure",
            "update_page_markdown",
            "delete_page_or_block",
            "create_folder",
        ] {
            assert!(
                tool_names.contains(&expected),
                "Missing MCP tool '{expected}' in tools/list"
            );
        }

        // 2. Verify all new REST tool endpoints enforce API Token auth
        for path in [
            "/api/v1/tools/semantic_search_knowledge",
            "/api/v1/tools/list_workspace_structure",
            "/api/v1/tools/update_page_markdown",
            "/api/v1/tools/delete_page_or_block",
            "/api/v1/tools/create_folder",
        ] {
            let unauth = Request::builder()
                .method("POST")
                .uri(path)
                .header("content-type", "application/json")
                .body(Body::from("{}"))
                .unwrap();
            let resp = app.clone().oneshot(unauth).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::UNAUTHORIZED,
                "Endpoint {path} must reject unauthenticated requests"
            );
        }

        let unauth_sem_get = Request::builder()
            .method("GET")
            .uri("/api/v1/semantic-search?q=毛玻璃")
            .body(Body::empty())
            .unwrap();
        let unauth_sem_resp = app.clone().oneshot(unauth_sem_get).await.unwrap();
        assert_eq!(unauth_sem_resp.status(), StatusCode::UNAUTHORIZED);

        // 3. Call `create_folder` via MCP Streamable HTTP -> broadcasts `db:blocks-changed`
        let folder_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 11,
                    "method": "tools/call",
                    "params": {
                        "name": "create_folder",
                        "arguments": {
                            "name": "MCP Synced Folder",
                            "space_id": "space-personal",
                            "icon": "Sparkles",
                            "accent_color": "#8B5CF6"
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let folder_resp = app.clone().oneshot(folder_req).await.unwrap();
        assert_eq!(folder_resp.status(), StatusCode::OK);
        let folder_bytes = to_bytes(folder_resp.into_body(), 1024 * 64).await.unwrap();
        let folder_json: Value = serde_json::from_slice(&folder_bytes).unwrap();
        let new_folder_id = folder_json["result"]["structuredContent"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(events.lock().unwrap().len(), 1);
        assert_eq!(events.lock().unwrap()[0].action, "create_folder");

        // 4. Call `list_workspace_structure` via REST -> sees the newly created folder
        let struct_req = Request::builder()
            .method("POST")
            .uri("/api/v1/tools/list_workspace_structure")
            .header("content-type", "application/json")
            .header("x-api-key", token)
            .body(Body::from(json!({ "space_id": "space-personal" }).to_string()))
            .unwrap();
        let struct_resp = app.clone().oneshot(struct_req).await.unwrap();
        assert_eq!(struct_resp.status(), StatusCode::OK);
        let struct_bytes = to_bytes(struct_resp.into_body(), 1024 * 128).await.unwrap();
        let struct_json: Value = serde_json::from_slice(&struct_bytes).unwrap();
        let folders_arr = struct_json["data"]["folders"].as_array().unwrap();
        assert!(folders_arr
            .iter()
            .any(|f| f["id"].as_str() == Some(new_folder_id.as_str())));

        // 5. Call `update_page_markdown` via REST -> atomically replaces blocks & emits event
        let update_req = Request::builder()
            .method("POST")
            .uri("/api/v1/tools/update_page_markdown")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({
                    "page_id": "doc-craft-architecture",
                    "title": "Architecture Rewritten via REST",
                    "subtitle": "Atomic Markdown update",
                    "markdown_content": "## Rewritten\n- Verified RestUpdateMarker77"
                })
                .to_string(),
            ))
            .unwrap();
        let update_resp = app.clone().oneshot(update_req).await.unwrap();
        assert_eq!(update_resp.status(), StatusCode::OK);
        let update_bytes = to_bytes(update_resp.into_body(), 1024 * 64).await.unwrap();
        let update_json: Value = serde_json::from_slice(&update_bytes).unwrap();
        assert_eq!(update_json["data"]["created_blocks"].as_u64(), Some(2));
        assert_eq!(events.lock().unwrap().len(), 2);
        assert_eq!(events.lock().unwrap()[1].action, "update_page_markdown");
        assert_eq!(
            events.lock().unwrap()[1].parent_id.as_deref(),
            Some("doc-craft-architecture")
        );

        // 6. Call `delete_page_or_block` (soft-delete then restore) via MCP -> emits 2 live events
        let del_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 12,
                    "method": "tools/call",
                    "params": {
                        "name": "delete_page_or_block",
                        "arguments": {
                            "id": "doc-craft-architecture"
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let del_resp = app.clone().oneshot(del_req).await.unwrap();
        assert_eq!(del_resp.status(), StatusCode::OK);
        assert_eq!(events.lock().unwrap().len(), 3);
        assert_eq!(events.lock().unwrap()[2].action, "delete_page_or_block");

        let restore_req = Request::builder()
            .method("POST")
            .uri("/api/v1/tools/delete_page_or_block")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({
                    "id": "doc-craft-architecture",
                    "restore": true
                })
                .to_string(),
            ))
            .unwrap();
        let restore_resp = app.clone().oneshot(restore_req).await.unwrap();
        assert_eq!(restore_resp.status(), StatusCode::OK);
        assert_eq!(events.lock().unwrap().len(), 4);
        assert_eq!(events.lock().unwrap()[3].action, "restore_page_or_block");

        // Confirm restored page returns updated Markdown
        let md_req = Request::builder()
            .method("GET")
            .uri(format!("/api/v1/pages/doc-craft-architecture/markdown?token={token}"))
            .body(Body::empty())
            .unwrap();
        let md_resp = app.oneshot(md_req).await.unwrap();
        assert_eq!(md_resp.status(), StatusCode::OK);
        let md_bytes = to_bytes(md_resp.into_body(), 1024 * 64).await.unwrap();
        let md_json: Value = serde_json::from_slice(&md_bytes).unwrap();
        assert!(md_json["data"]["markdown"]
            .as_str()
            .unwrap()
            .contains("RestUpdateMarker77"));
    }

    #[tokio::test]
    async fn semantic_search_knowledge_works_over_mcp_and_rest_endpoints() {
        let token = "xtc_vec_secret_7777";
        let (ctx, _events) = build_test_context(token);
        let app = build_agent_router(ctx);

        // 1. MCP `tools/call` -> `semantic_search_knowledge` (hybrid mode)
        let mcp_req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({
                    "jsonrpc": "2.0",
                    "id": 91,
                    "method": "tools/call",
                    "params": {
                        "name": "semantic_search_knowledge",
                        "arguments": {
                            "query": "毛玻璃 弹簧 架构",
                            "limit": 8,
                            "mode": "hybrid"
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let mcp_resp = app.clone().oneshot(mcp_req).await.unwrap();
        assert_eq!(mcp_resp.status(), StatusCode::OK);
        let mcp_bytes = to_bytes(mcp_resp.into_body(), 1024 * 64).await.unwrap();
        let mcp_json: Value = serde_json::from_slice(&mcp_bytes).unwrap();
        assert_eq!(mcp_json["result"]["isError"], false);
        let structured = &mcp_json["result"]["structuredContent"];
        assert_eq!(structured["mode"], "hybrid");
        assert_eq!(structured["model_name"], crate::vector::VECTOR_MODEL);
        assert_eq!(structured["dimensions"], crate::vector::VECTOR_DIM);
        assert!(structured["indexed_vectors"].as_u64().unwrap() > 20);
        let hits = structured["hits"].as_array().unwrap();
        assert!(!hits.is_empty());
        assert!(hits[0]["score"].as_f64().unwrap() > 0.0);

        // 2. REST `POST /api/v1/tools/semantic_search_knowledge` (semantic mode)
        let post_req = Request::builder()
            .method("POST")
            .uri("/api/v1/tools/semantic_search_knowledge")
            .header("content-type", "application/json")
            .header("x-api-key", token)
            .body(Body::from(
                json!({
                    "query": "vibrancy spring animation",
                    "limit": 5,
                    "mode": "semantic"
                })
                .to_string(),
            ))
            .unwrap();
        let post_resp = app.clone().oneshot(post_req).await.unwrap();
        assert_eq!(post_resp.status(), StatusCode::OK);
        let post_bytes = to_bytes(post_resp.into_body(), 1024 * 64).await.unwrap();
        let post_json: Value = serde_json::from_slice(&post_bytes).unwrap();
        assert_eq!(post_json["ok"], true);
        assert_eq!(post_json["data"]["mode"], "semantic");
        let sem_hits = post_json["data"]["hits"].as_array().unwrap();
        assert!(!sem_hits.is_empty());
        assert_eq!(sem_hits[0]["match_source"], "semantic");

        // 3. REST `GET /api/v1/semantic-search` (query token auth + mode=fts)
        let get_req = Request::builder()
            .method("GET")
            .uri(format!(
                "/api/v1/semantic-search?q=SQLite&mode=fts&limit=5&token={token}"
            ))
            .body(Body::empty())
            .unwrap();
        let get_resp = app.oneshot(get_req).await.unwrap();
        assert_eq!(get_resp.status(), StatusCode::OK);
        let get_bytes = to_bytes(get_resp.into_body(), 1024 * 64).await.unwrap();
        let get_json: Value = serde_json::from_slice(&get_bytes).unwrap();
        assert_eq!(get_json["ok"], true);
        assert_eq!(get_json["data"]["mode"], "fts");
        let fts_hits = get_json["data"]["hits"].as_array().unwrap();
        assert!(!fts_hits.is_empty());
        assert_eq!(fts_hits[0]["match_source"], "fts");
    }
}
