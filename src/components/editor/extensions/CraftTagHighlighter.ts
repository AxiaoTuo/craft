import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export interface TagMatchSpan {
  tag: string;
  start: number;
  end: number;
}

const PRECEDER_RE = /^[\s()\[\]「」【】（）,;:*_~=，。；：！？]$/;

/**
 * Pure Craft `TagRules/rules.json` scanner returning exact UTF-16 character offsets (`#tag`).
 * Aligned with `src-tauri/src/db.rs` and `src/lib/persistence.ts` (`extractValidTagsFromText`).
 */
export function findTagMatchesInText(raw: string): TagMatchSpan[] {
  if (!raw || !raw.includes("#")) return [];

  // Mask inline code spans and URLs with spaces of identical length so indices remain exact
  const masked = raw
    .replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length))
    .replace(/https?:\/\/\S+/g, (m) => " ".repeat(m.length));

  const matches: TagMatchSpan[] = [];
  const regex = /(?:^|[\s()\[\]「」【】（）,;:*_~=，。；：！？])(#([\p{L}\p{N}_/-]+))/gu;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(masked)) !== null) {
    const fullWithHash = m[1] ?? "";
    const candidate = m[2] ?? "";
    const hashOffset = m[0].length - fullWithHash.length;
    const hashStart = m.index + hashOffset;
    if (!candidate) continue;
    if (!/[\p{L}\p{N}]/u.test(candidate)) continue;
    if (
      candidate.startsWith("/") ||
      candidate.endsWith("/") ||
      candidate.includes("//")
    ) {
      continue;
    }
    const slashCount = (candidate.match(/\//g) ?? []).length;
    if (slashCount > 1) continue;
    if (/^\d+$/.test(candidate)) continue;
    if (
      slashCount === 0 &&
      /^([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(
        candidate
      )
    ) {
      continue;
    }

    matches.push({
      tag: candidate,
      start: hashStart,
      end: hashStart + 1 + candidate.length,
    });
  }
  return matches;
}

const TAG_HIGHLIGHT_KEY = new PluginKey("craftTagHighlighter");

function buildTagDecorations(doc: PMNode): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") {
      return false;
    }
    if (!node.isTextblock) {
      return true;
    }

    let prevChar = "";
    node.forEach((child, offset) => {
      const childPos = pos + 1 + offset;
      if (!child.isText || !child.text) {
        prevChar = child.isInline ? " " : "";
        return;
      }

      const skipMarks = child.marks.some(
        (m) => m.type.name === "code" || m.type.name === "link"
      );
      if (skipMarks) {
        prevChar = child.text.slice(-1);
        return;
      }

      const matches = findTagMatchesInText(child.text);
      for (const hit of matches) {
        // Verify cross-node preceder when `#` is at start of a split text node
        if (hit.start === 0 && prevChar !== "" && !PRECEDER_RE.test(prevChar)) {
          continue;
        }
        decorations.push(
          Decoration.inline(childPos + hit.start, childPos + hit.end, {
            class: "craft-tag-pill",
            "data-tag": hit.tag,
          })
        );
      }

      prevChar = child.text.slice(-1);
    });

    return false;
  });

  return DecorationSet.create(doc, decorations);
}

export const CraftTagHighlighter = Extension.create({
  name: "craftTagHighlighter",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: TAG_HIGHLIGHT_KEY,
        state: {
          init(_config, state) {
            return buildTagDecorations(state.doc);
          },
          apply(tr, oldSet) {
            if (!tr.docChanged) return oldSet;
            return buildTagDecorations(tr.doc);
          },
        },
        props: {
          decorations(state) {
            return TAG_HIGHLIGHT_KEY.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});
