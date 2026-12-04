use super::{health, index, writer, Runtime};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::Command,
    time::Duration,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub provider: String, // "openai-compatible" | "anthropic" | "cli"
    pub api_base_url: String,
    pub api_key: String,
    pub model: String,
    pub cli_command: String,
    pub auto_git_sync: bool,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            provider: "openai-compatible".into(),
            api_base_url: "https://api.openai.com/v1".into(),
            api_key: String::new(),
            model: "gpt-4o-mini".into(),
            cli_command: "claude".into(),
            auto_git_sync: false,
        }
    }
}

impl AgentConfig {
    pub fn effective(&self) -> Self {
        let mut cfg = self.clone();
        if let Ok(v) = std::env::var("KB_AI_PROVIDER") {
            let clean = v.trim();
            if !clean.is_empty() {
                cfg.provider = clean.to_string();
            }
        }
        if let Ok(v) = std::env::var("KB_AI_BASE_URL") {
            let clean = v.trim();
            if !clean.is_empty() {
                cfg.api_base_url = clean.to_string();
            }
        }
        if let Ok(v) = std::env::var("KB_AI_API_KEY") {
            let clean = v.trim();
            if !clean.is_empty() {
                cfg.api_key = clean.to_string();
            }
        }
        if let Ok(v) = std::env::var("KB_AI_MODEL") {
            let clean = v.trim();
            if !clean.is_empty() {
                cfg.model = clean.to_string();
            }
        }
        if let Ok(v) = std::env::var("KB_AI_CLI_COMMAND") {
            let clean = v.trim();
            if !clean.is_empty() {
                cfg.cli_command = clean.to_string();
            }
        }
        if let Ok(v) = std::env::var("KB_GIT_AUTO_SYNC") {
            if matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes") {
                cfg.auto_git_sync = true;
            }
        }
        cfg
    }

    pub fn is_llm_configured(&self) -> bool {
        let eff = self.effective();
        match eff.provider.as_str() {
            "cli" => !eff.cli_command.trim().is_empty(),
            _ => !eff.api_key.trim().is_empty() && !eff.api_base_url.trim().is_empty(),
        }
    }

    pub fn to_dto(&self) -> AgentConfigDto {
        let eff = self.effective();
        let preview = if eff.api_key.len() > 8 {
            format!(
                "{}••••{}",
                &eff.api_key[..4],
                &eff.api_key[eff.api_key.len() - 4..]
            )
        } else if !eff.api_key.is_empty() {
            "••••••••".into()
        } else {
            String::new()
        };
        AgentConfigDto {
            provider: eff.provider,
            api_base_url: eff.api_base_url,
            has_api_key: !eff.api_key.trim().is_empty(),
            api_key_preview: preview,
            model: eff.model,
            cli_command: eff.cli_command,
            auto_git_sync: eff.auto_git_sync,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfigDto {
    pub provider: String,
    pub api_base_url: String,
    pub has_api_key: bool,
    pub api_key_preview: String,
    pub model: String,
    pub cli_command: String,
    pub auto_git_sync: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAgentConfigInput {
    pub provider: Option<String>,
    pub api_base_url: Option<String>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub model: Option<String>,
    pub cli_command: Option<String>,
    pub auto_git_sync: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistillCardProposalDto {
    pub enabled: bool,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub tags: Vec<String>,
    pub moc_id: String,
    pub body_markdown: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedOutputProposalDto {
    pub enabled: bool,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub angle: String,
    pub platforms: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxTriageProposalDto {
    pub source_note_id: String,
    pub source_title: String,
    pub expected_hash: String,
    pub core_points: Vec<String>,
    pub engineering_details: Vec<String>,
    pub limitations: Vec<String>,
    pub relevance: String,
    pub recommended_action: String,
    pub target_folder: String,
    pub suggested_title: String,
    pub suggested_summary: String,
    pub suggested_tags: Vec<String>,
    pub suggested_status: String,
    pub distill_cards: Vec<DistillCardProposalDto>,
    pub derived_output: Option<DerivedOutputProposalDto>,
    pub generated_by: String,
}

fn read_context_snippet(root: &Path, rel: &str, max_chars: usize) -> String {
    let Ok(path) = index::confined(root, rel) else {
        return String::new();
    };
    let Ok(text) = fs::read_to_string(path) else {
        return String::new();
    };
    text.chars().take(max_chars).collect()
}

fn extract_json_object(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Some(start) = trimmed.find('{') {
        if let Some(end) = trimmed.rfind('}') {
            if end >= start {
                return Some(trimmed[start..=end].to_string());
            }
        }
    }
    None
}

fn invoke_llm_json(cfg: &AgentConfig, login_path: &str, system_prompt: &str, user_prompt: &str) -> Result<Value, String> {
    let eff = cfg.effective();
    if eff.provider == "cli" {
        let cmd_name = eff.cli_command.trim();
        if cmd_name.is_empty() {
            return Err("CLI 命令不能为空".into());
        }
        let full_prompt = format!("{system_prompt}\n\n{user_prompt}\n\n请严格只输出一个合法 JSON 对象，不要包含额外说明。");
        let mut command = Command::new(cmd_name);
        if cmd_name.ends_with("claude") {
            command.args(["-p", &full_prompt, "--output-format", "text"]);
        } else {
            command.args(["exec", &full_prompt]);
        }
        command.env("PATH", login_path);
        let output = health::output_timeout(command, Duration::from_secs(60))
            .map_err(|e| format!("CLI Agent 调用失败：{e}"))?;
        if !output.status.success() {
            return Err(format!(
                "CLI Agent 返回错误：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let json_str = extract_json_object(&stdout)
            .ok_or_else(|| "CLI Agent 未返回有效的 JSON 对象".to_string())?;
        return serde_json::from_str(&json_str).map_err(|e| format!("解析 CLI JSON 失败：{e}"));
    }

    if eff.api_key.trim().is_empty() {
        return Err("尚未配置 AI API Key".into());
    }

    let base = eff.api_base_url.trim_end_matches('/');
    let (url, headers, body) = if eff.provider == "anthropic" {
        let endpoint = if base.ends_with("/v1") {
            format!("{base}/messages")
        } else {
            format!("{base}/v1/messages")
        };
        let payload = json!({
            "model": eff.model,
            "max_tokens": 2400,
            "system": system_prompt,
            "messages": [{"role": "user", "content": user_prompt}]
        });
        let hdrs = vec![
            format!("x-api-key: {}", eff.api_key.trim()),
            "anthropic-version: 2023-06-01".to_string(),
            "content-type: application/json".to_string(),
        ];
        (endpoint, hdrs, payload)
    } else {
        let endpoint = if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };
        let payload = json!({
            "model": eff.model,
            "temperature": 0.3,
            "response_format": { "type": "json_object" },
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt}
            ]
        });
        let hdrs = vec![
            format!("Authorization: Bearer {}", eff.api_key.trim()),
            "Content-Type: application/json".to_string(),
        ];
        (endpoint, hdrs, payload)
    };

    let tmp_dir = std::env::temp_dir();
    let cfg_path = tmp_dir.join(format!("xtcraft-curl-cfg-{}.txt", uuid::Uuid::new_v4()));
    let body_path = tmp_dir.join(format!("xtcraft-curl-body-{}.json", uuid::Uuid::new_v4()));

    let result = (|| {
        let mut cfg_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&cfg_path)
            .map_err(|e| e.to_string())?;
        let _ = cfg_file.set_permissions(fs::Permissions::from_mode(0o600));
        for h in &headers {
            let escaped = h.replace('\\', "\\\\").replace('"', "\\\"");
            writeln!(cfg_file, "header = \"{escaped}\"").map_err(|e| e.to_string())?;
        }

        let mut body_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&body_path)
            .map_err(|e| e.to_string())?;
        let _ = body_file.set_permissions(fs::Permissions::from_mode(0o600));
        serde_json::to_writer(&mut body_file, &body).map_err(|e| e.to_string())?;

        let mut cmd = Command::new("curl");
        cmd.args([
            "-sS",
            "--fail-with-body",
            "-K",
            cfg_path.to_str().unwrap_or_default(),
            "--data-binary",
            &format!("@{}", body_path.display()),
            &url,
        ])
        .env("PATH", login_path);

        let output = health::output_timeout(cmd, Duration::from_secs(60))
            .map_err(|e| format!("请求模型接口失败：{e}"))?;
        if !output.status.success() {
            let err_text = String::from_utf8_lossy(&output.stderr);
            let body_text = String::from_utf8_lossy(&output.stdout);
            return Err(format!("模型接口返回错误：{err_text} {body_text}").trim().to_string());
        }
        let resp: Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("解析模型响应失败：{e}"))?;

        let text = if eff.provider == "anthropic" {
            resp["content"]
                .as_array()
                .and_then(|arr| arr.iter().find_map(|b| b["text"].as_str()))
                .unwrap_or_default()
                .to_string()
        } else {
            resp["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or_default()
                .to_string()
        };

        let json_str = extract_json_object(&text)
            .ok_or_else(|| "模型未返回有效 JSON 对象".to_string())?;
        serde_json::from_str(&json_str).map_err(|e| format!("模型输出 JSON 格式无效：{e}"))
    })();

    let _ = fs::remove_file(&cfg_path);
    let _ = fs::remove_file(&body_path);
    result
}

fn heuristic_target_folder(note: &index::Note) -> &'static str {
    let text = format!("{} {}", note.raw_sources.join(" "), note.body);
    if text.contains("x.com/") || text.contains("twitter.com/") || note.tags.iter().any(|t| t.contains("X") || t.contains("播客") || t.contains("视频")) {
        "10_Sources/media"
    } else if note.char_count > 6000 || note.tags.iter().any(|t| t.contains("书") || t.contains("研报")) {
        "10_Sources/books"
    } else {
        "10_Sources/articles"
    }
}

fn heuristic_triage_proposal(
    note: &index::Note,
    default_moc_id: &str,
    existing_tags: &[String],
) -> InboxTriageProposalDto {
    let paragraphs: Vec<String> = note
        .body
        .split("\n\n")
        .map(|s| s.trim().replace('\n', " "))
        .filter(|s| !s.is_empty() && !s.starts_with("---") && !s.starts_with("![["))
        .take(6)
        .collect();

    let bullets: Vec<String> = note
        .body
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("- ") || l.starts_with("* ") || l.starts_with("### ") || l.starts_with("## "))
        .map(|l| l.trim_start_matches(['-', '*', '#', ' ']).trim().to_string())
        .filter(|l| l.chars().count() >= 6)
        .take(5)
        .collect();

    let core_points = if !bullets.is_empty() {
        bullets.iter().take(3).cloned().collect()
    } else if !paragraphs.is_empty() {
        paragraphs
            .iter()
            .take(3)
            .map(|p| p.chars().take(90).collect())
            .collect()
    } else {
        vec![format!("围绕「{}」沉淀原始素材记录，建议提炼关键结论。", note.title)]
    };

    let engineering_details = bullets
        .iter()
        .skip(3)
        .take(2)
        .cloned()
        .collect::<Vec<_>>();
    let engineering_details = if engineering_details.is_empty() {
        vec!["保留原文方法步骤、上下文链接与核心参数供后续复盘。".into()]
    } else {
        engineering_details
    };

    let mut clean_tags: Vec<String> = note
        .tags
        .iter()
        .filter(|t| t.as_str() != "待整理")
        .cloned()
        .collect();
    if clean_tags.is_empty() {
        if let Some(tag) = existing_tags.iter().find(|t| !t.starts_with("系统/") && !t.starts_with("创作/")) {
            clean_tags.push(tag.clone());
        } else {
            clean_tags.push("AI/工程".into());
        }
    }

    let summary = if !note.summary_is_fallback && !note.summary.trim().is_empty() {
        note.summary.clone()
    } else {
        paragraphs
            .first()
            .map(|p| p.chars().take(75).collect())
            .filter(|s: &String| !s.is_empty())
            .unwrap_or_else(|| format!("{} 的精读整理与要点归档。", note.title))
    };

    let clean_title = note
        .title
        .trim()
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '-')
        .trim()
        .to_string();
    let final_title = if clean_title.is_empty() {
        note.title.clone()
    } else {
        clean_title
    };

    let target_folder = heuristic_target_folder(note).to_string();
    let card_title = format!("{}核心方法", final_title.chars().take(24).collect::<String>());
    let card_body = format!(
        "## 核心结论\n\n> {}\n\n## 展开说明\n\n{}\n\n## 适用边界与注意事项\n\n- 提炼自《{}》，需结合当前实战场景验证边界条件。\n",
        summary,
        core_points
            .iter()
            .map(|p| format!("- {p}"))
            .collect::<Vec<_>>()
            .join("\n"),
        final_title
    );

    InboxTriageProposalDto {
        source_note_id: note.id.clone(),
        source_title: note.title.clone(),
        expected_hash: note.content_hash.clone(),
        core_points,
        engineering_details,
        limitations: vec!["来自外部信息源，需结合个人项目经验验证适用边界。".into()],
        relevance: "契合个人 AI 与工程知识沉淀主线，可作为后续方法卡与选题素材。".into(),
        recommended_action: "distill_knowledge".into(),
        target_folder,
        suggested_title: final_title.clone(),
        suggested_summary: summary.clone(),
        suggested_tags: clean_tags.clone(),
        suggested_status: "seed".into(),
        distill_cards: vec![DistillCardProposalDto {
            enabled: true,
            kind: "playbook".into(),
            title: card_title,
            summary,
            tags: clean_tags,
            moc_id: default_moc_id.to_string(),
            body_markdown: card_body,
        }],
        derived_output: Some(DerivedOutputProposalDto {
            enabled: false,
            kind: "idea".into(),
            title: format!("{}实战拆解", final_title.chars().take(22).collect::<String>()),
            summary: format!("结合《{}》提炼可落地的工程实践与踩坑复盘。", final_title),
            angle: "从实际问题切入，拆解可复用模式与反直觉边界".into(),
            platforms: vec!["wechat".into(), "xhs".into()],
        }),
        generated_by: "heuristic".into(),
    }
}

pub fn propose_inbox_triage(
    runtime: &Runtime,
    vault_id: &str,
    note_ids: Option<Vec<String>>,
) -> Result<Vec<InboxTriageProposalDto>, Value> {
    let vault = runtime
        .mounted(vault_id)
        .map_err(|e| writer::failure("INVALID_INPUT", e))?;
    let root = &vault.root_path;

    let mut targets: Vec<&index::Note> = runtime
        .index
        .notes
        .iter()
        .filter(|n| n.zone == "00_Inbox" && n.id.matches('/').count() == 1)
        .collect();
    if let Some(filter) = note_ids.filter(|ids| !ids.is_empty()) {
        targets.retain(|n| filter.contains(&n.id));
    }
    targets.sort_by(|a, b| a.created.cmp(&b.created).then_with(|| a.id.cmp(&b.id)));
    targets.truncate(5);

    if targets.is_empty() {
        return Ok(vec![]);
    }

    let mocs: Vec<(&str, &str)> = runtime
        .index
        .notes
        .iter()
        .filter(|n| n.id.starts_with("20_Knowledge/moc/"))
        .map(|n| (n.id.as_str(), n.title.as_str()))
        .collect();
    let default_moc_id = mocs
        .iter()
        .find(|(id, _)| *id == "20_Knowledge/moc/知识库总览-MOC.md")
        .or_else(|| mocs.first())
        .map(|(id, _)| *id)
        .unwrap_or("20_Knowledge/moc/知识库总览-MOC.md");

    let existing_tags: Vec<String> = runtime
        .index
        .notes
        .iter()
        .flat_map(|n| n.tags.iter().cloned())
        .collect();

    let catalog_ctx = read_context_snippet(root, "90_System/catalog.md", 3000);
    let profile_ctx = format!(
        "{}\n{}",
        read_context_snippet(root, "30_Me/profile/个人档案.md", 1500),
        read_context_snippet(root, "30_Me/profile/写作风格与平台规范.md", 1500)
    );
    let cfg = runtime.settings.agent.effective();
    let use_llm = cfg.is_llm_configured();

    let mut proposals = Vec::with_capacity(targets.len());
    for note in targets {
        let mut proposal = heuristic_triage_proposal(note, default_moc_id, &existing_tags);
        if use_llm {
            let moc_list = mocs
                .iter()
                .map(|(id, title)| format!("- {id} ({title})"))
                .collect::<Vec<_>>()
                .join("\n");
            let system_prompt = "你是 Blog-Notes 个人 AI 知识库的资深编辑部主任（执行 inbox-triage Phase 1）。\
            请精读笔记正文并结合知识库总目录、MOC 列表和作者个人档案，输出严格符合结构的 JSON 精读与入库提案。";
            let user_prompt = format!(
                "【知识库 MOC 列表】\n{moc_list}\n\n【作者档案与写作规范摘要】\n{profile_ctx}\n\n【现有目录摘要】\n{catalog_ctx}\n\n\
                【待精读笔记】\n路径：{}\n标题：{}\n标签：{:?}\n正文：\n{}\n\n\
                请输出 JSON，字段包括：\n\
                - corePoints: string[] (3-5条)\n\
                - engineeringDetails: string[] (2-4条)\n\
                - limitations: string[] (1-3条)\n\
                - relevance: string\n\
                - recommendedAction: \"keep_source\" | \"distill_knowledge\" | \"archive\" | \"keep_inbox\"\n\
                - targetFolder: \"10_Sources/articles\" | \"10_Sources/books\" | \"10_Sources/media\" | \"90_System/archive\"\n\
                - suggestedTitle: string\n\
                - suggestedSummary: string (20-80字)\n\
                - suggestedTags: string[] (层级标签如 AI/Agent，勿含 待整理)\n\
                - suggestedStatus: \"seed\" | \"evergreen\"\n\
                - distillCards: [{{ enabled: boolean, kind: \"concept\"|\"playbook\"|\"case\", title: string, summary: string, tags: string[], mocId: string, bodyMarkdown: string }}]\n\
                - derivedOutput: {{ enabled: boolean, kind: \"thought\"|\"idea\", title: string, summary: string, angle: string, platforms: string[] }} | null",
                note.id,
                note.title,
                note.tags,
                note.body.chars().take(6500).collect::<String>()
            );

            if let Ok(val) = invoke_llm_json(&cfg, &runtime.login_path, system_prompt, &user_prompt) {
                if let Some(arr) = val["corePoints"].as_array() {
                    let items: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
                    if !items.is_empty() { proposal.core_points = items; }
                }
                if let Some(arr) = val["engineeringDetails"].as_array() {
                    let items: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
                    if !items.is_empty() { proposal.engineering_details = items; }
                }
                if let Some(arr) = val["limitations"].as_array() {
                    let items: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect();
                    if !items.is_empty() { proposal.limitations = items; }
                }
                if let Some(s) = val["relevance"].as_str().filter(|s| !s.trim().is_empty()) {
                    proposal.relevance = s.to_string();
                }
                if let Some(act) = val["recommendedAction"].as_str().filter(|a| matches!(*a, "keep_source" | "distill_knowledge" | "archive" | "keep_inbox")) {
                    proposal.recommended_action = act.to_string();
                }
                if let Some(folder) = val["targetFolder"].as_str().filter(|f| matches!(*f, "10_Sources/articles" | "10_Sources/books" | "10_Sources/media" | "90_System/archive")) {
                    proposal.target_folder = folder.to_string();
                }
                if let Some(s) = val["suggestedTitle"].as_str().filter(|s| !s.trim().is_empty()) {
                    proposal.suggested_title = s.trim().to_string();
                }
                if let Some(s) = val["suggestedSummary"].as_str().filter(|s| !s.trim().is_empty()) {
                    proposal.suggested_summary = s.trim().to_string();
                }
                if let Some(arr) = val["suggestedTags"].as_array() {
                    let tags: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(str::trim).filter(|t| !t.is_empty() && *t != "待整理").map(str::to_owned)).collect();
                    if !tags.is_empty() { proposal.suggested_tags = tags; }
                }
                if let Some(st) = val["suggestedStatus"].as_str().filter(|s| matches!(*s, "seed" | "evergreen")) {
                    proposal.suggested_status = st.to_string();
                }
                if let Some(cards) = val["distillCards"].as_array() {
                    let parsed: Vec<DistillCardProposalDto> = cards.iter().filter_map(|c| {
                        let kind = c["kind"].as_str().filter(|k| matches!(*k, "concept" | "playbook" | "case"))?.to_string();
                        let title = c["title"].as_str()?.trim().to_string();
                        let summary = c["summary"].as_str()?.trim().to_string();
                        if title.is_empty() || summary.is_empty() { return None; }
                        let tags: Vec<String> = c["tags"].as_array().map(|a| a.iter().filter_map(|t| t.as_str().map(str::to_owned)).collect()).filter(|v: &Vec<String>| !v.is_empty()).unwrap_or_else(|| proposal.suggested_tags.clone());
                        let moc_id = c["mocId"].as_str().filter(|id| mocs.iter().any(|(m, _)| m == id)).unwrap_or(default_moc_id).to_string();
                        let body_markdown = c["bodyMarkdown"].as_str().unwrap_or_default().to_string();
                        Some(DistillCardProposalDto {
                            enabled: c["enabled"].as_bool().unwrap_or(true),
                            kind,
                            title,
                            summary,
                            tags,
                            moc_id,
                            body_markdown,
                        })
                    }).collect();
                    if !parsed.is_empty() { proposal.distill_cards = parsed; }
                }
                if let Ok(derived) = serde_json::from_value::<DerivedOutputProposalDto>(val["derivedOutput"].clone()) {
                    if !derived.title.trim().is_empty() {
                        proposal.derived_output = Some(derived);
                    }
                }
                proposal.generated_by = if cfg.provider == "cli" { "cli".into() } else { "llm".into() };
            }
        }
        proposals.push(proposal);
    }

    Ok(proposals)
}

pub fn expand_idea_to_package(
    runtime: &mut Runtime,
    vault_id: &str,
    idea_note_id: &str,
) -> Result<Value, Value> {
    let vault = runtime
        .mounted(vault_id)
        .map_err(|e| writer::failure("INVALID_INPUT", e))?
        .clone();
    let root = &vault.root_path;

    let idea = runtime
        .index
        .notes
        .iter()
        .find(|n| n.id == idea_note_id)
        .cloned()
        .ok_or_else(|| writer::failure("STALE", "找不到目标选题或笔记"))?;

    let related_notes: Vec<index::Note> = runtime
        .index
        .notes
        .iter()
        .filter(|n| idea.outgoing.contains(&n.id) || idea.incoming.contains(&n.id))
        .filter(|n| n.role == "content")
        .cloned()
        .collect();

    let source_ids: Vec<String> = related_notes
        .iter()
        .filter(|n| n.zone == "10_Sources")
        .map(|n| n.id.clone())
        .collect();
    let mut related_ids: Vec<String> = vec![idea.id.clone()];
    for n in &related_notes {
        if n.is_knowledge() && !related_ids.contains(&n.id) {
            related_ids.push(n.id.clone());
        }
    }

    let profile_ctx = format!(
        "{}\n{}",
        read_context_snippet(root, "30_Me/profile/个人档案.md", 2000),
        read_context_snippet(root, "30_Me/profile/写作风格与平台规范.md", 2500)
    );

    let angle = idea
        .angle
        .clone()
        .filter(|a| !a.trim().is_empty())
        .unwrap_or_else(|| idea.summary.clone());

    let ref_blocks = related_notes
        .iter()
        .map(|n| format!("### [[{}]] ({})\n摘要：{}\n{}", n.stem, n.id, n.summary, n.body.chars().take(1500).collect::<String>()))
        .collect::<Vec<_>>()
        .join("\n\n");

    let mut wechat_body = format!(
        "# {}\n\n> 备选标题：\n> 1. {}\n> 2. 为什么很多人做不好这件事？{}\n\n## 引言（结论先行）\n\n{}\n\n## 一、核心拆解\n\n{}\n\n## 二、结合库内沉淀的方法与证据\n\n{}\n\n## 三、踩坑与边界\n\n- 不要跳过前置约束与校验门禁，先把事实源边界画清楚。\n\n## 结语与行动建议\n\n从今天最小可验证的一步开始落地，持续把过程沉淀进你的知识库。\n",
        idea.title,
        idea.title,
        angle,
        angle,
        idea.body.trim(),
        if related_notes.is_empty() {
            "- 结合实际项目场景补充案例细节。".to_string()
        } else {
            related_notes
                .iter()
                .map(|n| format!("- 参考 [[{}]]：{}", n.stem, n.summary))
                .collect::<Vec<_>>()
                .join("\n")
        }
    );

    let mut xhs_body = format!(
        "# {}\n\n## 备选标题（20 字以内）\n\n1. {}\n2. 别再盲目堆功能！这套思路真香\n3. 一图看懂：{}\n\n## 卡片分页结构（配图存同级 `assets/`）\n\n- **P1 封面**：{} / {}\n- **P2 痛点对比**：凭感觉试错 vs 结构化闭环\n- **P3 核心要点**：{}\n- **P4 实战抓手**：{}\n- **P5 避坑边界**：先画清事实源边界，再自动化\n- **P6 总结与行动**：收藏这份结构化清单，今天就能上手\n\n## 正文文案（300–600 字）\n\n{}\n\n结合最近在知识库里沉淀的实践（{}），核心突破就一句话：{}\n\n如果你也在折腾同类工作流，评论区聊聊你卡在哪一步👇\n\n## 话题标签\n\n#AI工作流 #个人知识库 #效率工具 #独立开发\n",
        idea.title,
        idea.title.chars().take(18).collect::<String>(),
        idea.title.chars().take(14).collect::<String>(),
        idea.title,
        angle.chars().take(24).collect::<String>(),
        idea.summary,
        related_notes.first().map(|n| format!("[[{}]]", n.stem)).unwrap_or_else(|| "复用标准工作流".into()),
        idea.summary,
        related_notes.iter().map(|n| format!("[[{}]]", n.stem)).collect::<Vec<_>>().join("、"),
        angle
    );

    let mut generated_by = "heuristic";
    let cfg = runtime.settings.agent.effective();
    if cfg.is_llm_configured() {
        let system_prompt = "你是面向公众号与小红书的个人专栏主笔（执行 kb-curator 一鱼多吃内容创作流）。\
        请严格遵循作者的个人档案与平台规范，基于选题与关联知识卡生成双平台初稿。";
        let user_prompt = format!(
            "【作者档案与写作风格】\n{profile_ctx}\n\n【目标选题】\n标题：{}\n切入角度：{angle}\n摘要：{}\n正文：\n{}\n\n\
            【关联知识卡与素材】\n{ref_blocks}\n\n\
            请输出 JSON：{{\"wechatBody\": \"公众号长文 Markdown（保留 [[双链]]，不含 YAML 头）\", \"xhsBody\": \"小红书分页卡片与文案 Markdown（不含 YAML 头）\"}}",
            idea.title, idea.summary, idea.body
        );
        if let Ok(val) = invoke_llm_json(&cfg, &runtime.login_path, system_prompt, &user_prompt) {
            if let Some(w) = val["wechatBody"].as_str().filter(|s| !s.trim().is_empty()) {
                wechat_body = w.trim().to_string();
                generated_by = if cfg.provider == "cli" { "cli" } else { "llm" };
            }
            if let Some(x) = val["xhsBody"].as_str().filter(|s| !s.trim().is_empty()) {
                xhs_body = x.trim().to_string();
            }
        }
    }

    let clean_tags: Vec<String> = idea
        .tags
        .iter()
        .filter(|t| t.as_str() != "待整理")
        .cloned()
        .collect();
    let tags = if clean_tags.is_empty() {
        vec!["创作/公众号".into(), "创作/小红书".into()]
    } else {
        clean_tags
    };

    let mut out = writer::create_draft_package(
        runtime,
        vault_id,
        writer::DraftPackageInput {
            title: idea.title.clone(),
            summary: if idea.summary.trim().is_empty() {
                angle.clone()
            } else {
                idea.summary.clone()
            },
            tags,
            angle: Some(angle),
            related_note_ids: related_ids,
            source_note_ids: Some(source_ids),
            wechat_body: Some(wechat_body),
            xhs_body: Some(xhs_body),
        },
    )?;
    out["generatedBy"] = json!(generated_by);
    Ok(out)
}

pub fn git_sync(root: &Path, login_path: &str, action: &str) -> Result<Value, String> {
    let run_git = |args: &[&str]| -> Result<String, String> {
        let mut cmd = Command::new("git");
        cmd.args(args).current_dir(root).env("PATH", login_path);
        let out = health::output_timeout(cmd, Duration::from_secs(20))
            .map_err(|e| format!("无法执行 git {}：{e}", args.join(" ")))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            return Err(format!("git {} 失败：{err} {stdout}", args.join(" ")).trim().to_string());
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    };

    if !root.join(".git").exists() {
        return Err("当前知识库目录不是 Git 仓库".into());
    }

    let branch = run_git(&["rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_else(|_| "main".into());
    let has_remote = run_git(&["remote"]).map(|r| !r.is_empty()).unwrap_or(false);

    if action == "status" {
        let status = run_git(&["status", "--porcelain"])?;
        return Ok(json!({
            "branch": branch,
            "hasRemote": has_remote,
            "dirty": !status.is_empty(),
            "changes": status.lines().count(),
        }));
    }

    let mut pulled = false;
    let mut pushed = false;
    let mut committed = false;

    if has_remote && matches!(action, "pull" | "sync") {
        let _ = run_git(&["pull", "--rebase", "--autostash"])?;
        pulled = true;
    }

    if action == "sync" {
        let status = run_git(&["status", "--porcelain"])?;
        if !status.is_empty() {
            run_git(&["add", "-A"])?;
            run_git(&["commit", "-m", "chore(kb): sync from XT_Carft"])?;
            committed = true;
        }
        if has_remote {
            run_git(&["push"])?;
            pushed = true;
        }
    }

    Ok(json!({
        "branch": branch,
        "hasRemote": has_remote,
        "pulled": pulled,
        "committed": committed,
        "pushed": pushed,
    }))
}
