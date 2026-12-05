use super::{error, index, writer, Runtime, VaultState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs,
    io::{BufRead, BufReader, Read},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};
use tauri::State;

const WECHAT: &str = ".agents/skills/fetch-wechat-article/scripts/fetch-wechat-article.mjs";
const X: &str = ".agents/skills/x-tweet-archiver/scripts/archive.mjs";

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolPaths {
    pub node: Option<PathBuf>,
    pub python: Option<PathBuf>,
    pub ego_browser: Option<PathBuf>,
}

impl ToolPaths {
    pub fn python(&self) -> Option<&str> {
        self.python.as_deref().and_then(Path::to_str)
    }
}

#[derive(Clone)]
pub struct ActiveCapture {
    pub id: String,
    pub cancel: Arc<AtomicBool>,
}

pub fn route_capture_url(input: &str) -> Option<&'static str> {
    let url = tauri::Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    match url.host_str()? {
        "mp.weixin.qq.com" => Some(WECHAT),
        "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" => Some(X),
        _ => None,
    }
}

fn dependency(name: &str, path: &str) -> bool {
    std::env::split_paths(path).any(|base| base.join(name).is_file())
}

fn capture_path(runtime: &Runtime) -> Result<String, String> {
    let mut paths = Vec::new();
    for (name, executable) in [
        ("python3", &runtime.settings.tools.python),
        ("ego-browser", &runtime.settings.tools.ego_browser),
    ] {
        if let Some(executable) = executable {
            if executable.file_name().is_none_or(|s| s != name) {
                return Err(format!("{name} 的路径必须指向同名可执行文件"));
            }
            if let Some(parent) = executable.parent() {
                paths.push(parent.to_owned());
            }
        }
    }
    paths.extend(std::env::split_paths(&runtime.login_path));
    std::env::join_paths(paths)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(error)
}

fn installed(path: &Option<PathBuf>) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.as_ref().is_none_or(|p| {
        p.is_absolute()
            && p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
}

fn resolve_local_script(runtime: &Runtime, rel: &str) -> Option<PathBuf> {
    if let Some(mounted) = &runtime.settings.mounted {
        if let Ok(path) = index::confined(&mounted.root_path, rel) {
            return Some(path);
        }
    }
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        if let Ok(canonical) = home.join("AIProjects/Blog-Notes").canonicalize() {
            if let Ok(path) = index::confined(&canonical, rel) {
                return Some(path);
            }
        }
        let alt = home.join(rel);
        if alt.is_file() {
            return Some(alt);
        }
    }
    None
}

fn capture_command(node: &Path, script: &Path, relative_path: &str) -> Command {
    let mut command = Command::new(node);
    if relative_path == X {
        command.args([
            "--input-type=module",
            "--eval",
            include_str!("run_x_capture.mjs"),
            "--",
        ]);
    }
    command.arg(script);
    command
}

#[tauri::command]
pub async fn get_vault_tool_paths(state: State<'_, VaultState>) -> Result<ToolPaths, String> {
    super::access(state, |runtime| Ok(runtime.settings.tools.clone())).await
}

#[tauri::command]
pub async fn set_vault_tool_paths(
    state: State<'_, VaultState>,
    tools: ToolPaths,
) -> Result<(), String> {
    super::access(state, move |runtime| {
        if !installed(&tools.node) || !installed(&tools.python) || !installed(&tools.ego_browser) {
            return Err("请填写可执行文件的绝对路径".into());
        }
        let settings = super::Settings {
            tools,
            ..runtime.settings.clone()
        };
        Runtime::save(&runtime.config, &settings)?;
        runtime.settings = settings;
        runtime.index.health = Default::default();
        Ok(())
    })
    .await
}

pub fn start_capture_job(
    state: VaultState,
    vault_id: String,
    input: String,
    extra_tags: Option<Vec<String>>,
    force: Option<bool>,
) -> Result<Value, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let job = ActiveCapture {
        id: id.clone(),
        cancel: Arc::new(AtomicBool::new(false)),
    };
    let tags = extra_tags.unwrap_or_default();
    if input.trim().is_empty()
        || input.len() > 500_000
        || tags
            .iter()
            .any(|s| s.contains(['\n', '\r', '\0']) || s.starts_with("--"))
    {
        return Err("请输入有效的链接、闪念和标签".into());
    }
    let (root, command, before, unprocessed_at_start) = {
        let mut runtime = state.lock()?;
        let root = runtime.mounted(&vault_id)?.root_path.clone();
        if runtime.capture.is_some() {
            return Err("已有采集任务正在运行".into());
        }
        let command = if let Some(rel) = route_capture_url(input.trim()) {
            let script = index::confined(&root, rel)
                .map_err(|_| "当前知识库缺少对应采集脚本".to_string())?;
            let path = capture_path(&runtime)?;
            if !dependency("ego-browser", &path)
                || !dependency("python3", &path)
                || (runtime.settings.tools.node.is_none() && !dependency("node", &path))
            {
                return Err("缺少 node、python3 或 ego-browser，请检查采集工具路径".into());
            }
            let mut command = capture_command(
                runtime
                    .settings
                    .tools
                    .node
                    .as_deref()
                    .unwrap_or(Path::new("node")),
                &script,
                rel,
            );
            command
                .arg(input.trim())
                .current_dir(&root)
                .env("PATH", path);
            if !tags.is_empty() {
                command.arg("--tags").arg(tags.join(","));
            }
            if force == Some(true) {
                command.arg("--force");
            }
            Some(command)
        } else {
            None
        };
        let before = index::file_inventory(&root).map_err(error)?;
        let unprocessed_at_start = before != runtime.index.files || runtime.index.health.ran_at == 0;
        runtime.capture = Some(job.clone());
        (root, command, before, unprocessed_at_start)
    };

    let job_state = state.clone();
    std::thread::spawn(move || {
        let was_external = command.is_some();
        let result = if let Some(command) = command {
            execute(command, &job, |line, stage| {
                job_state.emit_event(
                    "vault:capture-progress",
                    json!({"jobId": job.id, "line": line, "stage": stage}),
                );
            })
        } else {
            let result = job_state
                .lock()
                .map_err(|message| json!({"message": message}))
                .and_then(|mut runtime| {
                    if job.cancel.load(Ordering::Relaxed) {
                        return Err(json!({"message": "采集已取消", "code": "CANCELLED"}));
                    }
                    writer::inbox(&mut runtime, &vault_id, &input, tags)
                });
            match result {
                Ok(mut result) => {
                    result["kind"] = json!("CREATED");
                    result
                }
                Err(value) => json!({
                    "kind": if value["code"] == "CANCELLED" { "CANCELLED" } else { "FAILED" },
                    "message": value["message"]
                }),
            }
        };
        let mut result = result;
        let mut changed = Vec::new();
        let mut health_changed = false;
        if let Ok(mut runtime) = job_state.lock() {
            match index::inventory(&root) {
                Ok(inventory) => {
                    let files = &inventory.files;
                    let own_note = result["noteId"].as_str();
                    let assets = result["assetDir"]
                        .as_str()
                        .map(|dir| dir.trim_end_matches('/'));
                    let successful = result["kind"] == "CREATED";
                    let unexpected = before.keys().chain(files.keys()).any(|path| {
                        before.get(path) != files.get(path)
                            && !(successful
                                && (path == "90_System/catalog.md"
                                    || Some(path.as_str()) == own_note
                                    || assets.is_some_and(|dir| Path::new(path).starts_with(dir))))
                    });
                    if let Err(message) = runtime.index.refresh(&root, inventory) {
                        result = json!({"kind": "FAILED", "message": message});
                    } else {
                        changed.extend(
                            before
                                .keys()
                                .chain(runtime.index.files.keys())
                                .filter(|path| before.get(*path) != runtime.index.files.get(*path))
                                .cloned(),
                        );
                        changed.sort();
                        changed.dedup();
                        if (was_external || !successful) && (unexpected || unprocessed_at_start) {
                            runtime.index.health = runtime.health(&root, true);
                            health_changed = true;
                        }
                        if let Some(path) = own_note {
                            if !runtime.index.notes.iter().any(|note| note.id == path) {
                                result = json!({"kind": "FAILED", "message": "采集已结束，但没有找到返回的笔记路径"});
                            }
                        }
                    }
                }
                Err(message) => {
                    result = json!({"kind": "FAILED", "message": message.to_string()});
                }
            }
            runtime.capture = None;
        }
        job_state.emit_event(
            "vault:changed",
            json!({"vaultId": vault_id, "changedIds": changed, "healthChanged": health_changed}),
        );
        job_state.emit_event(
            "vault:capture-finished",
            json!({"jobId": job.id, "result": result}),
        );
    });
    Ok(json!({"jobId": id}))
}

#[tauri::command]
pub async fn quick_capture_to_inbox(
    state: State<'_, VaultState>,
    vault_id: String,
    input: String,
    extra_tags: Option<Vec<String>>,
    force: Option<bool>,
) -> Result<Value, String> {
    let vault = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        start_capture_job(vault, vault_id, input, extra_tags, force)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn extract_vault_capture_local(
    state: State<'_, VaultState>,
    input: String,
    extra_tags: Option<Vec<String>>,
    force: Option<bool>,
) -> Result<Value, String> {
    let state = state.inner().clone();
    let trimmed = input.trim().to_string();
    let tags = extra_tags.unwrap_or_default();
    let rel = route_capture_url(&trimmed).ok_or("仅公众号或 X 链接支持本机 Ego Browser 提取")?;

    tauri::async_runtime::spawn_blocking(move || {
        let (script, path, node_bin) = {
            let runtime = state.lock()?;
            let script = resolve_local_script(&runtime, rel)
                .ok_or("本机未找到采集脚本（fetch-wechat-article / x-tweet-archiver）")?;
            let path = capture_path(&runtime)?;
            if !dependency("ego-browser", &path)
                || (runtime.settings.tools.node.is_none() && !dependency("node", &path))
            {
                return Err("本机缺少 node 或 ego-browser".into());
            }
            let node_bin = runtime
                .settings
                .tools
                .node
                .clone()
                .unwrap_or_else(|| PathBuf::from("node"));
            (script, path, node_bin)
        };

        let out_dir = std::env::temp_dir().join(format!("xtcraft-extract-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&out_dir).map_err(error)?;

        let outcome = (|| {
            let mut command = capture_command(&node_bin, &script, rel);
            command
                .arg(&trimmed)
                .arg("--out-dir")
                .arg(&out_dir)
                .arg("--no-validate")
                .env("PATH", &path);
            if !tags.is_empty() {
                command.arg("--tags").arg(tags.join(","));
            }
            if force == Some(true) {
                command.arg("--force");
            }
            let job = ActiveCapture {
                id: "local-extract".into(),
                cancel: Arc::new(AtomicBool::new(false)),
            };
            let res = execute(command, &job, |_, _| {});
            if res["kind"] != "CREATED" {
                return Ok(res);
            }
            let md_file = fs::read_dir(&out_dir)
                .map_err(error)?
                .filter_map(Result::ok)
                .map(|e| e.path())
                .find(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")))
                .ok_or("本地提取未生成 Markdown 文件")?;
            let filename = md_file
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("capture.md")
                .to_string();
            let markdown = fs::read_to_string(&md_file).map_err(error)?;

            let mut assets = Vec::new();
            let assets_dir = out_dir.join("assets");
            if assets_dir.is_dir() {
                for entry in fs::read_dir(&assets_dir).map_err(error)?.filter_map(Result::ok) {
                    let path = entry.path();
                    if path.is_file() {
                        if let Some(fname) = path.file_name().and_then(|s| s.to_str()) {
                            let bytes = fs::read(&path).map_err(error)?;
                            assets.push(json!({
                                "filename": fname,
                                "base64Data": super::base64::encode_base64(&bytes),
                            }));
                        }
                    }
                }
            }

            Ok(json!({
                "kind": "EXTRACTED",
                "extractedNote": {
                    "filename": filename,
                    "markdown": markdown,
                    "sourceUrl": trimmed,
                    "assets": assets,
                    "force": force.unwrap_or(false),
                }
            }))
        })();

        let _ = fs::remove_dir_all(&out_dir);
        outcome
    })
    .await
    .map_err(error)?
}

#[tauri::command]
pub async fn cancel_vault_capture(
    state: State<'_, VaultState>,
    job_id: String,
) -> Result<(), String> {
    let runtime = state.lock()?;
    let job = runtime
        .capture
        .as_ref()
        .filter(|job| job.id == job_id)
        .ok_or("采集任务已结束")?;
    job.cancel.store(true, Ordering::Relaxed);
    Ok(())
}

fn pipe(reader: impl Read + Send + 'static, sender: mpsc::Sender<(bool, String)>, is_error: bool) {
    std::thread::spawn(move || {
        for line in BufReader::new(reader).lines().map_while(Result::ok) {
            if sender.send((is_error, line)).is_err() {
                break;
            }
        }
    });
}

fn execute(mut command: Command, job: &ActiveCapture, emit: impl Fn(&str, &str)) -> Value {
    if job.cancel.load(Ordering::Relaxed) {
        return json!({"kind": "CANCELLED", "message": "采集已取消"});
    }
    let Ok(mut child) = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0)
        .spawn()
    else {
        return json!({"kind": "FAILED", "message": "无法启动采集脚本"});
    };
    let (tx, rx) = mpsc::channel();
    pipe(child.stdout.take().expect("piped"), tx.clone(), false);
    pipe(child.stderr.take().expect("piped"), tx, true);
    let deadline = Instant::now() + Duration::from_secs(600);
    let mut lines = VecDeque::new();
    let mut errors = VecDeque::new();
    let mut note = None;
    let mut duplicate = false;
    let mut asset_dir = None;
    let mut stage = "starting";
    let mut collect = |(is_error, line): (bool, String)| {
        if line.contains("[1/3]") {
            stage = "reading";
        }
        if line.contains("[2/3]") {
            stage = "assets";
        }
        if line.contains("[3/3]") {
            stage = "writing";
        }
        if let Some(path) = line
            .trim()
            .strip_prefix("笔记路径：")
            .filter(|_| !is_error)
        {
            note = Some(path.trim().to_string());
        }
        if let Some((_, dir)) = line
            .trim()
            .strip_prefix("本地图片：")
            .and_then(|stats| stats.split_once(" -> "))
        {
            asset_dir = Some(dir.trim().to_string());
        }
        if !is_error {
            let duplicate_path = [
                "已存在相同公众号文章存档，跳过重复抓取：",
                "已存在相同推文存档，跳过重复抓取：",
            ]
            .into_iter()
            .find_map(|prefix| line.trim().strip_prefix(prefix));
            if let Some(path) = duplicate_path.filter(|path| !path.is_empty()) {
                duplicate = true;
                note = Some(path.trim().to_owned());
            }
        }
        emit(&line, stage);
        if is_error {
            errors.push_back(line.clone());
            if errors.len() > 20 {
                errors.pop_front();
            }
        }
        lines.push_back(line);
        if lines.len() > 40 {
            lines.pop_front();
        }
    };
    let status = loop {
        let cancelled = job.cancel.load(Ordering::Relaxed);
        if cancelled || Instant::now() > deadline {
            let group = format!("-{}", child.id());
            let _ = Command::new("/bin/kill")
                .args(["-TERM", "--", &group])
                .status();
            let until = Instant::now() + Duration::from_millis(800);
            while Instant::now() < until && child.try_wait().ok().flatten().is_none() {
                std::thread::sleep(Duration::from_millis(40));
            }
            if child.try_wait().ok().flatten().is_none() {
                let _ = Command::new("/bin/kill")
                    .args(["-KILL", "--", &group])
                    .status();
                let _ = child.kill();
            }
            let _ = child.wait();
            return json!({
                "kind": if cancelled { "CANCELLED" } else { "FAILED" },
                "message": if cancelled { "采集已取消" } else { "采集超时" }
            });
        }
        if let Ok(line) = rx.recv_timeout(Duration::from_millis(60)) {
            collect(line);
        }
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Err(err) => return json!({"kind": "FAILED", "message": err.to_string()}),
            Ok(None) => {}
        }
    };
    while let Ok(line) = rx.recv_timeout(Duration::from_millis(80)) {
        collect(line);
    }
    match status {
        Some(0) if duplicate && note.is_some() => json!({"kind": "DUPLICATE", "noteId": note}),
        Some(0) if note.is_some() => {
            json!({"kind": "CREATED", "noteId": note, "assetDir": asset_dir})
        }
        Some(0) => json!({"kind": "FAILED", "message": "脚本未返回笔记路径"}),
        Some(2) => json!({
            "kind": "VERIFICATION_REQUIRED",
            "message": lines.into_iter().collect::<Vec<_>>().join("\n")
        }),
        _ => json!({
            "kind": "FAILED",
            "message": "采集脚本运行失败",
            "detail": errors.into_iter().collect::<Vec<_>>().join("\n")
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capture_status_matches_script_output() {
        for (script, expected) in [
            ("printf '笔记路径：00_Inbox/a.md\\n'", "CREATED"),
            (
                "printf '已存在相同推文存档，跳过重复抓取：00_Inbox/a.md\\n'",
                "DUPLICATE",
            ),
            (
                "printf '已存在相同公众号文章存档，跳过重复抓取：00_Inbox/a.md\\n'",
                "DUPLICATE",
            ),
            (
                "printf '标题：已存在一段故事\\n笔记路径：00_Inbox/已存在一段故事.md\\n'",
                "CREATED",
            ),
            ("echo '需要验证' >&2; exit 2", "VERIFICATION_REQUIRED"),
            ("echo '脚本错误' >&2; exit 1", "FAILED"),
        ] {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            let job = ActiveCapture {
                id: "test".into(),
                cancel: Arc::new(AtomicBool::new(false)),
            };
            assert_eq!(execute(command, &job, |_, _| {})["kind"], expected);
        }
    }
}
