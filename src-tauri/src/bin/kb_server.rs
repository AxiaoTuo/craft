use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::Duration,
};
use xt_craft_lib::{
    mcp::load_or_init_mcp_config,
    vault::{
        agent, index,
        server::{build_standalone_kb_router, KbServerState},
        VaultState, DEFAULT_PATH,
    },
};

fn arg_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|pair| pair[0] == flag)
        .map(|pair| pair[1].clone())
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();

    let listen_addr = arg_value(&args, "--listen")
        .or_else(|| std::env::var("KB_LISTEN_ADDR").ok())
        .unwrap_or_else(|| "0.0.0.0:27125".to_string());

    let vault_root = arg_value(&args, "--vault")
        .or_else(|| std::env::var("KB_VAULT_ROOT").ok())
        .map(PathBuf::from)
        .or_else(|| {
            for candidate in [DEFAULT_PATH, "/data/Blog-Notes", "."] {
                let p = Path::new(candidate);
                if p.join("90_System/scripts/validate_kb.py").is_file() {
                    return Some(p.to_path_buf());
                }
            }
            None
        });

    let config_dir = arg_value(&args, "--config-dir")
        .or_else(|| std::env::var("KB_CONFIG_DIR").ok())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if Path::new("/data").is_dir() {
                PathBuf::from("/data/.kb-server")
            } else if let Some(home) = std::env::var_os("HOME") {
                PathBuf::from(home).join(".config/xt-kb-server")
            } else {
                PathBuf::from(".kb-server")
            }
        });

    if let Err(err) = std::fs::create_dir_all(&config_dir) {
        eprintln!("[kb-server] Failed to create config dir {}: {err}", config_dir.display());
        std::process::exit(1);
    }

    let mcp_cfg_path = config_dir.join("server_auth.json");
    let mut cfg = load_or_init_mcp_config(&mcp_cfg_path).expect("failed to load server auth config");
    if let Ok(token) = std::env::var("KB_API_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            cfg.api_token = trimmed.to_string();
        }
    }
    if std::env::var("KB_AUTH_DISABLED")
        .is_ok_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true"))
    {
        cfg.auth_enabled = false;
    }

    let vault = VaultState::new_with_root(config_dir.join("vaults_config.json"), vault_root.clone())
        .expect("failed to initialize Blog-Notes vault state");
    vault.start_headless();

    let git_vault = vault.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(300));
        loop {
            interval.tick().await;
            let should_sync = git_vault
                .lock()
                .ok()
                .is_some_and(|r| r.settings.agent.effective().auto_git_sync);
            if !should_sync {
                continue;
            }
            let _ = git_vault
                .run_blocking(|r| {
                    let Some(v) = r.settings.mounted.clone() else {
                        return Ok(());
                    };
                    let _ = agent::git_sync(&v.root_path, &r.login_path, "sync");
                    if let Ok(inv) = index::inventory(&v.root_path) {
                        let _ = r.index.refresh(&v.root_path, inv);
                        r.index.health = r.health(&v.root_path, true);
                    }
                    Ok(())
                })
                .await;
        }
    });

    let app = build_standalone_kb_router(KbServerState {
        vault: Some(vault.clone()),
        config: Arc::new(RwLock::new(cfg.clone())),
    });

    let addr: SocketAddr = listen_addr
        .parse()
        .expect("KB_LISTEN_ADDR must be host:port");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind kb-server listener");

    eprintln!(
        "[kb-server] Listening on http://{addr} | auth={} | vault={}",
        if cfg.auth_enabled { "Bearer" } else { "disabled" },
        vault_root
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "unmounted".into())
    );
    if cfg.auth_enabled {
        eprintln!("[kb-server] API Token (stored in {}): {}", mcp_cfg_path.display(), cfg.api_token);
    }

    axum::serve(listener, app)
        .await
        .expect("kb-server exited unexpectedly");
}
