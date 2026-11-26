pub mod db;
pub mod markdown;
pub mod mcp;
pub mod models;
pub mod rank;
pub mod seed;
pub mod vector;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

use serde::Serialize;
use tauri::{Emitter, Manager, State};
use tokio::sync::broadcast;

use crate::db::{
    create_folder_record, create_space_record, delete_block_subtree, delete_folder_record,
    empty_trash_in_space, export_page_markdown_record, get_vector_index_status as db_get_vector_index_status,
    import_markdown_page_record, init_database, move_block_record, move_page_to_folder_record,
    query_page_blocks, query_workspace_tree, reindex_all_embeddings, search_blocks_fts,
    search_blocks_hybrid, update_folder_record, upsert_block_record, DbState,
};
use crate::mcp::{
    bind_loopback_listener, build_agent_router, load_or_init_mcp_config, AgentRouterContext,
    AgentServerState, BlocksChangedCallback, TAURI_BLOCKS_CHANGED_EVENT,
};
use crate::models::{
    AgentServerStatusDto, BlockRecordDto, CreateFolderInput, CreateSpaceInput, DeleteBlockInput,
    DeleteFolderInput, EmptyTrashInput, ExportPageMarkdownDto, FolderRecord,
    ImportMarkdownPageInput, ImportMarkdownPageResult, MoveBlockInput, MoveBlockResult,
    MovePageToFolderInput, SearchBlocksInput, SearchBlocksResponse, SemanticSearchInput,
    SemanticSearchResponse, SpaceRecord, UpdateFolderInput, UpdateMcpAuthInput, UpsertBlockInput,
    VectorIndexStatusDto, WorkspaceTreeDto,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub app_name: &'static str,
    pub version: &'static str,
    pub platform: &'static str,
    pub vibrancy_enabled: bool,
    pub db_path: String,
    pub mcp_url: String,
    pub mcp_port: u16,
}

#[tauri::command]
fn get_runtime_info(
    db_state: State<'_, DbState>,
    agent_state: State<'_, AgentServerState>,
) -> RuntimeInfo {
    RuntimeInfo {
        app_name: "XT Craft",
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        vibrancy_enabled: cfg!(target_os = "macos"),
        db_path: db_state.db_path.clone(),
        mcp_url: format!("http://127.0.0.1:{}/mcp", agent_state.bound_port),
        mcp_port: agent_state.bound_port,
    }
}

#[tauri::command]
fn get_agent_server_status(
    agent_state: State<'_, AgentServerState>,
) -> Result<AgentServerStatusDto, String> {
    agent_state.snapshot_status()
}

#[tauri::command]
fn update_agent_auth_config(
    input: UpdateMcpAuthInput,
    agent_state: State<'_, AgentServerState>,
) -> Result<AgentServerStatusDto, String> {
    agent_state.update_auth(input)
}

#[tauri::command]
fn get_workspace_tree(db_state: State<'_, DbState>) -> Result<WorkspaceTreeDto, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    query_workspace_tree(&conn, &db_state.db_path)
}

#[tauri::command]
fn get_page_blocks(
    page_id: String,
    db_state: State<'_, DbState>,
) -> Result<Vec<BlockRecordDto>, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    query_page_blocks(&conn, &page_id)
}

#[tauri::command]
fn upsert_block(
    input: UpsertBlockInput,
    db_state: State<'_, DbState>,
) -> Result<BlockRecordDto, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    upsert_block_record(&conn, input)
}

#[tauri::command]
fn delete_block(input: DeleteBlockInput, db_state: State<'_, DbState>) -> Result<usize, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    delete_block_subtree(&conn, input)
}

#[tauri::command]
fn move_block(
    input: MoveBlockInput,
    db_state: State<'_, DbState>,
) -> Result<MoveBlockResult, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    move_block_record(&conn, input)
}

#[tauri::command]
fn search_blocks(
    input: SearchBlocksInput,
    db_state: State<'_, DbState>,
) -> Result<SearchBlocksResponse, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    search_blocks_fts(&conn, input)
}

#[tauri::command]
fn semantic_search_blocks(
    input: SemanticSearchInput,
    db_state: State<'_, DbState>,
) -> Result<SemanticSearchResponse, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    search_blocks_hybrid(&conn, input)
}

#[tauri::command]
fn get_vector_index_status(
    db_state: State<'_, DbState>,
) -> Result<VectorIndexStatusDto, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    db_get_vector_index_status(&conn)
}

#[tauri::command]
fn reindex_vector_embeddings(
    db_state: State<'_, DbState>,
) -> Result<VectorIndexStatusDto, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    reindex_all_embeddings(&conn)
}

#[tauri::command]
fn create_space(
    input: CreateSpaceInput,
    db_state: State<'_, DbState>,
) -> Result<SpaceRecord, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    create_space_record(&conn, input)
}

#[tauri::command]
fn create_folder(
    input: CreateFolderInput,
    db_state: State<'_, DbState>,
) -> Result<FolderRecord, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    create_folder_record(&conn, input)
}

#[tauri::command]
fn update_folder(
    input: UpdateFolderInput,
    db_state: State<'_, DbState>,
) -> Result<FolderRecord, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    update_folder_record(&conn, input)
}

#[tauri::command]
fn delete_folder(
    input: DeleteFolderInput,
    db_state: State<'_, DbState>,
) -> Result<usize, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    delete_folder_record(&conn, input)
}

#[tauri::command]
fn move_page_to_folder(
    input: MovePageToFolderInput,
    db_state: State<'_, DbState>,
) -> Result<BlockRecordDto, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    move_page_to_folder_record(&conn, input)
}

#[tauri::command]
fn empty_trash(
    input: EmptyTrashInput,
    db_state: State<'_, DbState>,
) -> Result<usize, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    empty_trash_in_space(&conn, input)
}

#[tauri::command]
fn export_page_markdown(
    page_id: String,
    db_state: State<'_, DbState>,
) -> Result<ExportPageMarkdownDto, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    export_page_markdown_record(&conn, &page_id)
}

#[tauri::command]
fn import_markdown_page(
    input: ImportMarkdownPageInput,
    db_state: State<'_, DbState>,
) -> Result<ImportMarkdownPageResult, String> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|_| "Failed to acquire SQLite mutex lock".to_string())?;
    import_markdown_page_record(&conn, input)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            get_agent_server_status,
            update_agent_auth_config,
            get_workspace_tree,
            get_page_blocks,
            upsert_block,
            delete_block,
            move_block,
            search_blocks,
            semantic_search_blocks,
            get_vector_index_status,
            reindex_vector_embeddings,
            create_space,
            create_folder,
            update_folder,
            delete_folder,
            move_page_to_folder,
            empty_trash,
            export_page_markdown,
            import_markdown_page
        ])
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve macOS app_data_dir for XT Craft");
            let db_path = app_data_dir.join("xt_craft.db");
            let db_state =
                init_database(&db_path).expect("Failed to initialize local SQLite database");

            // Initialize local MCP / HTTP Agent Server config & bind strictly to 127.0.0.1
            let mcp_config_path = app_data_dir.join("mcp_config.json");
            let mcp_cfg = load_or_init_mcp_config(&mcp_config_path)
                .expect("Failed to initialize local MCP API Token configuration");
            let shared_cfg = Arc::new(RwLock::new(mcp_cfg.clone()));

            let (agent_server_state, maybe_listener) = match bind_loopback_listener(mcp_cfg.port) {
                Ok((std_listener, bound_port)) => (
                    AgentServerState {
                        config: Arc::clone(&shared_cfg),
                        config_path: mcp_config_path,
                        bound_port,
                        running: true,
                    },
                    Some((std_listener, bound_port)),
                ),
                Err(err) => {
                    eprintln!("[XT Craft MCP] Warning: {err}");
                    (
                        AgentServerState {
                            config: Arc::clone(&shared_cfg),
                            config_path: mcp_config_path,
                            bound_port: mcp_cfg.port,
                            running: false,
                        },
                        None,
                    )
                }
            };

            if let Some((std_listener, bound_port)) = maybe_listener {
                let app_handle = app.handle().clone();
                let emitter: BlocksChangedCallback = Arc::new(move |payload| {
                    let _ = app_handle.emit(TAURI_BLOCKS_CHANGED_EVENT, &payload);
                });
                let (notify_tx, _) = broadcast::channel(64);
                let router_ctx = AgentRouterContext {
                    db: db_state.clone(),
                    config: Arc::clone(&shared_cfg),
                    bound_port,
                    sse_sessions: Arc::new(Mutex::new(HashMap::new())),
                    streamable_sessions: Arc::new(Mutex::new(HashMap::new())),
                    notify_tx,
                    on_blocks_changed: Some(emitter),
                };
                let router = build_agent_router(router_ctx);

                tauri::async_runtime::spawn(async move {
                    match tokio::net::TcpListener::from_std(std_listener) {
                        Ok(tokio_listener) => {
                            eprintln!(
                                "[XT Craft MCP] Local Agent Server listening on http://127.0.0.1:{bound_port} (/mcp, /sse, /api/v1)"
                            );
                            if let Err(err) = axum::serve(tokio_listener, router).await {
                                eprintln!("[XT Craft MCP] Server stopped: {err}");
                            }
                        }
                        Err(err) => {
                            eprintln!(
                                "[XT Craft MCP] Failed to attach Tokio loopback listener: {err}"
                            );
                        }
                    }
                });
            }

            app.manage(db_state);
            app.manage(agent_server_state);

            if let Some(main_window) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                {
                    use window_vibrancy::{
                        apply_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
                    };

                    apply_vibrancy(
                        &main_window,
                        NSVisualEffectMaterial::Sidebar,
                        Some(NSVisualEffectState::FollowsWindowActiveState),
                        None,
                    )
                    .expect("Failed to apply macOS NSVisualEffectMaterial::Sidebar vibrancy");
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running XT Craft tauri application");
}
