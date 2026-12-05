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
    let images = detail["references"].as_array().unwrap();
    let images: Vec<_> = images.iter().filter(|entry| entry["asset"].is_string()).collect();
    assert_eq!(images.len(), 2);
    assert_eq!(images[0]["raw"], format!("![[{photo}|300]]"));
    assert_eq!(images[0]["asset"], format!("vault://localhost/{photo}"));
    assert_eq!(images[1]["raw"], format!("![[{photo}|样本图]]"));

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

#[test]
fn update_body_preserves_frontmatter_and_rolls_back_on_broken_link() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let path = fixture.0.join(GOLD);
    let original = fs::read(&path).unwrap();
    let mut runtime = fixture.runtime();
    let hash = index::sha(&original);

    // Valid body edit succeeds and preserves YAML frontmatter keys & comments
    let updated = writer::update_body(
        &mut runtime,
        VAULT_ID,
        GOLD,
        &hash,
        "## 核心结论\n\n更新后的正文内容，关联 [[知识库总览-MOC]]。\n",
    )
    .unwrap();
    assert!(updated["body"]
        .as_str()
        .unwrap()
        .contains("更新后的正文内容"));
    let disk_after = fs::read_to_string(&path).unwrap();
    assert!(disk_after.contains("type: playbook"));
    assert!(disk_after.contains("status: evergreen"));

    // Body edit that introduces a broken wikilink triggers rollback
    let hash2 = updated["contentHash"].as_str().unwrap();
    let err = writer::update_body(
        &mut runtime,
        VAULT_ID,
        GOLD,
        hash2,
        "这里误写了 [[不存在的断链笔记]]。\n",
    )
    .unwrap_err();
    assert_eq!(err["code"], "VALIDATION_REJECTED", "{err}");
    assert_eq!(fs::read_to_string(&path).unwrap(), disk_after);
}

#[test]
fn inbox_triage_propose_and_execute_moves_source_distills_card_and_updates_moc() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let inbox_rel = "00_Inbox/2026-12-04-深度上下文工程笔记.md";
    fs::write(
        fixture.0.join(inbox_rel),
        "---\ntitle: 深度上下文工程笔记\ntype: inbox\nstatus: inbox\ntags: [待整理, AI/Context]\nsummary: \"\"\ncreated: 2026-12-04\nupdated: 2026-12-04\n---\n\n## 核心要点\n\n- 控制上下文窗口噪声比单纯增大窗口更重要\n- 使用分阶段精读避免注意力漂移\n",
    )
    .unwrap();

    let mut runtime = fixture.runtime();
    let proposals = agent::propose_inbox_triage(&runtime, VAULT_ID, Some(vec![inbox_rel.into()])).unwrap();
    assert_eq!(proposals.len(), 1);
    assert_eq!(proposals[0].source_note_id, inbox_rel);
    assert_eq!(proposals[0].generated_by, "heuristic");
    assert!(!proposals[0].distill_cards.is_empty());

    let p = &proposals[0];
    let plan: writer::ExecuteTriagePlanInput = serde_json::from_value(json!({
        "decisions": [{
            "sourceNoteId": p.source_note_id,
            "expectedHash": p.expected_hash,
            "action": "distill_knowledge",
            "targetFolder": "10_Sources/articles",
            "title": "深度上下文工程笔记",
            "summary": "拆解上下文窗口降噪与分阶段精读实践。",
            "tags": ["AI/Context"],
            "status": "seed",
            "related": [],
            "distillCards": [{
                "enabled": true,
                "kind": "playbook",
                "title": "上下文窗口降噪SOP",
                "summary": "通过分层裁剪与检索门禁控制 Agent 上下文信噪比。",
                "tags": ["AI/Context"],
                "mocId": "20_Knowledge/moc/知识库总览-MOC.md",
                "bodyMarkdown": "## 核心结论\n\n- 先降噪再注入上下文。"
            }]
        }]
    }))
    .unwrap();

    let result = writer::execute_triage_plan(&mut runtime, VAULT_ID, plan).unwrap();
    assert!(!fixture.0.join(inbox_rel).exists());
    let moved = result["movedNotes"][0].as_str().unwrap();
    let card = result["createdCards"][0].as_str().unwrap();
    assert!(moved.starts_with("10_Sources/articles/"));
    assert_eq!(card, "20_Knowledge/playbooks/上下文窗口降噪SOP.md");
    assert!(runtime.index.health.ok);
    let moc_text = fs::read_to_string(fixture.0.join("20_Knowledge/moc/知识库总览-MOC.md")).unwrap();
    assert!(moc_text.contains("[[上下文窗口降噪SOP]]"));
}

#[test]
fn expand_idea_creates_dual_platform_draft_package_passing_validator() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let mut runtime = fixture.runtime();
    let idea_id = "40_Content/ideas/2026-12-03-编排选题.md";
    let result = agent::expand_idea_to_package(&mut runtime, VAULT_ID, idea_id).unwrap();
    let pkg_key = result["packageKey"].as_str().unwrap();
    let wechat_id = result["wechatId"].as_str().unwrap();
    let xhs_id = result["xhsId"].as_str().unwrap();
    assert!(pkg_key.starts_with("40_Content/drafts/"));
    assert!(fixture.0.join(wechat_id).is_file());
    assert!(fixture.0.join(xhs_id).is_file());
    assert!(runtime.index.health.ok);
    assert!(runtime.index.packages.iter().any(|p| p.key == pkg_key));
}

#[tokio::test]
async fn loopback_mcp_shares_validated_reads_writes_and_events() {
    use axum::{body::{to_bytes, Body}, http::{Request, StatusCode}, Router};
    use tower::ServiceExt;

    async fn rpc(router: &Router, method: &str, params: Value) -> Value {
        let request = Request::post("/mcp")
            .header("host", "127.0.0.1:27124")
            .header("content-type", "application/json")
            .body(Body::from(json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).to_string()))
            .unwrap();
        let response = router.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let data: Value = serde_json::from_slice(&to_bytes(response.into_body(), 2_000_000).await.unwrap()).unwrap();
        data["result"].clone()
    }

    async fn call(router: &Router, name: &str, arguments: Value) -> (Value, bool) {
        let result = rpc(router, "tools/call", json!({ "name": name, "arguments": arguments })).await;
        (serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap(),
            result["isError"] == true)
    }

    let fixture = Fixture::new();
    assert!(fixture.script(&["--check"]).is_some());
    let config = fixture.0.join(".vaults_config.json");
    VaultState::new_with_root(config.clone(), Some(fixture.0.clone())).unwrap();
    let state = VaultState::new(config);
    let mut events = state.subscribe();
    let router = server::router(state);

    let protocol = rpc(&router, "initialize", json!({"protocolVersion": "2025-06-18"})).await;
    assert_eq!(protocol["protocolVersion"], "2025-06-18");
    let tools = rpc(&router, "tools/list", json!({})).await;
    let tools = tools["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 8);
    assert!(tools.iter().all(|tool| tool["name"].as_str().unwrap().starts_with("kb_")));

    let (snapshot, failed) = call(&router, "kb_snapshot", json!({})).await;
    assert!(!failed);
    assert_eq!(snapshot["zoneCounts"]["20_Knowledge"], 3);
    let (search, failed) = call(&router, "kb_search", json!({"query": "知识库"})).await;
    assert!(!failed);
    assert!(!search.as_array().unwrap().is_empty());

    let (doc, failed) = call(&router, "kb_get_note", json!({"noteId": GOLD})).await;
    assert!(!failed);
    let hash = doc["contentHash"].as_str().unwrap();
    let edited = format!("{}\n\n追加说明。", doc["body"].as_str().unwrap().trim());
    let (next, failed) = call(&router, "kb_update_body", json!({"noteId": GOLD, "expectedHash": hash, "body": edited})).await;
    assert!(!failed, "{next}");
    assert!(next["body"].as_str().unwrap().contains("追加说明。"));
    assert_eq!(events.recv().await.unwrap().event, "vault:changed");
    let (stale, failed) = call(&router, "kb_update_body", json!({"noteId": GOLD, "expectedHash": hash, "body": "过期编辑"})).await;
    assert!(failed, "{stale}");

    let (meta, failed) = call(&router, "kb_update_frontmatter", json!({
        "noteId": GOLD, "expectedHash": next["contentHash"], "summary": "MCP 更新摘要。"
    })).await;
    assert!(!failed, "{meta}");
    assert_eq!(meta["body"], next["body"]);
    let (derived, failed) = call(&router, "kb_derive_note", json!({
        "kind": "thought", "title": "MCP 衍生观点", "summary": "由测试样本产生", "tags": ["测试"], "relatedNoteIds": [GOLD]
    })).await;
    assert!(!failed, "{derived}");
    assert!(fixture.0.join(derived["noteId"].as_str().unwrap()).is_file());

    let disk = fs::read(fixture.0.join(GOLD)).unwrap();
    let (invalid, failed) = call(&router, "kb_update_body", json!({
        "noteId": GOLD, "expectedHash": meta["contentHash"], "body": "[[不存在的断链笔记]]",
    })).await;
    assert!(failed, "{invalid}");
    assert_eq!(invalid["code"], "VALIDATION_REJECTED");
    assert_eq!(fs::read(fixture.0.join(GOLD)).unwrap(), disk);

    let (capture, failed) = call(&router, "kb_capture_note", json!({"input":"测试 MCP 闪念采集"})).await;
    assert!(!failed, "{capture}");
    let finished = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let event = events.recv().await.unwrap();
            if event.event == "vault:capture-finished" { break event; }
        }
    }).await.unwrap();
    assert_eq!(finished.payload["jobId"], capture["jobId"]);
    assert_eq!(finished.payload["result"]["kind"], "CREATED");

    let (proposals, failed) = call(&router, "kb_propose_triage", json!({})).await;
    assert!(!failed, "{proposals}");
    assert!(!proposals.as_array().unwrap().is_empty());
    assert!(proposals[0]["llmWarning"].as_str().unwrap().contains("尚未配置 AI"));

    let empty = server::router(VaultState::new(fixture.0.join("empty-vaults.json")));
    let (unmounted, failed) = call(&empty, "kb_snapshot", json!({})).await;
    assert!(failed);
    assert!(unmounted["message"].as_str().unwrap().contains("尚未挂载"));

    let denied = router.clone().oneshot(Request::post("/mcp")
        .header("host", "127.0.0.1:27124")
        .header("origin", "https://example.com")
        .header("content-type", "application/json")
        .body(Body::from(r#"{"method":"tools/list","id":1}"#)).unwrap()).await.unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let removed = router.oneshot(Request::get("/api/v1/kb/snapshot").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(removed.status(), StatusCode::NOT_FOUND);
}

#[test]
fn save_extracted_capture_isolates_assets_and_deduplicates_stems_and_urls() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let mut runtime = fixture.runtime();
    let ym = writer::current_ym();
    let bytes_a = b"\x89PNG\r\n\x1a\nAAAA";
    let bytes_b = b"\x89PNG\r\n\x1a\nBBBB";
    let bytes_c = b"\x89PNG\r\n\x1a\nCCCC";
    let hash_a = &index::sha(bytes_a)[..8];
    let hash_b = &index::sha(bytes_b)[..8];
    let hash_c = &index::sha(bytes_c)[..8];
    let png_a = super::base64::encode_base64(bytes_a);
    let png_b = super::base64::encode_base64(bytes_b);
    let png_c = super::base64::encode_base64(bytes_c);

    // 1. Capture article A with 1.png
    let cap_a: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "2026-12-05-文章A.md",
        "sourceUrl": "https://mp.weixin.qq.com/s/article-a",
        "markdown": "---\ntitle: 文章A\ntype: inbox\nstatus: inbox\ntags: [待整理]\nsummary: 文章A摘要\nsources:\n  - \"https://mp.weixin.qq.com/s/article-a\"\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n\n![[assets/1.png]]\n",
        "assets": [{"filename": "1.png", "base64Data": png_a}],
        "force": false
    }))
    .unwrap();
    let res_a = writer::save_extracted_capture(&mut runtime, VAULT_ID, cap_a).unwrap();
    assert_eq!(res_a["kind"], "CREATED");
    assert_eq!(res_a["noteId"], "00_Inbox/2026-12-05-文章A.md");
    let asset_a = fixture
        .0
        .join(format!("90_System/assets/{ym}/{hash_a}-1.png"));
    assert_eq!(fs::read(&asset_a).unwrap(), bytes_a);

    // 2. Duplicate URL returns DUPLICATE
    let dup: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "2026-12-05-文章A重抓.md",
        "sourceUrl": "https://mp.weixin.qq.com/s/article-a",
        "markdown": "dup",
        "assets": [],
        "force": false
    }))
    .unwrap();
    let dup_res = writer::save_extracted_capture(&mut runtime, VAULT_ID, dup).unwrap();
    assert_eq!(dup_res["kind"], "DUPLICATE");
    assert_eq!(dup_res["noteId"], "00_Inbox/2026-12-05-文章A.md");

    // 3. Capture article B with same 1.png does NOT overwrite article A's 1.png
    let cap_b: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "2026-12-05-文章B.md",
        "sourceUrl": "https://mp.weixin.qq.com/s/article-b",
        "markdown": "---\ntitle: 文章B\ntype: inbox\nstatus: inbox\ntags: [待整理]\nsummary: 文章B摘要\nsources:\n  - \"https://mp.weixin.qq.com/s/article-b\"\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n\n![cover](assets/1.png)\n",
        "assets": [{"filename": "1.png", "base64Data": png_b}],
        "force": false
    }))
    .unwrap();
    let res_b = writer::save_extracted_capture(&mut runtime, VAULT_ID, cap_b).unwrap();
    assert_eq!(res_b["kind"], "CREATED");
    let asset_b = fixture
        .0
        .join(format!("90_System/assets/{ym}/{hash_b}-1.png"));
    assert_eq!(fs::read(&asset_b).unwrap(), bytes_b);
    assert_eq!(fs::read(&asset_a).unwrap(), bytes_a);

    // 4. Duplicate conflicting asset filename in single request is rejected
    let dup_asset: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "2026-12-05-重复附件.md",
        "markdown": "---\ntitle: 重复附件\ntype: inbox\nstatus: inbox\ntags: [待整理]\nsummary: 摘要\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n",
        "assets": [
            {"filename": "1.png", "base64Data": png_a},
            {"filename": "1.png", "base64Data": png_b}
        ],
        "force": false
    }))
    .unwrap();
    assert_eq!(
        writer::save_extracted_capture(&mut runtime, VAULT_ID, dup_asset).unwrap_err()["code"],
        "INVALID_INPUT"
    );

    // 5. Empty/illegal stem rejected
    let empty_stem: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "///...md",
        "markdown": "test",
        "assets": [],
        "force": false
    }))
    .unwrap();
    assert_eq!(
        writer::save_extracted_capture(&mut runtime, VAULT_ID, empty_stem).unwrap_err()["code"],
        "INVALID_INPUT"
    );

    // 6. Stem colliding with 20_Knowledge gets -2 suffix and passes validator
    let collide: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "AI视觉去廉价感四步管线.md",
        "markdown": "---\ntitle: 同名文章\ntype: inbox\nstatus: inbox\ntags: [待整理]\nsummary: 摘要\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n\n正文。\n",
        "assets": [],
        "force": false
    }))
    .unwrap();
    let collide_res = writer::save_extracted_capture(&mut runtime, VAULT_ID, collide).unwrap();
    assert_eq!(
        collide_res["noteId"],
        "00_Inbox/AI视觉去廉价感四步管线-2.md"
    );

    // 7. Invalid frontmatter triggers validator error and rollback of both note and asset
    let broken: writer::ExtractedCaptureInput = serde_json::from_value(json!({
        "filename": "2026-12-05-校验回滚.md",
        "markdown": "---\ntitle: 校验回滚\ntype: invalid_type\nstatus: inbox\ntags: [待整理]\nsummary: 摘要\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n\n![[assets/1.png]]\n",
        "assets": [{"filename": "1.png", "base64Data": png_c}],
        "force": false
    }))
    .unwrap();
    let err = writer::save_extracted_capture(&mut runtime, VAULT_ID, broken).unwrap_err();
    assert_eq!(err["code"], "VALIDATION_REJECTED");
    assert!(!fixture.0.join("00_Inbox/2026-12-05-校验回滚.md").exists());
    assert!(!fixture
        .0
        .join(format!("90_System/assets/{ym}/{hash_c}-1.png"))
        .exists());
}

#[test]
fn execute_triage_plan_validates_inputs_handles_archive_and_rolls_back_on_error() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let keep_rel = "00_Inbox/2026-12-05-暂留.md";
    let archive_rel = "00_Inbox/2026-12-05-淘汰.md";
    let base_note = "---\ntitle: 样本\ntype: inbox\nstatus: inbox\ntags: [待整理]\nsummary: \"\"\ncreated: 2026-12-05\nupdated: 2026-12-05\n---\n\n原始内容。\n";
    fs::write(fixture.0.join(keep_rel), base_note).unwrap();
    fs::write(fixture.0.join(archive_rel), base_note).unwrap();

    let mut runtime = fixture.runtime();
    let keep_hash = runtime
        .index
        .notes
        .iter()
        .find(|n| n.id == keep_rel)
        .unwrap()
        .content_hash
        .clone();
    let archive_hash = runtime
        .index
        .notes
        .iter()
        .find(|n| n.id == archive_rel)
        .unwrap()
        .content_hash
        .clone();

    // 1. keep_inbox & archive
    let plan_ok: writer::ExecuteTriagePlanInput = serde_json::from_value(json!({
        "decisions": [
            {
                "sourceNoteId": keep_rel,
                "expectedHash": keep_hash,
                "action": "keep_inbox",
                "targetFolder": "10_Sources/articles",
                "title": "暂留",
                "summary": "",
                "tags": ["待整理"],
                "status": "seed",
                "related": [],
                "distillCards": []
            },
            {
                "sourceNoteId": archive_rel,
                "expectedHash": archive_hash,
                "action": "archive",
                "targetFolder": "90_System/archive",
                "title": "淘汰",
                "summary": "",
                "tags": ["待整理"],
                "status": "seed",
                "related": [],
                "distillCards": []
            }
        ]
    }))
    .unwrap();
    let ok_res = writer::execute_triage_plan(&mut runtime, VAULT_ID, plan_ok).unwrap();
    assert!(fixture.0.join(keep_rel).is_file());
    assert!(!fixture.0.join(archive_rel).exists());
    assert!(fixture
        .0
        .join("90_System/archive/2026-12-05-淘汰.md")
        .is_file());
    assert_eq!(ok_res["movedNotes"].as_array().unwrap().len(), 1);

    // 2. Duplicate sourceNoteId rejected
    let dup_plan: writer::ExecuteTriagePlanInput = serde_json::from_value(json!({
        "decisions": [
            {
                "sourceNoteId": keep_rel,
                "expectedHash": keep_hash,
                "action": "keep_inbox",
                "targetFolder": "10_Sources/articles",
                "title": "A",
                "summary": "",
                "tags": ["AI"],
                "status": "seed",
                "related": [],
                "distillCards": []
            },
            {
                "sourceNoteId": keep_rel,
                "expectedHash": keep_hash,
                "action": "keep_inbox",
                "targetFolder": "10_Sources/articles",
                "title": "B",
                "summary": "",
                "tags": ["AI"],
                "status": "seed",
                "related": [],
                "distillCards": []
            }
        ]
    }))
    .unwrap();
    assert_eq!(
        writer::execute_triage_plan(&mut runtime, VAULT_ID, dup_plan).unwrap_err()["code"],
        "INVALID_INPUT"
    );

    // 3. Control char in distillCard tag & derivedOutput angle rejected
    let bad_tag_plan: writer::ExecuteTriagePlanInput = serde_json::from_value(json!({
        "decisions": [{
            "sourceNoteId": keep_rel,
            "expectedHash": keep_hash,
            "action": "distill_knowledge",
            "targetFolder": "10_Sources/articles",
            "title": "合法标题",
            "summary": "合法摘要",
            "tags": ["AI/Agent"],
            "status": "seed",
            "related": [],
            "distillCards": [{
                "enabled": true,
                "kind": "concept",
                "title": "知识卡",
                "summary": "卡摘要",
                "tags": ["AI\ninjected"],
                "mocId": "20_Knowledge/moc/知识库总览-MOC.md",
                "bodyMarkdown": "正文"
            }]
        }]
    }))
    .unwrap();
    assert_eq!(
        writer::execute_triage_plan(&mut runtime, VAULT_ID, bad_tag_plan).unwrap_err()["code"],
        "INVALID_INPUT"
    );

    let bad_derived_plan: writer::ExecuteTriagePlanInput = serde_json::from_value(json!({
        "decisions": [{
            "sourceNoteId": keep_rel,
            "expectedHash": keep_hash,
            "action": "keep_source",
            "targetFolder": "10_Sources/articles",
            "title": "合法标题",
            "summary": "合法摘要",
            "tags": ["AI/Agent"],
            "status": "seed",
            "related": [],
            "distillCards": [],
            "derivedOutput": {
                "enabled": true,
                "kind": "idea",
                "title": "衍生选题",
                "summary": "选题摘要",
                "angle": "换行\n注入",
                "platforms": ["wechat"]
            }
        }]
    }))
    .unwrap();
    assert_eq!(
        writer::execute_triage_plan(&mut runtime, VAULT_ID, bad_derived_plan).unwrap_err()["code"],
        "INVALID_INPUT"
    );

    // 4. Full rollback when validator fails (broken link in card bodyMarkdown)
    let moc_path = fixture.0.join("20_Knowledge/moc/知识库总览-MOC.md");
    let moc_before = fs::read(&moc_path).unwrap();
    let keep_before = fs::read(fixture.0.join(keep_rel)).unwrap();
    let rollback_plan: writer::ExecuteTriagePlanInput = serde_json::from_value(json!({
        "decisions": [{
            "sourceNoteId": keep_rel,
            "expectedHash": keep_hash,
            "action": "distill_knowledge",
            "targetFolder": "10_Sources/articles",
            "title": "将回滚的素材",
            "summary": "校验失败测试",
            "tags": ["AI/Agent"],
            "status": "seed",
            "related": [],
            "distillCards": [{
                "enabled": true,
                "kind": "concept",
                "title": "将回滚的知识卡",
                "summary": "卡摘要",
                "tags": ["AI/Agent"],
                "mocId": "20_Knowledge/moc/知识库总览-MOC.md",
                "bodyMarkdown": "包含 [[不存在的断链卡]]"
            }]
        }]
    }))
    .unwrap();
    let rollback_err =
        writer::execute_triage_plan(&mut runtime, VAULT_ID, rollback_plan).unwrap_err();
    assert_eq!(rollback_err["code"], "VALIDATION_REJECTED");
    assert_eq!(fs::read(fixture.0.join(keep_rel)).unwrap(), keep_before);
    assert!(!fixture
        .0
        .join("20_Knowledge/concepts/将回滚的知识卡.md")
        .exists());
    assert_eq!(fs::read(&moc_path).unwrap(), moc_before);
}

#[test]
fn agent_config_enforces_security_whitelist_and_user_priority() {
    // 1. Non-ASCII API key preview never panics in to_dto()
    let non_ascii_cfg = agent::AgentConfig {
        api_key: "中文密钥测试123456".into(),
        ..agent::AgentConfig::default()
    };
    let dto = non_ascii_cfg.to_dto();
    assert_eq!(dto.api_key_preview, "中文密钥••••3456");

    // 2. apply_update rejects unsafe cliCommand, newline-injected apiKey, non-ASCII apiKey, and bad URL
    let mut cfg = agent::AgentConfig::default();
    assert!(cfg
        .apply_update(agent::UpdateAgentConfigInput {
            provider: Some("cli".into()),
            api_base_url: None,
            api_key: None,
            clear_api_key: None,
            model: None,
            cli_command: Some("bash".into()),
        })
        .is_err());

    assert!(cfg
        .apply_update(agent::UpdateAgentConfigInput {
            provider: None,
            api_base_url: None,
            api_key: Some("sk-123\noutput = /tmp/pwn".into()),
            clear_api_key: None,
            model: None,
            cli_command: None,
        })
        .is_err());

    assert!(cfg
        .apply_update(agent::UpdateAgentConfigInput {
            provider: None,
            api_base_url: None,
            api_key: Some("中文密钥12345678".into()),
            clear_api_key: None,
            model: None,
            cli_command: None,
        })
        .is_err());

    assert!(cfg
        .apply_update(agent::UpdateAgentConfigInput {
            provider: None,
            api_base_url: Some("file:///etc/passwd".into()),
            api_key: None,
            clear_api_key: None,
            model: None,
            cli_command: None,
        })
        .is_err());

    let fixture = Fixture::new();
    let config_path = fixture.0.join(".vaults_config.json");
    let mut saved = Settings::default();
    let first = serde_json::from_value(json!({
        "provider": "anthropic", "model": "claude-test", "apiKey": "test-api-key-placeholder"
    })).unwrap();
    saved.agent.apply_update(first).unwrap();
    let change = serde_json::from_value(json!({"model":"claude-updated"})).unwrap();
    saved.agent.apply_update(change).unwrap();
    Runtime::save(&config_path, &saved).unwrap();
    let reopened = Runtime::load(config_path).unwrap();
    let dto = reopened.settings.agent.to_dto();
    assert_eq!(dto.model, "claude-updated");
    assert_eq!(dto.provider, "anthropic");
    assert!(dto.has_api_key);
    assert_eq!(dto.api_key_preview, "test••••lder");
}

#[test]
fn restored_ai_settings_drive_each_provider_inbox_analysis() {
    use std::os::unix::fs::PermissionsExt;

    let fixture = Fixture::new();
    let mut runtime = fixture.runtime();
    writer::inbox(&mut runtime, VAULT_ID, "可分析的测试闪念", vec![]).unwrap();
    let bin = fixture.0.join(".fixture-bin");
    fs::create_dir(&bin).unwrap();
    let reply = json!({"corePoints": ["通过已保存的模型配置"]}).to_string();
    let openai = json!({"choices":[{"message":{"content":reply}}]}).to_string();
    let anthropic = json!({"content":[{"text":reply}]}).to_string();
    let curl = format!("#!/bin/sh\nfor arg in \"$@\"; do case \"$arg\" in *chat/completions) printf '%s\\n' '{openai}'; exit;; *messages) printf '%s\\n' '{anthropic}'; exit;; esac; done\nexit 1\n");
    let cli = format!("#!/bin/sh\nprintf '%s\\n' '{reply}'\n");
    for (name, content) in [("curl", curl), ("claude", cli)] {
        let program = bin.join(name);
        fs::write(&program, content).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    }

    runtime.login_path = format!("{}:{}", bin.display(), runtime.login_path);
    for provider in ["openai-compatible", "anthropic", "cli"] {
        let input = serde_json::from_value(json!({
            "provider": provider, "model": "fixture-model", "apiKey": "test-placeholder", "cliCommand": "claude",
        })).unwrap();
        runtime.settings.agent.apply_update(input).unwrap();
        Runtime::save(&runtime.config, &runtime.settings).unwrap();
        runtime.settings.agent = Runtime::load(runtime.config.clone()).unwrap().settings.agent;
        let proposals = agent::propose_inbox_triage(&runtime, VAULT_ID, None).unwrap();
        assert_eq!(proposals.len(), 1);
        assert_eq!(proposals[0].generated_by, if provider == "cli" { "cli" } else { "llm" });
        assert_eq!(proposals[0].core_points, ["通过已保存的模型配置"]);
        assert!(proposals[0].llm_warning.is_none());
    }
}

#[test]
fn git_sync_stages_only_zone_files_and_extract_rejects_unsupported_urls() {
    let fixture = Fixture::new();
    let init = Command::new("git")
        .args(["init"])
        .current_dir(&fixture.0)
        .output()
        .unwrap();
    assert!(init.status.success());
    let _ = Command::new("git")
        .args(["config", "user.email", "test@example.com"])
        .current_dir(&fixture.0)
        .output();
    let _ = Command::new("git")
        .args(["config", "user.name", "Test"])
        .current_dir(&fixture.0)
        .output();

    // Stray file outside zones should NOT be staged by git_sync
    fs::write(fixture.0.join("stray.tmp"), "ignore").unwrap();
    let sync_out = agent::git_sync(&fixture.0, &fallback_path(), "sync").unwrap();
    assert_eq!(sync_out["committed"], true);
    let status = Command::new("git")
        .args(["status", "--porcelain"])
        .current_dir(&fixture.0)
        .output()
        .unwrap();
    let status_text = String::from_utf8_lossy(&status.stdout);
    assert!(status_text.contains("?? stray.tmp"), "{status_text}");

    assert!(runner::route_capture_url("https://mp.weixin.qq.com/s/test").is_some());
    assert!(runner::route_capture_url("https://example.com/post").is_none());
}

#[test]
fn health_falls_back_to_standard_text_validator_without_json_flag() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let script_path = fixture.0.join(health::VALIDATOR);
    // Simulate Blog-Notes validate_kb.py without --json flag
    fs::write(
        &script_path,
        r#"#!/usr/bin/env python3
import argparse, sys
p = argparse.ArgumentParser()
p.add_argument("--check", action="store_true")
p.add_argument("--root")
args = p.parse_args()
print("[WARN]  [NAME] Inbox note missing YYYY-MM-DD- prefix: 00_Inbox/foo.md")
print("[ERROR] [LINK] Broken wikilink '[[missing]]' in 20_Knowledge/playbooks/bar.md")
print("[ERROR] [LINK] Broken wikilink '[[missing]]' in 20_Knowledge/playbooks/my spaced note.md")
print("\nSummary (check-only): 2 error(s), 1 warning(s).")
sys.exit(1)
"#,
    )
    .unwrap();

    let h = health::run(&fixture.0, &fallback_path(), None, true);
    assert!(h.validator_available, "reason: {:?}", h.reason);
    assert!(!h.ok);
    assert_eq!(h.error_count, 2);
    assert_eq!(h.warning_count, 1);
    assert_eq!(h.issues[0].code, "NAME");
    assert_eq!(h.issues[0].path.as_deref(), Some("00_Inbox/foo.md"));
    assert_eq!(h.issues[1].code, "LINK");
    assert_eq!(h.issues[1].path.as_deref(), Some("20_Knowledge/playbooks/bar.md"));
    assert_eq!(h.issues[2].code, "LINK");
    assert_eq!(h.issues[2].path.as_deref(), Some("20_Knowledge/playbooks/my spaced note.md"));
}

#[test]
fn zone_edit_policy_and_system_readonly_guards_are_enforced() {
    use writer::ZoneEditRole;

    assert_eq!(writer::zone_edit_role("30_Me/thoughts/note.md"), ZoneEditRole::Creation);
    assert_eq!(writer::zone_edit_role("30_Me/profile/个人档案.md"), ZoneEditRole::Creation);
    assert_eq!(writer::zone_edit_role("40_Content/ideas/2026-12-03-编排选题.md"), ZoneEditRole::Creation);
    assert_eq!(writer::zone_edit_role("40_Content/drafts/2026-12-05-topic/wechat.md"), ZoneEditRole::Creation);

    assert_eq!(writer::zone_edit_role("00_Inbox/2026-12-05-item.md"), ZoneEditRole::Protected);
    assert_eq!(writer::zone_edit_role("10_Sources/media/2026-12-02-编排样本.md"), ZoneEditRole::Protected);
    assert_eq!(writer::zone_edit_role("20_Knowledge/concepts/foo.md"), ZoneEditRole::Protected);
    assert_eq!(writer::zone_edit_role("40_Content/published/2026-12-05-topic/wechat.md"), ZoneEditRole::Protected);

    assert_eq!(writer::zone_edit_role("90_System/catalog.md"), ZoneEditRole::ReadOnly);
    assert_eq!(writer::zone_edit_role("90_System/templates/tpl-thought.md"), ZoneEditRole::ReadOnly);
    assert_eq!(writer::zone_edit_role("AGENTS.md"), ZoneEditRole::ReadOnly);
    assert_eq!(writer::zone_edit_role("CLAUDE.md"), ZoneEditRole::ReadOnly);

    let fixture = Fixture::new();
    let mut runtime = fixture.runtime();
    let vault_id = runtime.settings.mounted.as_ref().unwrap().id.clone();
    for readonly_id in ["90_System/catalog.md", "90_System/templates/tpl-thought.md", "AGENTS.md", "CLAUDE.md"] {
        let fm_err = writer::update(
            &mut runtime,
            &vault_id,
            readonly_id,
            "any-hash",
            serde_json::from_value(serde_json::json!({ "summary": "blocked" })).unwrap(),
        )
        .unwrap_err();
        assert_eq!(fm_err["code"], "INVALID_INPUT", "frontmatter update must reject {readonly_id}");

        let body_err = writer::update_body(
            &mut runtime,
            &vault_id,
            readonly_id,
            "any-hash",
            "blocked body",
        )
        .unwrap_err();
        assert_eq!(body_err["code"], "INVALID_INPUT", "body update must reject {readonly_id}");
    }

    let idea_id = "40_Content/ideas/2026-12-03-编排选题.md";
    let stale_err = writer::update_body(
        &mut runtime,
        &vault_id,
        idea_id,
        "0000000000000000000000000000000000000000000000000000000000000000",
        "stale write",
    )
    .unwrap_err();
    assert_eq!(stale_err["code"], "STALE");
}

#[test]
fn transaction_rollback_restores_catalog_when_validator_mutates_or_removes_it() {
    let fixture = Fixture::new();
    if fixture.script(&["--check"]).is_none() {
        return;
    }
    let mut runtime = fixture.runtime();
    let vault_id = runtime.settings.mounted.as_ref().unwrap().id.clone();

    let catalog_path = fixture.0.join("90_System/catalog.md");
    let catalog_before = fs::read(&catalog_path).unwrap();
    let idea_id = "40_Content/ideas/2026-12-03-编排选题.md";
    let idea_before = fs::read(fixture.0.join(idea_id)).unwrap();
    let idea_hash = index::sha(&idea_before);

    // Replace validator with one that deletes catalog.md and rejects writes containing TRIGGER_DELETE
    let script_path = fixture.0.join(health::VALIDATOR);
    fs::write(
        &script_path,
        r#"#!/usr/bin/env python3
import json, pathlib, sys
root = pathlib.Path(__file__).resolve().parents[2]
idea = (root / "40_Content/ideas/2026-12-03-编排选题.md").read_text(encoding="utf-8")
if "TRIGGER_DELETE" in idea:
    cat = root / "90_System/catalog.md"
    if cat.exists():
        cat.unlink()
    print(json.dumps({"schemaVersion": 1, "ok": False, "counts": {"errors": 1, "warnings": 0}, "issues": [{"severity": "error", "code": "CUSTOM", "path": "40_Content/ideas/2026-12-03-编排选题.md", "message": "boom"}]}))
    sys.exit(1)
print(json.dumps({"schemaVersion": 1, "ok": True, "counts": {"errors": 0, "warnings": 0}, "issues": []}))
sys.exit(0)
"#,
    )
    .unwrap();
    runtime.index.health = runtime.health(&fixture.0, true);

    let err = writer::update_body(
        &mut runtime,
        &vault_id,
        idea_id,
        &idea_hash,
        "TRIGGER_DELETE",
    )
    .unwrap_err();
    assert_eq!(err["code"], "VALIDATION_REJECTED");
    assert_eq!(fs::read(fixture.0.join(idea_id)).unwrap(), idea_before);
    assert_eq!(
        fs::read(&catalog_path).unwrap(),
        catalog_before,
        "catalog.md must be restored cleanly even if validator removed it before failing"
    );
}

#[tokio::test]
#[ignore = "requires permission to bind a TCP port on 127.0.0.1"]
async fn loopback_mcp_accepts_a_streamable_http_client() {
    use std::net::Ipv4Addr;
    use tokio::{io::{AsyncReadExt, AsyncWriteExt}, net::{TcpListener, TcpStream}};

    let fixture = Fixture::new();
    let state = VaultState::new_with_root(fixture.0.join("config.json"), Some(fixture.0.clone())).unwrap();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, server::router(state)).await });
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#;
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {address}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let response = tokio::time::timeout(Duration::from_secs(5), async {
        let mut client = TcpStream::connect(address).await.unwrap();
        client.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        client.read_to_string(&mut response).await.unwrap();
        response
    }).await.unwrap();
    server.abort();
    assert!(response.starts_with("HTTP/1.1 200 OK"), "{response}");
    assert!(response.contains("\"protocolVersion\":\"2025-06-18\""), "{response}");
}
