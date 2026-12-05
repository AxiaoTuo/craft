use super::{index, Runtime};
use chrono::{Local, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, Value>;

pub(crate) fn failure(code: &str, message: impl std::fmt::Display) -> Value {
    json!({"code": code, "message": message.to_string()})
}

fn atomic(path: &Path, bytes: &[u8], expected: Option<&[u8]>) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| failure("INVALID_INPUT", "无效路径"))?;
    let temp = parent.join(format!(".xtcraft-{}.tmp", uuid::Uuid::new_v4()));
    let operation = (|| {
        let mut handle = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| failure("IO", e))?;
        if let Some(original) = expected {
            let metadata = fs::symlink_metadata(path).map_err(|e| failure("STALE", e))?;
            if !metadata.is_file() {
                return Err(failure("STALE", "文件类型已变更"));
            }
            handle
                .set_permissions(metadata.permissions())
                .map_err(|e| failure("IO", e))?;
            if fs::read(path).ok().as_deref() != Some(original) {
                return Err(failure("STALE", "文件已经被外部修改"));
            }
        }
        handle
            .write_all(bytes)
            .and_then(|_| handle.sync_all())
            .map_err(|e| failure("IO", e))?;
        if let Some(expected) = expected {
            if fs::read(path).ok().as_deref() != Some(expected) {
                return Err(failure("STALE", "文件已经被外部修改"));
            }
            fs::rename(&temp, path).map_err(|e| failure("IO", e))?;
        } else {
            fs::hard_link(&temp, path).map_err(|e| {
                failure(
                    if e.kind() == std::io::ErrorKind::AlreadyExists {
                        "STALE"
                    } else {
                        "IO"
                    },
                    e,
                )
            })?;
        }
        Ok(())
    })();
    let _ = fs::remove_file(&temp);
    operation
}

fn scalar(value: &str) -> String {
    serde_json::to_string(value).expect("string is serializable")
}

fn valid_text(value: &str) -> bool {
    !value.chars().any(char::is_control)
}

#[derive(Clone)]
enum Field {
    Scalar(String),
    List(Vec<String>),
}

fn edit(text: &str, mut edits: BTreeMap<&str, Field>) -> Result<String> {
    let (open, header, close, body) = index::split_header(text)
        .ok_or_else(|| failure("NO_FRONTMATTER", "笔记没有可编辑的元数据"))?;
    let newline = if open.ends_with("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<_> = header.split_inclusive('\n').collect();
    let mut out = String::from(open);
    let mut i = 0;

    fn append(out: &mut String, key: &str, value: Field, old: &str, comment: &str, nl: &str) {
        let emit = |out: &mut String, value: &str| {
            out.push_str(key);
            out.push(':');
            if !value.is_empty() {
                out.push(' ');
                out.push_str(value);
            }
            if !comment.is_empty() {
                out.push(' ');
                out.push_str(comment);
            }
            out.push_str(nl);
        };
        match value {
            Field::Scalar(raw) => {
                let needs_quote = old.starts_with(['"', '\''])
                    || raw.is_empty()
                    || raw.contains(": ")
                    || raw.contains('#')
                    || raw.starts_with(['"', '\'', '[', '-'])
                    || raw.trim() != raw;
                let encoded = if needs_quote { scalar(&raw) } else { raw };
                emit(out, &encoded);
            }
            Field::List(items) if old.starts_with('[') || items.is_empty() => {
                emit(
                    out,
                    &format!(
                        "[{}]",
                        items
                            .iter()
                            .map(|s| list_item(s))
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                );
            }
            Field::List(items) => {
                emit(out, "");
                for item in items {
                    out.push_str("  - ");
                    out.push_str(&list_item(&item));
                    out.push_str(nl);
                }
            }
        }
    }

    while i < lines.len() {
        let line = lines[i];
        let field = (!line.starts_with(|c: char| c.is_whitespace() || c == '#'))
            .then(|| line.split_once(':'))
            .flatten();
        if let Some((key, raw)) = field {
            if key == "summary" && !header.lines().any(|line| line.starts_with("tags:")) {
                if let Some(tags) = edits.remove("tags") {
                    append(&mut out, "tags", tags, "", "", newline);
                }
            }
            if let Some(value) = edits.remove(key) {
                let (old, comment) = index::strip_comment(raw.trim_end_matches(['\r', '\n']));
                let block_list = old.trim().is_empty() && matches!(value, Field::List(_));
                append(&mut out, key, value, old.trim(), comment, newline);
                i += 1;
                if block_list {
                    while i < lines.len() {
                        let follow = lines[i];
                        let trimmed = follow.trim();
                        if trimmed.is_empty() || trimmed.starts_with('#') {
                            out.push_str(follow);
                        } else if let Some(item) = trimmed.strip_prefix("- ") {
                            let (_, comment) = index::strip_comment(item);
                            if !comment.is_empty() {
                                let indent = follow.len() - follow.trim_start().len();
                                out.push_str(&follow[..indent]);
                                out.push_str(comment);
                                out.push_str(newline);
                            }
                        } else {
                            break;
                        }
                        i += 1;
                    }
                }
                continue;
            }
        }
        out.push_str(line);
        i += 1;
    }
    for (key, value) in edits {
        append(&mut out, key, value, "", "", newline);
    }
    out.push_str(close);
    out.push_str(body);
    Ok(out)
}

fn list_item(s: &str) -> String {
    if s.contains([',', '[', ']', ':', '#', '"', '\'', '\\'])
        || s.starts_with('-')
        || s.trim() != s
    {
        scalar(s)
    } else {
        s.into()
    }
}

struct Change {
    path: PathBuf,
    old: Option<Vec<u8>>,
    new: Option<Vec<u8>>,
}

fn ensure_parent_dir(root: &Path, path: &Path, created_dirs: &mut Vec<PathBuf>) -> Result<()> {
    let Some(parent) = path.parent() else {
        return Err(failure("INVALID_INPUT", "无效目标目录"));
    };
    if parent.exists() {
        return Ok(());
    }
    let rel = parent
        .strip_prefix(root)
        .map_err(|e| failure("INVALID_INPUT", e))?;
    let mut cursor = root.to_path_buf();
    for component in rel.components() {
        cursor.push(component);
        if !cursor.exists() {
            fs::create_dir(&cursor).map_err(|e| failure("IO", e))?;
            created_dirs.push(cursor.clone());
        }
    }
    Ok(())
}

fn transaction(
    runtime: &mut Runtime,
    root: &Path,
    changes: Vec<Change>,
    movement: Option<(&Path, &Path)>,
) -> Result<()> {
    let baseline = if Utc::now().timestamp_millis() - runtime.index.health.ran_at > 5000 {
        runtime.health(root, true)
    } else {
        runtime.index.health.clone()
    };
    if !baseline.validator_available {
        return Err(failure(
            "VALIDATOR_UNAVAILABLE",
            baseline.reason.unwrap_or_else(|| "无法校验".into()),
        ));
    }
    let known: HashSet<_> = baseline
        .issues
        .iter()
        .filter(|i| i.severity == "error")
        .collect();
    let catalog_path = root.join("90_System/catalog.md");
    let catalog_before = match fs::read(&catalog_path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(failure("IO", e)),
    };
    let mut committed = Vec::new();
    let mut created_dirs = Vec::new();
    let mut moved = false;
    let mut validated = false;
    let operation = (|| {
        for change in &changes {
            match (&change.old, &change.new) {
                (old, Some(new_bytes)) => {
                    if old.is_none() {
                        ensure_parent_dir(root, &change.path, &mut created_dirs)?;
                    }
                    atomic(&change.path, new_bytes, old.as_deref())?;
                    committed.push(change);
                }
                (Some(old_bytes), None) => {
                    if fs::read(&change.path).ok().as_deref() != Some(old_bytes.as_slice()) {
                        return Err(failure("STALE", "源文件已经被外部修改"));
                    }
                    fs::remove_file(&change.path).map_err(|e| failure("IO", e))?;
                    committed.push(change);
                }
                (None, None) => {}
            }
        }
        if let Some((from, to)) = movement {
            if to.exists() {
                return Err(failure("STALE", "目标发布目录已存在"));
            }
            let folder = from
                .strip_prefix(root)
                .map_err(|e| failure("INVALID_INPUT", e))?;
            let inventory = index::file_inventory(root).map_err(|e| failure("IO", e))?;
            let current: HashSet<PathBuf> = inventory
                .keys()
                .filter(|id| {
                    Path::new(id).starts_with(folder) && id.to_ascii_lowercase().ends_with(".md")
                })
                .map(|id| root.join(id))
                .collect();
            let expected: HashSet<_> = changes.iter().map(|change| change.path.clone()).collect();
            if current != expected
                || changes.iter().any(|change| {
                    change.new.as_deref() != fs::read(&change.path).ok().as_deref()
                })
            {
                return Err(failure("STALE", "包内稿件已被外部修改"));
            }
            fs::rename(from, to).map_err(|e| failure("IO", e))?;
            moved = true;
        }
        validated = true;
        let after = runtime.health(root, false);
        if !after.validator_available {
            return Err(failure(
                "VALIDATOR_UNAVAILABLE",
                after.reason.unwrap_or_default(),
            ));
        }
        let added: Vec<_> = after
            .issues
            .iter()
            .filter(|i| i.severity == "error" && !known.contains(i))
            .collect();
        if !added.is_empty() {
            return Err(
                json!({"code": "VALIDATION_REJECTED", "message": "本次写入新增校验错误", "issues": added}),
            );
        }
        refresh(runtime, root)?;
        runtime.index.health = after;
        Ok(())
    })();
    if let Err(cause) = operation {
        let restored = (|| {
            if moved {
                if let Some((from, to)) = movement {
                    if from.exists() {
                        return Err(failure("STALE", "草稿目录已被外部重建"));
                    }
                    fs::rename(to, from).map_err(|e| failure("IO", e))?;
                }
            }
            let mut conflicts = Vec::new();
            for change in committed.into_iter().rev() {
                let result = match (&change.old, &change.new) {
                    (Some(old), Some(new)) => atomic(&change.path, old, Some(new)),
                    (None, Some(new)) => {
                        if fs::read(&change.path).ok().as_deref() == Some(new.as_slice()) {
                            fs::remove_file(&change.path).map_err(|e| failure("IO", e))
                        } else {
                            Err(failure("STALE", "新文件已被外部修改"))
                        }
                    }
                    (Some(old), None) => atomic(&change.path, old, None),
                    (None, None) => Ok(()),
                };
                if let Err(error) = result {
                    conflicts.push(
                        json!({"path": change.path.strip_prefix(root).unwrap_or(&change.path), "error": error}),
                    );
                }
            }
            for dir in created_dirs.into_iter().rev() {
                let _ = fs::remove_dir(&dir);
            }
            if validated {
                let catalog_after = match fs::read(&catalog_path) {
                    Ok(bytes) => Some(bytes),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                    Err(e) => {
                        conflicts.push(json!({"path": "90_System/catalog.md", "error": failure("IO", e)}));
                        None
                    }
                };
                if catalog_after != catalog_before {
                    let restore_catalog = match (&catalog_before, &catalog_after) {
                        (Some(old), Some(cur)) => atomic(&catalog_path, old, Some(cur)),
                        (Some(old), None) => atomic(&catalog_path, old, None),
                        (None, Some(_)) => fs::remove_file(&catalog_path).map_err(|e| failure("IO", e)),
                        (None, None) => Ok(()),
                    };
                    if let Err(error) = restore_catalog {
                        conflicts.push(json!({"path": "90_System/catalog.md", "error": error}));
                    }
                }
                let restored = runtime.health(root, false);
                if !restored.validator_available {
                    return Err(failure(
                        "VALIDATOR_UNAVAILABLE",
                        restored.reason.unwrap_or_default(),
                    ));
                }
                refresh(runtime, root)?;
                runtime.index.health = restored;
            }
            if !conflicts.is_empty() {
                return Err(json!({"code": "ROLLBACK_FAILED", "conflicts": conflicts}));
            }
            Ok(())
        })();
        return match restored {
            Ok(()) => Err(cause),
            Err(rollback) => Err(
                json!({"code": "ROLLBACK_FAILED", "message": "写入失败，且无法完整恢复，请检查磁盘文件", "cause": cause, "rollback": rollback}),
            ),
        };
    }
    Ok(())
}

fn refresh(runtime: &mut Runtime, root: &Path) -> Result<()> {
    let inventory = index::inventory(root).map_err(|e| failure("IO", e))?;
    runtime
        .index
        .refresh(root, inventory)
        .map_err(|e| failure("IO", e))?;
    Ok(())
}

fn source(runtime: &Runtime, id: &str) -> Result<PathBuf> {
    if !runtime.index.notes.iter().any(|n| n.id == id) {
        return Err(failure("STALE", "该笔记已移动或删除"));
    }
    let v = runtime
        .settings
        .mounted
        .as_ref()
        .ok_or_else(|| failure("INVALID_INPUT", "知识库未挂载"))?;
    let p = index::confined(&v.root_path, id).map_err(|e| failure("STALE", e))?;
    if p != v.root_path.join(id) || !p.is_file() {
        return Err(failure("INVALID_INPUT", "笔记路径不可写"));
    }
    Ok(p)
}

fn expected(path: &Path, hash: &str) -> Result<Vec<u8>> {
    let bytes = fs::read(path).map_err(|e| failure("STALE", e))?;
    if index::sha(&bytes) != hash {
        return Err(failure("STALE", "内容已经被外部修改，请载入最新版"));
    }
    Ok(bytes)
}

fn load_expected_with_note(
    runtime: &mut Runtime,
    root: &Path,
    note_id: &str,
    path: &Path,
    expected_hash: &str,
) -> Result<Vec<u8>> {
    match expected(path, expected_hash) {
        Ok(old) => Ok(old),
        Err(mut stale) => {
            if refresh(runtime, root).is_ok() {
                runtime.index.health = runtime.health(root, true);
            }
            stale["note"] = json!(runtime.index.notes.iter().find(|n| n.id == note_id));
            Err(stale)
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fields {
    status: Option<String>,
    tags: Option<Vec<String>>,
    summary: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ZoneEditRole {
    Creation,
    Protected,
    ReadOnly,
}

pub(crate) fn zone_edit_role(note_id: &str) -> ZoneEditRole {
    if matches!(
        note_id,
        "90_System/catalog.md" | "AGENTS.md" | "CLAUDE.md"
    ) || note_id.starts_with("90_System/templates/")
    {
        return ZoneEditRole::ReadOnly;
    }
    if note_id.starts_with("30_Me/")
        || note_id.starts_with("40_Content/ideas/")
        || note_id.starts_with("40_Content/drafts/")
    {
        return ZoneEditRole::Creation;
    }
    ZoneEditRole::Protected
}

pub(crate) fn is_system_readonly_note(note_id: &str) -> bool {
    zone_edit_role(note_id) == ZoneEditRole::ReadOnly
}

pub fn update(
    runtime: &mut Runtime,
    vault_id: &str,
    note_id: &str,
    expected_hash: &str,
    fields: Fields,
) -> Result<Value> {
    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    if is_system_readonly_note(note_id) {
        return Err(failure("INVALID_INPUT", "系统只读文档不可修改元数据"));
    }
    let inbox = note_id.starts_with("00_Inbox/");
    let mut edits = BTreeMap::new();
    if let Some(status) = fields.status {
        let allowed = if inbox {
            status == "inbox"
        } else {
            matches!(status.as_str(), "seed" | "evergreen" | "archived")
        };
        if !allowed {
            return Err(failure("INVALID_INPUT", "状态不适用于此分区"));
        }
        edits.insert("status", Field::Scalar(status));
    }
    if let Some(tags) = fields.tags {
        if (!inbox && tags.is_empty())
            || tags.iter().any(|s| s.trim().is_empty() || !valid_text(s))
        {
            return Err(failure("INVALID_INPUT", "标签无效"));
        }
        edits.insert("tags", Field::List(tags));
    }
    if let Some(summary) = fields.summary {
        if (!inbox && summary.trim().is_empty()) || !valid_text(&summary) {
            return Err(failure("INVALID_INPUT", "摘要无效"));
        }
        edits.insert("summary", Field::Scalar(summary));
    }
    if edits.is_empty() {
        return Err(failure("INVALID_INPUT", "没有要保存的字段"));
    }
    edits.insert("updated", Field::Scalar(today()));
    let path = source(runtime, note_id)?;
    let old = load_expected_with_note(runtime, &root, note_id, &path, expected_hash)?;
    let new = edit(
        std::str::from_utf8(&old).map_err(|e| failure("INVALID_INPUT", e))?,
        edits,
    )?
    .into_bytes();
    transaction(
        runtime,
        &root,
        vec![Change {
            path,
            old: Some(old),
            new: Some(new),
        }],
        None,
    )?;
    super::reader::detail(&runtime.index, note_id).map_err(|e| failure("IO", e))
}

pub fn update_body(
    runtime: &mut Runtime,
    vault_id: &str,
    note_id: &str,
    expected_hash: &str,
    body_markdown: &str,
) -> Result<Value> {
    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    if is_system_readonly_note(note_id) {
        return Err(failure("INVALID_INPUT", "系统只读文档不可修改正文"));
    }
    let path = source(runtime, note_id)?;
    let old = load_expected_with_note(runtime, &root, note_id, &path, expected_hash)?;
    let original = std::str::from_utf8(&old).map_err(|e| failure("INVALID_INPUT", e))?;
    let new_text = if let Some((open, header, close, old_body)) = index::split_header(original) {
        let newline = if open.ends_with("\r\n") { "\r\n" } else { "\n" };
        let header_only = format!("{open}{header}{close}");
        let updated_header = edit(&header_only, BTreeMap::from([("updated", Field::Scalar(today()))]))?;
        let body = body_markdown.replace("\r\n", "\n").replace('\n', newline);
        if body.is_empty() {
            updated_header
        } else {
            let separator = if old_body.is_empty() || old_body.starts_with(newline) { newline } else { "" };
            let ending = if body.ends_with(newline) { "" } else { newline };
            format!("{updated_header}{separator}{body}{ending}")
        }
    } else {
        let newline = if original.contains("\r\n") { "\r\n" } else { "\n" };
        let body = body_markdown.replace("\r\n", "\n").replace('\n', newline);
        if !body.is_empty() && !body.ends_with(newline) { format!("{body}{newline}") } else { body }
    };
    transaction(
        runtime,
        &root,
        vec![Change {
            path,
            old: Some(old),
            new: Some(new_text.into_bytes()),
        }],
        None,
    )?;
    super::reader::detail(&runtime.index, note_id).map_err(|e| failure("IO", e))
}

pub(crate) fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub(crate) fn current_ym() -> String {
    Local::now().format("%Y-%m").to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Derived {
    kind: String,
    title: String,
    summary: String,
    tags: Vec<String>,
    related_note_ids: Vec<String>,
    angle: Option<String>,
    platforms: Option<Vec<String>>,
}

pub(crate) fn safe_name(title: &str) -> String {
    title
        .chars()
        .filter(|c| !c.is_control() && !"/\\#|[]^:*?\"<>".contains(*c))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(80)
        .collect()
}

fn known_stems(root: &Path) -> Result<HashSet<String>> {
    let inventory = index::file_inventory(root).map_err(|e| failure("IO", e))?;
    Ok(inventory
        .keys()
        .filter(|path| path.ends_with(".md"))
        .filter_map(|path| Path::new(path).file_stem()?.to_str().map(str::to_owned))
        .collect())
}

fn unique_path_with_stems(
    root: &Path,
    parent: &str,
    title: &str,
    with_date_prefix: bool,
    extra_stems: &mut HashSet<String>,
) -> Result<(String, PathBuf, String)> {
    let name = safe_name(title);
    if name.is_empty() {
        return Err(failure("INVALID_INPUT", "请输入有效标题"));
    }
    let folder = root.join(parent);
    if folder.exists() {
        let _ = index::confined(root, parent).map_err(|e| failure("INVALID_INPUT", e))?;
    }
    let known = known_stems(root)?;
    let base = if with_date_prefix {
        format!("{}-{name}", today())
    } else {
        name
    };
    for suffix in 1..=1000 {
        let stem = if suffix == 1 {
            base.clone()
        } else {
            format!("{base}-{suffix}")
        };
        if !known.contains(&stem) && !extra_stems.contains(&stem) {
            extra_stems.insert(stem.clone());
            let filename = format!("{stem}.md");
            return Ok((format!("{parent}/{filename}"), folder.join(filename), stem));
        }
    }
    Err(failure("INVALID_INPUT", "同名笔记过多"))
}

fn unique_path(root: &Path, parent: &str, title: &str) -> Result<(String, PathBuf)> {
    let mut extra = HashSet::new();
    let (id, path, _) = unique_path_with_stems(root, parent, title, true, &mut extra)?;
    Ok((id, path))
}

fn template(root: &Path, kind: &str, title: &str) -> Result<(String, String)> {
    if title.trim().is_empty() || !valid_text(title) {
        return Err(failure("INVALID_INPUT", "标题无效"));
    }
    let path = index::confined(root, &format!("90_System/templates/tpl-{kind}.md"))
        .map_err(|e| failure("INVALID_INPUT", e))?;
    let template = fs::read_to_string(path).map_err(|e| failure("IO", e))?;
    Ok((template.replace("{{date}}", &today()), title.into()))
}

pub fn derived(runtime: &mut Runtime, vault_id: &str, input: Derived) -> Result<Value> {
    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    let parent = match input.kind.as_str() {
        "thought" => "30_Me/thoughts",
        "idea" => "40_Content/ideas",
        _ => return Err(failure("INVALID_INPUT", "未知派生类型")),
    };
    if input.summary.trim().is_empty()
        || !valid_text(&input.summary)
        || input.tags.is_empty()
        || input
            .tags
            .iter()
            .any(|t| t.trim().is_empty() || !valid_text(t))
        || input.angle.as_ref().is_some_and(|a| !valid_text(a))
        || input
            .platforms
            .as_ref()
            .is_some_and(|p| p.iter().any(|x| !matches!(x.as_str(), "wechat" | "xhs")))
    {
        return Err(failure("INVALID_INPUT", "请检查摘要、标签、角度和平台"));
    }
    let (template, title) = template(&root, &input.kind, &input.title)?;
    let mut related = Vec::new();
    for id in input.related_note_ids {
        source(runtime, &id)?;
        let note = runtime
            .index
            .notes
            .iter()
            .find(|n| n.id == id)
            .ok_or_else(|| failure("STALE", "找不到关联笔记"))?;
        let link = format!("[[{}]]", note.stem);
        if !related.contains(&link) {
            related.push(link);
        }
    }
    let header = index::split_header(&template)
        .ok_or_else(|| failure("NO_FRONTMATTER", "模板缺少 Frontmatter"))?
        .1;
    for link in index::frontmatter(header).get("related").into_iter().flatten() {
        if !related.contains(link) {
            related.push(link.clone());
        }
    }
    let mut fields = BTreeMap::from([
        ("title", Field::Scalar(title.clone())),
        ("summary", Field::Scalar(input.summary)),
        ("tags", Field::List(input.tags)),
        ("related", Field::List(related)),
    ]);
    if input.kind == "idea" {
        if let Some(angle) = input.angle {
            fields.insert("angle", Field::Scalar(angle));
        }
        if let Some(platforms) = input.platforms {
            fields.insert("platforms", Field::List(platforms));
        }
    }
    let edited = edit(&template, fields)?;
    let (open, meta, close, body) =
        index::split_header(&edited).expect("edited template retains delimiters");
    let new = format!(
        "{open}{meta}{close}{}",
        body.replace("{{title}}", &title)
    )
    .into_bytes();
    let (id, path) = unique_path(&root, parent, &title)?;
    transaction(
        runtime,
        &root,
        vec![Change {
            path,
            old: None,
            new: Some(new),
        }],
        None,
    )?;
    Ok(json!({"noteId": id}))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftPackageInput {
    pub title: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub angle: Option<String>,
    pub related_note_ids: Vec<String>,
    pub source_note_ids: Option<Vec<String>>,
    pub wechat_body: Option<String>,
    pub xhs_body: Option<String>,
}

pub fn create_draft_package(
    runtime: &mut Runtime,
    vault_id: &str,
    input: DraftPackageInput,
) -> Result<Value> {
    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    let name = safe_name(&input.title);
    if name.is_empty()
        || input.summary.trim().is_empty()
        || !valid_text(&input.summary)
        || input.tags.is_empty()
        || input
            .tags
            .iter()
            .any(|t| t.trim().is_empty() || !valid_text(t))
    {
        return Err(failure("INVALID_INPUT", "请填写有效的选题标题、摘要和标签"));
    }

    let base_pkg = format!("{}-{name}", today());
    let mut pkg_rel = String::new();
    for suffix in 1..=200 {
        let dir_name = if suffix == 1 {
            base_pkg.clone()
        } else {
            format!("{base_pkg}-{suffix}")
        };
        let draft_candidate = format!("40_Content/drafts/{dir_name}");
        let pub_candidate = format!("40_Content/published/{dir_name}");
        if !root.join(&draft_candidate).exists() && !root.join(&pub_candidate).exists() {
            pkg_rel = draft_candidate;
            break;
        }
    }
    if pkg_rel.is_empty() {
        return Err(failure("INVALID_INPUT", "同名内容包过多"));
    }

    let mut related = Vec::new();
    for id in &input.related_note_ids {
        if let Some(note) = runtime.index.notes.iter().find(|n| &n.id == id) {
            let link = format!("[[{}]]", note.stem);
            if !related.contains(&link) {
                related.push(link);
            }
        }
    }
    if runtime
        .index
        .notes
        .iter()
        .any(|n| n.stem == "写作风格与平台规范")
    {
        let style_link = "[[写作风格与平台规范]]".to_string();
        if !related.contains(&style_link) {
            related.push(style_link);
        }
    }

    let mut sources = Vec::new();
    for id in input.source_note_ids.unwrap_or_default() {
        if let Some(note) = runtime.index.notes.iter().find(|n| n.id == id) {
            let link = format!("[[{}]]", note.stem);
            if !sources.contains(&link) {
                sources.push(link);
            }
        }
    }

    let render_platform = |kind: &str, platform: &str, extra_tag: &str, custom_body: Option<&str>| -> Result<Vec<u8>> {
        let (tpl, title) = template(&root, kind, &input.title)?;
        let mut tags = input.tags.clone();
        if !tags.iter().any(|t| t == extra_tag) {
            tags.push(extra_tag.to_string());
        }
        let mut fields = BTreeMap::from([
            ("title", Field::Scalar(title.clone())),
            ("summary", Field::Scalar(input.summary.clone())),
            ("tags", Field::List(tags)),
            ("platforms", Field::List(vec![platform.to_string()])),
            ("sources", Field::List(sources.clone())),
            ("related", Field::List(related.clone())),
        ]);
        if let Some(angle) = &input.angle {
            if !angle.trim().is_empty() && valid_text(angle) {
                fields.insert("angle", Field::Scalar(angle.trim().to_string()));
            }
        }
        let edited = edit(&tpl, fields)?;
        let (open, meta, close, default_body) =
            index::split_header(&edited).expect("edited template retains delimiters");
        let body = match custom_body {
            Some(b) if !b.trim().is_empty() => format!("\n{}\n", b.trim()),
            _ => default_body.replace("{{title}}", &title),
        };
        Ok(format!("{open}{meta}{close}{body}").into_bytes())
    };

    let wechat_id = format!("{pkg_rel}/wechat.md");
    let xhs_id = format!("{pkg_rel}/xhs.md");
    let wechat_bytes = render_platform(
        "wechat",
        "wechat",
        "创作/公众号",
        input.wechat_body.as_deref(),
    )?;
    let xhs_bytes = render_platform("xhs", "xhs", "创作/小红书", input.xhs_body.as_deref())?;

    let assets_dir = root.join(&pkg_rel).join("assets");
    let changes = vec![
        Change {
            path: root.join(&wechat_id),
            old: None,
            new: Some(wechat_bytes),
        },
        Change {
            path: root.join(&xhs_id),
            old: None,
            new: Some(xhs_bytes),
        },
    ];
    transaction(runtime, &root, changes, None)?;
    let _ = fs::create_dir_all(&assets_dir);
    Ok(json!({
        "packageKey": pkg_rel,
        "wechatId": wechat_id,
        "xhsId": xhs_id,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriageDistillCardInput {
    pub enabled: bool,
    pub kind: String, // "concept" | "playbook" | "case"
    pub title: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub moc_id: String,
    pub body_markdown: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriageDerivedOutputInput {
    pub enabled: bool,
    pub kind: String, // "thought" | "idea"
    pub title: String,
    pub summary: String,
    pub angle: Option<String>,
    pub platforms: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriageDecisionInput {
    pub source_note_id: String,
    pub expected_hash: String,
    pub action: String, // "keep_source" | "distill_knowledge" | "archive" | "keep_inbox"
    pub target_folder: String,
    pub title: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub status: String,
    #[serde(default)]
    pub related: Vec<String>,
    #[serde(default)]
    pub distill_cards: Vec<TriageDistillCardInput>,
    pub derived_output: Option<TriageDerivedOutputInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteTriagePlanInput {
    pub decisions: Vec<TriageDecisionInput>,
}

pub fn execute_triage_plan(
    runtime: &mut Runtime,
    vault_id: &str,
    input: ExecuteTriagePlanInput,
) -> Result<Value> {
    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    if input.decisions.is_empty() {
        return Err(failure("INVALID_INPUT", "至少需要一条审批决策"));
    }

    let mut seen_sources = HashSet::new();
    let mut extra_stems = HashSet::new();
    let mut changes: Vec<Change> = Vec::new();
    let mut moc_additions: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mut moved_notes: Vec<String> = Vec::new();
    let mut created_cards: Vec<String> = Vec::new();
    let mut created_outputs: Vec<String> = Vec::new();

    let default_moc = runtime
        .index
        .notes
        .iter()
        .find(|n| n.id == "20_Knowledge/moc/知识库总览-MOC.md")
        .or_else(|| {
            runtime
                .index
                .notes
                .iter()
                .find(|n| n.id.starts_with("20_Knowledge/moc/"))
        })
        .map(|n| (n.id.clone(), n.stem.clone()));

    for decision in input.decisions {
        if !decision.source_note_id.starts_with("00_Inbox/") {
            return Err(failure("INVALID_INPUT", "仅支持对 00_Inbox 中的笔记执行入库审批"));
        }
        if !seen_sources.insert(decision.source_note_id.clone()) {
            return Err(failure("INVALID_INPUT", "同一批次包含重复的待审批笔记"));
        }
        let src_path = source(runtime, &decision.source_note_id)?;
        let old_bytes = load_expected_with_note(
            runtime,
            &root,
            &decision.source_note_id,
            &src_path,
            &decision.expected_hash,
        )?;
        let old_text = std::str::from_utf8(&old_bytes)
            .map_err(|e| failure("INVALID_INPUT", e))?
            .to_string();

        if decision.action == "keep_inbox" {
            continue;
        }

        if decision.action == "archive" {
            let fname = Path::new(&decision.source_note_id)
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| failure("INVALID_INPUT", "无效文件名"))?;
            let mut archive_rel = format!("90_System/archive/{fname}");
            if root.join(&archive_rel).exists()
                || changes.iter().any(|c| c.path == root.join(&archive_rel))
            {
                let stem = Path::new(fname)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("archive");
                archive_rel = format!("90_System/archive/{stem}-{}.md", today());
            }
            let orig_note = runtime
                .index
                .notes
                .iter()
                .find(|n| n.id == decision.source_note_id);
            let archive_title = if !decision.title.trim().is_empty() && valid_text(&decision.title)
            {
                decision.title.trim().to_string()
            } else {
                orig_note
                    .map(|n| n.title.clone())
                    .filter(|t| !t.trim().is_empty() && valid_text(t))
                    .unwrap_or_else(|| {
                        Path::new(fname)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("归档笔记")
                            .to_string()
                    })
            };
            let archive_summary =
                if !decision.summary.trim().is_empty() && valid_text(&decision.summary) {
                    decision.summary.trim().to_string()
                } else {
                    orig_note
                        .filter(|n| !n.summary_is_fallback && !n.summary.trim().is_empty())
                        .map(|n| n.summary.clone())
                        .unwrap_or_else(|| "从收件箱淘汰归档。".to_string())
                };
            let archive_tags = if !decision.tags.is_empty()
                && decision.tags.iter().all(|t| !t.trim().is_empty() && valid_text(t))
            {
                decision.tags.clone()
            } else if let Some(existing) = orig_note.filter(|n| !n.tags.is_empty()) {
                existing.tags.clone()
            } else {
                vec!["系统/归档".to_string()]
            };
            let created_date = orig_note
                .map(|n| n.created.as_str())
                .filter(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok())
                .unwrap_or(&today())
                .to_string();

            let archived_text = if index::split_header(&old_text).is_some() {
                edit(
                    &old_text,
                    BTreeMap::from([
                        ("title", Field::Scalar(archive_title)),
                        ("status", Field::Scalar("archived".into())),
                        ("tags", Field::List(archive_tags)),
                        ("summary", Field::Scalar(archive_summary)),
                        ("created", Field::Scalar(created_date)),
                        ("updated", Field::Scalar(today())),
                    ]),
                )?
            } else {
                let (tpl, _) = template(&root, "inbox", &archive_title)?;
                let edited = edit(
                    &tpl,
                    BTreeMap::from([
                        ("title", Field::Scalar(archive_title)),
                        ("status", Field::Scalar("archived".into())),
                        ("tags", Field::List(archive_tags)),
                        ("summary", Field::Scalar(archive_summary)),
                        ("created", Field::Scalar(created_date)),
                        ("updated", Field::Scalar(today())),
                    ]),
                )?;
                let (open, meta, close, _body) =
                    index::split_header(&edited).expect("edited template retains delimiters");
                format!("{open}{meta}{close}\n{}\n", old_text.trim())
            };
            changes.push(Change {
                path: root.join(&archive_rel),
                old: None,
                new: Some(archived_text.into_bytes()),
            });
            changes.push(Change {
                path: src_path,
                old: Some(old_bytes),
                new: None,
            });
            moved_notes.push(archive_rel);
            continue;
        }

        if !matches!(
            decision.action.as_str(),
            "keep_source" | "distill_knowledge"
        ) {
            return Err(failure("INVALID_INPUT", "未知的审批动作"));
        }
        if !matches!(
            decision.target_folder.as_str(),
            "10_Sources/articles" | "10_Sources/books" | "10_Sources/media"
        ) {
            return Err(failure(
                "INVALID_INPUT",
                "素材归档目标必须是 10_Sources/articles、books 或 media",
            ));
        }
        if decision.title.trim().is_empty()
            || !valid_text(&decision.title)
            || decision.summary.trim().is_empty()
            || !valid_text(&decision.summary)
            || decision.tags.is_empty()
            || decision
                .tags
                .iter()
                .any(|t| t.trim().is_empty() || !valid_text(t))
            || !matches!(decision.status.as_str(), "seed" | "evergreen")
        {
            return Err(failure("INVALID_INPUT", "归档素材必须包含有效标题、摘要、标签与状态"));
        }

        let (dest_id, dest_path, moved_stem) = unique_path_with_stems(
            &root,
            &decision.target_folder,
            &decision.title,
            true,
            &mut extra_stems,
        )?;
        let clean_tags: Vec<String> = decision
            .tags
            .iter()
            .filter(|t| t.as_str() != "待整理")
            .cloned()
            .collect();
        let final_tags = if clean_tags.is_empty() {
            decision.tags.clone()
        } else {
            clean_tags
        };

        let mut related_links = Vec::new();
        for item in &decision.related {
            let formatted = if item.starts_with("[[") {
                item.clone()
            } else if let Some(note) = runtime.index.notes.iter().find(|n| &n.id == item) {
                format!("[[{}]]", note.stem)
            } else {
                continue;
            };
            if !related_links.contains(&formatted) {
                related_links.push(formatted);
            }
        }

        let upgraded_source = if index::split_header(&old_text).is_some() {
            let orig_note = runtime
                .index
                .notes
                .iter()
                .find(|n| n.id == decision.source_note_id);
            let created_date = orig_note
                .map(|n| n.created.as_str())
                .filter(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok())
                .unwrap_or(&today())
                .to_string();
            let mut edits = BTreeMap::from([
                ("title", Field::Scalar(decision.title.clone())),
                ("type", Field::Scalar("source".into())),
                ("status", Field::Scalar(decision.status.clone())),
                ("tags", Field::List(final_tags.clone())),
                ("summary", Field::Scalar(decision.summary.clone())),
                ("created", Field::Scalar(created_date)),
                ("updated", Field::Scalar(today())),
            ]);
            if !related_links.is_empty() {
                edits.insert("related", Field::List(related_links.clone()));
            }
            edit(&old_text, edits)?
        } else {
            let (tpl, title) = template(&root, "source", &decision.title)?;
            let edited = edit(
                &tpl,
                BTreeMap::from([
                    ("title", Field::Scalar(title)),
                    ("type", Field::Scalar("source".into())),
                    ("status", Field::Scalar(decision.status.clone())),
                    ("tags", Field::List(final_tags.clone())),
                    ("summary", Field::Scalar(decision.summary.clone())),
                    ("sources", Field::List(vec![])),
                    ("related", Field::List(related_links.clone())),
                ]),
            )?;
            let (open, meta, close, _body) =
                index::split_header(&edited).expect("edited template retains delimiters");
            format!("{open}{meta}{close}\n{}\n", old_text.trim())
        };

        changes.push(Change {
            path: dest_path,
            old: None,
            new: Some(upgraded_source.into_bytes()),
        });
        changes.push(Change {
            path: src_path,
            old: Some(old_bytes),
            new: None,
        });
        moved_notes.push(dest_id.clone());

        let mut card_stems = Vec::new();
        if decision.action == "distill_knowledge" {
            for card in &decision.distill_cards {
                if !card.enabled {
                    continue;
                }
                let card_dir = match card.kind.as_str() {
                    "concept" => "20_Knowledge/concepts",
                    "playbook" => "20_Knowledge/playbooks",
                    "case" => "20_Knowledge/cases",
                    _ => return Err(failure("INVALID_INPUT", "未知知识卡类型")),
                };
                if card.title.trim().is_empty()
                    || !valid_text(&card.title)
                    || card.summary.trim().is_empty()
                    || !valid_text(&card.summary)
                    || card.tags.is_empty()
                    || card.tags.iter().any(|t| t.trim().is_empty() || !valid_text(t))
                {
                    return Err(failure("INVALID_INPUT", "拆解知识卡必须包含有效标题、摘要和标签"));
                }
                let (moc_id, moc_stem) = runtime
                    .index
                    .notes
                    .iter()
                    .find(|n| n.id == card.moc_id && n.id.starts_with("20_Knowledge/moc/"))
                    .map(|n| (n.id.clone(), n.stem.clone()))
                    .or_else(|| default_moc.clone())
                    .ok_or_else(|| failure("INVALID_INPUT", "缺少有效的 MOC 导航卡"))?;

                let (card_id, card_path, card_stem) = unique_path_with_stems(
                    &root,
                    card_dir,
                    &card.title,
                    false,
                    &mut extra_stems,
                )?;
                let (tpl, card_title) = template(&root, "knowledge", &card.title)?;
                let edited = edit(
                    &tpl,
                    BTreeMap::from([
                        ("title", Field::Scalar(card_title.clone())),
                        ("type", Field::Scalar(card.kind.clone())),
                        ("status", Field::Scalar("seed".into())),
                        ("tags", Field::List(card.tags.clone())),
                        ("summary", Field::Scalar(card.summary.clone())),
                        ("sources", Field::List(vec![format!("[[{moved_stem}]]")])),
                        ("related", Field::List(vec![format!("[[{moc_stem}]]")])),
                    ]),
                )?;
                let (open, meta, close, tpl_body) =
                    index::split_header(&edited).expect("edited template retains delimiters");
                let body = if card.body_markdown.trim().is_empty() {
                    tpl_body.replace("{{title}}", &card_title)
                } else {
                    format!(
                        "\n{}\n\n## 延伸关联\n\n- 来源：[[{moved_stem}]]\n- 所属地图：[[{moc_stem}]]\n",
                        card.body_markdown.trim()
                    )
                };
                changes.push(Change {
                    path: card_path,
                    old: None,
                    new: Some(format!("{open}{meta}{close}{body}").into_bytes()),
                });
                moc_additions
                    .entry(moc_id)
                    .or_default()
                    .push((card_stem.clone(), card.summary.clone()));
                card_stems.push(card_stem);
                created_cards.push(card_id);
            }
        }

        if let Some(derived_out) = &decision.derived_output {
            if derived_out.enabled {
                if derived_out.title.trim().is_empty()
                    || !valid_text(&derived_out.title)
                    || derived_out.summary.trim().is_empty()
                    || !valid_text(&derived_out.summary)
                    || derived_out.angle.as_ref().is_some_and(|a| !valid_text(a))
                    || derived_out
                        .platforms
                        .as_ref()
                        .is_some_and(|p| p.iter().any(|x| !matches!(x.as_str(), "wechat" | "xhs")))
                {
                    return Err(failure(
                        "INVALID_INPUT",
                        "衍生笔记必须包含有效标题、摘要，且角度与平台格式合法",
                    ));
                }
                let out_dir = match derived_out.kind.as_str() {
                    "thought" => "30_Me/thoughts",
                    "idea" => "40_Content/ideas",
                    _ => return Err(failure("INVALID_INPUT", "未知衍生笔记类型")),
                };
                let (out_id, out_path, _) = unique_path_with_stems(
                    &root,
                    out_dir,
                    &derived_out.title,
                    true,
                    &mut extra_stems,
                )?;
                let (tpl, out_title) = template(&root, &derived_out.kind, &derived_out.title)?;
                let mut out_related = vec![format!("[[{moved_stem}]]")];
                for c_stem in &card_stems {
                    out_related.push(format!("[[{c_stem}]]"));
                }
                let mut fields = BTreeMap::from([
                    ("title", Field::Scalar(out_title.clone())),
                    ("summary", Field::Scalar(derived_out.summary.clone())),
                    ("tags", Field::List(final_tags.clone())),
                    ("related", Field::List(out_related)),
                ]);
                if derived_out.kind == "idea" {
                    if let Some(angle) = &derived_out.angle {
                        fields.insert("angle", Field::Scalar(angle.clone()));
                    }
                    if let Some(platforms) = &derived_out.platforms {
                        fields.insert("platforms", Field::List(platforms.clone()));
                    }
                }
                let edited = edit(&tpl, fields)?;
                let (open, meta, close, tpl_body) =
                    index::split_header(&edited).expect("edited template retains delimiters");
                let new_bytes = format!(
                    "{open}{meta}{close}{}",
                    tpl_body.replace("{{title}}", &out_title)
                )
                .into_bytes();
                changes.push(Change {
                    path: out_path,
                    old: None,
                    new: Some(new_bytes),
                });
                created_outputs.push(out_id);
            }
        }
    }

    for (moc_id, entries) in moc_additions {
        let moc_path = source(runtime, &moc_id)?;
        let old_bytes = fs::read(&moc_path).map_err(|e| failure("IO", e))?;
        let old_text =
            std::str::from_utf8(&old_bytes).map_err(|e| failure("INVALID_INPUT", e))?;
        let mut updated_moc = if index::split_header(old_text).is_some() {
            edit(
                old_text,
                BTreeMap::from([("updated", Field::Scalar(today()))]),
            )?
        } else {
            old_text.to_string()
        };
        for (card_stem, summary) in entries {
            let link = format!("[[{card_stem}]]");
            if !updated_moc.contains(&link) {
                if !updated_moc.ends_with('\n') {
                    updated_moc.push('\n');
                }
                updated_moc.push_str(&format!("- {link} — {summary}\n"));
            }
        }
        changes.push(Change {
            path: moc_path,
            old: Some(old_bytes),
            new: Some(updated_moc.into_bytes()),
        });
    }

    if changes.is_empty() {
        return Ok(json!({
            "movedNotes": [],
            "createdCards": [],
            "createdOutputs": [],
        }));
    }

    transaction(runtime, &root, changes, None)?;
    Ok(json!({
        "movedNotes": moved_notes,
        "createdCards": created_cards,
        "createdOutputs": created_outputs,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedAssetInput {
    pub filename: String,
    pub base64_data: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedCaptureInput {
    pub filename: String,
    pub markdown: String,
    pub source_url: Option<String>,
    #[serde(default)]
    pub assets: Vec<ExtractedAssetInput>,
    #[serde(default)]
    pub force: bool,
}

pub fn save_extracted_capture(
    runtime: &mut Runtime,
    vault_id: &str,
    input: ExtractedCaptureInput,
) -> Result<Value> {
    const MAX_CAPTURE_ASSETS: usize = 64;
    const MAX_CAPTURE_ASSET_BYTES: usize = 25 * 1024 * 1024;

    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    if input.assets.len() > MAX_CAPTURE_ASSETS {
        return Err(failure("INVALID_INPUT", "单次提取附件数量超过上限（最多 64 个）"));
    }
    if !input.force {
        if let Some(url) = input.source_url.as_deref().filter(|u| !u.trim().is_empty()) {
            if let Some(existing) = runtime.index.notes.iter().find(|note| {
                (note.zone == "00_Inbox" || note.zone == "10_Sources")
                    && (note.raw_sources.iter().any(|s| s.contains(url)) || note.body.contains(url))
            }) {
                return Ok(json!({"kind": "DUPLICATE", "noteId": existing.id}));
            }
        }
    }

    let stem_raw = Path::new(&input.filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let clean_stem = safe_name(stem_raw).trim_matches('.').trim().to_string();
    if clean_stem.is_empty() {
        return Err(failure("INVALID_INPUT", "提取包文件名无效"));
    }

    let force_existing_rel = format!("00_Inbox/{clean_stem}.md");
    let (note_rel, abs_note, _note_stem, old_note) =
        if input.force && root.join(&force_existing_rel).is_file() {
            let abs = root.join(&force_existing_rel);
            let old = fs::read(&abs).ok();
            (force_existing_rel, abs, clean_stem, old)
        } else {
            let mut extra_stems = HashSet::new();
            let (rel, abs, stem) =
                unique_path_with_stems(&root, "00_Inbox", &clean_stem, false, &mut extra_stems)?;
            (rel, abs, stem, None)
        };

    let ym = current_ym();
    let asset_dir = format!("90_System/assets/{ym}");
    let mut changes: Vec<Change> = Vec::new();
    let mut markdown = input.markdown;
    let mut seen_assets: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut planned_asset_paths: HashSet<PathBuf> = HashSet::new();

    for asset in input.assets {
        let fname = Path::new(&asset.filename)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| {
                *s == asset.filename && !s.is_empty() && !s.starts_with('.') && valid_text(s)
            })
            .ok_or_else(|| failure("INVALID_INPUT", "无效资源文件名"))?;
        if super::protocol::mime(fname).is_none() {
            return Err(failure("INVALID_INPUT", format!("不支持的附件格式：{fname}")));
        }
        let bytes = super::base64::decode_base64(&asset.base64_data)
            .map_err(|e| failure("INVALID_INPUT", e))?;
        if bytes.len() > MAX_CAPTURE_ASSET_BYTES {
            return Err(failure(
                "INVALID_INPUT",
                format!("附件体积超过 25MB 限制：{fname}"),
            ));
        }
        if let Some(prev_bytes) = seen_assets.get(fname) {
            if prev_bytes == &bytes {
                continue;
            }
            return Err(failure("INVALID_INPUT", format!("附件文件名重复：{fname}")));
        }
        seen_assets.insert(fname.to_string(), bytes.clone());

        let hash8 = &super::index::sha(&bytes)[..8];
        let mut target_fname = format!("{hash8}-{fname}");
        let mut rel_asset = format!("{asset_dir}/{target_fname}");
        let mut abs_asset = root.join(&rel_asset);
        let mut existing_disk = fs::read(&abs_asset).ok();
        let mut skip_write = false;

        if let Some(ref on_disk) = existing_disk {
            if on_disk == &bytes {
                skip_write = true;
            } else {
                let asset_stem = Path::new(fname)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("asset");
                let ext = Path::new(fname)
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                let mut suffix = 2usize;
                loop {
                    let candidate_name = if ext.is_empty() {
                        format!("{hash8}-{asset_stem}-{suffix}")
                    } else {
                        format!("{hash8}-{asset_stem}-{suffix}.{ext}")
                    };
                    let candidate_rel = format!("{asset_dir}/{candidate_name}");
                    let candidate_abs = root.join(&candidate_rel);
                    let disk_match = fs::read(&candidate_abs).ok();
                    if disk_match.as_deref() == Some(bytes.as_slice()) {
                        target_fname = candidate_name;
                        rel_asset = candidate_rel;
                        abs_asset = candidate_abs;
                        skip_write = true;
                        break;
                    }
                    if disk_match.is_none() && !planned_asset_paths.contains(&candidate_abs) {
                        target_fname = candidate_name;
                        rel_asset = candidate_rel;
                        abs_asset = candidate_abs;
                        existing_disk = None;
                        break;
                    }
                    suffix += 1;
                }
            }
        }
        let _ = target_fname;

        if !skip_write && planned_asset_paths.insert(abs_asset.clone()) {
            changes.push(Change {
                path: abs_asset,
                old: existing_disk,
                new: Some(bytes),
            });
        }
        markdown = markdown
            .replace(&format!("![[assets/{fname}"), &format!("![[{rel_asset}"))
            .replace(&format!("(assets/{fname})"), &format!("({rel_asset})"));
    }

    changes.push(Change {
        path: abs_note,
        old: old_note,
        new: Some(markdown.into_bytes()),
    });

    transaction(runtime, &root, changes, None)?;
    Ok(json!({
        "kind": "CREATED",
        "noteId": note_rel,
    }))
}

pub fn inbox(
    runtime: &mut Runtime,
    vault_id: &str,
    input: &str,
    tags: Vec<String>,
) -> Result<Value> {
    let root = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .root_path
        .clone();
    if input.trim().is_empty() || tags.iter().any(|t| t.trim().is_empty() || !valid_text(t)) {
        return Err(failure("INVALID_INPUT", "请输入闪念及有效标签"));
    }
    let title: String = input
        .trim_start()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .take(30)
        .collect();
    let (template, title) = template(&root, "inbox", &title)?;
    let mut fields = BTreeMap::from([("title", Field::Scalar(title.clone()))]);
    if !tags.is_empty() {
        let mut all = vec!["待整理".into()];
        for tag in tags {
            if !all.contains(&tag) {
                all.push(tag);
            }
        }
        fields.insert("tags", Field::List(all));
    }
    let edited = edit(&template, fields)?;
    let (open, header, close, body) =
        index::split_header(&edited).expect("edited template retains delimiters");
    let new = format!(
        "{open}{header}{close}{}\n\n{input}\n",
        body.replace("{{title}}", &title)
            .trim_end()
            .trim_end_matches('-')
            .trim_end()
    )
    .into_bytes();
    let (id, path) = unique_path(&root, "00_Inbox", &title)?;
    transaction(
        runtime,
        &root,
        vec![Change {
            path,
            old: None,
            new: Some(new),
        }],
        None,
    )?;
    Ok(json!({"noteId": id}))
}

pub fn publish(
    runtime: &mut Runtime,
    vault_id: &str,
    key: &str,
    hashes: BTreeMap<String, String>,
    date: &str,
    url: &str,
) -> Result<Value> {
    let vault = runtime
        .mounted(vault_id)
        .map_err(|e| failure("INVALID_INPUT", e))?
        .clone();
    let Some(stem) = key
        .strip_prefix("40_Content/drafts/")
        .filter(|s| !s.contains('/') && !s.is_empty())
    else {
        return Err(failure("INVALID_INPUT", "请选择草稿内容包"));
    };
    if NaiveDate::parse_from_str(date, "%Y-%m-%d").is_err()
        || !tauri::Url::parse(url).is_ok_and(|parsed| matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some())
        || !valid_text(url)
    {
        return Err(failure("INVALID_INPUT", "发布日期或 URL 无效"));
    }
    let from = index::confined(&vault.root_path, key).map_err(|e| failure("STALE", e))?;
    let to = index::confined(&vault.root_path, "40_Content/published")
        .map_err(|e| failure("INVALID_INPUT", e))?
        .join(stem);
    if to.exists() {
        return Err(failure("STALE", "同名发布内容包已存在"));
    }
    let inventory = index::file_inventory(&vault.root_path).map_err(|e| failure("IO", e))?;
    let ids: Vec<_> = inventory
        .keys()
        .filter(|id| {
            id.starts_with(&format!("{key}/")) && id.to_ascii_lowercase().ends_with(".md")
        })
        .collect();
    if ids.is_empty()
        || ids.len() != hashes.len()
        || !ids.iter().all(|id| hashes.contains_key(*id))
    {
        return Err(failure("STALE", "包内文件列表已变化"));
    }
    let mut changes = Vec::new();
    for id in &ids {
        let path = source(runtime, id)?;
        let old = expected(&path, &hashes[*id])?;
        let new = edit(
            std::str::from_utf8(&old).map_err(|e| failure("INVALID_INPUT", e))?,
            BTreeMap::from([
                ("type", Field::Scalar("published".into())),
                ("status", Field::Scalar("evergreen".into())),
                ("published_at", Field::Scalar(date.into())),
                ("published_url", Field::Scalar(url.into())),
                ("updated", Field::Scalar(today())),
            ]),
        )?
        .into_bytes();
        changes.push(Change {
            path,
            old: Some(old),
            new: Some(new),
        });
    }
    transaction(runtime, &vault.root_path, changes, Some((&from, &to)))?;
    Ok(json!({
        "moved": ids
            .into_iter()
            .map(|id| (id, id.replacen("/drafts/", "/published/", 1)))
            .collect::<BTreeMap<_, _>>()
    }))
}

pub fn text_error(value: Value) -> String {
    value
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| value.to_string())
}
