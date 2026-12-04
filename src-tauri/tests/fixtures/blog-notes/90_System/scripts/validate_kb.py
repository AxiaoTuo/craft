#!/usr/bin/env python3
"""Zero-dependency validator and catalog builder for the Blog-Notes Obsidian vault.

Checks:
1. Directory whitelist (6-zone stage architecture; no ad-hoc directories).
2. Filename conventions (date prefixes on time-bound zones; unique stems).
3. YAML frontmatter schema (7 required fields + 1:1 directory-to-type mapping).
4. Obsidian [[wikilink]] integrity and anti-orphan MOC connectivity in 20_Knowledge/.
5. Auto-generation of read-only 90_System/catalog.md (unless --check is passed).
"""

from __future__ import annotations

import argparse
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
import json
import re
import sys

IGNORED_DIRS = {".git", ".obsidian", ".agents", ".claude", "__pycache__"}
EXCLUDED_ROOT_DOCS = {"AGENTS.md", "CLAUDE.md"}

EXACT_ALLOWED_DIRS = {
    "00_Inbox",
    "10_Sources",
    "10_Sources/articles",
    "10_Sources/books",
    "10_Sources/media",
    "20_Knowledge",
    "20_Knowledge/moc",
    "20_Knowledge/concepts",
    "20_Knowledge/playbooks",
    "20_Knowledge/cases",
    "30_Me",
    "30_Me/profile",
    "30_Me/thoughts",
    "30_Me/projects",
    "40_Content",
    "40_Content/ideas",
    "40_Content/drafts",
    "40_Content/published",
    "90_System",
    "90_System/assets",
    "90_System/templates",
    "90_System/scripts",
    "90_System/archive",
}

DIR_TO_TYPE = {
    "10_Sources/articles": "source",
    "10_Sources/books": "source",
    "10_Sources/media": "source",
    "20_Knowledge/moc": "moc",
    "20_Knowledge/concepts": "concept",
    "20_Knowledge/playbooks": "playbook",
    "20_Knowledge/cases": "case",
    "30_Me/profile": "profile",
    "30_Me/thoughts": "thought",
    "30_Me/projects": "project",
    "40_Content/ideas": "idea",
}

DATE_PREFIX_NOTE_DIRS = {
    "10_Sources/articles",
    "10_Sources/books",
    "10_Sources/media",
    "30_Me/thoughts",
    "40_Content/ideas",
}

KNOWLEDGE_CONTENT_DIRS = {
    "20_Knowledge/concepts",
    "20_Knowledge/playbooks",
    "20_Knowledge/cases",
}

VALID_TYPES = {
    "inbox",
    "source",
    "moc",
    "concept",
    "playbook",
    "case",
    "profile",
    "thought",
    "project",
    "idea",
    "draft",
    "published",
}

VALID_STATUSES = {"inbox", "seed", "evergreen", "archived"}
REQUIRED_FIELDS = ("title", "type", "status", "tags", "summary", "created", "updated")

RE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
RE_DATE_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2}-.+$")
RE_YEAR_MONTH = re.compile(r"^\d{4}-\d{2}$")
RE_CONTENT_PKG = re.compile(r"^40_Content/(drafts|published)/(\d{4}-\d{2}-\d{2}-[^/]+)(/assets)?$")
RE_FENCED_CODE = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~)")
RE_INLINE_CODE = re.compile(r"`[^`\n]+`")
RE_WIKILINK = re.compile(r"!?\[\[([^\[\]\n]+)\]\]")


@dataclass
class NoteInfo:
    rel_path: str
    abs_path: Path
    frontmatter: dict[str, object] = field(default_factory=dict)
    has_frontmatter: bool = False
    parse_error: str | None = None
    body: str = ""
    raw_links: list[str] = field(default_factory=list)
    resolved_targets: set[str] = field(default_factory=set)


def strip_inline_comment(value: str) -> str:
    """Strip unquoted trailing `# comment` from a YAML scalar line."""
    in_single = False
    in_double = False
    for idx, ch in enumerate(value):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or value[idx - 1].isspace():
                return value[:idx].rstrip()
    return value.strip()


def unquote(value: str) -> str:
    val = value.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        return val[1:-1]
    return val


def parse_inline_list(raw: str) -> list[str]:
    inner = raw.strip()[1:-1].strip()
    if not inner:
        return []
    items: list[str] = []
    buf: list[str] = []
    in_single = False
    in_double = False
    for ch in inner:
        if ch == "'" and not in_double:
            in_single = not in_single
            buf.append(ch)
        elif ch == '"' and not in_single:
            in_double = not in_double
            buf.append(ch)
        elif ch == "," and not in_single and not in_double:
            item = unquote("".join(buf))
            if item:
                items.append(item)
            buf = []
        else:
            buf.append(ch)
    tail = unquote("".join(buf))
    if tail:
        items.append(tail)
    return items


def parse_frontmatter(text: str) -> tuple[bool, dict[str, object], str, str | None]:
    """Parse minimal YAML frontmatter (scalars, inline lists, multi-line lists)."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return False, {}, text, None

    end_idx = None
    for idx in range(1, len(lines)):
        if lines[idx].strip() == "---":
            end_idx = idx
            break
    if end_idx is None:
        return True, {}, text, "unclosed YAML frontmatter delimiter '---'"

    fm_lines = lines[1:end_idx]
    body = "\n".join(lines[end_idx + 1 :])
    data: dict[str, object] = {}
    current_list_key: str | None = None

    for line_no, raw_line in enumerate(fm_lines, start=2):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        if stripped.startswith("- "):
            if current_list_key is None:
                return True, data, body, f"YAML list item without parent key at line {line_no}"
            item_val = unquote(strip_inline_comment(stripped[2:]))
            lst = data.setdefault(current_list_key, [])
            if not isinstance(lst, list):
                return True, data, body, f"YAML key '{current_list_key}' cannot mix scalar and list at line {line_no}"
            if item_val:
                lst.append(item_val)
            continue

        if ":" not in raw_line:
            return True, data, body, f"invalid YAML line {line_no}: {raw_line}"

        key_part, val_part = raw_line.split(":", 1)
        key = key_part.strip()
        if not key or " " in key:
            return True, data, body, f"invalid YAML key '{key}' at line {line_no}"

        cleaned = strip_inline_comment(val_part.strip())
        if cleaned == "":
            data[key] = []
            current_list_key = key
        elif cleaned.startswith("[") and cleaned.endswith("]"):
            data[key] = parse_inline_list(cleaned)
            current_list_key = None
        else:
            data[key] = unquote(cleaned)
            current_list_key = None

    return True, data, body, None


def is_allowed_directory(rel_dir: str) -> bool:
    if rel_dir in EXACT_ALLOWED_DIRS:
        return True
    if rel_dir.startswith("90_System/assets/"):
        sub = rel_dir[len("90_System/assets/") :]
        return "/" not in sub and bool(RE_YEAR_MONTH.match(sub))
    if RE_CONTENT_PKG.match(rel_dir):
        return True
    if rel_dir.startswith("90_System/archive/"):
        return True
    return False


def is_valid_date(val: object) -> bool:
    if not isinstance(val, str) or not RE_DATE.match(val):
        return False
    try:
        date.fromisoformat(val)
        return True
    except ValueError:
        return False


def expected_type_for_path(rel_path: str) -> str | None:
    if rel_path == "00_Home.md":
        return "moc"
    parent = Path(rel_path).parent.as_posix()
    if parent == "00_Inbox":
        return "inbox"
    if parent in DIR_TO_TYPE:
        return DIR_TO_TYPE[parent]
    m = RE_CONTENT_PKG.match(parent)
    if m and m.group(3) is None:
        return "draft" if m.group(1) == "drafts" else "published"
    if parent == "90_System/archive" or parent.startswith("90_System/archive/"):
        return "*"
    return None


def is_allowed_note_location(rel_path: str) -> bool:
    if rel_path in {"00_Home.md", "AGENTS.md", "CLAUDE.md", "90_System/catalog.md"}:
        return True
    parent = Path(rel_path).parent.as_posix()
    if parent == "90_System/templates":
        return True
    return expected_type_for_path(rel_path) is not None


def extract_wikilinks(note: NoteInfo) -> list[str]:
    links: list[str] = []
    # 1. Scan frontmatter related & sources
    for key in ("related", "sources"):
        val = note.frontmatter.get(key)
        values = val if isinstance(val, list) else ([val] if isinstance(val, str) else [])
        for entry in values:
            if isinstance(entry, str):
                links.extend(RE_WIKILINK.findall(entry))

    # 2. Scan body excluding fenced and inline code
    cleaned_body = RE_FENCED_CODE.sub("", note.body)
    cleaned_body = RE_INLINE_CODE.sub("", cleaned_body)
    links.extend(RE_WIKILINK.findall(cleaned_body))
    return links


def normalize_wikilink_target(raw_link: str) -> str:
    # Remove display alias: [[target|alias]] -> target
    target = raw_link.split("|", 1)[0].strip()
    # Remove heading/block anchors: [[target#heading]] or [[target^block]]
    target = target.split("#", 1)[0].split("^", 1)[0].strip()
    return target


def escape_md_cell(text: str) -> str:
    return text.replace("|", "\\|").replace("\n", " ").strip()


def build_catalog(root: Path, notes: dict[str, NoteInfo]) -> str:
    zone_order = [
        ("00_Home", "总入口"),
        ("20_Knowledge", "常青知识层（20_Knowledge）"),
        ("30_Me", "个人信息层（30_Me）"),
        ("10_Sources", "原始素材层（10_Sources）"),
        ("40_Content", "创作输出层（40_Content）"),
        ("00_Inbox", "收件箱（00_Inbox）"),
        ("90_System/archive", "归档区（90_System/archive）"),
    ]
    grouped: dict[str, list[NoteInfo]] = defaultdict(list)

    for rel_path in sorted(notes.keys()):
        if rel_path == "00_Home.md":
            grouped["00_Home"].append(notes[rel_path])
        elif rel_path.startswith("90_System/archive/"):
            grouped["90_System/archive"].append(notes[rel_path])
        else:
            top = rel_path.split("/", 1)[0]
            grouped[top].append(notes[rel_path])

    lines: list[str] = [
        "<!-- AUTO-GENERATED BY 90_System/scripts/validate_kb.py - DO NOT EDIT BY HAND -->",
        "",
        "# 知识库总目录（Catalog）",
        "",
        "> 本文件由 `python3 90_System/scripts/validate_kb.py` 自动生成，供多 Agent 一秒查重、复用标签与定位 `[[双链]]` 目标。请勿手动修改。",
        "",
        f"- **索引笔记总数**：{len(notes)}",
        f"- **统计分布**："
        + " · ".join(
            f"{label.split('（')[0]} {len(grouped[key])}"
            for key, label in zone_order
            if key != "00_Home"
        ),
        "",
    ]

    for key, label in zone_order:
        items = grouped.get(key, [])
        if not items and key in {"00_Home", "90_System/archive"}:
            continue
        lines.append(f"## {label}")
        lines.append("")
        if not items:
            lines.append("*暂无笔记*")
            lines.append("")
            continue

        lines.append("| 笔记 | 路径 | 类型 | 状态 | 标签 | 更新日期 | 摘要 |")
        lines.append("| --- | --- | --- | --- | --- | --- | --- |")

        for note in items:
            fm = note.frontmatter
            stem = Path(note.rel_path).stem
            title = str(fm.get("title") or stem)
            ntype = str(fm.get("type") or "-")
            status = str(fm.get("status") or "-")
            tags_raw = fm.get("tags")
            if isinstance(tags_raw, list) and tags_raw:
                tags_str = ", ".join(f"`{t}`" for t in tags_raw)
            elif isinstance(tags_raw, str) and tags_raw:
                tags_str = f"`{tags_raw}`"
            else:
                tags_str = "-"
            updated = str(fm.get("updated") or "-")
            summary = str(fm.get("summary") or "-")

            if note.rel_path.startswith(("40_Content/drafts/", "40_Content/published/")):
                target_no_ext = note.rel_path[:-3]
                link_cell = f"[[{target_no_ext}\\|{escape_md_cell(title)}]]"
            else:
                link_cell = f"[[{stem}]]"

            lines.append(
                f"| {link_cell} | `{note.rel_path}` | `{ntype}` | `{status}` | "
                f"{escape_md_cell(tags_str)} | {updated} | {escape_md_cell(summary)} |"
            )
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def validate_vault(
    root: Path, check_only: bool = False, *, report: dict | None = None
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    issues: list[dict] = []

    def add_issue(target: list[str], path: str | None, raw: str) -> None:
        target.append(raw)
        code, message = raw[1:].split("] ", 1)
        issues.append({"severity": "error" if target is errors else "warning",
                       "code": code, "path": path, "message": message})

    all_files: list[str] = []
    notes: dict[str, NoteInfo] = {}

    # 1. Walk repository: check directories & collect files
    for path in sorted(root.rglob("*")):
        rel_parts = path.relative_to(root).parts
        if any(part in IGNORED_DIRS for part in rel_parts):
            continue
        if path.name == ".DS_Store":
            continue

        rel_posix = path.relative_to(root).as_posix()

        if path.is_dir():
            if not is_allowed_directory(rel_posix):
                add_issue(errors, rel_posix, f"[DIR] Unlisted directory outside whitelist: {rel_posix}/")
            continue

        if path.name == ".gitkeep":
            continue

        all_files.append(rel_posix)

        if path.suffix.lower() != ".md":
            continue

        # Exclude root agent docs, templates, and auto-generated catalog from note checks
        if rel_posix in EXCLUDED_ROOT_DOCS or rel_posix == "90_System/catalog.md":
            continue
        if rel_posix.startswith("90_System/templates/"):
            continue

        if not is_allowed_note_location(rel_posix):
            add_issue(errors, rel_posix, f"[PATH] Markdown note placed in disallowed container path: {rel_posix}")
            continue

        text = path.read_text(encoding="utf-8")
        has_fm, fm, body, parse_err = parse_frontmatter(text)
        note = NoteInfo(
            rel_path=rel_posix,
            abs_path=path,
            frontmatter=fm,
            has_frontmatter=has_fm,
            parse_error=parse_err,
            body=body,
        )
        note.raw_links = extract_wikilinks(note)
        notes[rel_posix] = note

    # 2. Refresh 90_System/catalog.md first (when not --check) so [[catalog]] resolves cleanly
    catalog_rel = "90_System/catalog.md"
    if not check_only:
        catalog_path = root / catalog_rel
        catalog_path.parent.mkdir(parents=True, exist_ok=True)
        catalog_path.write_text(build_catalog(root, notes), encoding="utf-8")
        if catalog_rel not in all_files:
            all_files.append(catalog_rel)

    # Build lookup indices for wikilink resolution
    path_lookup: dict[str, str] = {}
    stem_lookup: dict[str, list[str]] = defaultdict(list)
    name_lookup: dict[str, list[str]] = defaultdict(list)

    for rel_posix in all_files:
        path_lookup[rel_posix] = rel_posix
        p = Path(rel_posix)
        name_lookup[p.name].append(rel_posix)
        if p.suffix.lower() == ".md":
            no_ext = rel_posix[:-3]
            path_lookup[no_ext] = rel_posix
            stem_lookup[p.stem].append(rel_posix)

    # 3. Duplicate basename check (outside 40_Content/{drafts,published}/, templates, archive)
    unique_stems: dict[str, list[str]] = defaultdict(list)
    for rel_posix in notes:
        if rel_posix.startswith(("40_Content/drafts/", "40_Content/published/", "90_System/archive/")):
            continue
        unique_stems[Path(rel_posix).stem].append(rel_posix)

    for stem, paths in sorted(unique_stems.items()):
        if len(paths) > 1:
            add_issue(errors, None, f"[NAME] Duplicate note basename '{stem}' breaks shortest-name [[wikilinks]]: {', '.join(paths)}")

    # 4. Per-note filename, frontmatter, and wikilink checks
    for rel_posix, note in sorted(notes.items()):
        parent = Path(rel_posix).parent.as_posix()
        fname = Path(rel_posix).name
        is_inbox = parent == "00_Inbox"

        # 4a. Filename date-prefix check
        if parent in DATE_PREFIX_NOTE_DIRS and not RE_DATE_PREFIX.match(fname):
            add_issue(errors, rel_posix, f"[NAME] Missing YYYY-MM-DD- prefix in time-bound zone: {rel_posix}")
        elif is_inbox and not RE_DATE_PREFIX.match(fname):
            add_issue(warnings, rel_posix, f"[NAME] Inbox note missing YYYY-MM-DD- prefix: {rel_posix}")

        # 4b. Frontmatter check
        if note.parse_error:
            msg = f"[YAML] {rel_posix}: {note.parse_error}"
            add_issue(warnings if is_inbox else errors, rel_posix, msg)
        elif not note.has_frontmatter:
            if is_inbox:
                add_issue(warnings, rel_posix, f"[YAML] Inbox note has no frontmatter yet: {rel_posix}")
            else:
                add_issue(errors, rel_posix, f"[YAML] Missing frontmatter in formal note: {rel_posix}")
        else:
            fm = note.frontmatter
            expected_type = expected_type_for_path(rel_posix)

            if is_inbox:
                missing = [k for k in REQUIRED_FIELDS if not fm.get(k)]
                if missing:
                    add_issue(warnings, rel_posix, f"[YAML] Inbox note missing optional-for-inbox fields ({', '.join(missing)}): {rel_posix}")
                if fm.get("type") and fm["type"] not in VALID_TYPES:
                    add_issue(errors, rel_posix, f"[YAML] Invalid type '{fm['type']}' in {rel_posix}")
                if fm.get("status") and fm["status"] not in VALID_STATUSES:
                    add_issue(errors, rel_posix, f"[YAML] Invalid status '{fm['status']}' in {rel_posix}")
            else:
                for req in REQUIRED_FIELDS:
                    val = fm.get(req)
                    if req == "tags":
                        if not isinstance(val, list) or len(val) == 0:
                            add_issue(errors, rel_posix, f"[YAML] Missing or empty required list 'tags' in {rel_posix}")
                    elif not isinstance(val, str) or not val.strip():
                        add_issue(errors, rel_posix, f"[YAML] Missing or empty required field '{req}' in {rel_posix}")

                ntype = fm.get("type")
                if isinstance(ntype, str) and ntype:
                    if ntype not in VALID_TYPES:
                        add_issue(errors, rel_posix, f"[YAML] Invalid type '{ntype}' in {rel_posix}")
                    elif expected_type and expected_type != "*" and ntype != expected_type:
                        add_issue(errors, rel_posix, f"[YAML] Type mismatch in {rel_posix}: got '{ntype}', expected '{expected_type}' for '{parent}'")

                status = fm.get("status")
                if isinstance(status, str) and status and status not in VALID_STATUSES:
                    add_issue(errors, rel_posix, f"[YAML] Invalid status '{status}' in {rel_posix}")

                for dkey in ("created", "updated"):
                    dval = fm.get(dkey)
                    if isinstance(dval, str) and dval and not is_valid_date(dval):
                        add_issue(errors, rel_posix, f"[YAML] Invalid {dkey} date '{dval}' (expected YYYY-MM-DD) in {rel_posix}")

        # 4c. Wikilink resolution check
        for raw_link in note.raw_links:
            target = normalize_wikilink_target(raw_link)
            if not target:
                continue  # Heading-only internal link [[#Section]]

            resolved: str | None = None
            if target in path_lookup:
                resolved = path_lookup[target]
            elif target in stem_lookup:
                resolved = stem_lookup[target][0]
            elif target in name_lookup:
                resolved = name_lookup[target][0]
            else:
                # Try relative to current note's directory (e.g. assets/cover.png inside a draft package)
                rel_candidate = (Path(rel_posix).parent / target).as_posix()
                if rel_candidate in path_lookup:
                    resolved = path_lookup[rel_candidate]

            if resolved is None:
                msg = f"[LINK] Broken wikilink '[[{raw_link}]]' in {rel_posix}"
                add_issue(warnings if is_inbox else errors, rel_posix, msg)
            else:
                note.resolved_targets.add(resolved)

    # 5. Anti-orphan check for 20_Knowledge/{concepts,playbooks,cases}/
    moc_paths = {p for p in notes if Path(p).parent.as_posix() == "20_Knowledge/moc"}
    moc_linked_targets: set[str] = set()
    for moc_p in moc_paths:
        moc_linked_targets.update(notes[moc_p].resolved_targets)

    for rel_posix, note in sorted(notes.items()):
        parent = Path(rel_posix).parent.as_posix()
        if parent in KNOWLEDGE_CONTENT_DIRS:
            links_to_moc = any(t in moc_paths for t in note.resolved_targets)
            linked_from_moc = rel_posix in moc_linked_targets
            if not (links_to_moc or linked_from_moc):
                add_issue(errors, rel_posix, f"[ORPHAN] Knowledge note has no MOC connection (link to or from 20_Knowledge/moc/): {rel_posix}")

    if report is not None:
        report.update(
            schemaVersion=1, mode="check-only" if check_only else "validate+catalog",
            ok=not errors, counts={"notes": len(notes), "errors": len(errors), "warnings": len(warnings)},
            issues=issues, links={p: sorted(n.resolved_targets) for p, n in notes.items()},
        )
    return errors, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate Blog-Notes vault and refresh 90_System/catalog.md.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Run validation only without writing 90_System/catalog.md.",
    )
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="Path to vault root (defaults to repository root).",
    )
    parser.add_argument("--json", action="store_true", help="Emit a single JSON object.")
    args = parser.parse_args()

    report = {} if args.json else None
    errors, warnings = validate_vault(args.root, check_only=args.check, report=report)
    if report is not None:
        print(json.dumps(report, ensure_ascii=False))
        return 1 if errors else 0

    for w in warnings:
        print(f"[WARN]  {w}")
    for e in errors:
        print(f"[ERROR] {e}")

    mode = "check-only" if args.check else "validate+catalog"
    print(f"\nSummary ({mode}): {len(errors)} error(s), {len(warnings)} warning(s).")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
