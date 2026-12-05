pub mod menu;
pub mod ui_prefs;
pub mod vault;

use tauri::{Manager, State};

#[derive(Clone)]
struct AgentEndpoint(Option<String>);

#[tauri::command]
fn get_agent_server_status(endpoint: State<'_, AgentEndpoint>) -> Option<String> {
    endpoint.0.clone()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("vault", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(vault::resource(&app, request.uri())));
        })
        .invoke_handler(tauri::generate_handler![
            vault::get_mounted_vaults,
            vault::mount_local_vault,
            vault::unmount_local_vault,
            vault::get_vault_snapshot,
            vault::get_vault_health,
            vault::get_vault_note_detail,
            vault::search_vault,
            vault::update_vault_frontmatter,
            vault::update_vault_note_body,
            vault::create_vault_derived_note,
            vault::create_vault_draft_package,
            vault::mark_package_published,
            vault::propose_vault_inbox_triage,
            vault::execute_vault_inbox_triage,
            vault::expand_vault_idea_package,
            vault::get_vault_agent_config,
            vault::set_vault_agent_config,
            vault::sync_vault_git,
            vault::runner::get_vault_tool_paths,
            vault::runner::set_vault_tool_paths,
            vault::runner::quick_capture_to_inbox,
            vault::runner::cancel_vault_capture,
            vault::list_external_editors,
            vault::open_vault_path_external,
            ui_prefs::load_ui_prefs,
            ui_prefs::save_ui_prefs,
            get_agent_server_status,
        ])
        .setup(|app| {
            let app_menu = menu::build_app_menu(app.handle())
                .expect("Failed to build native XT Craft application menu");
            app.set_menu(app_menu)
                .expect("Failed to attach native XT Craft application menu");
            app.on_menu_event(|app_handle, event| {
                menu::handle_menu_event(app_handle, event);
            });
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve macOS app_data_dir for XT Craft");
            let vault = vault::VaultState::new(app_data_dir.join("vaults_config.json"));
            let endpoint = match vault::server::bind_loopback() {
                Ok(listener) => {
                    listener.set_nonblocking(true)?;
                    let address = listener.local_addr()?;
                    let guard = tauri::async_runtime::handle();
                    let socket = {
                        let _entered = guard.inner().enter();
                        tokio::net::TcpListener::from_std(listener)?
                    };
                    let router = vault::server::router(vault.clone());
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = axum::serve(socket, router).await {
                            eprintln!("本机 MCP 服务已停止：{error}");
                        }
                    });
                    Some(format!("http://{address}/mcp"))
                }
                Err(error) => {
                    eprintln!("无法启动本机 MCP：{error}");
                    None
                }
            };
            app.manage(AgentEndpoint(endpoint));
            app.manage(vault.clone());
            vault.start(app.handle().clone());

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
