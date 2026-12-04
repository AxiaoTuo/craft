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
    underline: bool,
    strike: bool,
    highlight_color: Option<String>,
    text_color: Option<String>,
    link_href: Option<String>,
}

const DEFAULT_HIGHLIGHT_COLOR: &str = "rgba(250, 204, 21, 0.36)";

impl ActiveMarks {
    fn none() -> Self {
        Self {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            highlight_color: None,
            text_color: None,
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
        if self.underline {
            marks.push(json!({ "type": "underline" }));
        }
        if self.strike {
            marks.push(json!({ "type": "strike" }));
        }
        if let Some(ref color) = self.highlight_color {
            marks.push(json!({
                "type": "highlight",
                "attrs": { "color": color }
            }));
        }
        if let Some(ref color) = self.text_color {
            marks.push(json!({
                "type": "textStyle",
                "attrs": { "color": color }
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
        "mermaid" => "mermaid",
        "" => "plaintext",
        _ => "plaintext",
    }
}

pub(crate) fn is_safe_css_color(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return false;
    }
    if trimmed.contains([';', '{', '}', '<', '>', '"', '\'', '\\']) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("url(") || lower.contains("expression(") {
        return false;
    }
    if lower.starts_with('#') {
        let hex = &lower[1..];
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    if let Some(args) = lower
        .strip_prefix("rgb(")
        .or_else(|| lower.strip_prefix("rgba("))
        .or_else(|| lower.strip_prefix("hsl("))
        .or_else(|| lower.strip_prefix("hsla("))
        .and_then(|s| s.strip_suffix(')'))
    {
        let clean = args.trim();
        return !clean.is_empty()
            && !clean.contains(['(', ')'])
            && clean
                .chars()
                .all(|c| c.is_ascii_digit() || matches!(c, ',' | '.' | '%' | ' ' | '-' | '+' | '/'));
    }
    if let Some(var_inner) = lower
        .strip_prefix("var(--")
        .and_then(|s| s.strip_suffix(')'))
    {
        return !var_inner.is_empty()
            && var_inner
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    }
    trimmed.len() <= 32 && trimmed.chars().all(|c| c.is_ascii_alphabetic())
}

fn extract_style_prop(attrs: &str, prop_name: &str) -> Option<String> {
    let lower = attrs.to_ascii_lowercase();
    let needle = format!("{prop_name}:");
    let pos = lower.find(&needle)?;
    let after = &attrs[pos + needle.len()..];
    let val = after
        .split([';', '"', '\''])
        .next()
        .unwrap_or("")
        .trim();
    if is_safe_css_color(val) {
        Some(val.to_string())
    } else {
        None
    }
}

fn try_parse_html_inline_tag(rest: &str) -> Option<(&str, &str, String, usize)> {
    // Matches `<u>inner</u>`, `<mark ...>inner</mark>`, `<span style="color:...">inner</span>`
    if let Some(after) = rest.strip_prefix("<u>") {
        if let Some(end_rel) = after.find("</u>") {
            let inner = &after[..end_rel];
            if !inner.contains('\n') {
                return Some(("u", inner, String::new(), 3 + end_rel + 4));
            }
        }
    }

    if rest.starts_with("<mark") {
        if let Some(gt_rel) = rest.find('>') {
            let open_tag = &rest[..=gt_rel];
            let after_open = &rest[gt_rel + 1..];
            if let Some(close_rel) = after_open.find("</mark>") {
                let inner = &after_open[..close_rel];
                if !inner.contains('\n') {
                    let color = extract_style_prop(open_tag, "background-color")
                        .or_else(|| extract_style_prop(open_tag, "background"))
                        .or_else(|| {
                            let lower = open_tag.to_ascii_lowercase();
                            if let Some(p) = lower.find("data-color=\"") {
                                let sub = &open_tag[p + 12..];
                                let c = sub.split('"').next().unwrap_or("").trim();
                                if is_safe_css_color(c) {
                                    return Some(c.to_string());
                                }
                            }
                            None
                        })
                        .unwrap_or_else(|| DEFAULT_HIGHLIGHT_COLOR.to_string());
                    return Some(("mark", inner, color, gt_rel + 1 + close_rel + 7));
                }
            }
        }
    }

    if rest.starts_with("<span") {
        if let Some(gt_rel) = rest.find('>') {
            let open_tag = &rest[..=gt_rel];
            let after_open = &rest[gt_rel + 1..];
            if let Some(close_rel) = after_open.find("</span>") {
                let inner = &after_open[..close_rel];
                if !inner.contains('\n') {
                    if let Some(color) = extract_style_prop(open_tag, "color") {
                        return Some(("span", inner, color, gt_rel + 1 + close_rel + 7));
                    }
                }
            }
        }
    }

    None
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
                '\\' | '`' | '*' | '_' | '{' | '}' | '[' | ']' | '(' | ')' | '#' | '+' | '-' | '.' | '!' | '~' | '=' | ':' | '<' | '>' | '$'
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

        // 3b. Inline math `$$latex$$` or `$latex$`
        if rest.starts_with("$$") {
            let after = &rest[2..];
            if let Some(end_rel) = after.find("$$") {
                let inner = &after[..end_rel];
                let trimmed = inner.trim();
                if !trimmed.is_empty() && !inner.contains('\n') {
                    flush_buf(&mut literal_buf, nodes, plain);
                    plain.push_str(&format!("${trimmed}$"));
                    nodes.push(json!({
                        "type": "inlineEquation",
                        "attrs": { "latex": trimmed }
                    }));
                    let consumed_bytes = 2 + end_rel + 2;
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }
        if ch == '$' && !rest.starts_with("$$") {
            let prev_is_dollar = i > 0 && chars[i - 1].1 == '$';
            if !prev_is_dollar {
                let after = &rest[1..];
                if let Some(end_rel) = after.find('$') {
                    let inner = &after[..end_rel];
                    let after_close = &after[end_rel + 1..];
                    let next_is_dollar = after_close.starts_with('$');
                    let next_is_digit = after_close
                        .chars()
                        .next()
                        .map_or(false, |c| c.is_ascii_digit());
                    let currency_operator_tail = inner.starts_with(|c: char| c.is_ascii_digit())
                        && inner.ends_with(['+', '-', '/', '*']);
                    let looks_like_currency = inner.starts_with(|c: char| c.is_ascii_digit())
                        && !inner
                            .chars()
                            .any(|c| matches!(c, '\\' | '^' | '_' | '=' | '+' | '*' | '/'));
                    if !next_is_dollar
                        && !next_is_digit
                        && !inner.is_empty()
                        && !inner.starts_with(' ')
                        && !inner.ends_with(' ')
                        && !inner.contains('\n')
                        && !currency_operator_tail
                        && !looks_like_currency
                    {
                        flush_buf(&mut literal_buf, nodes, plain);
                        plain.push_str(&format!("${inner}$"));
                        nodes.push(json!({
                            "type": "inlineEquation",
                            "attrs": { "latex": inner }
                        }));
                        let consumed_bytes = 1 + end_rel + 1;
                        while i < len && chars[i].0 < byte_pos + consumed_bytes {
                            i += 1;
                        }
                        continue;
                    }
                }
            }
        }

        // 4. Inline HTML tags (`<u>`, `<mark>`, `<span style="color:...">`)
        if ch == '<' {
            if let Some((tag, inner, attr_val, consumed_bytes)) = try_parse_html_inline_tag(rest) {
                flush_buf(&mut literal_buf, nodes, plain);
                let mut next_marks = marks.clone();
                match tag {
                    "u" => next_marks.underline = true,
                    "mark" => next_marks.highlight_color = Some(attr_val),
                    "span" => next_marks.text_color = Some(attr_val),
                    _ => {}
                }
                parse_inline_segment(inner, &next_marks, nodes, plain);
                while i < len && chars[i].0 < byte_pos + consumed_bytes {
                    i += 1;
                }
                continue;
            }
        }

        // 5. Inline link `[label](url)` (only when not already inside a link and not `![image]`)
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

        // 6. Bold + Italic `***text***`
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

        // 7. Bold `**text**` or `__text__`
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

        // 8. Strikethrough `~~text~~`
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

        // 9. Highlight `==text==` or Craft `::text::`
        if rest.starts_with("==") {
            let after = &rest[2..];
            if let Some(end_rel) = after.find("==") {
                let inner = &after[..end_rel];
                if !inner.trim().is_empty() && !inner.contains('\n') {
                    flush_buf(&mut literal_buf, nodes, plain);
                    let mut next_marks = marks.clone();
                    next_marks.highlight_color = Some(DEFAULT_HIGHLIGHT_COLOR.to_string());
                    parse_inline_segment(inner, &next_marks, nodes, plain);
                    let consumed_bytes = 2 + end_rel + 2;
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }

        if rest.starts_with("::") {
            let prev_alnum_or_colon = i > 0
                && (chars[i - 1].1.is_ascii_alphanumeric() || chars[i - 1].1 == ':');
            if !prev_alnum_or_colon {
                let after = &rest[2..];
                if let Some(end_rel) = after.find("::") {
                    let inner = &after[..end_rel];
                    let after_close = &after[end_rel + 2..];
                    let next_alnum_or_colon = after_close
                        .chars()
                        .next()
                        .map(|c| c.is_ascii_alphanumeric() || c == ':')
                        .unwrap_or(false);
                    if !inner.trim().is_empty()
                        && !inner.starts_with(' ')
                        && !inner.ends_with(' ')
                        && !inner.contains('\n')
                        && !next_alnum_or_colon
                    {
                        flush_buf(&mut literal_buf, nodes, plain);
                        let mut next_marks = marks.clone();
                        next_marks.highlight_color = Some(DEFAULT_HIGHLIGHT_COLOR.to_string());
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

        // 10. Italic `*text*` or word-bounded `_text_` (never breaks snake_case identifiers!)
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

        // 11. Standalone `@YYYY-MM-DD` dateBadge token (never inside email addresses like user@2026-01-01.com)
        if ch == '@' {
            let prev_ok = i == 0 || is_date_badge_preceder(chars[i - 1].1);
            if prev_ok {
                if let Some(date_str) = try_parse_date_badge(rest) {
                    flush_buf(&mut literal_buf, nodes, plain);
                    plain.push('@');
                    plain.push_str(date_str);
                    nodes.push(json!({
                        "type": "dateBadge",
                        "attrs": {
                            "date": date_str,
                            "label": date_str
                        }
                    }));
                    let consumed_bytes = 1 + date_str.len();
                    while i < len && chars[i].0 < byte_pos + consumed_bytes {
                        i += 1;
                    }
                    continue;
                }
            }
        }

        literal_buf.push(ch);
        i += 1;
    }

    flush_buf(&mut literal_buf, nodes, plain);
}

fn is_date_badge_preceder(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '(' | '['
                | '{'
                | '（'
                | '【'
                | '「'
                | '『'
                | '《'
                | '<'
                | '"'
                | '\''
                | '“'
                | '‘'
                | ','
                | '，'
                | '、'
                | ';'
                | '；'
                | ':'
                | '：'
        )
}

fn is_valid_date_badge_follower(after: &str) -> bool {
    let Some(next_ch) = after.chars().next() else {
        return true;
    };
    if next_ch.is_whitespace() {
        return true;
    }
    if next_ch == '.' {
        return after[1..]
            .chars()
            .next()
            .map_or(true, |c| !c.is_alphanumeric());
    }
    matches!(
        next_ch,
        ',' | ';'
            | ':'
            | '!'
            | '?'
            | ')'
            | ']'
            | '}'
            | '>'
            | '"'
            | '\''
            | '”'
            | '’'
            | '，'
            | '。'
            | '；'
            | '：'
            | '！'
            | '？'
            | '）'
            | '】'
            | '」'
            | '』'
            | '》'
            | '、'
    )
}

fn try_parse_date_badge(rest: &str) -> Option<&str> {
    let bytes = rest.as_bytes();
    if bytes.len() < 11 || bytes[0] != b'@' {
        return None;
    }
    if !bytes[1..5].iter().all(u8::is_ascii_digit)
        || bytes[5] != b'-'
        || !bytes[6..8].iter().all(u8::is_ascii_digit)
        || bytes[8] != b'-'
        || !bytes[9..11].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let date_str = &rest[1..11];
    let month: u8 = date_str[5..7].parse().ok()?;
    let day: u8 = date_str[8..10].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    if !is_valid_date_badge_follower(&rest[11..]) {
        return None;
    }
    Some(date_str)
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

fn parse_divider_line(trimmed: &str) -> Option<&'static str> {
    match trimmed {
        "..-" => Some("extralight"),
        ".--" => Some("light"),
        "=--" => Some("strong"),
        _ if is_horizontal_rule(trimmed) => Some("regular"),
        _ => None,
    }
}

fn is_pagebreak_line(trimmed: &str) -> bool {
    trimmed.len() >= 3 && trimmed.chars().all(|c| c == '=')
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

fn parse_standalone_file(trimmed: &str) -> Option<(String, String)> {
    // Matches `[📎 filename](asset://<id>)` or `[filename](asset://<id>)` or `craft-asset://<id>`
    if !trimmed.starts_with('[') || !trimmed.ends_with(')') {
        return None;
    }
    let close_bracket = trimmed.find("](")?;
    let raw_label = trimmed[1..close_bracket].trim();
    let href = trimmed[close_bracket + 2..trimmed.len() - 1].trim();
    let asset_id = href
        .strip_prefix("asset://")
        .or_else(|| href.strip_prefix("craft-asset://"))?
        .trim();
    if asset_id.is_empty() || asset_id.contains(char::is_whitespace) {
        return None;
    }
    let clean_name = raw_label
        .strip_prefix("📎")
        .map(str::trim)
        .unwrap_or(raw_label)
        .trim();
    let filename = if clean_name.is_empty() {
        "attachment".to_string()
    } else {
        clean_name.to_string()
    };
    Some((filename, asset_id.to_string()))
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParsedTaskState {
    Open,
    Done,
    Cancelled,
}

impl ParsedTaskState {
    fn as_str(self) -> &'static str {
        match self {
            ParsedTaskState::Open => "open",
            ParsedTaskState::Done => "done",
            ParsedTaskState::Cancelled => "cancelled",
        }
    }
}

fn parse_task_item(trimmed: &str) -> Option<(ParsedTaskState, &str)> {
    // Supports `- [ ] text`, `- [x] text`, `- [-] text`, `* [X] text`, `+ [ ] text`
    for prefix in ["- ", "* ", "+ "] {
        if let Some(after) = trimmed.strip_prefix(prefix) {
            let after = after.trim_start();
            if let Some(body) = after.strip_prefix("[ ]") {
                return Some((ParsedTaskState::Open, body.trim()));
            }
            if let Some(body) = after
                .strip_prefix("[x]")
                .or_else(|| after.strip_prefix("[X]"))
            {
                return Some((ParsedTaskState::Done, body.trim()));
            }
            if let Some(body) = after.strip_prefix("[-]") {
                return Some((ParsedTaskState::Cancelled, body.trim()));
            }
        }
    }
    None
}

fn parse_toggle_item(trimmed: &str) -> Option<&str> {
    if parse_task_item(trimmed).is_some() {
        return None;
    }
    trimmed.strip_prefix("+ ").map(str::trim)
}

fn parse_bullet_item(trimmed: &str) -> Option<&str> {
    // `+ ` is reserved for Craft toggle blocks
    for prefix in ["- ", "* ", "• "] {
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

fn split_table_row_cells(line: &str) -> Vec<String> {
    let trimmed = line.trim();
    let mut inner = trimmed.strip_prefix('|').unwrap_or(trimmed);
    if inner.ends_with('|') {
        let trailing_backslashes = inner[..inner.len() - 1]
            .chars()
            .rev()
            .take_while(|&c| c == '\\')
            .count();
        if trailing_backslashes % 2 == 0 {
            inner = &inner[..inner.len() - 1];
        }
    }

    let mut cells = Vec::new();
    let mut current = String::new();
    let mut chars = inner.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(&next_ch) = chars.peek() {
                if next_ch == '\\' {
                    current.push('\\');
                    chars.next();
                    continue;
                }
                if next_ch == '|' {
                    current.push('|');
                    chars.next();
                    continue;
                }
            }
        }
        if ch == '|' {
            cells.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    cells.push(current.trim().to_string());
    cells
}

fn parse_table_separator_alignments(line: &str) -> Option<Vec<&'static str>> {
    let raw_cells = split_table_row_cells(line);
    if raw_cells.is_empty() {
        return None;
    }
    let mut aligns = Vec::with_capacity(raw_cells.len());
    for cell in raw_cells {
        let t = cell.trim();
        let left_colon = t.starts_with(':');
        let right_colon = t.ends_with(':');
        let without_left = t.strip_prefix(':').unwrap_or(t);
        let core = without_left.strip_suffix(':').unwrap_or(without_left);
        if core.len() < 2 || !core.chars().all(|c| c == '-') {
            return None;
        }
        let align = match (left_colon, right_colon) {
            (true, true) => "center",
            (false, true) => "right",
            _ => "left",
        };
        aligns.push(align);
    }
    Some(aligns)
}

fn build_table_block_spec(tbl_lines: &[&str]) -> ParsedBlockSpec {
    let mut alignments: Vec<&'static str> = Vec::new();
    let mut has_header_row = false;
    let mut data_rows: Vec<Vec<String>> = Vec::new();

    for (idx, line) in tbl_lines.iter().enumerate() {
        if idx == 1 {
            if let Some(sep_aligns) = parse_table_separator_alignments(line) {
                has_header_row = true;
                alignments = sep_aligns;
                continue;
            }
        }
        data_rows.push(split_table_row_cells(line));
    }

    let col_count = data_rows
        .iter()
        .map(|r| r.len())
        .max()
        .unwrap_or(1)
        .max(alignments.len());

    let mut json_rows: Vec<Value> = Vec::with_capacity(data_rows.len());
    for row in &data_rows {
        let mut cell_vals = Vec::with_capacity(col_count);
        for col_idx in 0..col_count {
            let text = row.get(col_idx).cloned().unwrap_or_default();
            let align = alignments.get(col_idx).copied().unwrap_or("left");
            cell_vals.push(json!({
                "text": text,
                "align": align
            }));
        }
        json_rows.push(Value::Array(cell_vals));
    }

    let table_data = json!({
        "rows": json_rows,
        "hasHeaderRow": has_header_row,
        "hasHeaderColumn": false,
        "alternatingRows": true
    });

    ParsedBlockSpec {
        block_type: "table".to_string(),
        content: json!({
            "text": tbl_lines.join("\n"),
            "tableData": table_data
        }),
        style: json!({
            "hierarchy": "body",
            "decoration": "block",
            "align": "left",
            "listStyle": "none",
            "color": "default",
            "tableData": table_data
        }),
        children: Vec::new(),
    }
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
        if trimmed
            .get(..tag.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(tag))
        {
            let remainder = trimmed
                .get(tag.len()..)
                .unwrap_or("")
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
        || trimmed.starts_with("$$")
        || trimmed.starts_with(":::card")
        || trimmed.starts_with('>')
        || is_pagebreak_line(trimmed)
        || parse_divider_line(trimmed).is_some()
        || parse_atx_heading(trimmed).is_some()
        || parse_standalone_image(trimmed).is_some()
        || parse_standalone_file(trimmed).is_some()
        || parse_task_item(trimmed).is_some()
        || parse_toggle_item(trimmed).is_some()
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
    parse_markdown_with_images(markdown, strip_leading_title, &|_| None)
}

pub(crate) type ResolvedMarkdownImage = (String, String, Option<u32>);

pub(crate) fn parse_markdown_with_images(
    markdown: &str,
    strip_leading_title: Option<&str>,
    resolve_image: &dyn Fn(&str) -> Option<ResolvedMarkdownImage>,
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

        // 1. Fenced Code Block or Mermaid (` ```mermaid `)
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
            if lang == "mermaid" {
                out.push(ParsedBlockSpec {
                    block_type: "mermaid".to_string(),
                    content: json!({
                        "text": code_body,
                        "language": "mermaid"
                    }),
                    style: json!({
                        "hierarchy": "caption",
                        "decoration": "block",
                        "align": "center",
                        "listStyle": "none",
                        "color": "default"
                    }),
                    children: Vec::new(),
                });
            } else {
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
            }
            checked_first_heading = true;
            continue;
        }

        // 2. Display Equation (`$$ ... $$`)
        let is_block_equation_start = trimmed.strip_prefix("$$").is_some_and(|rest| {
            rest.strip_suffix("$$")
                .filter(|inline| !inline.is_empty())
                .map_or_else(|| !rest.contains("$$"), |inline| !inline.contains("$$"))
        });
        if is_block_equation_start {
            let latex_body = if trimmed.len() > 4 && trimmed.ends_with("$$") {
                let single = trimmed[2..trimmed.len() - 2].trim().to_string();
                idx += 1;
                single
            } else {
                let first_rest = trimmed[2..].trim();
                let mut eq_lines = Vec::new();
                if !first_rest.is_empty() {
                    eq_lines.push(first_rest);
                }
                idx += 1;
                while idx < lines.len() {
                    let cur_trimmed = lines[idx].trim();
                    if cur_trimmed == "$$" {
                        idx += 1;
                        break;
                    }
                    if let Some(before_end) = cur_trimmed.strip_suffix("$$") {
                        if !before_end.trim().is_empty() {
                            eq_lines.push(before_end.trim());
                        }
                        idx += 1;
                        break;
                    }
                    eq_lines.push(lines[idx]);
                    idx += 1;
                }
                eq_lines.join("\n").trim().to_string()
            };
            out.push(ParsedBlockSpec {
                block_type: "equation".to_string(),
                content: json!({ "text": latex_body }),
                style: json!({
                    "hierarchy": "body",
                    "decoration": "block",
                    "align": "center",
                    "listStyle": "none",
                    "color": "default"
                }),
                children: Vec::new(),
            });
            checked_first_heading = true;
            continue;
        }

        // 3. Fenced Craft Subpage Card (`:::card Title | Optional Subtitle ... :::`)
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
            let child_specs = parse_markdown_with_images(&inner_md, Some(card_title), resolve_image);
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

        // 4. Page Break (`===`)
        if is_pagebreak_line(trimmed) {
            out.push(ParsedBlockSpec {
                block_type: "pagebreak".to_string(),
                content: json!({ "text": "===" }),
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

        // 5. Divider (`---`, `***`, `___`, `..-`, `.--`, `=--`)
        if let Some(line_weight) = parse_divider_line(trimmed) {
            out.push(ParsedBlockSpec {
                block_type: "divider".to_string(),
                content: json!({ "text": "---" }),
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "none",
                    "color": "default",
                    "lineWeight": line_weight
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 6. ATX Heading (`#` .. `######`)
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

        // 7. Standalone File Attachment (`[📎 name](asset://id)`)
        if let Some((file_name, asset_id)) = parse_standalone_file(trimmed) {
            out.push(ParsedBlockSpec {
                block_type: "file".to_string(),
                content: json!({
                    "text": file_name,
                    "assetId": asset_id,
                    "fileName": file_name
                }),
                style: json!({
                    "hierarchy": "body",
                    "decoration": "block",
                    "align": "left",
                    "listStyle": "none",
                    "color": "default",
                    "assetId": asset_id,
                    "fileName": file_name
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 8. Standalone Image (`![alt](src "caption")`)
        let image = resolve_image(trimmed)
            .map(|(alt, src, width)| (alt, src, String::new(), width))
            .or_else(|| parse_standalone_image(trimmed).map(|(alt, src, caption)| (alt, src, caption, None)));
        if let Some((alt, src, caption, width)) = image {
            let label = if !caption.is_empty() {
                caption.clone()
            } else if !alt.is_empty() {
                alt.clone()
            } else {
                "图片块".to_string()
            };
            let mut content = json!({
                "text": label,
                "imageSrc": src,
                "imageAlt": alt,
                "imageCaption": caption,
                "imageWidth": "standard"
            });
            if let Some(width) = width {
                content["vaultImageWidth"] = json!(width);
            }
            out.push(ParsedBlockSpec {
                block_type: "image".to_string(),
                content,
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

        // 9. Blockquote or Callout (`> ...`)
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

        // 10. Task / Todo Item (`- [ ] ...` / `- [x] ...` / `- [-] ...`)
        if let Some((task_state, task_body)) = parse_task_item(trimmed) {
            let mut content = build_rich_content(task_body);
            content["checked"] = Value::Bool(task_state == ParsedTaskState::Done);
            let color = match task_state {
                ParsedTaskState::Done => "emerald",
                ParsedTaskState::Cancelled => "gray",
                ParsedTaskState::Open => "default",
            };
            out.push(ParsedBlockSpec {
                block_type: "todo".to_string(),
                content,
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "todo",
                    "todoState": task_state.as_str(),
                    "color": color
                }),
                children: Vec::new(),
            });
            idx += 1;
            checked_first_heading = true;
            continue;
        }

        // 11. Toggle List Item (`+ ...`, matched BEFORE bullet!)
        if let Some(toggle_body) = parse_toggle_item(trimmed) {
            let mut toggle_content = build_rich_content(toggle_body);
            idx += 1;
            let mut indented_lines: Vec<String> = Vec::new();
            while idx < lines.len() {
                let next_raw = lines[idx];
                if let Some(stripped) = next_raw
                    .strip_prefix("  ")
                    .or_else(|| next_raw.strip_prefix('\t'))
                {
                    indented_lines.push(stripped.to_string());
                    idx += 1;
                } else {
                    break;
                }
            }
            if !indented_lines.is_empty() {
                let inner_md = indented_lines.join("\n");
                let child_specs = parse_markdown_with_images(&inner_md, None, resolve_image);
                let tiptap_body_nodes = parsed_specs_to_tiptap_nodes(&child_specs);
                if !tiptap_body_nodes.is_empty() {
                    if let Ok(json_str) = serde_json::to_string(&tiptap_body_nodes) {
                        toggle_content["secondaryText"] = Value::String(json_str);
                    }
                }
            }
            out.push(ParsedBlockSpec {
                block_type: "toggle".to_string(),
                content: toggle_content,
                style: json!({
                    "hierarchy": "body",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "toggle",
                    "color": "default",
                    "toggleOpen": true
                }),
                children: Vec::new(),
            });
            checked_first_heading = true;
            continue;
        }

        // 12. Bullet List Item (`- ...` / `* ...` / `• ...`)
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

        // 13. Numbered List Item (`1. ...`)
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

        // 14. Native GFM Table (`| A | B |`)
        if is_table_line(trimmed) {
            let mut tbl_lines = Vec::new();
            while idx < lines.len() && is_table_line(lines[idx].trim()) {
                tbl_lines.push(lines[idx].trim());
                idx += 1;
            }
            out.push(build_table_block_spec(&tbl_lines));
            checked_first_heading = true;
            continue;
        }

        // 15. Standard Paragraph (`text`): join consecutive prose lines until blank or block boundary
        let mut para_lines = vec![trimmed];
        idx += 1;
        while idx < lines.len() {
            let next_trimmed = lines[idx].trim();
            if is_special_block_starter(next_trimmed) || resolve_image(next_trimmed).is_some() {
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
                if matches!(ntype, "wikiLink" | "blockLink" | "mention") {
                    let attrs = node.get("attrs");
                    let target = attrs
                        .and_then(|a| {
                            a.get("targetId")
                                .or_else(|| a.get("blockId"))
                                .or_else(|| a.get("id"))
                        })
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let label = attrs
                        .and_then(|a| a.get("label").or_else(|| a.get("text")))
                        .and_then(Value::as_str)
                        .unwrap_or(target);
                    if !target.is_empty() && !label.is_empty() && target != label {
                        rendered.push_str(&format!("[[{target}|{label}]]"));
                    } else if !label.is_empty() {
                        rendered.push_str(&format!("[[{label}]]"));
                    } else if !target.is_empty() {
                        rendered.push_str(&format!("[[{target}]]"));
                    }
                    continue;
                }
                if ntype == "dateBadge" {
                    let attrs = node.get("attrs");
                    let date = attrs
                        .and_then(|a| a.get("date"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let label = attrs
                        .and_then(|a| a.get("label"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if !date.is_empty() {
                        rendered.push_str(&format!("@{date}"));
                    } else if !label.is_empty() {
                        rendered.push_str(&format!("@{label}"));
                    }
                    continue;
                }
                if ntype == "inlineEquation" {
                    let latex = node
                        .get("attrs")
                        .and_then(|a| a.get("latex"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if !latex.is_empty() {
                        rendered.push_str(&format!("${latex}$"));
                    }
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
                let mut is_underline = false;
                let mut is_strike = false;
                let mut highlight_color: Option<String> = None;
                let mut text_color: Option<String> = None;
                let mut link_href: Option<&str> = None;

                for m in &marks {
                    match m.get("type").and_then(Value::as_str).unwrap_or("") {
                        "code" => is_code = true,
                        "bold" => is_bold = true,
                        "italic" => is_italic = true,
                        "underline" => is_underline = true,
                        "strike" => is_strike = true,
                        "highlight" => {
                            let c = m
                                .get("attrs")
                                .and_then(|a| a.get("color"))
                                .and_then(Value::as_str)
                                .unwrap_or(DEFAULT_HIGHLIGHT_COLOR);
                            highlight_color = Some(c.to_string());
                        }
                        "textStyle" => {
                            if let Some(c) = m
                                .get("attrs")
                                .and_then(|a| a.get("color"))
                                .and_then(Value::as_str)
                            {
                                if is_safe_css_color(c) {
                                    text_color = Some(c.to_string());
                                }
                            }
                        }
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
                    if is_underline {
                        piece = format!("<u>{piece}</u>");
                    }
                    if is_strike {
                        piece = format!("~~{piece}~~");
                    }
                    if let Some(ref hc) = highlight_color {
                        if hc == DEFAULT_HIGHLIGHT_COLOR || hc.eq_ignore_ascii_case("yellow") {
                            piece = format!("=={piece}==");
                        } else if is_safe_css_color(hc) {
                            piece = format!("<mark style=\"background-color:{hc}\">{piece}</mark>");
                        } else {
                            piece = format!("=={piece}==");
                        }
                    }
                    if let Some(ref tc) = text_color {
                        piece = format!("<span style=\"color:{tc}\">{piece}</span>");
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

fn serialize_table_block_markdown(blk: &BlockRecordDto) -> String {
    let table_data = blk
        .style
        .get("tableData")
        .or_else(|| blk.content.get("tableData"));

    if let Some(td) = table_data {
        if let Some(rows) = td.get("rows").and_then(Value::as_array) {
            if !rows.is_empty() {
                let has_header = td
                    .get("hasHeaderRow")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let col_count = rows
                    .iter()
                    .filter_map(Value::as_array)
                    .map(Vec::len)
                    .max()
                    .unwrap_or(1)
                    .max(1);

                let mut lines = Vec::new();
                for (r_idx, row_val) in rows.iter().enumerate() {
                    let row_cells = row_val.as_array();
                    let mut cols = Vec::with_capacity(col_count);
                    for c_idx in 0..col_count {
                        let cell_txt = row_cells
                            .and_then(|arr| arr.get(c_idx))
                            .and_then(|c| c.get("text").and_then(Value::as_str))
                            .unwrap_or("")
                            .replace('\\', "\\\\")
                            .replace('|', "\\|")
                            .replace('\n', " ");
                        cols.push(cell_txt);
                    }
                    lines.push(format!("| {} |", cols.join(" | ")));

                    if r_idx == 0 && has_header {
                        let mut seps = Vec::with_capacity(col_count);
                        for c_idx in 0..col_count {
                            let align = row_cells
                                .and_then(|arr| arr.get(c_idx))
                                .and_then(|c| c.get("align").and_then(Value::as_str))
                                .unwrap_or("left");
                            let sep = match align {
                                "center" => ":---:",
                                "right" => "---:",
                                _ => "---",
                            };
                            seps.push(sep);
                        }
                        lines.push(format!("| {} |", seps.join(" | ")));
                    }
                }
                return lines.join("\n");
            }
        }
    }

    blk.content
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn spec_inline_nodes_or_text(spec: &ParsedBlockSpec) -> Vec<Value> {
    if let Some(arr) = spec.content.get("inlineContent").and_then(Value::as_array) {
        if !arr.is_empty() {
            return arr.clone();
        }
    }
    let txt = spec
        .content
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("");
    if txt.is_empty() {
        Vec::new()
    } else {
        vec![json!({ "type": "text", "text": txt })]
    }
}

fn parsed_specs_to_tiptap_nodes(specs: &[ParsedBlockSpec]) -> Vec<Value> {
    let mut nodes = Vec::new();
    let mut i = 0usize;
    while i < specs.len() {
        let spec = &specs[i];
        match spec.block_type.as_str() {
            "bullet" => {
                let mut items = Vec::new();
                while i < specs.len() && specs[i].block_type == "bullet" {
                    let inline = spec_inline_nodes_or_text(&specs[i]);
                    items.push(json!({
                        "type": "listItem",
                        "content": [{ "type": "paragraph", "content": inline }]
                    }));
                    i += 1;
                }
                nodes.push(json!({ "type": "bulletList", "content": items }));
                continue;
            }
            "numbered" => {
                let mut items = Vec::new();
                while i < specs.len() && specs[i].block_type == "numbered" {
                    let inline = spec_inline_nodes_or_text(&specs[i]);
                    items.push(json!({
                        "type": "listItem",
                        "content": [{ "type": "paragraph", "content": inline }]
                    }));
                    i += 1;
                }
                nodes.push(json!({ "type": "orderedList", "content": items }));
                continue;
            }
            "todo" => {
                let mut items = Vec::new();
                while i < specs.len() && specs[i].block_type == "todo" {
                    let inline = spec_inline_nodes_or_text(&specs[i]);
                    let checked = specs[i]
                        .content
                        .get("checked")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    items.push(json!({
                        "type": "taskItem",
                        "attrs": { "checked": checked },
                        "content": [{ "type": "paragraph", "content": inline }]
                    }));
                    i += 1;
                }
                nodes.push(json!({ "type": "taskList", "content": items }));
                continue;
            }
            "heading" => {
                let level = match spec
                    .style
                    .get("hierarchy")
                    .and_then(Value::as_str)
                    .unwrap_or("heading")
                {
                    "title" => 1,
                    "subtitle" => 2,
                    _ => 3,
                };
                nodes.push(json!({
                    "type": "heading",
                    "attrs": { "level": level },
                    "content": spec_inline_nodes_or_text(spec)
                }));
            }
            "quote" | "callout" => {
                nodes.push(json!({
                    "type": "blockquote",
                    "content": [{ "type": "paragraph", "content": spec_inline_nodes_or_text(spec) }]
                }));
            }
            "code" | "mermaid" => {
                let lang = spec
                    .content
                    .get("language")
                    .and_then(Value::as_str)
                    .unwrap_or("plaintext");
                let text = spec
                    .content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let content = if text.is_empty() {
                    Vec::new()
                } else {
                    vec![json!({ "type": "text", "text": text })]
                };
                nodes.push(json!({
                    "type": "codeBlock",
                    "attrs": { "language": lang },
                    "content": content
                }));
            }
            _ => {
                nodes.push(json!({
                    "type": "paragraph",
                    "content": spec_inline_nodes_or_text(spec)
                }));
            }
        }
        i += 1;
    }
    nodes
}

fn serialize_tiptap_node_inline(node: &Value) -> String {
    if let Some(arr) = node.get("content").and_then(Value::as_array) {
        let synthetic = json!({ "inlineContent": arr });
        let rendered = serialize_inline_content(&synthetic);
        if !rendered.is_empty() {
            return rendered;
        }
    }
    node.get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn collect_tiptap_body_markdown_lines(node: &Value, out: &mut Vec<String>) {
    let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
    match ntype {
        "bulletList" => {
            if let Some(items) = node.get("content").and_then(Value::as_array) {
                for item in items {
                    let text = item
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|children| children.first())
                        .map(serialize_tiptap_node_inline)
                        .unwrap_or_else(|| serialize_tiptap_node_inline(item));
                    if !text.trim().is_empty() {
                        out.push(format!("- {}", text.replace('\n', " ")));
                    }
                }
            }
        }
        "orderedList" => {
            if let Some(items) = node.get("content").and_then(Value::as_array) {
                for (i, item) in items.iter().enumerate() {
                    let text = item
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|children| children.first())
                        .map(serialize_tiptap_node_inline)
                        .unwrap_or_else(|| serialize_tiptap_node_inline(item));
                    if !text.trim().is_empty() {
                        out.push(format!("{}. {}", i + 1, text.replace('\n', " ")));
                    }
                }
            }
        }
        "taskList" => {
            if let Some(items) = node.get("content").and_then(Value::as_array) {
                for item in items {
                    let checked = item
                        .get("attrs")
                        .and_then(|a| a.get("checked"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let text = item
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|children| children.first())
                        .map(serialize_tiptap_node_inline)
                        .unwrap_or_else(|| serialize_tiptap_node_inline(item));
                    if !text.trim().is_empty() {
                        let box_mark = if checked { "[x]" } else { "[ ]" };
                        out.push(format!("- {box_mark} {}", text.replace('\n', " ")));
                    }
                }
            }
        }
        "blockquote" => {
            if let Some(children) = node.get("content").and_then(Value::as_array) {
                for child in children {
                    let text = serialize_tiptap_node_inline(child);
                    for line in text.lines() {
                        out.push(format!("> {line}"));
                    }
                }
            } else {
                let text = serialize_tiptap_node_inline(node);
                if !text.trim().is_empty() {
                    out.push(format!("> {text}"));
                }
            }
        }
        "heading" => {
            let level = node
                .get("attrs")
                .and_then(|a| a.get("level"))
                .and_then(Value::as_u64)
                .unwrap_or(3)
                .clamp(1, 6) as usize;
            let prefix = "#".repeat(level);
            let text = serialize_tiptap_node_inline(node);
            if !text.trim().is_empty() {
                out.push(format!("{prefix} {text}"));
            }
        }
        "codeBlock" => {
            let lang = node
                .get("attrs")
                .and_then(|a| a.get("language"))
                .and_then(Value::as_str)
                .unwrap_or("plaintext");
            let text = serialize_tiptap_node_inline(node);
            out.push(format!("```{lang}"));
            for line in text.lines() {
                out.push(line.to_string());
            }
            out.push("```".to_string());
        }
        _ => {
            let text = serialize_tiptap_node_inline(node);
            for line in text.lines() {
                if !line.trim().is_empty() {
                    out.push(line.to_string());
                }
            }
        }
    }
}

fn serialize_toggle_body_markdown_lines(
    item: &BlockRecordDto,
    subcard_children_map: &HashMap<String, Vec<BlockRecordDto>>,
) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(sec) = item.content.get("secondaryText").and_then(Value::as_str) {
        let trimmed = sec.trim();
        if !trimmed.is_empty() {
            if trimmed.starts_with('[') {
                if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) {
                    for node in &arr {
                        collect_tiptap_body_markdown_lines(node, &mut lines);
                    }
                } else {
                    for line in sec.lines() {
                        if !line.trim().is_empty() {
                            lines.push(line.to_string());
                        }
                    }
                }
            } else {
                for line in sec.lines() {
                    if !line.trim().is_empty() {
                        lines.push(line.to_string());
                    }
                }
            }
        }
    }
    if let Some(children) = subcard_children_map.get(&item.id) {
        if !children.is_empty() {
            let child_md = serialize_block_list(children, subcard_children_map);
            for line in child_md.lines() {
                if !line.trim().is_empty() {
                    lines.push(line.to_string());
                }
            }
        }
    }
    lines
}

fn render_tiptap_node_inline_html(node: &Value) -> String {
    if let Some(arr) = node.get("content").and_then(Value::as_array) {
        let synthetic = json!({ "inlineContent": arr });
        let html = render_inline_content_html(&synthetic);
        if !html.is_empty() {
            return html;
        }
    }
    let plain = node.get("text").and_then(Value::as_str).unwrap_or("");
    escape_html(plain).replace('\n', "<br/>")
}

fn render_tiptap_body_node_html(node: &Value) -> String {
    let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
    match ntype {
        "bulletList" => {
            let mut items = Vec::new();
            if let Some(arr) = node.get("content").and_then(Value::as_array) {
                for item in arr {
                    let body = item
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|c| c.first())
                        .map(render_tiptap_node_inline_html)
                        .unwrap_or_else(|| render_tiptap_node_inline_html(item));
                    if !body.is_empty() {
                        items.push(format!("<li>{body}</li>"));
                    }
                }
            }
            if items.is_empty() {
                String::new()
            } else {
                format!("<ul>{}</ul>", items.join("\n"))
            }
        }
        "orderedList" => {
            let mut items = Vec::new();
            if let Some(arr) = node.get("content").and_then(Value::as_array) {
                for item in arr {
                    let body = item
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|c| c.first())
                        .map(render_tiptap_node_inline_html)
                        .unwrap_or_else(|| render_tiptap_node_inline_html(item));
                    if !body.is_empty() {
                        items.push(format!("<li>{body}</li>"));
                    }
                }
            }
            if items.is_empty() {
                String::new()
            } else {
                format!("<ol>{}</ol>", items.join("\n"))
            }
        }
        "taskList" => {
            let mut items = Vec::new();
            if let Some(arr) = node.get("content").and_then(Value::as_array) {
                for item in arr {
                    let checked = item
                        .get("attrs")
                        .and_then(|a| a.get("checked"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let state = if checked { "done" } else { "open" };
                    let marker = if checked { "☑" } else { "☐" };
                    let body = item
                        .get("content")
                        .and_then(Value::as_array)
                        .and_then(|c| c.first())
                        .map(render_tiptap_node_inline_html)
                        .unwrap_or_else(|| render_tiptap_node_inline_html(item));
                    if !body.is_empty() {
                        items.push(format!(
                            "<li class=\"todo-{state}\"><span class=\"todo-box\">{marker}</span> <span>{body}</span></li>"
                        ));
                    }
                }
            }
            if items.is_empty() {
                String::new()
            } else {
                format!("<ul class=\"craft-todo-list\">{}</ul>", items.join("\n"))
            }
        }
        "blockquote" => {
            let body = if let Some(arr) = node.get("content").and_then(Value::as_array) {
                arr.iter()
                    .map(render_tiptap_node_inline_html)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join("<br/>")
            } else {
                render_tiptap_node_inline_html(node)
            };
            if body.is_empty() {
                String::new()
            } else {
                format!("<blockquote>{body}</blockquote>")
            }
        }
        "heading" => {
            let level = node
                .get("attrs")
                .and_then(|a| a.get("level"))
                .and_then(Value::as_u64)
                .unwrap_or(3)
                .clamp(1, 6);
            let body = render_tiptap_node_inline_html(node);
            if body.is_empty() {
                String::new()
            } else {
                format!("<h{level}>{body}</h{level}>")
            }
        }
        "codeBlock" => {
            let lang = node
                .get("attrs")
                .and_then(|a| a.get("language"))
                .and_then(Value::as_str)
                .unwrap_or("plaintext");
            let text = serialize_tiptap_node_inline(node);
            format!(
                "<pre><code class=\"language-{}\">{}</code></pre>",
                escape_html(lang),
                escape_html(&text)
            )
        }
        _ => {
            let body = render_tiptap_node_inline_html(node);
            if body.is_empty() {
                String::new()
            } else {
                format!("<p>{body}</p>")
            }
        }
    }
}

fn render_toggle_body_html(
    blk: &BlockRecordDto,
    subcard_children_map: &HashMap<String, Vec<BlockRecordDto>>,
) -> String {
    let mut parts = Vec::new();
    if let Some(sec) = blk.content.get("secondaryText").and_then(Value::as_str) {
        let trimmed = sec.trim();
        if !trimmed.is_empty() {
            if trimmed.starts_with('[') {
                if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) {
                    for node in &arr {
                        let rendered = render_tiptap_body_node_html(node);
                        if !rendered.is_empty() {
                            parts.push(rendered);
                        }
                    }
                } else {
                    for line in sec.lines() {
                        if !line.trim().is_empty() {
                            parts.push(format!("<p>{}</p>", escape_html(line)));
                        }
                    }
                }
            } else {
                for line in sec.lines() {
                    if !line.trim().is_empty() {
                        parts.push(format!("<p>{}</p>", escape_html(line)));
                    }
                }
            }
        }
    }
    if let Some(children) = subcard_children_map.get(&blk.id) {
        if !children.is_empty() {
            let child_html = render_block_list_html(children, subcard_children_map);
            if !child_html.trim().is_empty() {
                parts.push(child_html);
            }
        }
    }
    parts.join("\n")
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

        // Group contiguous list items (`todo`, `bullet`, `numbered`, `toggle`) without extra blank lines between items
        if matches!(btype, "todo" | "bullet" | "numbered" | "toggle") {
            let group_type = btype;
            let mut list_lines = Vec::new();
            let mut order_num = 1usize;
            while idx < blocks.len() && blocks[idx].block_type == group_type {
                let item = &blocks[idx];
                let text = serialize_inline_content(&item.content).replace('\n', " ");
                match group_type {
                    "todo" => {
                        let todo_state = item
                            .style
                            .get("todoState")
                            .and_then(Value::as_str)
                            .or_else(|| item.content.get("todoState").and_then(Value::as_str));
                        let checked = item
                            .content
                            .get("checked")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let box_mark = match todo_state {
                            Some("cancelled") => "[-]",
                            Some("done") => "[x]",
                            Some("open") => "[ ]",
                            _ => {
                                if checked {
                                    "[x]"
                                } else {
                                    "[ ]"
                                }
                            }
                        };
                        list_lines.push(format!("- {box_mark} {text}"));
                    }
                    "bullet" => {
                        list_lines.push(format!("- {text}"));
                    }
                    "toggle" => {
                        list_lines.push(format!("+ {text}"));
                        for sub_line in
                            serialize_toggle_body_markdown_lines(item, subcard_children_map)
                        {
                            list_lines.push(format!("  {sub_line}"));
                        }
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
                chunks.push(format!("```{lang}\n{code_text}\n```"));
            }
            "mermaid" => {
                let body = blk
                    .content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                chunks.push(format!("```mermaid\n{body}\n```"));
            }
            "equation" => {
                let latex = blk
                    .content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                chunks.push(format!("$$\n{latex}\n$$"));
            }
            "table" => {
                let tbl_md = serialize_table_block_markdown(blk);
                if !tbl_md.trim().is_empty() {
                    chunks.push(tbl_md);
                }
            }
            "file" => {
                let file_name = blk
                    .style
                    .get("fileName")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("fileName").and_then(Value::as_str))
                    .or_else(|| blk.content.get("text").and_then(Value::as_str))
                    .unwrap_or("attachment");
                let asset_id = blk
                    .style
                    .get("assetId")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("assetId").and_then(Value::as_str))
                    .unwrap_or("");
                chunks.push(format!("[📎 {file_name}](asset://{asset_id})"));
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
                let weight = blk
                    .style
                    .get("lineWeight")
                    .and_then(Value::as_str)
                    .unwrap_or("regular");
                let line = match weight {
                    "extralight" => "..-",
                    "light" => ".--",
                    "strong" => "=--",
                    _ => "---",
                };
                chunks.push(line.to_string());
            }
            "pagebreak" => {
                chunks.push("===".to_string());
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

pub fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn is_safe_raster_data_image(lower: &str) -> bool {
    let Some(rest) = lower.strip_prefix("data:image/") else {
        return false;
    };
    let Some(semi) = rest.find(";base64,") else {
        return false;
    };
    matches!(
        &rest[..semi],
        "png" | "jpeg" | "jpg" | "gif" | "webp" | "avif"
    )
}

pub fn sanitize_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:")
        || is_safe_raster_data_image(&lower)
        || lower.starts_with("asset://")
        || lower.starts_with("craft-asset://")
        || lower.starts_with('#')
        || lower.starts_with('/')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub fn sanitize_link_url(raw: &str) -> Option<String> {
    let safe = sanitize_url(raw)?;
    if safe.to_ascii_lowercase().starts_with("data:") {
        None
    } else {
        Some(safe)
    }
}

fn render_inline_content_html(content: &Value) -> String {
    if let Some(nodes) = content.get("inlineContent").and_then(Value::as_array) {
        if !nodes.is_empty() {
            let mut out = String::new();
            for node in nodes {
                let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
                if ntype == "hardBreak" {
                    out.push_str("<br/>");
                    continue;
                }
                if matches!(ntype, "wikiLink" | "blockLink" | "mention") {
                    let label = node
                        .get("attrs")
                        .and_then(|a| a.get("label").or_else(|| a.get("text")))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    out.push_str(&format!(
                        "<span class=\"craft-wikilink\">{}</span>",
                        escape_html(label)
                    ));
                    continue;
                }
                if ntype == "dateBadge" {
                    let attrs = node.get("attrs");
                    let date = attrs
                        .and_then(|a| a.get("date"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let label = attrs
                        .and_then(|a| a.get("label"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let display = if !label.is_empty() { label } else { date };
                    if !display.is_empty() {
                        out.push_str(&format!(
                            "<span class=\"craft-date-badge\" data-date=\"{}\">{}</span>",
                            escape_html(date),
                            escape_html(display)
                        ));
                    }
                    continue;
                }
                if ntype == "inlineEquation" {
                    let latex = node
                        .get("attrs")
                        .and_then(|a| a.get("latex"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if !latex.is_empty() {
                        out.push_str(&format!(
                            "<code class=\"craft-inline-equation\">{}</code>",
                            escape_html(latex)
                        ));
                    }
                    continue;
                }
                if ntype != "text" {
                    continue;
                }
                let raw_text = node.get("text").and_then(Value::as_str).unwrap_or("");
                if raw_text.is_empty() {
                    continue;
                }
                let mut piece = escape_html(raw_text);
                let marks = node
                    .get("marks")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();

                let mut is_code = false;
                let mut is_bold = false;
                let mut is_italic = false;
                let mut is_underline = false;
                let mut is_strike = false;
                let mut highlight_color: Option<String> = None;
                let mut text_color: Option<String> = None;
                let mut link_href: Option<String> = None;

                for m in &marks {
                    match m.get("type").and_then(Value::as_str).unwrap_or("") {
                        "code" => is_code = true,
                        "bold" => is_bold = true,
                        "italic" => is_italic = true,
                        "underline" => is_underline = true,
                        "strike" => is_strike = true,
                        "highlight" => {
                            let c = m
                                .get("attrs")
                                .and_then(|a| a.get("color"))
                                .and_then(Value::as_str)
                                .filter(|s| is_safe_css_color(s))
                                .unwrap_or(DEFAULT_HIGHLIGHT_COLOR);
                            highlight_color = Some(c.to_string());
                        }
                        "textStyle" => {
                            if let Some(c) = m
                                .get("attrs")
                                .and_then(|a| a.get("color"))
                                .and_then(Value::as_str)
                                .filter(|s| is_safe_css_color(s))
                            {
                                text_color = Some(c.to_string());
                            }
                        }
                        "link" => {
                            if let Some(href) = m
                                .get("attrs")
                                .and_then(|a| a.get("href"))
                                .and_then(Value::as_str)
                                .and_then(sanitize_link_url)
                            {
                                link_href = Some(href);
                            }
                        }
                        _ => {}
                    }
                }

                if is_code {
                    piece = format!("<code>{piece}</code>");
                }
                if is_bold {
                    piece = format!("<strong>{piece}</strong>");
                }
                if is_italic {
                    piece = format!("<em>{piece}</em>");
                }
                if is_underline {
                    piece = format!("<u>{piece}</u>");
                }
                if is_strike {
                    piece = format!("<del>{piece}</del>");
                }
                if let Some(hc) = highlight_color {
                    piece = format!(
                        "<mark style=\"background-color:{}\">{piece}</mark>",
                        escape_html(&hc)
                    );
                }
                if let Some(tc) = text_color {
                    piece = format!(
                        "<span style=\"color:{}\">{piece}</span>",
                        escape_html(&tc)
                    );
                }
                if let Some(href) = link_href {
                    piece = format!(
                        "<a href=\"{}\" target=\"_blank\" rel=\"noopener noreferrer\">{piece}</a>",
                        escape_html(&href)
                    );
                }
                out.push_str(&piece);
            }
            return out;
        }
    }

    let plain = content
        .get("text")
        .and_then(Value::as_str)
        .or_else(|| content.get("title").and_then(Value::as_str))
        .unwrap_or("");
    escape_html(plain).replace('\n', "<br/>")
}

fn render_block_list_html(
    blocks: &[BlockRecordDto],
    subcard_children_map: &HashMap<String, Vec<BlockRecordDto>>,
) -> String {
    let mut out = Vec::new();
    let mut idx = 0usize;

    while idx < blocks.len() {
        let blk = &blocks[idx];
        let btype = blk.block_type.as_str();

        if matches!(btype, "todo" | "bullet" | "numbered") {
            let group_type = btype;
            let tag = if group_type == "numbered" { "ol" } else { "ul" };
            let class_attr = if group_type == "todo" {
                " class=\"craft-todo-list\""
            } else {
                ""
            };
            let mut items = Vec::new();
            while idx < blocks.len() && blocks[idx].block_type == group_type {
                let item = &blocks[idx];
                let body = render_inline_content_html(&item.content);
                if group_type == "todo" {
                    let todo_state = item
                        .style
                        .get("todoState")
                        .and_then(Value::as_str)
                        .or_else(|| item.content.get("todoState").and_then(Value::as_str));
                    let checked = item
                        .content
                        .get("checked")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let state = match todo_state {
                        Some("cancelled") => "cancelled",
                        Some("done") => "done",
                        Some("open") => "open",
                        _ => if checked { "done" } else { "open" },
                    };
                    let marker = match state {
                        "done" => "☑",
                        "cancelled" => "☒",
                        _ => "☐",
                    };
                    items.push(format!(
                        "<li class=\"todo-{state}\"><span class=\"todo-box\">{marker}</span> <span>{body}</span></li>"
                    ));
                } else {
                    items.push(format!("<li>{body}</li>"));
                }
                idx += 1;
            }
            out.push(format!("<{tag}{class_attr}>{}</{tag}>", items.join("\n")));
            continue;
        }

        match btype {
            "heading" => {
                let hierarchy = blk
                    .style
                    .get("hierarchy")
                    .and_then(Value::as_str)
                    .unwrap_or("heading");
                let tag = match hierarchy {
                    "title" | "subtitle" => "h2",
                    _ => "h3",
                };
                out.push(format!(
                    "<{tag}>{}</{tag}>",
                    render_inline_content_html(&blk.content)
                ));
            }
            "toggle" => {
                let body = render_inline_content_html(&blk.content);
                let inner_html = render_toggle_body_html(blk, subcard_children_map);
                if inner_html.is_empty() {
                    out.push(format!(
                        "<details class=\"craft-toggle\" open><summary>{body}</summary></details>"
                    ));
                } else {
                    out.push(format!(
                        "<details class=\"craft-toggle\" open><summary>{body}</summary><div class=\"craft-toggle-body\">{inner_html}</div></details>"
                    ));
                }
            }
            "callout" => {
                let icon = blk
                    .content
                    .get("calloutIcon")
                    .and_then(Value::as_str)
                    .unwrap_or("💡");
                out.push(format!(
                    "<div class=\"craft-callout\"><span class=\"callout-icon\">{}</span><div>{}</div></div>",
                    escape_html(icon),
                    render_inline_content_html(&blk.content)
                ));
            }
            "quote" => {
                out.push(format!(
                    "<blockquote>{}</blockquote>",
                    render_inline_content_html(&blk.content)
                ));
            }
            "code" | "mermaid" => {
                let lang = if btype == "mermaid" {
                    "mermaid"
                } else {
                    blk.content
                        .get("language")
                        .and_then(Value::as_str)
                        .unwrap_or("plaintext")
                };
                let code_text = blk
                    .content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                out.push(format!(
                    "<pre><code class=\"language-{}\">{}</code></pre>",
                    escape_html(lang),
                    escape_html(code_text)
                ));
            }
            "equation" => {
                let latex = blk
                    .content
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                out.push(format!(
                    "<div class=\"craft-equation\"><code>{}</code></div>",
                    escape_html(latex)
                ));
            }
            "table" => {
                let table_data = blk
                    .style
                    .get("tableData")
                    .or_else(|| blk.content.get("tableData"));
                if let Some(td) = table_data {
                    if let Some(rows) = td.get("rows").and_then(Value::as_array) {
                        let has_header = td
                            .get("hasHeaderRow")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        let mut rows_html = Vec::new();
                        for (r_idx, r_val) in rows.iter().enumerate() {
                            if let Some(cells) = r_val.as_array() {
                                let cell_tag = if r_idx == 0 && has_header { "th" } else { "td" };
                                let cells_html: Vec<String> = cells
                                    .iter()
                                    .map(|c| {
                                        let txt = c
                                            .get("text")
                                            .and_then(Value::as_str)
                                            .unwrap_or("");
                                        let align = c
                                            .get("align")
                                            .and_then(Value::as_str)
                                            .unwrap_or("left");
                                        let safe_align = match align {
                                            "center" | "right" | "justify" => align,
                                            _ => "left",
                                        };
                                        format!(
                                            "<{cell_tag} style=\"text-align:{safe_align}\">{}</{cell_tag}>",
                                            escape_html(txt)
                                        )
                                    })
                                    .collect();
                                rows_html.push(format!("<tr>{}</tr>", cells_html.join("")));
                            }
                        }
                        out.push(format!("<table class=\"craft-table\">{}</table>", rows_html.join("\n")));
                    }
                }
            }
            "file" => {
                let file_name = blk
                    .style
                    .get("fileName")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("fileName").and_then(Value::as_str))
                    .or_else(|| blk.content.get("text").and_then(Value::as_str))
                    .unwrap_or("attachment");
                out.push(format!(
                    "<div class=\"craft-file\">📎 {}</div>",
                    escape_html(file_name)
                ));
            }
            "image" => {
                let raw_src = blk
                    .content
                    .get("imageSrc")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let alt = blk
                    .content
                    .get("imageAlt")
                    .and_then(Value::as_str)
                    .unwrap_or("image");
                let caption = blk
                    .content
                    .get("imageCaption")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if let Some(safe_src) = sanitize_url(raw_src) {
                    let cap_html = if caption.is_empty() {
                        String::new()
                    } else {
                        format!("<figcaption>{}</figcaption>", escape_html(caption))
                    };
                    out.push(format!(
                        "<figure><img src=\"{}\" alt=\"{}\" />{cap_html}</figure>",
                        escape_html(&safe_src),
                        escape_html(alt)
                    ));
                }
            }
            "divider" => {
                out.push("<hr/>".to_string());
            }
            "pagebreak" => {
                out.push("<div class=\"craft-pagebreak\"></div>".to_string());
            }
            "card" => {
                let card_title = blk
                    .content
                    .get("title")
                    .and_then(Value::as_str)
                    .or_else(|| blk.content.get("text").and_then(Value::as_str))
                    .unwrap_or("子卡片");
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
                let sub_html = if card_sub.is_empty() {
                    String::new()
                } else {
                    format!("<p class=\"card-sub\">{}</p>", escape_html(card_sub))
                };
                let nested_html = subcard_children_map
                    .get(&blk.id)
                    .map(|kids| render_block_list_html(kids, &HashMap::new()))
                    .unwrap_or_default();
                out.push(format!(
                    "<section class=\"craft-card\"><h3>{} {}</h3>{sub_html}{nested_html}</section>",
                    escape_html(card_icon),
                    escape_html(card_title)
                ));
            }
            _ => {
                let body = render_inline_content_html(&blk.content);
                if !body.trim().is_empty() {
                    out.push(format!("<p>{body}</p>"));
                }
            }
        }

        idx += 1;
    }

    out.join("\n")
}

/// Renders a Craft Page/Card and its child blocks as a standalone, XSS-safe HTML5 document.
pub fn render_page_to_html(
    container: &BlockRecordDto,
    blocks: &[BlockRecordDto],
    subcard_children_map: &HashMap<String, Vec<BlockRecordDto>>,
) -> String {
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
        .unwrap_or("📝")
        .trim();

    let subtitle_html = if subtitle.is_empty() {
        String::new()
    } else {
        format!("<p class=\"subtitle\">{}</p>", escape_html(subtitle))
    };
    let body_html = render_block_list_html(blocks, subcard_children_map);

    format!(
        r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title_esc}</title>
<style>
  :root {{ color-scheme: light dark; --bg: #ffffff; --fg: #1f2225; --muted: #6b7280; --border: rgba(0,0,0,0.09); --surface: #f7f8fa; --accent: #0087ff; }}
  @media (prefers-color-scheme: dark) {{ :root {{ --bg: #16181c; --fg: #f3f4f6; --muted: #9ca3af; --border: rgba(255,255,255,0.12); --surface: #1f2228; }} }}
  body {{ font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif; background: var(--bg); color: var(--fg); line-height: 1.65; margin: 0; padding: 48px 24px; -webkit-font-smoothing: antialiased; }}
  main {{ max-width: 760px; margin: 0 auto; }}
  h1 {{ font-size: 2rem; line-height: 1.25; margin: 0 0 8px; letter-spacing: -0.02em; }}
  .subtitle {{ color: var(--muted); font-size: 1rem; margin: 0 0 28px; }}
  blockquote {{ border-left: 3px solid var(--accent); margin: 16px 0; padding: 8px 16px; background: var(--surface); border-radius: 0 10px 10px 0; }}
  .craft-callout {{ display: flex; gap: 10px; padding: 12px 16px; border: 1px solid var(--border); background: var(--surface); border-radius: 12px; margin: 14px 0; }}
  .craft-card {{ border: 1px solid var(--border); background: var(--surface); border-radius: 14px; padding: 16px 18px; margin: 16px 0; }}
  .craft-card h3 {{ margin: 0 0 6px; }}
  .card-sub {{ color: var(--muted); margin: 0 0 10px; font-size: 0.92rem; }}
  pre {{ background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9rem; }}
  code {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; background: var(--surface); padding: 2px 5px; border-radius: 5px; }}
  pre code {{ background: none; padding: 0; }}
  table.craft-table {{ width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 0.94rem; }}
  table.craft-table th, table.craft-table td {{ border: 1px solid var(--border); padding: 8px 12px; }}
  table.craft-table th {{ background: var(--surface); font-weight: 600; }}
  ul.craft-todo-list {{ list-style: none; padding-left: 4px; }}
  li.todo-done > span:last-child {{ text-decoration: line-through; opacity: 0.65; }}
  li.todo-cancelled > span:last-child {{ text-decoration: line-through; opacity: 0.45; }}
  .craft-toggle {{ border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px; margin: 10px 0; }}
  .craft-equation {{ padding: 12px; text-align: center; background: var(--surface); border-radius: 10px; margin: 14px 0; }}
  .craft-file {{ display: inline-block; padding: 8px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); margin: 8px 0; }}
  .craft-pagebreak {{ border-top: 2px dashed var(--border); margin: 28px 0; break-after: page; }}
  figure {{ margin: 18px 0; text-align: center; }}
  figure img {{ max-width: 100%; border-radius: 10px; }}
  figcaption {{ color: var(--muted); font-size: 0.85rem; margin-top: 6px; }}
  a {{ color: var(--accent); }}
  hr {{ border: none; border-top: 1px solid var(--border); margin: 24px 0; }}
</style>
</head>
<body>
<main>
  <h1>{icon_esc} {title_esc}</h1>
  {subtitle_html}
  {body_html}
</main>
</body>
</html>"#,
        title_esc = escape_html(title),
        icon_esc = escape_html(icon),
    )
}

/// Rewrites `asset://<id>` and `craft-asset://<id>` URIs inside Markdown to TextBundle `assets/<filename>`.
pub fn rewrite_markdown_for_textbundle(
    markdown: &str,
    asset_rel_names: &HashMap<String, String>,
) -> String {
    if asset_rel_names.is_empty() {
        return markdown.to_string();
    }
    let mut pairs: Vec<(&str, &str)> = asset_rel_names
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    // Match longer asset IDs first so prefix IDs (e.g. `asset-1`) never corrupt longer ones (`asset-10`).
    pairs.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then_with(|| a.0.cmp(b.0)));

    let mut out = String::with_capacity(markdown.len());
    let mut cursor = 0usize;
    while cursor < markdown.len() {
        let rest = &markdown[cursor..];
        let next_pos = rest
            .find("asset://")
            .into_iter()
            .chain(rest.find("craft-asset://"))
            .min();
        let Some(rel_pos) = next_pos else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..rel_pos]);
        let at_scheme = &rest[rel_pos..];
        let scheme_len = if at_scheme.starts_with("craft-asset://") {
            "craft-asset://".len()
        } else {
            "asset://".len()
        };
        let after_scheme = &at_scheme[scheme_len..];
        let matched = pairs.iter().find(|(asset_id, _)| {
            if !after_scheme.starts_with(asset_id) {
                return false;
            }
            let after_id = &after_scheme[asset_id.len()..];
            match after_id.chars().next() {
                None => true,
                Some(ch) => !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'),
            }
        });
        if let Some((asset_id, bundle_name)) = matched {
            out.push_str("assets/");
            out.push_str(bundle_name);
            cursor += rel_pos + scheme_len + asset_id.len();
        } else {
            out.push_str(&at_scheme[..scheme_len]);
            cursor += rel_pos + scheme_len;
        }
    }
    out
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

    #[test]
    fn roundtrips_extended_craft_blocks_and_inline_marks() {
        let md = r#"+ Toggle 折叠条目
- Bullet 列表条目
- [-] 已取消任务

| Name | Score |
| :--- | ---: |
| Alpha | 95 |

```mermaid
graph TD
  A-->B
```

$$
E = mc^2
$$

===

..-

[📎 design-spec.pdf](asset://asset-123)

包含 <u>下划线</u>、==默认高亮==、<mark style="background-color:#93C5FD">蓝色高亮</mark>、<span style="color:#EF4444">红字</span> 以及 #work/design 标签与 std::fmt::Debug。
"#;

        let parsed = parse_markdown_to_blocks(md, None);
        assert_eq!(parsed[0].block_type, "toggle");
        assert_eq!(parsed[1].block_type, "bullet");
        assert_eq!(parsed[2].block_type, "todo");
        assert_eq!(parsed[2].style["todoState"], "cancelled");
        assert_eq!(parsed[2].content["checked"], false);

        assert_eq!(parsed[3].block_type, "table");
        assert_eq!(parsed[3].content["tableData"]["hasHeaderRow"], true);
        assert_eq!(parsed[3].content["tableData"]["alternatingRows"], true);
        assert_eq!(parsed[3].content["tableData"]["rows"][1][1]["align"], "right");

        assert_eq!(parsed[4].block_type, "mermaid");
        assert_eq!(parsed[5].block_type, "equation");
        assert_eq!(parsed[5].content["text"], "E = mc^2");
        assert_eq!(parsed[6].block_type, "pagebreak");
        assert_eq!(parsed[7].block_type, "divider");
        assert_eq!(parsed[7].style["lineWeight"], "extralight");
        assert_eq!(parsed[8].block_type, "file");
        assert_eq!(parsed[8].content["assetId"], "asset-123");
        assert_eq!(parsed[8].content["fileName"], "design-spec.pdf");

        let para = &parsed[9];
        assert_eq!(para.block_type, "text");
        let inline = para.content["inlineContent"].as_array().unwrap();
        assert!(inline.iter().any(|n| {
            n["text"] == "下划线"
                && n["marks"].as_array().unwrap().iter().any(|m| m["type"] == "underline")
        }));
        assert!(inline.iter().any(|n| {
            n["text"] == "蓝色高亮"
                && n["marks"].as_array().unwrap().iter().any(|m| {
                    m["type"] == "highlight" && m["attrs"]["color"] == "#93C5FD"
                })
        }));
        assert!(inline.iter().any(|n| {
            n["text"] == "红字"
                && n["marks"].as_array().unwrap().iter().any(|m| {
                    m["type"] == "textStyle" && m["attrs"]["color"] == "#EF4444"
                })
        }));
        assert!(para.content["text"].as_str().unwrap().contains("std::fmt::Debug"));
        assert!(para.content["text"].as_str().unwrap().contains("#work/design"));

        // Serialize back to Markdown and verify lossless representation
        let dtos: Vec<BlockRecordDto> = parsed
            .iter()
            .enumerate()
            .map(|(i, s)| BlockRecordDto {
                id: format!("blk-{i}"),
                parent_id: Some("page-1".to_string()),
                space_id: "space-personal".to_string(),
                folder_id: None,
                block_type: s.block_type.clone(),
                content: s.content.clone(),
                style: s.style.clone(),
                rank: format!("a{i}"),
                created_at: 0,
                updated_at: 0,
                is_deleted: false,
            })
            .collect();
        let container = BlockRecordDto {
            id: "page-1".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "Rich Test", "icon": "🧪" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let out_md = serialize_page_to_markdown(&container, &dtos, &HashMap::new());
        assert!(out_md.contains("+ Toggle 折叠条目"));
        assert!(out_md.contains("- [-] 已取消任务"));
        assert!(out_md.contains("| Alpha | 95 |"));
        assert!(out_md.contains("```mermaid"));
        assert!(out_md.contains("$$\nE = mc^2\n$$"));
        assert!(out_md.contains("==="));
        assert!(out_md.contains("..-"));
        assert!(out_md.contains("[📎 design-spec.pdf](asset://asset-123)"));
        assert!(out_md.contains("<u>下划线</u>"));
        assert!(out_md.contains("==默认高亮=="));
        assert!(out_md.contains("<mark style=\"background-color:#93C5FD\">蓝色高亮</mark>"));
        assert!(out_md.contains("<span style=\"color:#EF4444\">红字</span>"));
    }

    #[test]
    fn renders_xss_safe_html_and_rewrites_textbundle_assets() {
        let container = BlockRecordDto {
            id: "page-xss".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "Test <script>alert(1)</script>", "icon": "🛡️" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let blocks = vec![BlockRecordDto {
            id: "b-1".to_string(),
            parent_id: Some("page-xss".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "text".to_string(),
            content: json!({
                "text": "click",
                "inlineContent": [{
                    "type": "text",
                    "text": "click",
                    "marks": [{ "type": "link", "attrs": { "href": "javascript:alert(1)" } }]
                }]
            }),
            style: json!({}),
            rank: "a1".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        }];
        let html = render_page_to_html(&container, &blocks, &HashMap::new());
        assert!(!html.contains("<script>"));
        assert!(!html.contains("javascript:alert(1)"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));

        let mut map = HashMap::new();
        map.insert("asset-abc".to_string(), "spec.pdf".to_string());
        let rewritten = rewrite_markdown_for_textbundle("[📎 spec.pdf](asset://asset-abc)", &map);
        assert_eq!(rewritten, "[📎 spec.pdf](assets/spec.pdf)");
    }

    #[test]
    fn parses_multibyte_utf8_blockquotes_without_panicking() {
        let md = "> 中文引用测试\n\n> 关键引用说明\n\n> [!NOTE] 中文告警内容";
        let blocks = parse_markdown_to_blocks(md, None);
        assert_eq!(blocks.len(), 3);
        assert_eq!(blocks[0].block_type, "quote");
        assert_eq!(blocks[0].content["text"], "中文引用测试");
        assert_eq!(blocks[1].block_type, "quote");
        assert_eq!(blocks[1].content["text"], "关键引用说明");
        assert_eq!(blocks[2].block_type, "callout");
        assert_eq!(blocks[2].content["calloutIcon"], "💡");
        assert_eq!(blocks[2].content["text"], "中文告警内容");
    }

    #[test]
    fn rewrites_textbundle_asset_ids_without_prefix_collision() {
        let mut map = HashMap::new();
        map.insert("asset-1".to_string(), "one.png".to_string());
        map.insert("asset-10".to_string(), "ten.png".to_string());
        for _ in 0..20 {
            let rewritten = rewrite_markdown_for_textbundle(
                "![a](asset://asset-1) ![b](asset://asset-10) [📎 c](craft-asset://asset-1)",
                &map,
            );
            assert_eq!(
                rewritten,
                "![a](assets/one.png) ![b](assets/ten.png) [📎 c](assets/one.png)"
            );
        }
    }

    #[test]
    fn splits_table_rows_respecting_escaped_pipes() {
        let md = "| Col1 | Col2 |\n| :--- | ---: |\n| a \\| b | c |";
        let blocks = parse_markdown_to_blocks(md, None);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].block_type, "table");
        let rows = blocks[0].content["tableData"]["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].as_array().unwrap().len(), 2);
        assert_eq!(rows[1][0]["text"], "a | b");
        assert_eq!(rows[1][1]["text"], "c");

        let double_bs_md = "| Col1 | Col2 |\n| :--- | ---: |\n| a \\\\| b | c |";
        let double_bs_blocks = parse_markdown_to_blocks(double_bs_md, None);
        assert_eq!(double_bs_blocks.len(), 1);
        let d_rows = double_bs_blocks[0].content["tableData"]["rows"]
            .as_array()
            .unwrap();
        assert_eq!(d_rows.len(), 2);
        assert_eq!(d_rows[1].as_array().unwrap().len(), 3);
        assert_eq!(d_rows[1][0]["text"], "a \\");
        assert_eq!(d_rows[1][1]["text"], "b");
        assert_eq!(d_rows[1][2]["text"], "c");
    }

    #[test]
    fn parses_two_dash_table_separator_without_colons() {
        let md = "| A | B |\n| -- | -- |\n| 1 | 2 |";
        let blocks = parse_markdown_to_blocks(md, None);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].block_type, "table");
        assert_eq!(blocks[0].content["tableData"]["hasHeaderRow"], true);
        let rows = blocks[0].content["tableData"]["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][0]["text"], "A");
        assert_eq!(rows[1][0]["text"], "1");
        assert_eq!(rows[1][1]["text"], "2");
    }

    #[test]
    fn sanitize_url_blocks_svg_data_uris_and_allows_raster_images_in_img_only() {
        assert_eq!(
            sanitize_url("data:image/svg+xml,<svg onload=alert(1)>"),
            None
        );
        assert!(sanitize_url("data:image/png;base64,iVBORw0KGgo=").is_some());
        assert_eq!(
            sanitize_link_url("data:image/png;base64,iVBORw0KGgo="),
            None
        );
        assert_eq!(
            sanitize_link_url("data:image/svg+xml,<svg onload=alert(1)>"),
            None
        );

        let container = BlockRecordDto {
            id: "page-svg".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "SVG Link Guard", "icon": "🛡️" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let blocks = vec![
            BlockRecordDto {
                id: "b-svg-link".to_string(),
                parent_id: Some("page-svg".to_string()),
                space_id: "space-personal".to_string(),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({
                    "text": "bad",
                    "inlineContent": [{
                        "type": "text",
                        "text": "bad",
                        "marks": [{ "type": "link", "attrs": { "href": "data:image/svg+xml,<svg onload=alert(1)>" } }]
                    }]
                }),
                style: json!({}),
                rank: "a1".to_string(),
                created_at: 0,
                updated_at: 0,
                is_deleted: false,
            },
            BlockRecordDto {
                id: "b-png-img".to_string(),
                parent_id: Some("page-svg".to_string()),
                space_id: "space-personal".to_string(),
                folder_id: None,
                block_type: "image".to_string(),
                content: json!({
                    "text": "raster",
                    "imageAlt": "raster",
                    "imageSrc": "data:image/png;base64,iVBORw0KGgo="
                }),
                style: json!({}),
                rank: "a2".to_string(),
                created_at: 0,
                updated_at: 0,
                is_deleted: false,
            },
        ];
        let html = render_page_to_html(&container, &blocks, &HashMap::new());
        assert!(!html.contains("data:image/svg+xml"));
        assert!(html.contains("<img src=\"data:image/png;base64,iVBORw0KGgo=\""));
    }

    #[test]
    fn roundtrips_inline_equation_and_date_badge_and_guards_inline_double_dollar_paragraphs() {
        let blocks = parse_markdown_to_blocks(
            "$$E=mc^2$$ is inline math with $a^2+b^2=c^2$ and price $5-$10.\n",
            None,
        );
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].block_type, "text");
        let inline = blocks[0].content["inlineContent"].as_array().unwrap();
        assert_eq!(inline[0]["type"], "inlineEquation");
        assert_eq!(inline[0]["attrs"]["latex"], "E=mc^2");
        assert!(inline.iter().any(|n| n["type"] == "inlineEquation" && n["attrs"]["latex"] == "a^2+b^2=c^2"));
        assert!(!inline.iter().any(|n| n["type"] == "inlineEquation" && n["attrs"]["latex"] == "5-"));

        let container = BlockRecordDto {
            id: "page-inline-rich".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "Inline Rich", "icon": "🧮" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let rich_blocks = vec![BlockRecordDto {
            id: "b-inline-rich".to_string(),
            parent_id: Some("page-inline-rich".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "text".to_string(),
            content: json!({
                "text": "Due @Today $E=mc^2$",
                "inlineContent": [
                    { "type": "text", "text": "Due " },
                    { "type": "dateBadge", "attrs": { "date": "2026-11-27", "label": "Today" } },
                    { "type": "text", "text": " " },
                    { "type": "inlineEquation", "attrs": { "latex": "E=mc^2" } }
                ]
            }),
            style: json!({}),
            rank: "a1".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        }];

        let md = serialize_page_to_markdown(&container, &rich_blocks, &HashMap::new());
        assert!(md.contains("@2026-11-27"));
        assert!(md.contains("$E=mc^2$"));

        let html = render_page_to_html(&container, &rich_blocks, &HashMap::new());
        assert!(html.contains("<span class=\"craft-date-badge\" data-date=\"2026-11-27\">Today</span>"));
        assert!(html.contains("<code class=\"craft-inline-equation\">E=mc^2</code>"));
    }

    #[test]
    fn parses_date_badge_roundtrip_and_guards_currency_arithmetic() {
        // Finding 1: @YYYY-MM-DD roundtrip -> dateBadge while keeping plain text and rejecting emails / invalid dates
        let date_blocks = parse_markdown_to_blocks(
            "Meet @2026-11-26, (@2026-01-05). Ignore user@2026-01-01.com, @2026-13-01, @2026-01-32, and `@2026-02-02`.",
            None,
        );
        assert_eq!(date_blocks.len(), 1);
        assert_eq!(
            date_blocks[0].content["text"],
            "Meet @2026-11-26, (@2026-01-05). Ignore user@2026-01-01.com, @2026-13-01, @2026-01-32, and @2026-02-02."
        );
        let inline = date_blocks[0].content["inlineContent"].as_array().unwrap();
        let badges: Vec<&str> = inline
            .iter()
            .filter(|n| n["type"] == "dateBadge")
            .map(|n| n["attrs"]["date"].as_str().unwrap())
            .collect();
        assert_eq!(badges, vec!["2026-11-26", "2026-01-05"]);

        // Export -> import roundtrip preserves dateBadge
        let container = BlockRecordDto {
            id: "page-date-rt".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "DateTest", "icon": "📝" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let exported_blocks = vec![BlockRecordDto {
            id: "b-date-rt".to_string(),
            parent_id: Some("page-date-rt".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "text".to_string(),
            content: json!({
                "text": "Meet @2026-11-26",
                "inlineContent": [
                    { "type": "text", "text": "Meet " },
                    { "type": "dateBadge", "attrs": { "date": "2026-11-26", "label": "2026-11-26" } }
                ]
            }),
            style: json!({}),
            rank: "a1".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        }];
        let exported_md = serialize_page_to_markdown(&container, &exported_blocks, &HashMap::new());
        let reimported = parse_markdown_to_blocks(&exported_md, None);
        let reimported_para = reimported.last().unwrap();
        let reimported_inline = reimported_para.content["inlineContent"].as_array().unwrap();
        assert!(reimported_inline.iter().any(|n| {
            n["type"] == "dateBadge"
                && n["attrs"]["date"] == "2026-11-26"
                && n["attrs"]["label"] == "2026-11-26"
        }));

        // Finding 2: currency arithmetic and rates must NOT be misparsed as inlineEquation
        for currency_line in [
            "price $5-$10 only",
            "cost $5+$10 here",
            "rate $5/mo-$10/mo plan",
        ] {
            let parsed = parse_markdown_to_blocks(currency_line, None);
            assert_eq!(parsed.len(), 1);
            assert_eq!(parsed[0].content["text"], currency_line);
            if let Some(nodes) = parsed[0].content.get("inlineContent").and_then(Value::as_array) {
                assert!(
                    !nodes.iter().any(|n| n["type"] == "inlineEquation"),
                    "Currency line '{currency_line}' must not create inlineEquation: {nodes:?}"
                );
            }
        }

        // Real inline math still parses accurately alongside currency expressions
        let mixed = parse_markdown_to_blocks(
            "cost $5+$10 and inline $E=mc^2$ math plus $$E=mc^2$$ is true",
            None,
        );
        let mixed_inline = mixed[0].content["inlineContent"].as_array().unwrap();
        let eqs: Vec<&str> = mixed_inline
            .iter()
            .filter(|n| n["type"] == "inlineEquation")
            .map(|n| n["attrs"]["latex"].as_str().unwrap())
            .collect();
        assert_eq!(eqs, vec!["E=mc^2", "E=mc^2"]);
    }

    #[test]
    fn test_tier5_toggle_body_export_and_reimport() {
        let container = BlockRecordDto {
            id: "page-toggle-t5".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "Toggle Export T5", "icon": "📝" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let secondary_tiptap = serde_json::to_string(&json!([
            {
                "type": "paragraph",
                "content": [{ "type": "text", "text": "SecretToggleBodyParagraph <script>alert(1)</script>" }]
            },
            {
                "type": "bulletList",
                "content": [
                    {
                        "type": "listItem",
                        "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Nested Bullet" }] }]
                    }
                ]
            }
        ]))
        .unwrap();

        let toggle_with_secondary = BlockRecordDto {
            id: "tog-sec".to_string(),
            parent_id: Some("page-toggle-t5".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "toggle".to_string(),
            content: json!({
                "text": "Toggle Header One",
                "secondaryText": secondary_tiptap
            }),
            style: json!({ "listStyle": "toggle", "toggleOpen": true }),
            rank: "a1".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let toggle_with_db_kids = BlockRecordDto {
            id: "tog-db".to_string(),
            parent_id: Some("page-toggle-t5".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "toggle".to_string(),
            content: json!({
                "text": "Toggle Header Two",
                "secondaryText": serde_json::to_string(&json!([
                    { "id": "sub1", "text": "SimpleObjBody" }
                ])).unwrap()
            }),
            style: json!({ "listStyle": "toggle", "toggleOpen": true }),
            rank: "a2".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let db_child = BlockRecordDto {
            id: "tog-db-child-1".to_string(),
            parent_id: Some("tog-db".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "text".to_string(),
            content: json!({ "text": "ChildRowInBlocksTable" }),
            style: json!({}),
            rank: "a1".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };

        let mut children_map = HashMap::new();
        children_map.insert("tog-db".to_string(), vec![db_child]);

        let md = serialize_page_to_markdown(
            &container,
            &[toggle_with_secondary.clone(), toggle_with_db_kids.clone()],
            &children_map,
        );
        assert!(md.contains("+ Toggle Header One\n  SecretToggleBodyParagraph"));
        assert!(md.contains("  - Nested Bullet"));
        assert!(md.contains("+ Toggle Header Two\n  SimpleObjBody\n  ChildRowInBlocksTable"));

        let html = render_page_to_html(
            &container,
            &[toggle_with_secondary, toggle_with_db_kids],
            &children_map,
        );
        assert!(html.contains("SecretToggleBodyParagraph &lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(!html.contains("<script>alert(1)</script>"));
        assert!(html.contains("<ul><li>Nested Bullet</li></ul>"));
        assert!(html.contains("SimpleObjBody"));
        assert!(html.contains("ChildRowInBlocksTable"));

        // Re-importing exported Markdown preserves toggle body in secondaryText
        let reimported = parse_markdown_to_blocks(&md, Some("Toggle Export T5"));
        let first_toggle = reimported
            .iter()
            .find(|b| b.block_type == "toggle")
            .expect("reimported toggle block");
        let reimported_sec = first_toggle.content["secondaryText"].as_str().unwrap();
        assert!(reimported_sec.contains("SecretToggleBodyParagraph"));
        assert!(reimported_sec.contains("Nested Bullet"));
    }

    #[test]
    fn test_tier5_code_block_markdown_pipe_preserves_fence() {
        let container = BlockRecordDto {
            id: "page-code-t5".to_string(),
            parent_id: None,
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "page".to_string(),
            content: json!({ "title": "Code Fence T5", "icon": "📝" }),
            style: json!({}),
            rank: "a0".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };
        let code_blk = BlockRecordDto {
            id: "blk-md-pipe".to_string(),
            parent_id: Some("page-code-t5".to_string()),
            space_id: "space-personal".to_string(),
            folder_id: None,
            block_type: "code".to_string(),
            content: json!({
                "language": "markdown",
                "text": "| colA | colB |\n| --- | --- |\n| 1 | 2 |"
            }),
            style: json!({}),
            rank: "a1".to_string(),
            created_at: 0,
            updated_at: 0,
            is_deleted: false,
        };

        let md = serialize_page_to_markdown(&container, &[code_blk], &HashMap::new());
        assert!(
            md.contains("```markdown\n| colA | colB |\n| --- | --- |\n| 1 | 2 |\n```"),
            "Expected fenced markdown code block, got:\n{md}"
        );

        let reparsed = parse_markdown_to_blocks(&md, Some("📝 Code Fence T5"));
        assert_eq!(reparsed.len(), 1);
        assert_eq!(reparsed[0].block_type, "code");
        assert_eq!(reparsed[0].content["language"], "markdown");
        assert!(reparsed[0].content["text"]
            .as_str()
            .unwrap()
            .starts_with("| colA | colB |"));
    }
}
