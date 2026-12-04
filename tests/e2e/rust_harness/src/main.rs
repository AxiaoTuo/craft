use std::collections::HashMap;
use std::convert::Infallible;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::{
    body::Bytes,
    extract::{Path as AxumPath, State as AxumState},
    http::{Method, StatusCode},
    response::{
        sse::{Event as SseEvent, KeepAlive},
        IntoResponse, Response, Sse,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tower_http::cors::{Any, CorsLayer};

use xt_craft_lib::db::{
    create_folder_record, create_space_record, delete_block_subtree, delete_folder_record,
    empty_trash_in_space, export_page_markdown_record,
    get_vector_index_status as db_get_vector_index_status, import_markdown_page_record,
    init_database, move_block_record, move_page_to_folder_record, query_page_blocks,
    query_workspace_tree, reindex_all_embeddings, search_blocks_fts, search_blocks_hybrid,
    update_folder_record, upsert_block_record, DbState,
};
use xt_craft_lib::mcp::{
    bind_loopback_listener, build_agent_router, load_or_init_mcp_config, AgentRouterContext,
    AgentServerState, BlocksChangedCallback, TAURI_BLOCKS_CHANGED_EVENT,
};
use xt_craft_lib::models::{
    CreateFolderInput, CreateSpaceInput, DeleteBlockInput, DeleteFolderInput, EmptyTrashInput,
    ImportMarkdownPageInput, MoveBlockInput, MovePageToFolderInput, SearchBlocksInput,
    SemanticSearchInput, UpdateFolderInput, UpdateMcpAuthInput, UpsertBlockInput,
};
use xt_craft_lib::RuntimeInfo;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadinessBanner {
    bridge_url: String,
    mcp_url: String,
    mcp_token: String,
    db_path: String,
    assets_dir: String,
}

#[derive(Debug, Clone, Serialize)]
struct HarnessSseEvent {
    event: String,
    payload: Value,
}

#[derive(Clone)]
struct HarnessState {
    db: DbState,
    agent_state: AgentServerState,
    #[allow(dead_code)]
    assets_dir: PathBuf,
    sse_tx: broadcast::Sender<HarnessSseEvent>,
}

#[derive(Debug, Deserialize)]
struct InputWrapper<T> {
    input: T,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageIdArgs {
    page_id: String,
}

#[derive(Debug, Deserialize)]
struct EmitMenuRequest {
    action: String,
}

#[cfg(has_m2_app_settings)]
#[derive(Debug, Deserialize)]
struct UpdateAppSettingsArgs {
    settings: xt_craft_lib::models::AppSettingsDto,
}

#[cfg(has_m2_backlinks)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockIdArgs {
    block_id: String,
}

#[cfg(any(has_m2_tasks, has_m2_tags))]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpaceIdArgs {
    space_id: String,
}

#[cfg(has_m2_templates)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListTemplatesArgs {
    #[serde(default)]
    space_id: Option<String>,
}

#[cfg(has_m2_templates)]
#[derive(Debug, Deserialize)]
struct CreateTemplateArgs {
    payload: xt_craft_lib::models::CreateTemplateRequest,
}

#[cfg(has_m2_templates)]
#[derive(Debug, Deserialize)]
struct IdArgs {
    id: String,
}

#[cfg(has_m2_templates)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatePageFromTemplateArgs {
    template_id: String,
    space_id: String,
    #[serde(default)]
    folder_id: Option<String>,
    #[serde(default)]
    title: Option<String>,
}

#[cfg(has_m2_assets)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveLocalAssetArgs {
    space_id: String,
    filename: String,
    mime_type: String,
    base64_data: String,
}

#[cfg(has_m2_assets)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadLocalAssetArgs {
    asset_id: String,
}

#[cfg(has_m2_export_textbundle)]
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportTextBundleArgs {
    page_id: String,
    target_dir: String,
}

fn error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into() }))).into_response()
}

#[allow(dead_code)]
fn not_implemented_response(cmd: &str) -> Response {
    error_response(
        StatusCode::NOT_IMPLEMENTED,
        format!("IPC command not implemented in backend yet: {cmd}"),
    )
}

fn parse_args<T: DeserializeOwned>(value: Value) -> Result<T, Response> {
    serde_json::from_value::<T>(value)
        .map_err(|err| error_response(StatusCode::BAD_REQUEST, format!("Invalid IPC arguments: {err}")))
}

fn serialize_result<T: Serialize>(result: Result<T, String>) -> Response {
    match result {
        Ok(data) => match serde_json::to_value(data) {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to serialize IPC response: {err}"),
            ),
        },
        Err(err) => error_response(StatusCode::BAD_REQUEST, err),
    }
}

macro_rules! lock_db {
    ($db:expr) => {
        match $db.conn.lock() {
            Ok(c) => c,
            Err(_) => {
                return error_response(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Failed to acquire SQLite mutex lock",
                );
            }
        }
    };
}

async fn handle_invoke(
    AxumPath(cmd): AxumPath<String>,
    AxumState(state): AxumState<HarnessState>,
    body: Bytes,
) -> Response {
    let args_value: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(err) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    format!("Invalid JSON body: {err}"),
                );
            }
        }
    };

    match cmd.as_str() {
        "get_runtime_info" => {
            let info = RuntimeInfo {
                app_name: "XT Craft",
                version: env!("CARGO_PKG_VERSION"),
                platform: std::env::consts::OS,
                vibrancy_enabled: cfg!(target_os = "macos"),
                db_path: state.db.db_path.clone(),
                mcp_url: format!("http://127.0.0.1:{}/mcp", state.agent_state.bound_port),
                mcp_port: state.agent_state.bound_port,
            };
            serialize_result(Ok(info))
        }
        "get_agent_server_status" => serialize_result(state.agent_state.snapshot_status()),
        "update_agent_auth_config" => {
            let args: InputWrapper<UpdateMcpAuthInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            serialize_result(state.agent_state.update_auth(args.input))
        }
        "get_workspace_tree" => {
            let conn = lock_db!(&state.db);
            serialize_result(query_workspace_tree(&conn, &state.db.db_path))
        }
        "get_page_blocks" => {
            let args: PageIdArgs = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(query_page_blocks(&conn, &args.page_id))
        }
        "upsert_block" => {
            let args: InputWrapper<UpsertBlockInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(upsert_block_record(&conn, args.input))
        }
        "delete_block" => {
            let args: InputWrapper<DeleteBlockInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(delete_block_subtree(&conn, args.input))
        }
        "move_block" => {
            let args: InputWrapper<MoveBlockInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(move_block_record(&conn, args.input))
        }
        "search_blocks" => {
            let args: InputWrapper<SearchBlocksInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(search_blocks_fts(&conn, args.input))
        }
        "semantic_search_blocks" => {
            let args: InputWrapper<SemanticSearchInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(search_blocks_hybrid(&conn, args.input))
        }
        "get_vector_index_status" => {
            let conn = lock_db!(&state.db);
            serialize_result(db_get_vector_index_status(&conn))
        }
        "reindex_vector_embeddings" => {
            let conn = lock_db!(&state.db);
            serialize_result(reindex_all_embeddings(&conn))
        }
        "create_space" => {
            let args: InputWrapper<CreateSpaceInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(create_space_record(&conn, args.input))
        }
        "create_folder" => {
            let args: InputWrapper<CreateFolderInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(create_folder_record(&conn, args.input))
        }
        "update_folder" => {
            let args: InputWrapper<UpdateFolderInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(update_folder_record(&conn, args.input))
        }
        "delete_folder" => {
            let args: InputWrapper<DeleteFolderInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(delete_folder_record(&conn, args.input))
        }
        "move_page_to_folder" => {
            let args: InputWrapper<MovePageToFolderInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(move_page_to_folder_record(&conn, args.input))
        }
        "empty_trash" => {
            let args: InputWrapper<EmptyTrashInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(empty_trash_in_space(&conn, args.input))
        }
        "export_page_markdown" => {
            let args: PageIdArgs = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(export_page_markdown_record(&conn, &args.page_id))
        }
        "import_markdown_page" => {
            let args: InputWrapper<ImportMarkdownPageInput> = match parse_args(args_value) {
                Ok(v) => v,
                Err(resp) => return resp,
            };
            let conn = lock_db!(&state.db);
            serialize_result(import_markdown_page_record(&conn, args.input))
        }

        // --------------------------------------------------------------------
        // M2 Contract Commands (`PROJECT.md § Interface Contracts`)
        // --------------------------------------------------------------------
        "get_app_settings" => {
            #[cfg(has_m2_app_settings)]
            {
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::get_app_settings_record(&conn))
            }
            #[cfg(not(has_m2_app_settings))]
            {
                let _ = args_value;
                not_implemented_response("get_app_settings")
            }
        }
        "update_app_settings" => {
            #[cfg(has_m2_app_settings)]
            {
                let args: UpdateAppSettingsArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::update_app_settings_record(
                    &conn,
                    args.settings,
                ))
            }
            #[cfg(not(has_m2_app_settings))]
            {
                let _ = args_value;
                not_implemented_response("update_app_settings")
            }
        }
        "get_backlinks" => {
            #[cfg(has_m2_backlinks)]
            {
                let args: BlockIdArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::get_backlinks_record(&conn, &args.block_id))
            }
            #[cfg(not(has_m2_backlinks))]
            {
                let _ = args_value;
                not_implemented_response("get_backlinks")
            }
        }
        "list_all_tasks" => {
            #[cfg(has_m2_tasks)]
            {
                let args: SpaceIdArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::list_all_tasks_record(
                    &conn,
                    &args.space_id,
                ))
            }
            #[cfg(not(has_m2_tasks))]
            {
                let _ = args_value;
                not_implemented_response("list_all_tasks")
            }
        }
        "list_all_tags" => {
            #[cfg(has_m2_tags)]
            {
                let args: SpaceIdArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::list_all_tags_record(&conn, &args.space_id))
            }
            #[cfg(not(has_m2_tags))]
            {
                let _ = args_value;
                not_implemented_response("list_all_tags")
            }
        }
        "list_templates" => {
            #[cfg(has_m2_templates)]
            {
                let args: ListTemplatesArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::list_templates_record(&conn, args.space_id))
            }
            #[cfg(not(has_m2_templates))]
            {
                let _ = args_value;
                not_implemented_response("list_templates")
            }
        }
        "create_template" => {
            #[cfg(has_m2_templates)]
            {
                let args: CreateTemplateArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::create_template_record(&conn, args.payload))
            }
            #[cfg(not(has_m2_templates))]
            {
                let _ = args_value;
                not_implemented_response("create_template")
            }
        }
        "delete_template" => {
            #[cfg(has_m2_templates)]
            {
                let args: IdArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::delete_template_record(&conn, &args.id))
            }
            #[cfg(not(has_m2_templates))]
            {
                let _ = args_value;
                not_implemented_response("delete_template")
            }
        }
        "create_page_from_template" => {
            #[cfg(has_m2_templates)]
            {
                let args: CreatePageFromTemplateArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::create_page_from_template_record(
                    &conn,
                    &args.template_id,
                    &args.space_id,
                    args.folder_id,
                    args.title,
                ))
            }
            #[cfg(not(has_m2_templates))]
            {
                let _ = args_value;
                not_implemented_response("create_page_from_template")
            }
        }
        "save_local_asset" => {
            #[cfg(has_m2_assets)]
            {
                let args: SaveLocalAssetArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::save_local_asset_record(
                    &conn,
                    &state.assets_dir,
                    &args.space_id,
                    &args.filename,
                    &args.mime_type,
                    &args.base64_data,
                ))
            }
            #[cfg(not(has_m2_assets))]
            {
                let _ = args_value;
                not_implemented_response("save_local_asset")
            }
        }
        "read_local_asset" => {
            #[cfg(has_m2_assets)]
            {
                let args: ReadLocalAssetArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::read_local_asset_record(
                    &conn,
                    &state.assets_dir,
                    &args.asset_id,
                ))
            }
            #[cfg(not(has_m2_assets))]
            {
                let _ = args_value;
                not_implemented_response("read_local_asset")
            }
        }
        "export_page_html" => {
            #[cfg(has_m2_export_html)]
            {
                let args: PageIdArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::export_page_html_record(
                    &conn,
                    &args.page_id,
                ))
            }
            #[cfg(not(has_m2_export_html))]
            {
                let _ = args_value;
                not_implemented_response("export_page_html")
            }
        }
        "export_page_textbundle" => {
            #[cfg(has_m2_export_textbundle)]
            {
                let args: ExportTextBundleArgs = match parse_args(args_value) {
                    Ok(v) => v,
                    Err(resp) => return resp,
                };
                let conn = lock_db!(&state.db);
                serialize_result(xt_craft_lib::db::export_page_textbundle_record(
                    &conn,
                    &state.assets_dir,
                    &args.page_id,
                    &args.target_dir,
                ))
            }
            #[cfg(not(has_m2_export_textbundle))]
            {
                let _ = args_value;
                not_implemented_response("export_page_textbundle")
            }
        }
        _ => error_response(StatusCode::NOT_FOUND, format!("Unknown IPC command: {cmd}")),
    }
}

async fn handle_events(
    AxumState(state): AxumState<HarnessState>,
) -> Sse<impl futures_util::Stream<Item = Result<SseEvent, Infallible>>> {
    let rx = state.sse_tx.subscribe();
    let event_stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(evt) => {
                    let data = serde_json::to_string(&evt)
                        .unwrap_or_else(|_| r#"{"event":"error","payload":null}"#.to_string());
                    // Unnamed SSE frame so browser `EventSource.onmessage` receives every dynamic event
                    return Some((Ok(SseEvent::default().data(data)), rx));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });

    Sse::new(event_stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

async fn handle_emit_menu(
    AxumState(state): AxumState<HarnessState>,
    Json(req): Json<EmitMenuRequest>,
) -> Response {
    let action = req.action.trim().to_string();
    if action.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "Menu action must not be empty");
    }

    let evt = HarnessSseEvent {
        event: "menu:action".to_string(),
        payload: json!({ "action": action }),
    };
    let _ = state.sse_tx.send(evt);

    (StatusCode::OK, Json(json!({ "ok": true, "action": action }))).into_response()
}

fn build_bridge_router(state: HarnessState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers(Any);

    Router::new()
        .route("/__e2e_invoke/{cmd}", post(handle_invoke))
        .route("/__e2e_events", get(handle_events))
        .route("/__e2e_emit_menu", post(handle_emit_menu))
        .with_state(state)
        .layer(cors)
}

fn init_harness_runtime(data_dir: &Path) -> Result<(HarnessState, AgentRouterContext), String> {
    std::fs::create_dir_all(data_dir)
        .map_err(|e| format!("Failed to create data_dir {}: {e}", data_dir.display()))?;

    let db_path = data_dir.join("craft.db");
    let assets_dir = data_dir.join("assets");
    std::fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Failed to create assets_dir {}: {e}", assets_dir.display()))?;
    let mcp_config_path = data_dir.join("mcp_config.json");

    let db_state = init_database(&db_path)?;
    let mcp_cfg = load_or_init_mcp_config(&mcp_config_path)?;
    let shared_cfg = Arc::new(RwLock::new(mcp_cfg));

    let (mcp_std_listener, mcp_port) = bind_loopback_listener(0)?;

    let agent_state = AgentServerState {
        config: Arc::clone(&shared_cfg),
        config_path: mcp_config_path,
        bound_port: mcp_port,
        running: true,
    };

    let (sse_tx, _) = broadcast::channel::<HarnessSseEvent>(256);
    let tx_for_cb = sse_tx.clone();
    let emitter: BlocksChangedCallback = Arc::new(move |payload| {
        let payload_val = serde_json::to_value(&payload).unwrap_or(Value::Null);
        let _ = tx_for_cb.send(HarnessSseEvent {
            event: TAURI_BLOCKS_CHANGED_EVENT.to_string(),
            payload: payload_val,
        });
    });

    let (notify_tx, _) = broadcast::channel(64);
    let router_ctx = AgentRouterContext {
        db: db_state.clone(),
        config: Arc::clone(&shared_cfg),
        bound_port: mcp_port,
        sse_sessions: Arc::new(Mutex::new(HashMap::new())),
        streamable_sessions: Arc::new(Mutex::new(HashMap::new())),
        notify_tx,
        on_blocks_changed: Some(emitter),
    };

    let mcp_router = build_agent_router(router_ctx.clone());
    let tokio_mcp_listener = tokio::net::TcpListener::from_std(mcp_std_listener)
        .map_err(|e| format!("Failed to convert MCP listener to Tokio: {e}"))?;
    tokio::spawn(async move {
        if let Err(err) = axum::serve(tokio_mcp_listener, mcp_router).await {
            eprintln!("[rust_harness] MCP server stopped: {err}");
        }
    });

    let state = HarnessState {
        db: db_state,
        agent_state,
        assets_dir,
        sse_tx,
    };

    Ok((state, router_ctx))
}

fn parse_data_dir_arg() -> Result<PathBuf, String> {
    let mut args = std::env::args().skip(1);
    let mut data_dir: Option<PathBuf> = None;

    while let Some(arg) = args.next() {
        if arg == "--data-dir" {
            let val = args
                .next()
                .ok_or_else(|| "--data-dir requires a path argument".to_string())?;
            data_dir = Some(PathBuf::from(val));
        } else if let Some(val) = arg.strip_prefix("--data-dir=") {
            if val.is_empty() {
                return Err("--data-dir= must not be empty".to_string());
            }
            data_dir = Some(PathBuf::from(val));
        }
    }

    data_dir.ok_or_else(|| "Missing required argument: --data-dir <path>".to_string())
}

#[tokio::main]
async fn main() {
    let data_dir = match parse_data_dir_arg() {
        Ok(dir) => dir,
        Err(err) => {
            eprintln!("[rust_harness] Error: {err}");
            std::process::exit(2);
        }
    };

    let (state, _router_ctx) = match init_harness_runtime(&data_dir) {
        Ok(res) => res,
        Err(err) => {
            eprintln!("[rust_harness] Init error: {err}");
            std::process::exit(1);
        }
    };

    let bridge_listener = match tokio::net::TcpListener::bind("127.0.0.1:0").await {
        Ok(l) => l,
        Err(err) => {
            eprintln!("[rust_harness] Failed to bind bridge listener: {err}");
            std::process::exit(1);
        }
    };
    let bridge_port = bridge_listener
        .local_addr()
        .expect("bridge listener local_addr")
        .port();

    let mcp_token = state
        .agent_state
        .config
        .read()
        .map(|cfg| cfg.api_token.clone())
        .unwrap_or_default();

    let banner = ReadinessBanner {
        bridge_url: format!("http://127.0.0.1:{bridge_port}"),
        mcp_url: format!("http://127.0.0.1:{}/mcp", state.agent_state.bound_port),
        mcp_token,
        db_path: state.db.db_path.clone(),
        assets_dir: state.assets_dir.to_string_lossy().into_owned(),
    };

    println!(
        "{}",
        serde_json::to_string(&banner).expect("serialize readiness banner")
    );
    std::io::stdout().flush().expect("flush stdout");

    let bridge_router = build_bridge_router(state);
    if let Err(err) = axum::serve(bridge_listener, bridge_router).await {
        eprintln!("[rust_harness] Bridge server error: {err}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use futures_util::StreamExt;
    use tower::ServiceExt;

    struct TempHarnessDir {
        path: PathBuf,
    }

    impl TempHarnessDir {
        fn new(label: &str) -> Self {
            let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test_tmp");
            let dir = base.join(format!("{label}_{}", xt_craft_lib::mcp::generate_api_token()));
            std::fs::create_dir_all(&dir).expect("create test temp dir");
            Self { path: dir }
        }
    }

    impl Drop for TempHarnessDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    async fn post_json(router: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(serde_json::to_vec(&body).unwrap()))
            .unwrap();
        let resp = router.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
        let val: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, val)
    }

    #[tokio::test]
    async fn bridge_existing_ipc_routes_return_real_sqlite_data() {
        let tmp = TempHarnessDir::new("ipc_routes");
        let (state, _ctx) = init_harness_runtime(&tmp.path).expect("init_harness_runtime");
        let router = build_bridge_router(state.clone());

        let (status, runtime_info) = post_json(&router, "/__e2e_invoke/get_runtime_info", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(runtime_info["appName"], "XT Craft");
        assert!(runtime_info["mcpPort"].as_u64().unwrap() > 0);

        let (status, tree) = post_json(&router, "/__e2e_invoke/get_workspace_tree", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        let spaces = tree["spaces"].as_array().unwrap();
        let blocks = tree["blocks"].as_array().unwrap();
        assert!(!spaces.is_empty(), "seeded spaces should be non-empty");
        assert!(!blocks.is_empty(), "seeded blocks should be non-empty");

        let first_page = blocks
            .iter()
            .find(|b| b["type"] == "page" && b["isDeleted"] == false)
            .expect("seeded page");
        let page_id = first_page["id"].as_str().unwrap();

        let (status, page_blocks) = post_json(
            &router,
            "/__e2e_invoke/get_page_blocks",
            json!({ "pageId": page_id }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(page_blocks.as_array().unwrap().len() >= 1);

        let (status, exported) = post_json(
            &router,
            "/__e2e_invoke/export_page_markdown",
            json!({ "pageId": page_id }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(exported["markdown"].as_str().unwrap().len() > 0);

        let (status, agent_status) =
            post_json(&router, "/__e2e_invoke/get_agent_server_status", json!({})).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(agent_status["running"], true);
    }

    #[tokio::test]
    async fn bridge_m2_and_501_fallback_and_unknown_404() {
        let tmp = TempHarnessDir::new("m2_501");
        let (state, _ctx) = init_harness_runtime(&tmp.path).expect("init_harness_runtime");
        let router = build_bridge_router(state);

        // Verify exact 501 envelope helper
        let fallback = not_implemented_response("example_unimplemented_cmd");
        assert_eq!(fallback.status(), StatusCode::NOT_IMPLEMENTED);
        let fb_bytes = to_bytes(fallback.into_body(), 1024 * 64).await.unwrap();
        let fb_json: Value = serde_json::from_slice(&fb_bytes).unwrap();
        assert_eq!(
            fb_json["error"],
            "IPC command not implemented in backend yet: example_unimplemented_cmd"
        );

        #[cfg(not(has_m2_app_settings))]
        {
            let (status, body) = post_json(&router, "/__e2e_invoke/get_app_settings", json!({})).await;
            assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
            assert_eq!(
                body["error"],
                "IPC command not implemented in backend yet: get_app_settings"
            );
        }

        #[cfg(has_m2_app_settings)]
        {
            let (status, body) = post_json(&router, "/__e2e_invoke/get_app_settings", json!({})).await;
            assert_eq!(status, StatusCode::OK);
            assert!(body["theme"].is_string());
        }

        #[cfg(not(has_m2_backlinks))]
        {
            let (status, body) = post_json(
                &router,
                "/__e2e_invoke/get_backlinks",
                json!({ "blockId": "blk-1" }),
            )
            .await;
            assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
            assert_eq!(
                body["error"],
                "IPC command not implemented in backend yet: get_backlinks"
            );
        }

        #[cfg(has_m2_templates)]
        {
            let (status, body) =
                post_json(&router, "/__e2e_invoke/list_templates", json!({})).await;
            assert_eq!(status, StatusCode::OK);
            assert!(!body.as_array().unwrap().is_empty());
        }

        #[cfg(not(has_m2_export_html))]
        {
            let (status, body) = post_json(
                &router,
                "/__e2e_invoke/export_page_html",
                json!({ "pageId": "p-1" }),
            )
            .await;
            assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
            assert_eq!(
                body["error"],
                "IPC command not implemented in backend yet: export_page_html"
            );
        }

        let (status, body) = post_json(&router, "/__e2e_invoke/nonexistent_cmd", json!({})).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(body["error"]
            .as_str()
            .unwrap()
            .contains("Unknown IPC command"));
    }

    #[tokio::test]
    async fn bridge_cors_preflight_and_emit_menu_sse_envelope() {
        let tmp = TempHarnessDir::new("menu_sse");
        let (state, _ctx) = init_harness_runtime(&tmp.path).expect("init_harness_runtime");
        let router = build_bridge_router(state);

        // Preflight OPTIONS check
        let preflight = Request::builder()
            .method("OPTIONS")
            .uri("/__e2e_invoke/get_workspace_tree")
            .header("origin", "http://127.0.0.1:41234")
            .header("access-control-request-method", "POST")
            .body(Body::empty())
            .unwrap();
        let preflight_resp = router.clone().oneshot(preflight).await.unwrap();
        assert!(preflight_resp.status().is_success());
        assert_eq!(
            preflight_resp
                .headers()
                .get("access-control-allow-origin")
                .unwrap(),
            "*"
        );

        // Open SSE stream
        let sse_req = Request::builder()
            .method("GET")
            .uri("/__e2e_events")
            .body(Body::empty())
            .unwrap();
        let sse_resp = router.clone().oneshot(sse_req).await.unwrap();
        assert_eq!(sse_resp.status(), StatusCode::OK);
        assert_eq!(
            sse_resp
                .headers()
                .get("access-control-allow-origin")
                .unwrap(),
            "*"
        );

        // Emit menu action
        let (status, emit_body) = post_json(
            &router,
            "/__e2e_emit_menu",
            json!({ "action": "file.new_doc" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(emit_body["ok"], true);
        assert_eq!(emit_body["action"], "file.new_doc");

        // Read first SSE chunk
        let mut body_stream = sse_resp.into_body().into_data_stream();
        let chunk = tokio::time::timeout(Duration::from_secs(2), body_stream.next())
            .await
            .expect("SSE timeout")
            .expect("SSE item")
            .expect("SSE bytes");
        let text = String::from_utf8_lossy(&chunk);
        assert!(
            !text.contains("\nevent:") && !text.starts_with("event:"),
            "SSE frame must be unnamed default message frame, got: {text}"
        );
        assert!(
            text.contains(r#""event":"menu:action""#) && text.contains(r#""action":"file.new_doc""#),
            "unexpected SSE frame: {text}"
        );
    }

    #[tokio::test]
    async fn mcp_mutation_triggers_db_blocks_changed_sse_envelope() {
        let tmp = TempHarnessDir::new("mcp_sse");
        let (state, _ctx) = init_harness_runtime(&tmp.path).expect("init_harness_runtime");
        let mcp_port = state.agent_state.bound_port;
        let mcp_token = state
            .agent_state
            .config
            .read()
            .unwrap()
            .api_token
            .clone();

        let router = build_bridge_router(state.clone());
        let sse_req = Request::builder()
            .method("GET")
            .uri("/__e2e_events")
            .body(Body::empty())
            .unwrap();
        let sse_resp = router.clone().oneshot(sse_req).await.unwrap();
        let mut body_stream = sse_resp.into_body().into_data_stream();

        let (_, tree) = post_json(&router, "/__e2e_invoke/get_workspace_tree", json!({})).await;
        let space_id = tree["spaces"][0]["id"].as_str().unwrap().to_string();

        // Hit real MCP HTTP endpoint with Bearer token using raw Tokio TCP + HTTP/1.1
        let payload = serde_json::to_string(&json!({
            "spaceId": space_id,
            "title": "Harness MCP Smoke Page",
            "markdownContent": "# Hello from MCP\n- [ ] Verify SSE"
        }))
        .unwrap();

        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::TcpStream::connect(format!("127.0.0.1:{mcp_port}"))
            .await
            .expect("connect to MCP port");
        let http_req = format!(
            "POST /api/v1/tools/create_page HTTP/1.1\r\nHost: 127.0.0.1:{mcp_port}\r\nAuthorization: Bearer {mcp_token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            payload.len(),
            payload
        );
        stream.write_all(http_req.as_bytes()).await.unwrap();
        let mut resp_buf = Vec::new();
        stream.read_to_end(&mut resp_buf).await.unwrap();
        let resp_str = String::from_utf8_lossy(&resp_buf);
        assert!(
            resp_str.starts_with("HTTP/1.1 200") || resp_str.starts_with("HTTP/1.1 201"),
            "unexpected MCP HTTP response: {resp_str}"
        );

        let chunk = tokio::time::timeout(Duration::from_secs(3), body_stream.next())
            .await
            .expect("SSE timeout")
            .expect("SSE item")
            .expect("SSE bytes");
        let sse_text = String::from_utf8_lossy(&chunk);
        assert!(
            sse_text.contains(r#""event":"db:blocks-changed""#),
            "expected db:blocks-changed SSE event, got: {sse_text}"
        );
        assert!(
            sse_text.contains("affectedPageIds"),
            "expected affectedPageIds in SSE payload, got: {sse_text}"
        );
    }
}
