use super::{agent, error, index, protocol, reader, runner, search_notes_in_runtime, writer, Runtime, Settings, VaultState};
use crate::models::McpServerConfig;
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
use std::{
    collections::BTreeMap,
    convert::Infallible,
    path::PathBuf,
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::sync::broadcast;
use tower_http::cors::{Any, CorsLayer};

#[derive(Clone)]
pub struct KbServerState {
    pub vault: Option<VaultState>,
    pub config: Arc<RwLock<McpServerConfig>>,
}

#[derive(Debug, Default, Deserialize)]
pub struct TokenQuery {
    pub token: Option<String>,
    pub api_key: Option<String>,
    #[serde(rename = "vaultId")]
    pub vault_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct NoteDetailQuery {
    pub token: Option<String>,
    pub api_key: Option<String>,
    #[serde(rename = "vaultId")]
    pub vault_id: Option<String>,
    #[serde(rename = "noteId")]
    pub note_id: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct HealthQuery {
    pub token: Option<String>,
    pub api_key: Option<String>,
    #[serde(rename = "vaultId")]
    pub vault_id: Option<String>,
    pub refresh: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub struct SearchQuery {
    pub token: Option<String>,
    pub api_key: Option<String>,
    #[serde(rename = "vaultId")]
    pub vault_id: Option<String>,
    #[serde(default)]
    pub q: String,
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontmatterRequest {
    pub vault_id: Option<String>,
    pub note_id: String,
    pub expected_hash: String,
    pub status: Option<String>,
    pub tags: Option<Vec<String>>,
    pub summary: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyRequest {
    pub vault_id: Option<String>,
    pub note_id: String,
    pub expected_hash: String,
    pub body: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeriveRequest {
    pub vault_id: Option<String>,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub related_note_ids: Vec<String>,
    pub angle: Option<String>,
    pub platforms: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftRequest {
    pub vault_id: Option<String>,
    #[serde(flatten)]
    pub input: writer::DraftPackageInput,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishRequest {
    pub vault_id: Option<String>,
    pub package_key: String,
    pub expected_hashes: BTreeMap<String, String>,
    pub published_at: String,
    pub published_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    pub vault_id: Option<String>,
    pub input: Option<String>,
    pub extra_tags: Option<Vec<String>>,
    pub force: Option<bool>,
    pub extracted_note: Option<writer::ExtractedCaptureInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelCaptureRequest {
    pub job_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriageProposeRequest {
    pub vault_id: Option<String>,
    pub note_ids: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriageExecuteRequest {
    pub vault_id: Option<String>,
    #[serde(flatten)]
    pub plan: writer::ExecuteTriagePlanInput,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpandIdeaRequest {
    pub vault_id: Option<String>,
    pub idea_note_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncRequest {
    pub vault_id: Option<String>,
    pub action: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountRequest {
    pub root_path: PathBuf,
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

fn verify_auth(
    state: &KbServerState,
    headers: &HeaderMap,
    token_q: Option<&str>,
    api_key_q: Option<&str>,
) -> Result<(), Response> {
    let (auth_enabled, expected) = {
        let cfg = state
            .config
            .read()
            .map_err(|_| json_err(StatusCode::INTERNAL_SERVER_ERROR, "配置锁不可用"))?;
        (cfg.auth_enabled, cfg.api_token.clone())
    };
    if !auth_enabled {
        return Ok(());
    }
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
        if constant_time_eq(bearer.as_bytes(), expected.as_bytes()) {
            return Ok(());
        }
    }
    for name in ["x-api-key", "x-craft-token"] {
        if let Some(val) = headers.get(name).and_then(|v| v.to_str().ok()) {
            if constant_time_eq(val.trim().as_bytes(), expected.as_bytes()) {
                return Ok(());
            }
        }
    }
    for q in [token_q, api_key_q].into_iter().flatten() {
        if constant_time_eq(q.trim().as_bytes(), expected.as_bytes()) {
            return Ok(());
        }
    }
    let mut resp = json_err(StatusCode::UNAUTHORIZED, "Unauthorized: invalid or missing API token");
    resp.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"kb-server\""),
    );
    Err(resp)
}

fn json_err(status: StatusCode, message: impl Into<String>) -> Response {
    (
        status,
        Json(json!({
            "ok": false,
            "code": "ERROR",
            "message": message.into(),
        })),
    )
        .into_response()
}

fn structured_write_err(err: Value) -> Response {
    let code = err["code"].as_str().unwrap_or("ERROR");
    let status = match code {
        "STALE" => StatusCode::CONFLICT,
        "VALIDATION_REJECTED" | "INVALID_INPUT" | "NO_FRONTMATTER" => StatusCode::UNPROCESSABLE_ENTITY,
        "BUSY" => StatusCode::CONFLICT,
        _ => StatusCode::BAD_REQUEST,
    };
    (status, Json(err)).into_response()
}

fn require_vault(state: &KbServerState) -> Result<&VaultState, Response> {
    state
        .vault
        .as_ref()
        .ok_or_else(|| json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务尚未初始化"))
}

pub fn kb_routes(state: KbServerState) -> Router {
    Router::new()
        .route("/status", get(handle_status))
        .route("/mount", post(handle_mount))
        .route("/snapshot", get(handle_snapshot))
        .route("/notes/detail", get(handle_note_detail))
        .route("/health", get(handle_kb_health))
        .route("/search", get(handle_search))
        .route("/notes/frontmatter", post(handle_update_frontmatter))
        .route("/notes/body", post(handle_update_body))
        .route("/notes/derive", post(handle_derive_note))
        .route("/packages/draft", post(handle_create_draft))
        .route("/packages/publish", post(handle_publish_package))
        .route("/capture", post(handle_capture))
        .route("/capture/cancel", post(handle_cancel_capture))
        .route("/agent/triage-propose", post(handle_triage_propose))
        .route("/agent/triage-execute", post(handle_triage_execute))
        .route("/agent/expand-idea", post(handle_expand_idea))
        .route("/agent/config", get(handle_get_agent_config).post(handle_set_agent_config))
        .route("/git/sync", post(handle_git_sync))
        .route("/assets/{*path}", get(handle_asset))
        .route("/events", get(handle_events))
        .with_state(state)
}

pub fn build_standalone_kb_router(state: KbServerState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            HeaderName::from_static("x-api-key"),
            HeaderName::from_static("x-craft-token"),
            HeaderName::from_static("mcp-session-id"),
        ]);

    Router::new()
        .route("/health", get(handle_public_health))
        .route("/api/v1/health", get(handle_public_health))
        .route("/mcp", post(handle_kb_mcp))
        .with_state(state.clone())
        .nest("/api/v1/kb", kb_routes(state))
        .layer(cors)
}

async fn handle_public_health(AxumState(state): AxumState<KbServerState>) -> impl IntoResponse {
    let mounted = state
        .vault
        .as_ref()
        .and_then(|v| v.lock().ok().and_then(|r| r.settings.mounted.clone()));
    Json(json!({
        "ok": true,
        "service": "kb-server",
        "mounted": mounted.is_some(),
        "vaultId": mounted.map(|v| v.id),
    }))
}

async fn handle_status(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库未挂载");
    };
    match vault
        .run_blocking(|r| {
            let mounted = r.settings.mounted.clone();
            let git = mounted
                .as_ref()
                .and_then(|v| agent::git_sync(&v.root_path, &r.login_path, "status").ok());
            Ok(json!({
                "ok": true,
                "mounted": mounted,
                "validatorAvailable": r.index.health.validator_available,
                "agentConfigured": r.settings.agent.is_llm_configured(),
                "git": git,
                "generatedAt": r.index.generated_at,
            }))
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(msg) => json_err(StatusCode::INTERNAL_SERVER_ERROR, msg),
    }
}

async fn handle_mount(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<MountRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let root_path = body.root_path;
    match vault
        .run_blocking(move |r| {
            if r.capture.is_some() {
                return Err("请先结束当前采集任务".into());
            }
            let v = super::profile(&root_path)?;
            let mut idx = super::Index::default();
            idx.refresh(&v.root_path, index::inventory(&v.root_path).map_err(error)?)?;
            let settings = Settings {
                mounted: Some(v.clone()),
                ..r.settings.clone()
            };
            Runtime::save(&r.config, &settings)?;
            r.settings = settings;
            r.index = idx;
            r.index.health = r.health(&v.root_path, true);
            Ok(r.index.snapshot(&v))
        })
        .await
    {
        Ok(snap) => Json(snap).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_snapshot(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let vid = q.vault_id;
    match vault
        .run_blocking(move |r| {
            let id = r.resolve_vault_id(vid.as_deref())?;
            let v = r.mounted(&id)?.clone();
            if r.index.generated_at == 0 {
                r.index
                    .refresh(&v.root_path, index::inventory(&v.root_path).map_err(error)?)?;
            }
            Ok(r.index.snapshot(&v))
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_note_detail(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<NoteDetailQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let vid = q.vault_id;
    let nid = q.note_id;
    match vault
        .run_blocking(move |r| {
            let id = r.resolve_vault_id(vid.as_deref())?;
            r.mounted(&id)?;
            reader::detail(&r.index, &nid)
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(msg) => json_err(StatusCode::NOT_FOUND, msg),
    }
}

async fn handle_kb_health(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<HealthQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let vid = q.vault_id;
    let refresh = q.refresh;
    match vault
        .run_blocking(move |r| {
            let id = r.resolve_vault_id(vid.as_deref())?;
            let root = r.mounted(&id)?.root_path.clone();
            if refresh == Some(true) || r.index.health.ran_at == 0 {
                r.index.health = r.health(&root, true);
            }
            Ok(r.index.health.clone())
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_search(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<SearchQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let vid = q.vault_id;
    let query = q.q;
    let limit = q.limit;
    match vault
        .run_blocking(move |r| search_notes_in_runtime(r, vid.as_deref(), &query, limit))
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_update_frontmatter(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<FrontmatterRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let fields: writer::Fields = serde_json::from_value(json!({
        "status": body.status,
        "tags": body.tags,
        "summary": body.summary,
    }))
    .expect("typed fields");
    match vault
        .exec_write(body.vault_id, move |r, id| {
            writer::update(r, id, &body.note_id, &body.expected_hash, fields)
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_update_body(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<BodyRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault
        .exec_write(body.vault_id, move |r, id| {
            writer::update_body(r, id, &body.note_id, &body.expected_hash, &body.body)
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_derive_note(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<DeriveRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let input: writer::Derived = serde_json::from_value(json!({
        "kind": body.kind,
        "title": body.title,
        "summary": body.summary,
        "tags": body.tags,
        "relatedNoteIds": body.related_note_ids,
        "angle": body.angle,
        "platforms": body.platforms,
    }))
    .expect("typed derived input");
    match vault
        .exec_write(body.vault_id, move |r, id| writer::derived(r, id, input))
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_create_draft(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<DraftRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault
        .exec_write(body.vault_id, move |r, id| {
            writer::create_draft_package(r, id, body.input)
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_publish_package(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<PublishRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault
        .exec_write(body.vault_id, move |r, id| {
            writer::publish(
                r,
                id,
                &body.package_key,
                body.expected_hashes,
                &body.published_at,
                &body.published_url,
            )
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_capture(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CaptureRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    if let Some(extracted) = body.extracted_note {
        return match vault
            .exec_write(body.vault_id, move |r, id| {
                writer::save_extracted_capture(r, id, extracted)
            })
            .await
        {
            Ok(val) => Json(val).into_response(),
            Err(err) => structured_write_err(err),
        };
    }

    let Some(input) = body.input.filter(|s| !s.trim().is_empty()) else {
        return json_err(StatusCode::BAD_REQUEST, "请提供链接、闪念或提取包");
    };
    let vid = match vault.lock().and_then(|r| r.resolve_vault_id(body.vault_id.as_deref())) {
        Ok(id) => id,
        Err(msg) => return json_err(StatusCode::BAD_REQUEST, msg),
    };
    match runner::start_capture_job(vault.clone(), vid, input, body.extra_tags, body.force) {
        Ok(val) => Json(val).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_cancel_capture(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<CancelCaptureRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let Ok(runtime) = vault.lock() else {
        return json_err(StatusCode::INTERNAL_SERVER_ERROR, "状态锁不可用");
    };
    if let Some(job) = runtime.capture.as_ref().filter(|j| j.id == body.job_id) {
        job.cancel.store(true, std::sync::atomic::Ordering::Relaxed);
        Json(json!({"ok": true})).into_response()
    } else {
        json_err(StatusCode::NOT_FOUND, "采集任务已结束")
    }
}

async fn handle_triage_propose(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<TriageProposeRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let vid = body.vault_id;
    let note_ids = body.note_ids;
    match vault
        .run_blocking(move |r| {
            let id = r.resolve_vault_id(vid.as_deref())?;
            agent::propose_inbox_triage(r, &id, note_ids).map_err(writer::text_error)
        })
        .await
    {
        Ok(proposals) => Json(proposals).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_triage_execute(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<TriageExecuteRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault
        .exec_write(body.vault_id, move |r, id| {
            writer::execute_triage_plan(r, id, body.plan)
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_expand_idea(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<ExpandIdeaRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault
        .exec_write(body.vault_id, move |r, id| {
            agent::expand_idea_to_package(r, id, &body.idea_note_id)
        })
        .await
    {
        Ok(val) => Json(val).into_response(),
        Err(err) => structured_write_err(err),
    }
}

async fn handle_get_agent_config(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault.run_blocking(|r| Ok(r.settings.agent.to_dto())).await {
        Ok(dto) => Json(dto).into_response(),
        Err(msg) => json_err(StatusCode::INTERNAL_SERVER_ERROR, msg),
    }
}

async fn handle_set_agent_config(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(config): Json<agent::UpdateAgentConfigInput>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    match vault
        .run_blocking(move |r| {
            let mut next = r.settings.agent.clone();
            if let Some(p) = config.provider {
                if !matches!(p.as_str(), "openai-compatible" | "anthropic" | "cli") {
                    return Err("不支持的 AI 提供方".into());
                }
                next.provider = p;
            }
            if let Some(url) = config.api_base_url {
                next.api_base_url = url.trim().to_string();
            }
            if config.clear_api_key == Some(true) {
                next.api_key.clear();
            } else if let Some(key) = config.api_key {
                let trimmed = key.trim();
                if !trimmed.is_empty() {
                    next.api_key = trimmed.to_string();
                }
            }
            if let Some(model) = config.model {
                next.model = model.trim().to_string();
            }
            if let Some(cli) = config.cli_command {
                next.cli_command = cli.trim().to_string();
            }
            if let Some(auto) = config.auto_git_sync {
                next.auto_git_sync = auto;
            }
            let dto = next.to_dto();
            let settings = Settings {
                agent: next,
                ..r.settings.clone()
            };
            Runtime::save(&r.config, &settings)?;
            r.settings = settings;
            Ok(dto)
        })
        .await
    {
        Ok(dto) => Json(dto).into_response(),
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_git_sync(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(body): Json<GitSyncRequest>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let vid = body.vault_id;
    let action = body.action;
    let action_copy = action.clone();
    match vault
        .run_blocking(move |r| {
            let id = r.resolve_vault_id(vid.as_deref())?;
            let root = r.mounted(&id)?.root_path.clone();
            let out = agent::git_sync(&root, &r.login_path, &action)?;
            if action != "status" {
                let inventory = index::inventory(&root).map_err(error)?;
                r.index.refresh(&root, inventory)?;
                r.index.health = r.health(&root, true);
            }
            Ok((id, out))
        })
        .await
    {
        Ok((id, out)) => {
            if action_copy != "status" {
                vault.emit_event(
                    "vault:changed",
                    json!({"vaultId": id, "changedIds": [], "healthChanged": true}),
                );
            }
            Json(out).into_response()
        }
        Err(msg) => json_err(StatusCode::BAD_REQUEST, msg),
    }
}

async fn handle_asset(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    AxumPath(rel_raw): AxumPath<String>,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let rel = protocol::decode(&rel_raw).unwrap_or(rel_raw);
    let root = match vault.lock().ok().and_then(|r| r.settings.mounted.as_ref().map(|v| v.root_path.clone())) {
        Some(root) => root,
        None => return StatusCode::NOT_FOUND.into_response(),
    };
    match protocol::read(&root, &rel) {
        Some((mime, bytes)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::CACHE_CONTROL, "no-cache")
            .header("X-Content-Type-Options", "nosniff")
            .body(axum::body::Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn handle_events(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let rx = vault.subscribe();
    let event_stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    let sse = SseEvent::default()
                        .event(ev.event)
                        .data(ev.payload.to_string());
                    return Some((Ok::<SseEvent, Infallible>(sse), rx));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });
    Sse::new(event_stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))
        .into_response()
}

async fn handle_kb_mcp(
    AxumState(state): AxumState<KbServerState>,
    headers: HeaderMap,
    Query(q): Query<TokenQuery>,
    Json(req): Json<Value>,
) -> Response {
    if let Err(resp) = verify_auth(&state, &headers, q.token.as_deref(), q.api_key.as_deref()) {
        return resp;
    }
    let Ok(vault) = require_vault(&state) else {
        return json_err(StatusCode::SERVICE_UNAVAILABLE, "知识库服务不可用");
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req["method"].as_str().unwrap_or_default();
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "kb-server", "version": env!("CARGO_PKG_VERSION") }
        })),
        "tools/list" => Ok(json!({
            "tools": [
                { "name": "kb_snapshot", "description": "Get Blog-Notes vault snapshot, queues, and health", "inputSchema": { "type": "object", "properties": {} } },
                { "name": "kb_search", "description": "Search Blog-Notes notes", "inputSchema": { "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] } },
                { "name": "kb_get_note", "description": "Read a Blog-Notes note detail and markdown body", "inputSchema": { "type": "object", "properties": { "noteId": { "type": "string" } }, "required": ["noteId"] } },
                { "name": "kb_propose_triage", "description": "Run inbox-triage Phase 1 read-only analysis", "inputSchema": { "type": "object", "properties": { "noteIds": { "type": "array", "items": { "type": "string" } } } } },
                { "name": "kb_capture_note", "description": "Capture a URL or flash note into 00_Inbox", "inputSchema": { "type": "object", "properties": { "input": { "type": "string" }, "extraTags": { "type": "array", "items": { "type": "string" } } }, "required": ["input"] } }
            ]
        })),
        "tools/call" => {
            let tool = req["params"]["name"].as_str().unwrap_or_default();
            let args = &req["params"]["arguments"];
            match tool {
                "kb_snapshot" => vault
                    .run_blocking(|r| {
                        let vid = r.resolve_vault_id(None)?;
                        let v = r.mounted(&vid)?.clone();
                        Ok(r.index.snapshot(&v))
                    })
                    .await
                    .map(|val| json!({ "content": [{ "type": "text", "text": val.to_string() }] })),
                "kb_search" => {
                    let query = args["query"].as_str().unwrap_or_default().to_string();
                    vault
                        .run_blocking(move |r| search_notes_in_runtime(r, None, &query, Some(30)))
                        .await
                        .map(|val| json!({ "content": [{ "type": "text", "text": json!(val).to_string() }] }))
                }
                "kb_get_note" => {
                    let note_id = args["noteId"].as_str().unwrap_or_default().to_string();
                    vault
                        .run_blocking(move |r| {
                            let vid = r.resolve_vault_id(None)?;
                            r.mounted(&vid)?;
                            reader::detail(&r.index, &note_id)
                        })
                        .await
                        .map(|val| json!({ "content": [{ "type": "text", "text": val.to_string() }] }))
                }
                "kb_propose_triage" => {
                    let note_ids: Option<Vec<String>> = args.get("noteIds").and_then(|v| serde_json::from_value(v.clone()).ok());
                    vault
                        .run_blocking(move |r| {
                            let vid = r.resolve_vault_id(None)?;
                            agent::propose_inbox_triage(r, &vid, note_ids).map_err(writer::text_error)
                        })
                        .await
                        .map(|val| json!({ "content": [{ "type": "text", "text": json!(val).to_string() }] }))
                }
                "kb_capture_note" => {
                    let input = args["input"].as_str().unwrap_or_default().to_string();
                    let extra_tags: Option<Vec<String>> = args.get("extraTags").and_then(|v| serde_json::from_value(v.clone()).ok());
                    let vid = vault.lock().and_then(|r| r.resolve_vault_id(None));
                    match vid {
                        Ok(id) => runner::start_capture_job(vault.clone(), id, input, extra_tags, None)
                            .map(|val| json!({ "content": [{ "type": "text", "text": val.to_string() }] })),
                        Err(e) => Err(e),
                    }
                }
                _ => Err(format!("Unknown tool: {tool}")),
            }
        }
        _ => Err(format!("Unsupported method: {method}")),
    };

    match result {
        Ok(res) => Json(json!({ "jsonrpc": "2.0", "id": id, "result": res })).into_response(),
        Err(msg) => Json(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": msg } })).into_response(),
    }
}
