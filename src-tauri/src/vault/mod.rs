pub mod agent;
mod base64;
pub mod graph;
pub mod health;
pub mod index;
pub mod links;
pub mod protocol;
pub mod reader;
pub mod runner;
pub mod server;
pub mod writer;

use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, State};
use tokio::sync::broadcast;

pub const VAULT_ID: &str = "vault-blog-notes";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultBroadcastEvent {
    pub event: String,
    pub payload: Value,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MountedVault {
    pub id: String,
    pub name: String,
    pub root_path: PathBuf,
    pub obsidian_vault_name: String,
    pub stale_days: u32,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub mounted: Option<MountedVault>,
    #[serde(default)]
    pub tools: runner::ToolPaths,
    #[serde(default)]
    pub agent: agent::AgentConfig,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot<'a> {
    vault: &'a MountedVault,
    notes: &'a [index::Note],
    folder_paths: &'a BTreeSet<String>,
    edges: &'a [graph::Edge],
    packages: &'a [graph::Package],
    zone_counts: BTreeMap<&'a str, usize>,
    tag_tree: BTreeMap<&'a str, usize>,
    queues: graph::Queues,
    trend: Vec<graph::Trend>,
    health: &'a health::Health,
    generated_at: i64,
}

#[derive(Default)]
pub struct Index {
    pub files: index::Fingerprints,
    pub folder_paths: BTreeSet<String>,
    pub notes: Vec<index::Note>,
    pub edges: Vec<graph::Edge>,
    pub packages: Vec<graph::Package>,
    pub health: health::Health,
    pub generated_at: i64,
}

impl Index {
    pub fn refresh(&mut self, root: &Path, inventory: index::Inventory) -> Result<Vec<String>, String> {
        let index::Inventory {
            files,
            folder_paths,
        } = inventory;
        let prev = &self.files;
        let changed = files
            .keys()
            .chain(prev.keys())
            .filter(|k| files.get(*k) != prev.get(*k))
            .cloned()
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let mut notes =
            index::scan(root, &files, Some((&self.files, &self.notes))).map_err(error)?;
        self.edges = graph::classify(&mut notes);
        self.packages = graph::packages(&notes, &files.keys().cloned().collect::<Vec<_>>());
        self.files = files;
        self.folder_paths = folder_paths;
        self.notes = notes;
        self.generated_at = Utc::now().timestamp_millis();
        Ok(changed)
    }

    pub fn snapshot(&self, vault: &MountedVault) -> Value {
        let mut zone_counts = index::ZONES
            .iter()
            .map(|zone| (*zone, 0))
            .collect::<BTreeMap<_, _>>();
        let mut tag_tree = BTreeMap::new();
        for note in &self.notes {
            if note.id != "90_System/catalog.md" {
                *zone_counts.entry(&note.zone).or_default() += 1;
            }
            for tag in &note.tags {
                *tag_tree.entry(tag.as_str()).or_default() += 1;
            }
        }
        json!(Snapshot {
            vault,
            notes: &self.notes,
            folder_paths: &self.folder_paths,
            edges: &self.edges,
            packages: &self.packages,
            zone_counts,
            tag_tree,
            queues: graph::queues(&self.notes, &self.packages, vault.stale_days),
            trend: graph::trends(&self.notes, Local::now().date_naive()),
            health: &self.health,
            generated_at: self.generated_at
        })
    }
}

pub struct Runtime {
    pub config: PathBuf,
    pub settings: Settings,
    pub index: Index,
    pub login_path: String,
    pub capture: Option<runner::ActiveCapture>,
}

impl Runtime {
    fn load(config: PathBuf) -> Result<Self, String> {
        let settings = match fs::read(&config) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(error)?,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                if let Some(parent) = config.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                let settings = Settings::default();
                Self::save(&config, &settings)?;
                settings
            }
            Err(err) => return Err(error(err)),
        };
        Ok(Self {
            config,
            settings,
            index: Index::default(),
            login_path: fallback_path(),
            capture: None,
        })
    }

    pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(error)?;
        }
        let bytes = serde_json::to_vec_pretty(settings).map_err(error)?;
        let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        {
            use std::io::Write;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(error)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
            }
            file.write_all(&bytes).map_err(error)?;
        }
        if let Err(err) = fs::rename(&temp, path) {
            let _ = fs::remove_file(temp);
            return Err(error(err));
        }
        Ok(())
    }

    pub fn mounted(&self, id: &str) -> Result<&MountedVault, String> {
        self.settings
            .mounted
            .as_ref()
            .filter(|v| v.id == id)
            .ok_or_else(|| "该知识库已卸载".into())
    }

    pub fn default_vault(&self) -> Result<&MountedVault, String> {
        self.settings
            .mounted
            .as_ref()
            .ok_or_else(|| "当前尚未挂载 Blog-Notes 知识库".into())
    }

    pub fn resolve_vault_id(&self, vault_id: Option<&str>) -> Result<String, String> {
        match vault_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => Ok(self.mounted(id)?.id.clone()),
            None => Ok(self.default_vault()?.id.clone()),
        }
    }

    pub fn ensure_index(&mut self) -> Result<(), String> {
        if self.index.generated_at == 0 {
            let root = self.default_vault()?.root_path.clone();
            self.index.refresh(&root, index::inventory(&root).map_err(error)?)?;
            self.index.health = self.health(&root, true);
        }
        Ok(())
    }

    pub fn health(&self, root: &Path, check: bool) -> health::Health {
        let override_py = std::env::var("KB_PYTHON_BIN").ok();
        let py = self
            .settings
            .tools
            .python()
            .or(override_py.as_deref());
        health::run(root, &self.login_path, py, check)
    }
}

#[derive(Clone)]
pub struct VaultState {
    runtime: Arc<Mutex<Runtime>>,
    events: broadcast::Sender<VaultBroadcastEvent>,
}

pub fn error(err: impl std::fmt::Display) -> String {
    err.to_string()
}

pub fn profile(root: &Path) -> Result<MountedVault, String> {
    let expanded = if let Ok(tail) = root.strip_prefix("~") {
        PathBuf::from(std::env::var_os("HOME").ok_or("无法确定用户目录")?).join(tail)
    } else {
        root.into()
    };
    let root_path = expanded.canonicalize().map_err(error)?;
    if !index::confined(&root_path, health::VALIDATOR).is_ok_and(|path| path.is_file()) {
        return Err("请选择包含 Blog-Notes 校验脚本的六区知识库".into());
    }
    let obsidian_vault_name = root_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Blog-Notes")
        .into();
    Ok(MountedVault {
        id: VAULT_ID.into(),
        name: "Blog-Notes".into(),
        root_path,
        obsidian_vault_name,
        stale_days: 14,
    })
}

fn fallback_path() -> String {
    let home = std::env::var("HOME").unwrap_or_default();
    format!("/opt/homebrew/bin:/usr/local/bin:{home}/.local/bin:/usr/local/sbin:/usr/bin:/bin")
}

impl VaultState {
    pub fn new(config: PathBuf) -> Self {
        let runtime = Runtime::load(config.clone()).unwrap_or_else(|err| {
            eprintln!("无法载入 Vault 配置：{err}");
            Runtime {
                config,
                settings: Settings::default(),
                index: Index::default(),
                login_path: fallback_path(),
                capture: None,
            }
        });
        let (events, _) = broadcast::channel(128);
        Self {
            runtime: Arc::new(Mutex::new(runtime)),
            events,
        }
    }

    pub fn new_with_root(config: PathBuf, root_path: Option<PathBuf>) -> Result<Self, String> {
        let state = Self::new(config);
        if let Some(root) = root_path {
            let v = profile(&root)?;
            let mut runtime = state.lock()?;
            let mut idx = Index::default();
            idx.refresh(&v.root_path, index::inventory(&v.root_path).map_err(error)?)?;
            let settings = Settings {
                mounted: Some(v.clone()),
                ..runtime.settings.clone()
            };
            Runtime::save(&runtime.config, &settings)?;
            runtime.settings = settings;
            runtime.index = idx;
            runtime.index.health = runtime.health(&v.root_path, true);
        } else {
            let mut runtime = state.lock()?;
            if let Some(v) = runtime.settings.mounted.clone() {
                if runtime.index.generated_at == 0 {
                    runtime
                        .index
                        .refresh(&v.root_path, index::inventory(&v.root_path).map_err(error)?)?;
                    runtime.index.health = runtime.health(&v.root_path, true);
                }
            }
        }
        Ok(state)
    }

    pub fn lock(&self) -> Result<MutexGuard<'_, Runtime>, String> {
        self.runtime
            .lock()
            .map_err(|_| "知识库状态不可用".into())
    }

    pub fn emit_event(&self, event: &str, payload: Value) {
        let _ = self.events.send(VaultBroadcastEvent {
            event: event.to_string(),
            payload,
        });
    }

    pub fn subscribe(&self) -> broadcast::Receiver<VaultBroadcastEvent> {
        self.events.subscribe()
    }

    fn resolve_login_path(&self) {
        if !Path::new("/bin/zsh").is_file() {
            return;
        }
        let mut command = Command::new("/bin/zsh");
        command.args(["-lic", "printf '\\n__XT_PATH__%s\\n' \"$PATH\""]);
        if let Ok(output) = health::output_timeout(command, Duration::from_secs(3)) {
            let output = String::from_utf8_lossy(&output.stdout);
            if let Some(path) = output
                .lines()
                .rev()
                .find_map(|l| l.strip_prefix("__XT_PATH__"))
                .filter(|p| !p.is_empty())
            {
                if let Ok(mut runtime) = self.lock() {
                    runtime.login_path = path.into();
                }
            }
        }
    }

    pub fn start(&self, app: tauri::AppHandle) {
        let mut rx = self.subscribe();
        let app_for_events = app.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        let _ = app_for_events.emit(&ev.event, &ev.payload);
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        });

        let state = self.clone();
        std::thread::spawn(move || {
            state.resolve_login_path();
            watcher(state, Some(app));
        });
    }

    pub async fn run_blocking<T: Send + 'static>(
        &self,
        action: impl FnOnce(&mut Runtime) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let state = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut runtime = state.lock()?;
            action(&mut runtime)
        })
        .await
        .map_err(error)?
    }

    pub async fn exec_write(
        &self,
        vault_id: Option<String>,
        action: impl FnOnce(&mut Runtime, &str) -> Result<Value, Value> + Send + 'static,
    ) -> Result<Value, Value> {
        let state = self.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let mut runtime = state.lock().map_err(|e| json!({"code":"IO","message":e}))?;
            if runtime.capture.is_some() {
                return Err(json!({"code":"BUSY","message":"请先结束当前采集任务"}));
            }
            let id = runtime
                .resolve_vault_id(vault_id.as_deref())
                .map_err(|e| json!({"code":"INVALID_INPUT","message":e}))?;
            runtime.ensure_index().map_err(|message| json!({"code": "IO", "message": message}))?;
            let value = action(&mut runtime, &id)?;
            Ok((id, value))
        })
        .await
        .map_err(|e| json!({"code":"IO","message":e.to_string()}))?;

        match result {
            Ok((resolved_id, value)) => {
                self.emit_event(
                    "vault:changed",
                    json!({"vaultId": resolved_id, "changedIds": [], "healthChanged": true}),
                );
                Ok(value)
            }
            Err(err) => Err(err),
        }
    }
}

fn watcher(state: VaultState, app: Option<tauri::AppHandle>) {
    let mut last_scan = Instant::now() - Duration::from_secs(10);
    let mut last_focused = Instant::now();
    let mut was_focused = true;
    let mut pending = None;
    loop {
        std::thread::sleep(Duration::from_millis(200));
        let (focused, force) = match &app {
            Some(app) => {
                let Some(window) = app.get_webview_window("main") else {
                    break;
                };
                let focused = window.is_focused().unwrap_or_default();
                if focused {
                    last_focused = Instant::now();
                }
                let force = focused && !was_focused;
                was_focused = focused;
                (focused, force)
            }
            None => (true, false),
        };
        let _ = focused;
        let tick = if app.is_some() && last_focused.elapsed() > Duration::from_secs(300) {
            10
        } else {
            2
        };
        if !force && pending.is_none() && last_scan.elapsed() < Duration::from_secs(tick) {
            continue;
        }
        last_scan = Instant::now();
        let Ok(mut runtime) = state.lock() else {
            break;
        };
        if runtime.capture.is_some() {
            continue;
        }
        let Some(vault) = runtime.settings.mounted.clone() else {
            pending = None;
            continue;
        };
        let Ok(inventory) = index::inventory(&vault.root_path) else {
            pending = None;
            continue;
        };
        if inventory.files == runtime.index.files
            && inventory.folder_paths == runtime.index.folder_paths
            && runtime.index.health.ran_at != 0
        {
            pending = None;
            continue;
        }
        if !force && runtime.index.generated_at != 0 {
            match &pending {
                Some((root, previous, since))
                    if root == &vault.root_path && previous == &inventory =>
                {
                    if Instant::elapsed(since) < Duration::from_millis(800) {
                        continue;
                    }
                }
                _ => {
                    pending = Some((vault.root_path, inventory, Instant::now()));
                    continue;
                }
            }
        }
        pending = None;
        let Ok(changed) = runtime.index.refresh(&vault.root_path, inventory) else {
            continue;
        };
        let old = runtime.index.health.clone();
        runtime.index.health = runtime.health(&vault.root_path, true);
        let payload = json!({"vaultId": vault.id, "changedIds": changed, "healthChanged": old != runtime.index.health});
        drop(runtime);
        state.emit_event("vault:changed", payload);
    }
}

pub async fn access<T: Send + 'static>(
    state: State<'_, VaultState>,
    action: impl FnOnce(&mut Runtime) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    state.inner().run_blocking(action).await
}

#[tauri::command]
pub async fn get_mounted_vaults(state: State<'_, VaultState>) -> Result<Vec<MountedVault>, String> {
    access(state, |runtime| {
        let mounts = runtime.settings.mounted.iter()
            .filter(|mount| profile(&mount.root_path).is_ok())
            .cloned().collect();
        Ok(mounts)
    }).await
}

#[tauri::command]
pub async fn mount_local_vault(
    state: State<'_, VaultState>,
    root_path: PathBuf,
) -> Result<Value, String> {
    access(state, move |r| {
        if r.capture.is_some() {
            return Err("请先结束当前采集任务".into());
        }
        let v = profile(&root_path)?;
        let mut idx = Index::default();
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
}

#[tauri::command]
pub async fn unmount_local_vault(
    state: State<'_, VaultState>,
    vault_id: String,
) -> Result<(), String> {
    access(state, move |r| {
        r.mounted(&vault_id)?;
        if r.capture.is_some() {
            return Err("请先结束当前采集任务".into());
        }
        let settings = Settings {
            mounted: None,
            ..r.settings.clone()
        };
        Runtime::save(&r.config, &settings)?;
        r.settings = settings;
        r.index = Index::default();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn get_vault_snapshot(
    state: State<'_, VaultState>,
    vault_id: String,
) -> Result<Value, String> {
    access(state, move |r| {
        let v = r.mounted(&vault_id)?.clone();
        r.ensure_index()?;
        Ok(r.index.snapshot(&v))
    })
    .await
}

#[tauri::command]
pub async fn get_vault_health(
    state: State<'_, VaultState>,
    vault_id: String,
    refresh: Option<bool>,
) -> Result<health::Health, String> {
    access(state, move |r| {
        let root = r.mounted(&vault_id)?.root_path.clone();
        if refresh == Some(true) || r.index.health.ran_at == 0 {
            r.index.health = r.health(&root, true);
        }
        Ok(r.index.health.clone())
    })
    .await
}

#[tauri::command]
pub async fn get_vault_note_detail(
    state: State<'_, VaultState>,
    vault_id: String,
    note_id: String,
) -> Result<Value, String> {
    access(state, move |r| {
        r.mounted(&vault_id)?;
        r.ensure_index()?;
        reader::detail(&r.index, &note_id)
    })
    .await
}

pub fn search_notes_in_runtime(
    r: &Runtime,
    vault_id: Option<&str>,
    query: &str,
    limit: Option<usize>,
) -> Result<Vec<Value>, String> {
    let id = r.resolve_vault_id(vault_id)?;
    r.mounted(&id)?;
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return Ok(vec![]);
    }
    let mut results: Vec<_> = r
        .index
        .notes
        .iter()
        .filter_map(|n| {
            if n.title.to_lowercase().contains(&query) {
                return Some((0, n, n.summary.clone()));
            }
            if n.summary.to_lowercase().contains(&query)
                || n.tags.iter().any(|t| t.to_lowercase().contains(&query))
            {
                return Some((1, n, n.summary.clone()));
            }
            let line = n.body.lines().find(|line| line.to_lowercase().contains(&query))?;
            Some((2, n, reader::excerpt(line, &query, 60)))
        })
        .collect();
    results.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.updated.cmp(&a.1.updated)));
    Ok(results
        .into_iter()
        .take(limit.unwrap_or(30).min(100))
        .map(|(_, note, snippet)| json!({"note": note, "snippet": snippet}))
        .collect())
}

#[tauri::command]
pub async fn search_vault(
    state: State<'_, VaultState>,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<Value>, String> {
    access(state, move |r| {
        search_notes_in_runtime(r, Some(&vault_id), &query, limit)
    })
    .await
}

fn editors() -> Vec<(&'static str, &'static str)> {
    let user = std::env::var_os("HOME").map(|p| PathBuf::from(p).join("Applications"));
    let mut editors = vec![("finder", "Finder")];
    for (id, name) in [
        ("obsidian", "Obsidian"),
        ("antigravity", "Antigravity"),
        ("vscode", "Visual Studio Code"),
        ("cursor", "Cursor"),
    ] {
        let bundle = format!("{name}.app");
        if Path::new("/Applications").join(&bundle).is_dir()
            || user.as_ref().is_some_and(|u| u.join(bundle).is_dir())
        {
            editors.push((id, name));
        }
    }
    editors
}

#[tauri::command]
pub fn list_external_editors() -> Vec<Value> {
    editors()
        .into_iter()
        .map(|(id, name)| json!({"id": id, "name": name}))
        .collect()
}

#[tauri::command]
pub async fn open_vault_path_external(
    state: State<'_, VaultState>,
    vault_id: String,
    rel_path: String,
    editor_id: String,
) -> Result<(), String> {
    access(state, move |r| {
        let vault = r.mounted(&vault_id)?;
        let path = index::confined(&vault.root_path, &rel_path).map_err(error)?;
        let (_, name) = editors()
            .into_iter()
            .find(|(id, _)| *id == editor_id)
            .ok_or("未找到此编辑器")?;
        let mut command = Command::new("open");
        match editor_id.as_str() {
            "finder" => {
                command.arg("-R").arg(path);
            }
            "obsidian" => {
                command.arg(format!(
                    "obsidian://open?vault={}&file={}",
                    protocol::encode(&vault.obsidian_vault_name),
                    protocol::encode(&rel_path)
                ));
            }
            _ => {
                command.args(["-a", name]).arg(path);
            }
        }
        let output = health::output_timeout(command, Duration::from_secs(5)).map_err(error)?;
        if output.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).trim().into())
        }
    })
    .await
}

pub fn resource(app: &tauri::AppHandle, uri: &tauri::http::Uri) -> tauri::http::Response<Vec<u8>> {
    let data = (|| {
        if uri.host() != Some("localhost") {
            return None;
        }
        let rel = protocol::decode(uri.path().strip_prefix('/')?)?;
        let root = app
            .try_state::<VaultState>()?
            .lock()
            .ok()?
            .settings
            .mounted
            .as_ref()?
            .root_path
            .clone();
        protocol::read(&root, &rel)
    })();
    let response = tauri::http::Response::builder();
    match data {
        Some((mime, bytes)) => response
            .header("Content-Type", mime)
            .header("Cache-Control", "no-cache")
            .header("X-Content-Type-Options", "nosniff")
            .body(bytes),
        None => response.status(404).body(Vec::new()),
    }
    .expect("valid resource response")
}

async fn write_command(
    state: State<'_, VaultState>,
    vault_id: String,
    action: impl FnOnce(&mut Runtime, &str) -> Result<Value, Value> + Send + 'static,
) -> Result<Value, Value> {
    state.inner().exec_write(Some(vault_id), action).await
}

#[tauri::command]
pub async fn update_vault_frontmatter(
    state: State<'_, VaultState>,
    vault_id: String,
    note_id: String,
    expected_hash: String,
    status: Option<String>,
    tags: Option<Vec<String>>,
    summary: Option<String>,
) -> Result<Value, Value> {
    let fields = serde_json::from_value(json!({"status": status, "tags": tags, "summary": summary}))
        .expect("typed fields");
    write_command(state, vault_id, move |r, id| {
        writer::update(r, id, &note_id, &expected_hash, fields)
    })
    .await
}

#[tauri::command]
pub async fn update_vault_note_body(
    state: State<'_, VaultState>,
    vault_id: String,
    note_id: String,
    expected_hash: String,
    body: String,
) -> Result<Value, Value> {
    write_command(state, vault_id, move |r, id| {
        writer::update_body(r, id, &note_id, &expected_hash, &body)
    })
    .await
}

#[tauri::command]
pub async fn create_vault_derived_note(
    state: State<'_, VaultState>,
    vault_id: String,
    kind: String,
    title: String,
    summary: String,
    tags: Vec<String>,
    related_note_ids: Vec<String>,
    angle: Option<String>,
    platforms: Option<Vec<String>>,
) -> Result<Value, Value> {
    let input = serde_json::from_value(json!({
        "kind": kind,
        "title": title,
        "summary": summary,
        "tags": tags,
        "relatedNoteIds": related_note_ids,
        "angle": angle,
        "platforms": platforms
    }))
    .expect("typed input");
    write_command(state, vault_id, move |r, id| writer::derived(r, id, input)).await
}

#[tauri::command]
pub async fn create_vault_draft_package(
    state: State<'_, VaultState>,
    vault_id: String,
    input: writer::DraftPackageInput,
) -> Result<Value, Value> {
    write_command(state, vault_id, move |r, id| {
        writer::create_draft_package(r, id, input)
    })
    .await
}

#[tauri::command]
pub async fn mark_package_published(
    state: State<'_, VaultState>,
    vault_id: String,
    package_key: String,
    expected_hashes: BTreeMap<String, String>,
    published_at: String,
    published_url: String,
) -> Result<Value, Value> {
    write_command(state, vault_id, move |r, id| {
        writer::publish(r, id, &package_key, expected_hashes, &published_at, &published_url)
    })
    .await
}

#[tauri::command]
pub async fn propose_vault_inbox_triage(
    state: State<'_, VaultState>,
    vault_id: String,
    note_ids: Option<Vec<String>>,
) -> Result<Vec<agent::InboxTriageProposalDto>, Value> {
    let vault_state = state.inner().clone();
    let prepared = vault_state
        .run_blocking(move |r| {
            r.ensure_index()?;
            agent::prepare_inbox_triage(r, &vault_id, note_ids).map_err(writer::text_error)
        })
        .await
        .map_err(|e| json!({"code": "AGENT_ERROR", "message": e}))?;
    tauri::async_runtime::spawn_blocking(move || agent::run_prepared_inbox_triage(prepared))
        .await
        .map_err(|e| json!({"code": "IO", "message": e.to_string()}))
}

#[tauri::command]
pub async fn execute_vault_inbox_triage(
    state: State<'_, VaultState>,
    vault_id: String,
    plan: writer::ExecuteTriagePlanInput,
) -> Result<Value, Value> {
    write_command(state, vault_id, move |r, id| {
        writer::execute_triage_plan(r, id, plan)
    })
    .await
}

#[tauri::command]
pub async fn expand_vault_idea_package(
    state: State<'_, VaultState>,
    vault_id: String,
    idea_note_id: String,
) -> Result<Value, Value> {
    let vault_state = state.inner().clone();
    let vid = vault_id.clone();
    let (prepared, root) = tauri::async_runtime::spawn_blocking(move || {
        let mut r = vault_state
            .lock()
            .map_err(|e| json!({"code": "IO", "message": e}))?;
        r.ensure_index().map_err(|e| writer::failure("IO", e))?;
        let root = r.mounted(&vid).map_err(|e| writer::failure("INVALID_INPUT", e))?.root_path.clone();
        Ok::<_, Value>((agent::prepare_idea_expansion(&r, &vid, &idea_note_id)?, root))
    })
    .await
    .map_err(|e| json!({"code": "IO", "message": e.to_string()}))??;
    let source_id = prepared.idea.id.clone();
    let source_hash = prepared.idea.content_hash.clone();
    let (draft_input, generated_by, llm_warning) =
        tauri::async_runtime::spawn_blocking(move || agent::generate_expanded_draft_input(&prepared))
            .await
            .map_err(|e| json!({"code": "IO", "message": e.to_string()}))?;
    write_command(state, vault_id, move |r, id| {
        let same_vault = r.mounted(id).is_ok_and(|mounted| mounted.root_path == root);
        let same_source = index::confined(&root, &source_id).ok()
            .and_then(|file| fs::read(file).ok())
            .is_some_and(|bytes| index::sha(&bytes) == source_hash);
        if !same_vault || !same_source {
            return Err(writer::failure("STALE", "生成草稿期间知识库或选题已更新，请重试"));
        }
        agent::commit_expanded_idea(r, id, draft_input, generated_by, llm_warning)
    })
    .await
}

#[tauri::command]
pub async fn get_vault_agent_config(
    state: State<'_, VaultState>,
) -> Result<agent::AgentConfigDto, String> {
    access(state, |r| Ok(r.settings.agent.to_dto())).await
}

#[tauri::command]
pub async fn set_vault_agent_config(
    state: State<'_, VaultState>,
    config: agent::UpdateAgentConfigInput,
) -> Result<agent::AgentConfigDto, String> {
    access(state, move |r| {
        let mut next = r.settings.agent.clone();
        next.apply_update(config)?;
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
}

#[tauri::command]
pub async fn sync_vault_git(
    state: State<'_, VaultState>,
    vault_id: String,
    action: String,
) -> Result<Value, String> {
    let vault_state = state.inner().clone();
    let refresh = action != "status";
    let requested = vault_id.clone();
    let out = vault_state.run_blocking(move |runtime| {
        let root = runtime.mounted(&requested)?.root_path.clone();
        if refresh && runtime.capture.is_some() {
            return Err("请先结束当前采集任务".into());
        }
        let output = agent::git_sync(&root, &runtime.login_path, &action)?;
        if refresh {
            let inventory = index::inventory(&root).map_err(error)?;
            runtime.index.refresh(&root, inventory)?;
            runtime.index.health = runtime.health(&root, true);
        }
        Ok(output)
    }).await?;
    if refresh {
        vault_state.emit_event(
            "vault:changed",
            json!({"vaultId": vault_id, "changedIds": [], "healthChanged": true}),
        );
    }

    Ok(out)
}

#[cfg(test)]
mod tests;
