use std::collections::HashMap;
use serde_json::{json, Value};

use crate::models::BlockRecordDto;

/// Intermediate representation of a parsed Craft block (and optional nested subpage children).
#[derive(Debug, Clone)]
pub struct ParsedBlockSpec {
    pub block_type: String,
    pub content: Value,
    pub style: Value,
    pub children: Vec<ParsedBlockSpec>,
}

#[derive(Debug, Clone, PartialEq)]
struct ActiveMarks {
    bold: bool,
    italic: bool,
    strike: bool,
    highlight: bool,
    link_href: Option<String>,
}

impl ActiveMarks {
    fn none() -> Self {
        Self {
            bold: false,
            italic: false,
            strike: false,
            highlight: false,
            link_href: None,
        }
    }

    fn to_tiptap_marks(&self) -> Vec<Value> {
        let mut marks = Vec::new();
        if self.bold {
            marks.push(json!({ "type": "bold" }));
        }
        if self.italic {
            marks.push(json!({ "type": "italic" }));
        }
        if self.strike {
            marks.push(json!({ "type": "strike" }));
        }
        if self.highlight {
            marks.push(json!({
                "type": "highlight",
                "attrs": { "color": "rgba(250, 204, 21, 0.36)" }
            }));
        }
        if let Some(ref href) = self.link_href {
            marks.push(json!({
                "type": "link",
                "attrs": {
                    "href": href,
                    "target": "_blank",
                    "rel": "noopener noreferrer"
                }
            }));
        }
        marks
    }
}

pub fn normalize_code_language(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "ts" | "tsx" | "typescript" => "typescript",
        "js" | "jsx" | "javascript" | "mjs" | "cjs" => "javascript",
        "rs" | "rust" => "rust",
        "py" | "python" => "python",
        "json" | "jsonc" | "jsonl" => "json",
        "sh" | "bash" | "zsh" | "shell" | "console" => "bash",
        "html" | "xml" | "svg" | "vue" => "html",
        "css" | "scss" | "less" => "css",
        "sql" | "sqlite" | "postgres" => "sql",
        "go" | "golang" => "go",
        "yml" | "yaml" => "yaml",
        "md" | "markdown" => "markdown",
        "" => "plaintext",
        _ => "plaintext",
    }
}

fn push_text_run(nodes: &mut Vec<Value>, plain: &mut String, segment: &str, marks: &ActiveMarks) {
    if segment.is_empty() {
        return;
    }
    plain.push_str(segment);
    let mark_list = marks.to_tiptap_marks();

    // Coalesce adjacent text nodes that carry identical marks
    if let Some(last) = nodes.last_mut() {
        let is_text = last.get("type").and_then(Value::as_str) == Some("text");
        if is_text {
            let existing_marks = last
                .get("marks")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if existing_marks == mark_list {
                if let Some(prev_str) = last.get("text").and_then(Value::as_str) {
                    let combined = format!("{prev_str}{segment}");
                    last["text"] = Value::String(combined);
                    return;
                }
            }
        }
    }

    if mark_list.is_empty() {
        nodes.push(json!({
            "type": "text",
            "text": segment
        }));
    } else {
        nodes.push(json!({
            "type": "text",
            "text": segment,
            "marks": mark_list
        }));
    }
}

fn parse_inline_segment(
    input: &str,
    marks: &ActiveMarks,
    nodes: &mut Vec<Value>,
    plain: &mut String,
) {
    let chars: Vec<(usize, char)> = input.char_indices().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut literal_buf = String::new();

    let flush_buf = |buf: &mut String, nodes: &mut Vec<Value>, plain: &mut String| {
        if !buf.is_empty() {
            push_text_run(nodes, plain, buf, marks);
            buf.clear();
        }
    };

    while i < len {
        let (byte_pos, ch) = chars[i];
        let rest = &input[byte_pos..];

        // 1. Hard line break inside multi-line block
        if ch == '\n' {
            flush_buf(&mut literal_buf, nodes, plain);
            plain.push('\n');
            nodes.push(json!({ "type": "hardBreak" }));
            i += 1;
            continue;
        }

        // 2. Escaped Markdown punctuation `\*`, `\_`, `` \` ``, `\[`, etc.
        if ch == '\\' && i + 1 < len {
            let next_ch = chars[i + 1].1;
            if matches!(
                next_ch,
                '\\' | '`' | '*' | '_' | '{' | '}' | '[' | ']' | '(' | ')' | '#' | '+' | '-' | '.' | '!' | '~' | '='
            ) {
                literal_buf.push(next_ch);
                i += 2;
                continue;
            }
        }

        // 3. Inline code span `` `code` ``
        if ch == '`' {
            let after_tick = &rest[1..];
            if let Some(end_rel) = after_tick.find('`') {
                let code_content = &after_tick[..end_rel];
                if !code_content.is_empty() && !code_content.contains('\n') {
                    flush_buf(&mut literal_buf, nodes, plain);
                    plain.push_str(code_content);
                    let mut code_marks = marks.to_tiptap_marks();
                    code_marks.push(json!({ "type": "code" }));
                    nodes.push(json!({
                        "type": "text",
                        "text": code_content,
                        "marks": code_marks
                    }));
                    let consumed_bytes = 1 + end_rel + 1;
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }

        // 4. Inline link `[label](url)` (only when not already inside a link and not `![image]`)
        if ch == '[' && marks.link_href.is_none() {
            if let Some((label, href, consumed_bytes)) = try_parse_markdown_link(rest) {
                flush_buf(&mut literal_buf, nodes, plain);
                let mut next_marks = marks.clone();
                next_marks.link_href = Some(href);
                parse_inline_segment(label, &next_marks, nodes, plain);
                while i < len && chars[i].0 < byte_pos + consumed_bytes {
                    i += 1;
                }
                continue;
            }
        }

        // 5. Bold + Italic `***text***`
        if rest.starts_with("***") {
            let after = &rest[3..];
            if let Some(end_rel) = after.find("***") {
                let inner = &after[..end_rel];
                if !inner.trim().is_empty() {
                    flush_buf(&mut literal_buf, nodes, plain);
                    let mut next_marks = marks.clone();
                    next_marks.bold = true;
                    next_marks.italic = true;
                    parse_inline_segment(inner, &next_marks, nodes, plain);
                    let consumed_bytes = 3 + end_rel + 3;
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }

        // 6. Bold `**text**` or `__text__`
        if rest.starts_with("**") || rest.starts_with("__") {
            let delim = &rest[..2];
            let prev_alnum = i > 0 && chars[i - 1].1.is_ascii_alphanumeric();
            if !(delim == "__" && prev_alnum) {
                let after = &rest[2..];
                if let Some(end_rel) = after.find(delim) {
                    let inner = &after[..end_rel];
                    let after_delim = &after[end_rel + 2..];
                    let next_alnum = after_delim
                        .chars()
                        .next()
                        .map(|c| c.is_ascii_alphanumeric())
                        .unwrap_or(false);
                    if !inner.trim().is_empty() && !(delim == "__" && next_alnum) {
                        flush_buf(&mut literal_buf, nodes, plain);
                        let mut next_marks = marks.clone();
                        next_marks.bold = true;
                        parse_inline_segment(inner, &next_marks, nodes, plain);
                        let consumed_bytes = 2 + end_rel + 2;
                        while i < len && chars[i].0 < byte_pos + consumed_bytes {
                            i += 1;
                        }
                        continue;
                    }
                }
            }
        }

        // 7. Strikethrough `~~text~~`
        if rest.starts_with("~~") {
            let after = &rest[2..];
            if let Some(end_rel) = after.find("~~") {
                let inner = &after[..end_rel];
                if !inner.trim().is_empty() {
                    flush_buf(&mut literal_buf, nodes, plain);
                    let mut next_marks = marks.clone();
                    next_marks.strike = true;
                    parse_inline_segment(inner, &next_marks, nodes, plain);
                    let consumed_bytes = 2 + end_rel + 2;
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }

        // 8. Highlight `==text==`
        if rest.starts_with("==") {
            let after = &rest[2..];
            if let Some(end_rel) = after.find("==") {
                let inner = &after[..end_rel];
                if !inner.trim().is_empty() {
                    flush_buf(&mut literal_buf, nodes, plain);
                    let mut next_marks = marks.clone();
                    next_marks.highlight = true;
                    parse_inline_segment(inner, &next_marks, nodes, plain);
                    let consumed_bytes = 2 + end_rel + 2;
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }

        // 9. Italic `*text*` or word-bounded `_text_` (never breaks snake_case identifiers!)
        if ch == '*' || ch == '_' {
            let prev_alnum = i > 0 && chars[i - 1].1.is_ascii_alphanumeric();
            if !(ch == '_' && prev_alnum) {
                let after = &rest[1..];
                if let Some(end_rel) = find_single_delimiter(after, ch) {
                    let inner = &after[..end_rel];
                    let after_close = &after[end_rel + 1..];
                    let next_alnum = after_close
                        .chars()
                        .next()
                        .map(|c| c.is_ascii_alphanumeric())
                        .unwrap_or(false);
                    if !inner.is_empty()
                        && !inner.starts_with(' ')
                        && !inner.ends_with(' ')
                        && !inner.contains('\n')
                        && !(ch == '_' && next_alnum)
                    {
                        flush_buf(&mut literal_buf, nodes, plain);
                        let mut next_marks = marks.clone();
                        next_marks.italic = true;
                        parse_inline_segment(inner, &next_marks, nodes, plain);
                        let consumed_bytes = 1 + end_rel + 1;
                        while i < len && chars[i].0 < byte_pos + consumed_bytes {
                            i += 1;
                        }
                        continue;
                    }
                }
            }
        }

        literal_buf.push(ch);
        i += 1;
    }

    flush_buf(&mut literal_buf, nodes, plain);
}

fn find_single_delimiter(haystack: &str, delim: char) -> Option<usize> {
    let bytes = haystack.as_bytes();
    let target = delim as u8;
    let mut idx = 0usize;
    while idx < bytes.len() {
        if bytes[idx] == b'\\' {
            idx += 2;
            continue;
        }
        if bytes[idx] == target {
            // Skip double delimiter (`**` or `__`)
            if idx + 1 < bytes.len() && bytes[idx + 1] == target {
                idx += 2;
                continue;
            }
            return Some(idx);
        }
        idx += 1;
    }
    None
}

fn try_parse_markdown_link(rest: &str) -> Option<(&str, String, usize)> {
    // Expect `[label](href)`
    let bytes = rest.as_bytes();
    if bytes.first().copied() != Some(b'[') {
        return None;
    }
    let mut depth = 0i32;
    let mut close_bracket = None;
    let mut idx = 0usize;
    while idx < bytes.len() {
        match bytes[idx] {
            b'\\' => {
                idx += 2;
                continue;
            }
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    close_bracket = Some(idx);
                    break;
                }
            }
            b'\n' => return None,
            _ => {}
        }
        idx += 1;
    }

    let close_idx = close_bracket?;
    let label = &rest[1..close_idx];
    if label.is_empty() {
        return None;
    }

    let after_bracket = &rest[close_idx + 1..];
    if !after_bracket.starts_with('(') {
        return None;
    }

    let close_paren = after_bracket.find(')')?;
    let raw_inside = after_bracket[1..close_paren].trim();
    if raw_inside.is_empty() || raw_inside.contains('\n') {
        return None;
    }

    let href_part = raw_inside
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches('<')
        .trim_matches('>');
    if href_part.is_empty() {
        return None;
    }

    let total_consumed = close_idx + 1 + close_paren + 1;
    Some((label, href_part.to_string(), total_consumed))
}

/// Parses inline Markdown into `(plain_text, tiptap_inline_nodes)` compatible with `editorBridge.ts`.
pub fn parse_inline_markdown(raw: &str) -> (String, Vec<Value>) {
    let mut nodes = Vec::new();
    let mut plain = String::new();
    parse_inline_segment(raw, &ActiveMarks::none(), &mut nodes, &mut plain);
    (plain, nodes)
}

fn build_rich_content(raw_markdown_inline: &str) -> Value {
    let (plain, inline_nodes) = parse_inline_markdown(raw_markdown_inline);
    if inline_nodes.is_empty() {
        json!({ "text": plain })
    } else {
        json!({
            "text": plain,
            "inlineContent": inline_nodes
        })
    }
}

fn is_horizontal_rule(trimmed: &str) -> bool {
    if trimmed.len() < 3 {
        return false;
    }
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.len() < 3 {
        return false;
    }
    let first = compact.chars().next().unwrap_or(' ');
    if !matches!(first, '-' | '*' | '_') {
        return false;
    }
    compact.chars().all(|c| c == first)
}

fn parse_standalone_image(trimmed: &str) -> Option<(String, String, String)> {
    // Matches `![alt](src "optional caption")`
    if !trimmed.starts_with("![") || !trimmed.ends_with(')') {
        return None;
    }
    let close_bracket = trimmed.find("](")?;
    let alt = trimmed[2..close_bracket].trim().to_string();
    let inside = trimmed[close_bracket + 2..trimmed.len() - 1].trim();
    if inside.is_empty() {
        return None;
    }

    if let Some(quote_idx) = inside.find('"') {
        let src = inside[..quote_idx].trim().to_string();
        let caption = inside[quote_idx + 1..]
            .trim_end_matches('"')
            .trim()
            .to_string();
        if !src.is_empty() {
            return Some((alt, src, caption));
        }
    }

    Some((alt.clone(), inside.to_string(), String::new()))
}

fn parse_atx_heading(trimmed: &str) -> Option<(usize, &str)> {
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !rest.is_empty() && !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let clean = rest.trim().trim_end_matches('#').trim();
    Some((hashes, clean))
}

fn parse_task_item(trimmed: &str) -> Option<(bool, &str)> {
    // Supports `- [ ] text`, `- [x] text`, `* [X] text`, `+ [ ] text`
    for prefix in ["- ", "* ", "+ "] {
        if let Some(after) = trimmed.strip_prefix(prefix) {
            let after = after.trim_start();
            if let Some(body) = after.strip_prefix("[ ]") {
                return Some((false, body.trim()));
            }
            if let Some(body) = after
                .strip_prefix("[x]")
                .or_else(|| after.strip_prefix("[X]"))
            {
                return Some((true, body.trim()));
            }
        }
    }
    None
}

fn parse_bullet_item(trimmed: &str) -> Option<&str> {
    for prefix in ["- ", "* ", "+ ", "• "] {
        if let Some(after) = trimmed.strip_prefix(prefix) {
            return Some(after.trim());
        }
    }
    None
}

fn parse_numbered_item(trimmed: &str) -> Option<&str> {
    let digits = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits == 0 || digits > 6 {
        return None;
    }
    let rest = &trimmed[digits..];
    if let Some(after) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
        return Some(after.trim());
    }
    None
}

fn is_table_line(trimmed: &str) -> bool {
    trimmed.starts_with('|') && trimmed.ends_with('|') && trimmed.len() >= 3
}

fn detect_callout_meta(raw_quote: &str) -> Option<(&'static str, &'static str, String)> {
    let trimmed = raw_quote.trim();

    // 1. GitHub-flavored Alerts: `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`
    let alert_types: [(&str, &str, &str); 5] = [
        ("[!NOTE]", "💡", "blue"),
        ("[!TIP]", "🎯", "emerald"),
        ("[!IMPORTANT]", "✨", "violet"),
        ("[!WARNING]", "⚠️", "amber"),
        ("[!CAUTION]", "🔥", "rose"),
    ];
    for (tag, icon, color) in alert_types {
        if trimmed.len() >= tag.len() && trimmed[..tag.len()].eq_ignore_ascii_case(tag) {
            let remainder = trimmed[tag.len()..]
                .trim_start_matches([' ', '\t', '\n', ':'])
                .trim()
                .to_string();
            return Some((icon, color, remainder));
        }
    }

    // 2. Leading Callout Emoji (`> 💡 ...`, `> ✨ ...`, `> ⚠️ ...`)
    let emoji_prefixes: [(&str, &str, &str); 8] = [
        ("💡", "💡", "blue"),
        ("✨", "✨", "amber"),
        ("🎯", "🎯", "emerald"),
        ("⚠️", "⚠️", "amber"),
        ("🔥", "🔥", "rose"),
        ("📌", "📌", "violet"),
        ("🤖", "🤖", "blue"),
        ("🧭", "🧭", "blue"),
    ];
    for (emoji, icon, color) in emoji_prefixes {
        if let Some(after) = trimmed.strip_prefix(emoji) {
            let clean = after.trim().to_string();
            if !clean.is_empty() {
                return Some((icon, color, clean));
            }
        }
    }

    None
}

fn is_special_block_starter(trimmed: &str) -> bool {
    trimmed.is_empty()
        || trimmed.starts_with("```")
        || trimmed.starts_with("~~~")
        || trimmed.starts_with(":::card")
        || trimmed.starts_with('>')
        || is_horizontal_rule(trimmed)
        || parse_atx_heading(trimmed).is_some()
        || parse_standalone_image(trimmed).is_some()
        || parse_task_item(trimmed).is_some()
        || parse_bullet_item(trimmed).is_some()
        || parse_numbered_item(trimmed).is_some()
        || is_table_line(trimmed)
}

/// Parses clean Markdown text into a Craft-native `Vec<ParsedBlockSpec>` tree.
/// When `strip_leading_title` is provided, omits a redundant top `# Title` that duplicates the page header.
pub fn parse_markdown_to_blocks(
    markdown: &str,
    strip_leading_title: Option<&str>,
) -> Vec<ParsedBlockSpec> {
    let normalized = markdown.replace("\r\n", "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut out: Vec<ParsedBlockSpec> = Vec::new();
    let mut idx = 0usize;
    let mut checked_first_heading = false;

    while idx < lines.len() {
        let raw_line = lines[idx];
        let trimmed = raw_line.trim();

        if trimmed.is_empty() {
            idx += 1;
            continue;
        }

        // 1. Fenced Code Block (``` or ~~~)
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let fence = &trimmed[..3];
            let raw_lang = trimmed[3..].trim().split_whitespace().next().unwrap_or("");
            let lang = normalize_code_language(raw_lang);
            idx += 1;
            let mut code_lines = Vec::new();
            while idx < lines.len() {
                if lines[idx].trim().starts_with(fence) {
                    idx += 1;
                    break;
                }
                code_lines.push(lines[idx]);
                idx += 1;
            }
            let code_body = code_lines.join("\n");
            out.push(ParsedBlockSpec {
                block_type: "code".to_string(),
                content: json!({
                    "text": code_body,
                    "language": lang
                }),
                style: json!({
                    "hierarchy": "caption",
                    "decoration": "block",
                    "align": "left",
                    "listStyle": "none",
                    "color": "gray"
                }),
                children: Vec::new(),
            });
            checked_first_heading = true;
            continue;
        }

        // 2. Fenced Craft Subpage Card (`:::card Title | Optional Subtitle ... :::`)
        if let Some(after_directive) = trimmed.strip_prefix(":::card") {
            let header_spec = after_directive.trim();
            let (card_title_raw, card_sub_raw) = match header_spec.split_once('|') {
                Some((t, s)) => (t.trim(), s.trim()),
                None => (header_spec, ""),
            };
            let card_title = if card_title_raw.is_empty() {
                "Agent 子卡片"
            } else {
                card_title_raw
            };
            idx += 1;
            let mut inner_lines = Vec::new();
            let mut depth = 1usize;
            while idx < lines.len() {
                let t = lines[idx].trim();
                if t.starts_with(":::card") {
                    depth += 1;
                } else if t == ":::" {
                    depth -= 1;
                    if depth == 0 {
                        idx += 1;
                        break;
                    }
                }
                inner_lines.push(lines[idx]);
                idx += 1;
            }
            let inner_md = inner_lines.join("\n");
            let child_specs = parse_markdown_to_blocks(&inner_md, Some(card_title));
            let resolved_sub = if !card_sub_raw.is_empty() {
                card_sub_raw.to_string()
            } else {
                child_specs
                    .first()
                    .and_then(|c| c.content.get("text").and_then(Value::as_str))
                    .map(|s| s.chars().take(72).collect::<String>())
                    .unwrap_or_else(|| "点击展开嵌套卡片画布".to_string())
            };

            out.push(ParsedBlockSpec {
                block_type: "card".to_string(),
                content: json!({
                    "title": card_title,
                    "text": card_title,
                    "subtitle": resolved_sub,
                    "secondaryText": resolved_sub,
                    "icon": "🗂️",
                    "cardBadge": "Subpage Card",
                    "cardTheme": "ocean",
                    "starred": false
                }),
                style: json!({
                    "hierarchy": "strong",
                    "decoration": "block",
                    "align": "left",
                    "listStyle": "none",
                    "color": "blue",
                    "pageStyle": {
                        "fontFamily": "sans",
                        "backdrop": "slate",
                        "pageWidth": "standard",
                        "showCoverBand": true,
                        "showSubtitleMeta": true
                    }
                }),
                children: child_specs,
            });
            checked_first_heading = true;
            continue;
        }

        // 3. Divider (`---`, `***`, `___`)
        if is_horizontal_rule(trimmed) {
            out.push(ParsedBlockSpec {
                block_type: "divider".to_string(),
                content: json!({ "text": "---" }),
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "none",
                    "color": "default"
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 4. ATX Heading (`#` .. `######`)
        if let Some((level, heading_body)) = parse_atx_heading(trimmed) {
            let (plain_heading, _) = parse_inline_markdown(heading_body);
            if !checked_first_heading && level == 1 {
                checked_first_heading = true;
                if let Some(expected_title) = strip_leading_title {
                    if plain_heading.trim().eq_ignore_ascii_case(expected_title.trim()) {
                        idx += 1;
                        continue;
                    }
                }
            }
            checked_first_heading = true;
            let hierarchy = match level {
                1 => "title",
                2 => "subtitle",
                _ => "heading",
            };
            out.push(ParsedBlockSpec {
                block_type: "heading".to_string(),
                content: build_rich_content(heading_body),
                style: json!({
                    "hierarchy": hierarchy,
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "none",
                    "color": "default"
                }),
                children: Vec::new(),
            });
            idx += 1;
            continue;
        }

        // 5. Standalone Image (`![alt](src "caption")`)
        if let Some((alt, src, caption)) = parse_standalone_image(trimmed) {
            let label = if !caption.is_empty() {
                caption.clone()
            } else if !alt.is_empty() {
                alt.clone()
            } else {
                "图片块".to_string()
            };
            out.push(ParsedBlockSpec {
                block_type: "image".to_string(),
                content: json!({
                    "text": label,
                    "imageSrc": src,
                    "imageAlt": alt,
                    "imageCaption": caption,
                    "imageWidth": "standard"
                }),
                style: json!({
                    "hierarchy": "caption",
                    "decoration": "none",
                    "align": "center",
                    "listStyle": "none",
                    "color": "default"
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 6. Blockquote or Callout (`> ...`)
        if trimmed.starts_with('>') {
            let mut quote_lines = Vec::new();
            while idx < lines.len() {
                let qt = lines[idx].trim();
                if !qt.starts_with('>') {
                    break;
                }
                let stripped = qt
                    .strip_prefix("> ")
                    .or_else(|| qt.strip_prefix('>'))
                    .unwrap_or("");
                quote_lines.push(stripped);
                idx += 1;
            }
            let joined = quote_lines.join("\n").trim().to_string();
            if let Some((icon, color, callout_body)) = detect_callout_meta(&joined) {
                let mut content = build_rich_content(&callout_body);
                content["calloutIcon"] = Value::String(icon.to_string());
                out.push(ParsedBlockSpec {
                    block_type: "callout".to_string(),
                    content,
                    style: json!({
                        "hierarchy": "body",
                        "decoration": "block",
                        "align": "left",
                        "listStyle": "none",
                        "color": color
                    }),
                    children: Vec::new(),
                });
            } else {
                out.push(ParsedBlockSpec {
                    block_type: "quote".to_string(),
                    content: build_rich_content(&joined),
                    style: json!({
                        "hierarchy": "body",
                        "decoration": "focus",
                        "align": "left",
                        "listStyle": "none",
                        "color": "blue"
                    }),
                    children: Vec::new(),
                });
            }
            checked_first_heading = true;
            continue;
        }

        // 7. Task / Todo Item (`- [ ] ...` / `- [x] ...`)
        if let Some((checked, task_body)) = parse_task_item(trimmed) {
            let mut content = build_rich_content(task_body);
            content["checked"] = Value::Bool(checked);
            out.push(ParsedBlockSpec {
                block_type: "todo".to_string(),
                content,
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "todo",
                    "color": if checked { "emerald" } else { "default" }
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 8. Bullet List Item (`- ...` / `* ...` / `+ ...`)
        if let Some(bullet_body) = parse_bullet_item(trimmed) {
            out.push(ParsedBlockSpec {
                block_type: "bullet".to_string(),
                content: build_rich_content(bullet_body),
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "bullet",
                    "color": "default"
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 9. Numbered List Item (`1. ...`)
        if let Some(num_body) = parse_numbered_item(trimmed) {
            out.push(ParsedBlockSpec {
                block_type: "numbered".to_string(),
                content: build_rich_content(num_body),
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "numbered",
                    "color": "default"
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 10. Markdown Table (`| A | B |`) -> preserved cleanly as a Markdown code block
        if is_table_line(trimmed) {
            let mut tbl_lines = Vec::new();
            while idx < lines.len() && is_table_line(lines[idx].trim()) {
                tbl_lines.push(lines[idx].trim());
                idx += 1;
            }
            out.push(ParsedBlockSpec {
                block_type: "code".to_string(),
                content: json!({
                    "text": tbl_lines.join("\n"),
                    "language": "markdown"
                }),
                style: json!({
                    "hierarchy": "caption",
                    "decoration": "block",
                    "align": "left",
                    "listStyle": "none",
                    "color": "gray"
                }),
                children: Vec::new(),
            });
            checked_first_heading = true;
            continue;
        }

        // 11. Standard Paragraph (`text`): join consecutive prose lines until blank or block boundary
        let mut para_lines = vec![trimmed];
        idx += 1;
        while idx < lines.len() {
            let next_trimmed = lines[idx].trim();
            if is_special_block_starter(next_trimmed) {
                break;
            }
            para_lines.push(next_trimmed);
            idx += 1;
        }
        let joined_para = para_lines.join("\n");
        out.push(ParsedBlockSpec {
            block_type: "text".to_string(),
            content: build_rich_content(&joined_para),
            style: json!({
                "hierarchy": "body",
                "decoration": "none",
                "align": "left",
                "listStyle": "none",
                "color": "default"
            }),
            children: Vec::new(),
        });
        checked_first_heading = true;
    }

    out
}

/// Serializes TipTap `inlineContent` (or plain `text` fallback) back into clean inline Markdown.
pub fn serialize_inline_content(content: &Value) -> String {
    if let Some(nodes) = content.get("inlineContent").and_then(Value::as_array) {
        if !nodes.is_empty() {
            let mut rendered = String::new();
            for node in nodes {
                let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
                if ntype == "hardBreak" {
                    rendered.push('\n');
                    continue;
                }
                if ntype != "text" {
                    continue;
                }
                let raw_text = node.get("text").and_then(Value::as_str).unwrap_or("");
                if raw_text.is_empty() {
                    continue;
                }

                let marks = node
                    .get("marks")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();

                let mut is_code = false;
                let mut is_bold = false;
                let mut is_italic = false;
                let mut is_strike = false;
                let mut link_href: Option<&str> = None;

                for m in &marks {
                    match m.get("type").and_then(Value::as_str).unwrap_or("") {
                        "code" => is_code = true,
                        "bold" => is_bold = true,
                        "italic" => is_italic = true,
                        "strike" => is_strike = true,
                        "link" => {
                            link_href = m
                                .get("attrs")
                                .and_then(|a| a.get("href"))
                                .and_then(Value::as_str);
                        }
                        _ => {}
                    }
                }

                let mut piece = if is_code {
                    format!("`{raw_text}`")
                } else {
                    raw_text.to_string()
                };

                if !is_code {
                    if is_bold && is_italic {
                        piece = format!("***{piece}***");
                    } else if is_bold {
                        piece = format!("**{piece}**");
                    } else if is_italic {
                        piece = format!("*{piece}*");
                    }
                    if is_strike {
                        piece = format!("~~{piece}~~");
                    }
                }

                if let Some(href) = link_href {
                    piece = format!("[{piece}]({href})");
                }

                rendered.push_str(&piece);
            }
            return rendered;
        }
    }

    content
        .get("text")
        .and_then(Value::as_str)
        .or_else(|| content.get("title").and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

/// Serializes a Craft Page or Card container and its ordered child blocks into clean, Agent-friendly Markdown.
pub fn serialize_page_to_markdown(
    container: &BlockRecordDto,
    blocks: &[BlockRecordDto],
    subcard_children_map: &HashMap<String, Vec<BlockRecordDto>>,
) -> String {
    let mut sections: Vec<String> = Vec::new();

    let title = container
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("text").and_then(Value::as_str))
        .unwrap_or("未命名文档")
        .trim();
    let subtitle = container
        .content
        .get("subtitle")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("secondaryText").and_then(Value::as_str))
        .unwrap_or("")
        .trim();
    let icon = container
        .content
        .get("icon")
        .and_then(Value::as_str)
        .unwrap_or(if container.block_type == "card" { "🗂️" } else { "📝" })
        .trim();

    if icon.is_empty() {
        sections.push(format!("# {title}"));
    } else {
        sections.push(format!("# {icon} {title}"));
    }

    if !subtitle.is_empty() {
        sections.push(format!("*{subtitle}*"));
    }

    let body_md = serialize_block_list(blocks, subcard_children_map);
    if !body_md.is_empty() {
        sections.push(body_md);
    }

    sections.join("\n\n")
}

fn serialize_block_list(
    blocks: &[BlockRecordDto],
    subcard_children_map: &HashMap<String, Vec<BlockRecordDto>>,
) -> String {
    let mut chunks: Vec<String> = Vec::new();
    let mut idx = 0usize;

    while idx < blocks.len() {
        let blk = &blocks[idx];
        let btype = blk.block_type.as_str();

        // Group contiguous list items (`todo`, `bullet`, `numbered`) without extra blank lines between items
        if matches!(btype, "todo" | "bullet" | "numbered") {
            let group_type = btype;
            let mut list_lines = Vec::new();
            let mut order_num = 1usize;
            while idx < blocks.len() && blocks[idx].block_type == group_type {
                let item = &blocks[idx];
                let text = serialize_inline_content(&item.content).replace('\n', " ");
                match group_type {
                    "todo" => {
                        let checked = item
                            .content
                            .get("checked")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let box_mark = if checked { "[x]" } else { "[ ]" };
                        list_lines.push(format!("- {box_mark} {text}"));
                    }
                    "bullet" => {
                        list_lines.push(format!("- {text}"));
                    }
                    "numbered" => {
                        list_lines.push(format!("{order_num}. {text}"));
                        order_num += 1;
                    }
                    _ => {}
                }
                idx += 1;
            }
            chunks.push(list_lines.join("\n"));
            continue;
        }

        match btype {
            "heading" => {
                let hierarchy = blk
                    .style
                    .get("hierarchy")
                    .and_then(Value::as_str)
                    .unwrap_or("heading");
                let prefix = match hierarchy {
                    "title" => "##",
                    "subtitle" => "##",
                    _ => "###",
                };
                let text = serialize_inline_content(&blk.content);
                chunks.push(format!("{prefix} {text}"));
            }
            "callout" => {
                let icon = blk
                    .content
                    .get("calloutIcon")
                    .and_then(Value::as_str)
                    .unwrap_or("💡");
                let text = serialize_inline_content(&blk.content);
                let mut lines_iter = text.lines();
                let mut formatted = Vec::new();
                if let Some(first) = lines_iter.next() {
                    formatted.push(format!("> {icon} {first}"));
                } else {
                    formatted.push(format!("> {icon}"));
                }
                for rest_line in lines_iter {
                    formatted.push(format!("> {rest_line}"));
                }
                chunks.push(formatted.join("\n"));
            }
            "quote" => {
                let text = serialize_inline_content(&blk.content);
                let quoted: Vec<String> = text.lines().map(|l| format!("> {l}")).collect();
                chunks.push(if quoted.is_empty() {
                    ">".to_string()
                } else {
                    quoted.join("\n")
                });
            }
            "code" => {
                let lang = blk
                    .content
                    .get("language")
                    .and_then(Value::as_str)
                    .unwrap_or("plaintext");
                let code_text = blk
                    .content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                // Emit preserved Markdown tables directly as native Markdown tables
                if lang == "markdown" && code_text.trim_start().starts_with('|') {
                    chunks.push(code_text.to_string());
                } else {
                    chunks.push(format!("```{lang}\n{code_text}\n```"));
                }
            }
            "image" => {
                let alt = blk
                    .content
                    .get("imageAlt")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("text").and_then(Value::as_str))
                    .unwrap_or("image");
                let raw_src = blk
                    .content
                    .get("imageSrc")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let clean_src = if raw_src.starts_with("data:") && raw_src.len() > 160 {
                    "embedded://data-image"
                } else {
                    raw_src
                };
                let caption = blk
                    .content
                    .get("imageCaption")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if caption.is_empty() {
                    chunks.push(format!("![{alt}]({clean_src})"));
                } else {
                    chunks.push(format!("![{alt}]({clean_src} \"{caption}\")"));
                }
            }
            "divider" => {
                chunks.push("---".to_string());
            }
            "card" => {
                let card_title = blk
                    .content
                    .get("title")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("text").and_then(Value::as_str))
                    .unwrap_or("未命名子卡片");
                let card_sub = blk
                    .content
                    .get("subtitle")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("secondaryText").and_then(Value::as_str))
                    .unwrap_or("");
                let card_icon = blk
                    .content
                    .get("icon")
                    .and_then(Value::as_str)
                    .unwrap_or("🗂️");

                let mut card_lines = vec![format!(
                    ":::card {card_icon} {card_title} (card_page_id: `{}`)",
                    blk.id
                )];
                if !card_sub.is_empty() {
                    card_lines.push(format!("*{card_sub}*"));
                }
                if let Some(sub_blocks) = subcard_children_map.get(&blk.id) {
                    if !sub_blocks.is_empty() {
                        let empty_map = HashMap::new();
                        let nested_md = serialize_block_list(sub_blocks, &empty_map);
                        if !nested_md.is_empty() {
                            card_lines.push(nested_md);
                        }
                    }
                }
                card_lines.push(":::".to_string());
                chunks.push(card_lines.join("\n"));
            }
            _ => {
                let text = serialize_inline_content(&blk.content);
                if !text.trim().is_empty() {
                    chunks.push(text);
                }
            }
        }

        idx += 1;
    }

    chunks.join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_inline_marks_and_preserves_snake_case_identifiers() {
        let (plain, nodes) = parse_inline_markdown(
            "调用 `search_knowledge` 查询 **FTS5 索引** 与 *物理弹簧*，参考 [Craft Spec](https://craft.do) 及 variable_name_test",
        );
        assert_eq!(
            plain,
            "调用 search_knowledge 查询 FTS5 索引 与 物理弹簧，参考 Craft Spec 及 variable_name_test"
        );
        assert!(nodes.iter().any(|n| {
            n["text"] == "search_knowledge"
                && n["marks"]
                    .as_array()
                    .map(|m| m.iter().any(|mk| mk["type"] == "code"))
                    .unwrap_or(false)
        }));
        assert!(nodes.iter().any(|n| {
            n["text"] == "FTS5 索引"
                && n["marks"]
                    .as_array()
                    .map(|m| m.iter().any(|mk| mk["type"] == "bold"))
                    .unwrap_or(false)
        }));
        assert!(nodes
            .iter()
            .any(|n| n["text"].as_str().unwrap_or("").contains("variable_name_test")));
    }

    #[test]
    fn parses_markdown_document_into_craft_block_tree() {
        let md = r#"# Agent 知识库测试

> [!TIP]
> 使用本地 MCP Server 实时同步笔记

## 核心待办
- [x] 启动 127.0.0.1 Axum 服务
- [ ] 验证 Tauri Event 热刷新

```rust
let ok = true;
```

:::card 嵌套实验子卡片 | 验证多级块树生成
- 子卡片内部列表项 1
- 子卡片内部列表项 2
:::

---
普通段落包含 **加粗** 内容。
"#;

        let blocks = parse_markdown_to_blocks(md, Some("Agent 知识库测试"));
        // Leading `# Agent 知识库测试` is deduplicated against page title
        assert_eq!(blocks[0].block_type, "callout");
        assert_eq!(blocks[0].content["calloutIcon"], "🎯");
        assert_eq!(blocks[1].block_type, "heading");
        assert_eq!(blocks[2].block_type, "todo");
        assert_eq!(blocks[2].content["checked"], true);
        assert_eq!(blocks[3].block_type, "todo");
        assert_eq!(blocks[3].content["checked"], false);
        assert_eq!(blocks[4].block_type, "code");
        assert_eq!(blocks[4].content["language"], "rust");
        assert_eq!(blocks[5].block_type, "card");
        assert_eq!(blocks[5].children.len(), 2);
        assert_eq!(blocks[6].block_type, "divider");
        assert_eq!(blocks[7].block_type, "text");
    }
}
