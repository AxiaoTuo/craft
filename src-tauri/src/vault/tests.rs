use super::*;
use std::process::Command;

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        fn copy(from: &Path, to: &Path) {
            fs::create_dir_all(to).unwrap();
            for entry in fs::read_dir(from).unwrap().map(Result::unwrap) {
                let dest = to.join(entry.file_name());
                if entry.file_type().unwrap().is_dir() {
                    copy(&entry.path(), &dest);
                } else {
                    fs::copy(entry.path(), dest).unwrap();
                }
            }
        }
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/blog-notes");
        let root = std::env::temp_dir().join(format!("xt-vault-test-{}", uuid::Uuid::new_v4()));
        copy(&source, &root);
        Self(root.canonicalize().unwrap())
    }

    fn runtime(&self) -> Runtime {
        let profile = profile(&self.0).unwrap();
        let mut runtime = Runtime {
            config: self.0.join(".vaults_config.json"),
            settings: Settings {
                mounted: Some(profile),
                ..Settings::default()
            },
            index: Index::default(),
            login_path: fallback_path(),
            capture: None,
        };
        runtime.index.refresh(&self.0, index::inventory(&self.0).unwrap()).unwrap();
        runtime
    }

    fn script(&self, args: &[&str]) -> Option<std::process::Output> {
        match Command::new("python3").arg(self.0.join(health::VALIDATOR)).args(args)
            .env("PATH", fallback_path()).current_dir(&self.0).output()
        {
            Ok(output) => Some(output),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                eprintln!("python3 is unavailable, skipping validator integration test");
                None
            }
            Err(err) => panic!("python3 could not start: {err}"),
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

const GOLD: &str = "20_Knowledge/playbooks/AI视觉去廉价感四步管线.md";

#[test]
fn snapshot_tracks_empty_folders_without_changing_note_paths() {
    let fixture = Fixture::new();
    let mut runtime = fixture.runtime();
    let folder = "20_Knowledge/concepts/空目录";
    fs::create_dir(fixture.0.join(folder)).unwrap();
    fs::create_dir(fixture.0.join("20_Knowledge/.hidden")).unwrap();

    let inventory = index::inventory(&fixture.0).unwrap();
    assert_eq!(inventory.files, runtime.index.files);
    assert!(runtime.index.refresh(&fixture.0, inventory).unwrap().is_empty());
    let vault = runtime.settings.mounted.as_ref().unwrap();
    let snapshot = runtime.index.snapshot(vault);
    let folders = snapshot["folderPaths"].as_array().unwrap();
    assert!(folders.contains(&json!(folder)));
    assert!(!folders.contains(&json!("20_Knowledge/.hidden")));
    assert!(runtime.index.notes.iter().any(|note| note.id == GOLD));

    fs::remove_dir(fixture.0.join(folder)).unwrap();
    runtime.index.refresh(&fixture.0, index::inventory(&fixture.0).unwrap()).unwrap();
    assert!(!runtime.index.folder_paths.contains(folder));
}

#[test]
fn nine_note_profile_agrees_with_validator_and_has_one_goldmine() {
    let fixture = Fixture::new();
    let runtime = fixture.runtime();
    let notes = &runtime.index.notes;
    let snapshot = runtime.index.snapshot(runtime.settings.mounted.as_ref().unwrap());
    assert_eq!(snapshot["zoneCounts"]["20_Knowledge"], 3);
    assert_eq!(notes.iter().filter(|note| note.id != "90_System/catalog.md").count(), 9);
    assert_eq!(notes.iter().filter(|note| note.is_untapped_goldmine).map(|note| note.id.as_str()).collect::<Vec<_>>(), vec![GOLD]);
    assert!(notes.iter().filter(|note| note.sub_zone == "moc" || note.sub_zone == "profile")
        .all(|note| note.role == "context"));
    assert_eq!(snapshot["queues"]["ideasToDraft"].as_array().unwrap().len(), 1);
    let catalog = fs::read(fixture.0.join("90_System/catalog.md")).unwrap();
    let Some(output) = fixture.script(&["--check", "--json"]) else { return };
    assert_eq!(output.status.code(), Some(0), "{}", String::from_utf8_lossy(&output.stderr));
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["counts"]["notes"], 9);
    for note in notes.iter().filter(|note| note.role == "content") {
        assert_eq!(report["links"][&note.id], json!(note.outgoing), "{}", note.id);
    }
    assert_eq!(catalog, fs::read(fixture.0.join("90_System/catalog.md")).unwrap());
}

#[test]
fn validator_keeps_exit_codes_and_reports_note_paths() {
    let fixture = Fixture::new();
    let inbox = fixture.0.join("00_Inbox/无日期.md");
    fs::write(inbox, "[[缺失笔记]]").unwrap();
    let Some(warning) = fixture.script(&["--check", "--json"]) else { return };
    assert_eq!(warning.status.code(), Some(0));
    let warning: Value = serde_json::from_slice(&warning.stdout).unwrap();
    assert!(warning["issues"].as_array().unwrap().iter().all(|issue| issue["severity"] == "warning"));
    let old = fs::read_to_string(fixture.0.join(GOLD)).unwrap();
    fs::write(fixture.0.join(GOLD), old + "\n[[缺失笔记]]").unwrap();
    let error = fixture.script(&["--check", "--json"]).unwrap();
    let normal = fixture.script(&["--check"]).unwrap();
    assert_eq!(error.status.code(), normal.status.code());
    assert_eq!(error.status.code(), Some(1));
    let report: Value = serde_json::from_slice(&error.stdout).unwrap();
    assert!(report["issues"].as_array().unwrap().iter().any(|i| i["path"] == GOLD && i["code"] == "LINK" && i["severity"] == "error"));
    assert!(String::from_utf8_lossy(&normal.stdout).contains("1 error(s)"));
}

#[test]
fn metadata_write_preserves_body_and_rejects_an_external_edit() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() { return; }
    let path = fixture.0.join(GOLD);
    let original = fs::read_to_string(&path).unwrap().replace("tags: [样本/主题]", "tags: # 分类\n  - 样本/主题 # 原标签备注\n  # 标签组\n  - 旧标签").replace('\n', "\r\n");
    fs::write(&path, &original).unwrap();
    let mut runtime = fixture.runtime();
    let fields = serde_json::from_value(json!({"status": "seed", "tags": ["测试/标签"], "summary": "标签: 值 #说明"})).unwrap();
    writer::update(&mut runtime, VAULT_ID, GOLD, &index::sha(original.as_bytes()), fields).unwrap();
    let updated = fs::read_to_string(&path).unwrap();
    assert!(updated.contains("tags: # 分类\r\n  - 测试/标签\r\n"));
    assert!(updated.contains("  # 原标签备注\r\n  # 标签组\r\n"));
    assert_eq!(index::frontmatter(index::split_header(&updated).unwrap().1)["tags"], vec!["测试/标签"]);
    assert!(updated.contains("summary: \"标签: 值 #说明\"\r\n"));
    assert!(updated.contains("  - \"[[知识库总览-MOC]]\"\r\n"));
    assert_eq!(index::split_header(&original).unwrap().3, index::split_header(&updated).unwrap().3);
    let external_edit = format!("{updated}\r\n[[外部断链]]\r\n");
    fs::write(&path, &external_edit).unwrap();
    let fields = serde_json::from_value(json!({"status": "archived"})).unwrap();
    let fault = writer::update(&mut runtime, VAULT_ID, GOLD, &index::sha(updated.as_bytes()), fields).unwrap_err();
    assert_eq!(fault["code"], "STALE");
    assert_eq!(fs::read_to_string(&path).unwrap(), external_edit);
    assert!(!runtime.index.health.ok);
    assert!(runtime.index.health.issues.iter().any(|issue| issue.code == "LINK"));
}

#[test]
fn writes_roll_back_when_validator_reports_a_new_error() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() { return; }
    let script = fixture.0.join(health::VALIDATOR);
    let base = fs::read_to_string(&script).unwrap();
    let patched = base.replace("    if report is not None:\n        report.update(", r#"    if notes["20_Knowledge/playbooks/AI视觉去廉价感四步管线.md"].frontmatter.get("summary") == "trigger-rejection":
        add_issue(errors, "20_Knowledge/playbooks/AI视觉去廉价感四步管线.md", "[YAML] Test rejection")

    if report is not None:
        report.update("#);
    assert_ne!(patched, base);
    fs::write(script, patched).unwrap();
    let path = fixture.0.join(GOLD);
    let before = fs::read(&path).unwrap();
    let mut runtime = fixture.runtime();
    let fields = serde_json::from_value(json!({"summary": "trigger-rejection"})).unwrap();
    let error = writer::update(&mut runtime, VAULT_ID, GOLD, &index::sha(&before), fields).unwrap_err();
    assert_eq!(error["code"], "VALIDATION_REJECTED", "{error}");
    assert_eq!(fs::read(path).unwrap(), before);
    assert!(runtime.index.health.ok);
}

#[test]
fn resources_read_inside_the_fixture_and_refuse_paths_outside() {
    let fixture = Fixture::new();
    let sample = "90_System/assets/2026-12/sample.png";
    assert_eq!(protocol::read(&fixture.0, sample).unwrap().0, "image/png");
    let other = Fixture::new();
    #[cfg(unix)]
    std::os::unix::fs::symlink(other.0.join(sample), fixture.0.join("outside.png")).unwrap();
    assert!(protocol::read(&fixture.0, "outside.png").is_none());
    assert!(protocol::read(&fixture.0, "../outside.png").is_none());
    assert!(protocol::read(&fixture.0, other.0.join(sample).to_str().unwrap()).is_none());
    assert_eq!(protocol::decode(&protocol::encode("文章/配图 1.png")).as_deref(), Some("文章/配图 1.png"));
}

#[test]
fn derived_note_links_to_source_then_publishes_a_complete_package() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() { return; }
    let mut runtime = fixture.runtime();
    let draft_id = "40_Content/drafts/2026-12-03-样本/公众号.md";
    let package = Path::new(draft_id).parent().unwrap();
    fs::create_dir_all(fixture.0.join(package).join("assets")).unwrap();
    fs::copy(fixture.0.join("90_System/assets/2026-12/sample.png"), fixture.0.join(package).join("assets/image.png")).unwrap();
    fs::write(fixture.0.join(draft_id), "---\ntitle: 样本稿\ntype: draft\nstatus: seed\nsummary: 样本摘要\ntags: [创作]\ncreated: 2026-12-03\nupdated: 2026-12-03\nplatforms: [wechat]\n---\n\n![[assets/image.png]]\n").unwrap();
    fs::create_dir_all(fixture.0.join("30_Me/thoughts")).unwrap();
    runtime.index.refresh(&fixture.0, index::inventory(&fixture.0).unwrap()).unwrap();
    let input=serde_json::from_value(json!({"kind":"thought","title":"从 SOP 衍生","summary":"样本观点","tags":["研究"],"relatedNoteIds":[GOLD]})).unwrap();
    let derived=writer::derived(&mut runtime,VAULT_ID,input).unwrap();
    assert!(derived["noteId"].as_str().unwrap().starts_with("30_Me/thoughts/"));
    assert!(!runtime.index.notes.iter().find(|note|note.id==GOLD).unwrap().is_untapped_goldmine);
    let hash=index::sha(&fs::read(fixture.0.join(draft_id)).unwrap());
    let update=writer::publish(&mut runtime,VAULT_ID,package.to_str().unwrap(),BTreeMap::from([(draft_id.to_string(),hash)]),"2026-12-03","https://example.org/post").unwrap();
    let published=update["moved"][draft_id].as_str().unwrap();
    assert!(published.starts_with("40_Content/published/"));
    assert!(!fixture.0.join(draft_id).exists());
    let detail=reader::detail(&runtime.index,published).unwrap();
    assert_eq!(detail["note"]["noteType"],"published");
    assert!(detail["references"][0]["asset"].as_str().unwrap().ends_with("/assets/image.png"));
}

#[test]
fn a_chinese_line_ending_in_dollars_is_readable() {
    let fixture = Fixture::new();
    let path = fixture.0.join(GOLD);
    let mut text = fs::read_to_string(&path).unwrap();
    text.push_str("\n价格$$\n");
    fs::write(path, text).unwrap();
    let runtime = fixture.runtime();
    let detail = reader::detail(&runtime.index, GOLD).unwrap();
    assert!(detail["body"].as_str().unwrap().contains("价格$$"));
    assert!(detail["blocks"].as_array().unwrap().iter().all(|block| block["type"] != "equation"));
}

#[test]
fn reader_preserves_adjacent_embeds_with_alt_and_fixed_width() {
    let fixture = Fixture::new();
    let photo = "90_System/assets/2026-12/sample.png";
    let file = fixture.0.join(GOLD);
    let base = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{base}\n紧接图片的正文\n![[{photo}|300]]\n![[{photo}|样本图]]\n\n```md\n![[{photo}|500]]\n```\n")).unwrap();
    let runtime = fixture.runtime();
    let detail = reader::detail(&runtime.index, GOLD).unwrap();
    let blocks = detail["blocks"].as_array().unwrap();
    let images: Vec<_> = blocks.iter().filter(|block| block["type"] == "image").collect();
    assert_eq!(images.len(), 2);
    assert_eq!(images[0]["content"]["vaultImageWidth"], 300);
    assert_eq!(images[0]["content"]["imageSrc"], format!("vault://localhost/{photo}"));
    assert_eq!(images[1]["content"]["imageAlt"], "样本图");
    assert!(blocks.iter().any(|block| block["type"] == "code"));
}

#[test]
fn all_related_ideas_are_removed_from_pending_but_body_mentions_are_not() {
    let fixture = Fixture::new();
    let dir = fixture.0.join("40_Content/ideas");
    let existing = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    let existing_stem = existing.file_stem().unwrap().to_str().unwrap();
    let idea = fs::read_to_string(&existing).unwrap();
    let second = "2026-12-03-另一个待关联选题";
    let mentioned = "2026-12-03-仅正文提及";
    fs::write(dir.join(format!("{second}.md")), &idea).unwrap();
    fs::write(dir.join(format!("{mentioned}.md")), &idea).unwrap();

    let package_dir = fixture.0.join("40_Content/drafts/2026-12-03-另一主题");
    fs::create_dir_all(&package_dir).unwrap();
    let draft = format!(
        "---\ntitle: 草稿\ntype: draft\nstatus: seed\nplatforms: [wechat]\nrelated:\n  - \"[[{existing_stem}]]\"\n  - \"[[{second}]]\"\n---\n\n阅读 [[{mentioned}]]\n"
    );
    fs::write(package_dir.join("公众号.md"), draft).unwrap();
    let runtime = fixture.runtime();
    assert_eq!(runtime.index.packages[0].related_ideas.len(), 2);
    let queues = graph::queues(&runtime.index.notes, &runtime.index.packages, 14);
    assert_eq!(queues.ideas_to_draft.len(), 1);
    assert!(queues.ideas_to_draft[0].note_id.ends_with(&format!("{mentioned}.md")));
}
