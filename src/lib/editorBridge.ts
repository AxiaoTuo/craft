import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  createDefaultTableData,
  normalizeTableData,
  serializeTableToMarkdownText,
} from "@/lib/formula";
import {
  createBlockId,
  generateRankAt,
  generateRankBetween,
} from "@/lib/fractionalRank";
import { normalizeCodeLanguage } from "@/lib/lowlight";
import type {
  Block,
  BlockAlignment,
  BlockColorId,
  BlockContent,
  BlockDecoration,
  BlockStyleConfig,
  BlockType,
  CardCoverTheme,
  CardLayoutStyle,
  DividerLineWeight,
  ImageWidthPreset,
  ListStyleType,
  TextHierarchy,
  TodoState,
} from "@/types/block";

const editorRegistry = new Map<string, Editor>();

export function registerActiveEditorInstance(
  docId: string,
  editor: Editor | null
): void {
  if (editor) {
    editorRegistry.set(docId, editor);
  } else {
    editorRegistry.delete(docId);
  }
}

export function unregisterEditorInstance(
  docId: string,
  editor: Editor | null
): void {
  if (!editor || editorRegistry.get(docId) === editor) {
    editorRegistry.delete(docId);
  }
}

export function getActiveEditorForDoc(docId: string): Editor | null {
  const ed = editorRegistry.get(docId);
  if (ed && !ed.isDestroyed) {
    return ed;
  }
  return null;
}

/**
 * Hot-reloads a live mounted TipTap ProseMirror document when an external Agent updates SQLite
 * (`db:blocks-changed`), suppressing `onUpdate` echo saves while preserving safe cursor focus.
 */
export function replaceEditorBlocksRemotely(
  editor: Editor,
  nextBlocks: Block[]
): void {
  if (editor.isDestroyed) return;
  const wasFocused = editor.isFocused;
  const prevAnchor = editor.state.selection.anchor;

  const nextDocJson = blocksToTiptapDoc(nextBlocks);
  editor.commands.setContent(nextDocJson, { emitUpdate: false });

  if (wasFocused) {
    const maxPos = Math.max(1, editor.state.doc.content.size - 1);
    const clampedPos = Math.min(Math.max(1, prevAnchor), maxPos);
    try {
      const resolved = editor.state.doc.resolve(clampedPos);
      const safeSelection = TextSelection.near(resolved);
      editor.view.dispatch(editor.state.tr.setSelection(safeSelection));
    } catch {
      // Ignore selection restoration if document topology changed radically
    }
  }
}

function buildInlineNodes(block: Block): JSONContent[] {
  if (block.content.inlineContent && block.content.inlineContent.length > 0) {
    return block.content.inlineContent;
  }
  if (block.content.text.length > 0) {
    return [{ type: "text", text: block.content.text }];
  }
  return [];
}

export function extractPlainTextFromContent(
  nodes: JSONContent[] | undefined
): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  for (const child of nodes) {
    if (child.type === "text" && typeof child.text === "string") {
      out += child.text;
    } else if (child.type === "hardBreak") {
      out += "\n";
    } else if (
      child.type === "wikiLink" ||
      child.type === "blockLink" ||
      child.type === "mention"
    ) {
      const attrs = (child.attrs ?? {}) as Record<string, unknown>;
      out += String(attrs.label ?? attrs.text ?? attrs.targetId ?? "");
    } else if (child.type === "dateBadge") {
      const attrs = (child.attrs ?? {}) as Record<string, unknown>;
      out += String(attrs.label ?? attrs.date ?? "");
    } else if (child.type === "inlineEquation") {
      const attrs = (child.attrs ?? {}) as Record<string, unknown>;
      const latex = typeof attrs.latex === "string" ? attrs.latex : "";
      out += latex ? `$${latex}$` : "";
    } else if (child.content) {
      out += extractPlainTextFromContent(child.content);
    }
  }
  return out;
}

function coerceAlignment(val: unknown): BlockAlignment {
  if (val === "center" || val === "right" || val === "justify") {
    return val;
  }
  return "left";
}

function coerceDecoration(val: unknown): BlockDecoration {
  if (val === "focus" || val === "block") {
    return val;
  }
  return "none";
}

function coerceColor(val: unknown): BlockColorId {
  if (
    val === "gray" ||
    val === "blue" ||
    val === "emerald" ||
    val === "amber" ||
    val === "rose" ||
    val === "violet"
  ) {
    return val;
  }
  return "default";
}

function coerceCardTheme(val: unknown): CardCoverTheme {
  if (
    val === "subtle" ||
    val === "sunset" ||
    val === "ocean" ||
    val === "forest" ||
    val === "lavender" ||
    val === "rose" ||
    val === "midnight"
  ) {
    return val;
  }
  return "subtle";
}

function coerceCardLayout(val: unknown): CardLayoutStyle {
  if (
    val === "large" ||
    val === "small-right" ||
    val === "mini-right" ||
    val === "subtle"
  ) {
    return val;
  }
  return "wide";
}

function coerceLineWeight(val: unknown): DividerLineWeight {
  if (
    val === "extralight" ||
    val === "light" ||
    val === "regular" ||
    val === "strong"
  ) {
    return val;
  }
  return "regular";
}

function coerceTodoState(val: unknown, fallbackChecked = false): TodoState {
  if (val === "open" || val === "done" || val === "cancelled") {
    return val;
  }
  return fallbackChecked ? "done" : "open";
}

function coerceHierarchy(
  val: unknown,
  fallback: TextHierarchy = "body"
): TextHierarchy {
  if (
    val === "title" ||
    val === "subtitle" ||
    val === "heading" ||
    val === "strong" ||
    val === "body" ||
    val === "caption"
  ) {
    return val;
  }
  return fallback;
}

function coerceImageWidth(val: unknown): ImageWidthPreset {
  if (val === "narrow" || val === "wide") return val;
  return "standard";
}

type BlockStyleWithIndent = BlockStyleConfig & {
  indent?: number;
  objectFit?: "cover" | "contain";
};
type BlockContentWithExtras = BlockContent & {
  objectFit?: "cover" | "contain";
};

export function coerceIndent(val: unknown): number {
  const num = typeof val === "number" ? val : Number(val ?? 0);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(6, Math.trunc(num)));
}

function withOptionalIndent(
  style: BlockStyleConfig,
  rawIndent: unknown
): BlockStyleConfig {
  const indent = coerceIndent(rawIndent);
  if (indent <= 0) return style;
  return { ...style, indent } as BlockStyleWithIndent;
}

function extractAssetIdFromSrc(src: string): string {
  if (src.startsWith("asset://")) return src.slice("asset://".length);
  if (src.startsWith("craft-asset://")) return src.slice("craft-asset://".length);
  return "";
}

function parseToggleBodyNodes(secondaryText: string | undefined): JSONContent[] {
  if (!secondaryText || secondaryText.trim().length === 0) {
    return [];
  }
  const trimmed = secondaryText.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        Array.isArray(parsed) &&
        parsed.every(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            typeof (item as Record<string, unknown>).type === "string"
        )
      ) {
        return parsed as JSONContent[];
      }
    } catch {
      // Fall through to plain text lines
    }
  }
  return secondaryText.split("\n").map((line) => ({
    type: "paragraph",
    content: line.length > 0 ? [{ type: "text", text: line }] : [],
  }));
}

/**
 * Converts canonical Craft Block[] into TipTap ProseMirror JSONContent,
 * preserving each block's Fractional Indexing `rank`.
 */
export function blocksToTiptapDoc(blocks: Block[]): JSONContent {
  const docContent: JSONContent[] = [];

  blocks.forEach((block, idx) => {
    const inlineNodes = buildInlineNodes(block);
    const rank =
      typeof block.rank === "string" && block.rank.length > 0
        ? block.rank
        : generateRankAt(idx);

    const listStyle =
      block.type === "todo"
        ? "todo"
        : block.type === "bullet"
        ? "bullet"
        : block.type === "numbered"
        ? "numbered"
        : block.type === "toggle"
        ? "toggle"
        : block.style.listStyle;

    // 1. TaskList item (Tri-state + schedule/deadline)
    if (block.type === "todo" || listStyle === "todo") {
      const todoState = coerceTodoState(
        block.style.todoState ?? block.content.todoState,
        Boolean(block.content.checked)
      );
      const scheduleDate =
        block.style.scheduleDate ?? block.content.scheduleDate ?? null;
      const deadlineDate =
        block.style.deadlineDate ?? block.content.deadlineDate ?? null;
      const completedAt =
        block.style.completedAt ?? block.content.completedAt ?? null;

      const taskItemNode: JSONContent = {
        type: "taskItem",
        attrs: {
          blockId: block.id,
          rank,
          checked: todoState === "done",
          todoState,
          scheduleDate,
          deadlineDate,
          completedAt,
          decoration: block.style.decoration,
          color: block.style.color,
        },
        content: [
          {
            type: "paragraph",
            attrs: {
              textAlign: block.style.align,
              hierarchy: block.style.hierarchy,
            },
            content: inlineNodes,
          },
        ],
      };

      const prev = docContent[docContent.length - 1];
      if (prev && prev.type === "taskList" && Array.isArray(prev.content)) {
        prev.content.push(taskItemNode);
      } else {
        docContent.push({
          type: "taskList",
          attrs: { blockId: `list-${block.id}` },
          content: [taskItemNode],
        });
      }
      return;
    }

    // 2. Toggle Block (header paragraph + rich nested body blocks)
    if (block.type === "toggle" || listStyle === "toggle") {
      const bodyNodes = parseToggleBodyNodes(block.content.secondaryText);
      docContent.push({
        type: "craftToggle",
        attrs: {
          blockId: block.id,
          rank,
          toggleOpen: block.style.toggleOpen !== false,
          decoration: block.style.decoration,
          color: block.style.color,
          hierarchy: block.style.hierarchy,
          textAlign: block.style.align,
        },
        content: [
          {
            type: "paragraph",
            attrs: {
              textAlign: block.style.align,
              hierarchy: block.style.hierarchy,
            },
            content: inlineNodes,
          },
          ...bodyNodes,
        ],
      });
      return;
    }

    // 3. BulletList item
    if (block.type === "bullet" || listStyle === "bullet") {
      const listItemNode: JSONContent = {
        type: "listItem",
        attrs: {
          blockId: block.id,
          rank,
          decoration: block.style.decoration,
          color: block.style.color,
        },
        content: [
          {
            type: "paragraph",
            attrs: {
              textAlign: block.style.align,
              hierarchy: block.style.hierarchy,
            },
            content: inlineNodes,
          },
        ],
      };

      const prev = docContent[docContent.length - 1];
      if (prev && prev.type === "bulletList" && Array.isArray(prev.content)) {
        prev.content.push(listItemNode);
      } else {
        docContent.push({
          type: "bulletList",
          attrs: { blockId: `list-${block.id}` },
          content: [listItemNode],
        });
      }
      return;
    }

    // 4. OrderedList item
    if (block.type === "numbered" || listStyle === "numbered") {
      const listItemNode: JSONContent = {
        type: "listItem",
        attrs: {
          blockId: block.id,
          rank,
          decoration: block.style.decoration,
          color: block.style.color,
        },
        content: [
          {
            type: "paragraph",
            attrs: {
              textAlign: block.style.align,
              hierarchy: block.style.hierarchy,
            },
            content: inlineNodes,
          },
        ],
      };

      const prev = docContent[docContent.length - 1];
      if (prev && prev.type === "orderedList" && Array.isArray(prev.content)) {
        prev.content.push(listItemNode);
      } else {
        docContent.push({
          type: "orderedList",
          attrs: { blockId: `list-${block.id}` },
          content: [listItemNode],
        });
      }
      return;
    }

    // 5. Heading (H1 - H3)
    if (block.type === "heading") {
      const level =
        block.style.hierarchy === "title"
          ? 1
          : block.style.hierarchy === "subtitle"
          ? 2
          : 3;
      const hierarchy: TextHierarchy =
        level === 1 ? "title" : level === 2 ? "subtitle" : "heading";
      docContent.push({
        type: "heading",
        attrs: {
          blockId: block.id,
          rank,
          level,
          hierarchy,
          decoration: block.style.decoration,
          color: block.style.color,
          textAlign: block.style.align,
          indent: coerceIndent((block.style as BlockStyleWithIndent).indent),
        },
        content: inlineNodes,
      });
      return;
    }

    // 6. Callout Card
    if (block.type === "callout") {
      docContent.push({
        type: "craftCallout",
        attrs: {
          blockId: block.id,
          rank,
          icon: block.content.calloutIcon ?? "💡",
          decoration:
            block.style.decoration === "none"
              ? "block"
              : block.style.decoration,
          color: block.style.color === "default" ? "blue" : block.style.color,
          textAlign: block.style.align,
          hierarchy: block.style.hierarchy,
          indent: coerceIndent((block.style as BlockStyleWithIndent).indent),
        },
        content: inlineNodes,
      });
      return;
    }

    // 7. Blockquote
    if (block.type === "quote") {
      docContent.push({
        type: "blockquote",
        attrs: {
          blockId: block.id,
          rank,
          decoration:
            block.style.decoration === "none"
              ? "focus"
              : block.style.decoration,
          color: block.style.color,
          textAlign: block.style.align,
          hierarchy: block.style.hierarchy,
          indent: coerceIndent((block.style as BlockStyleWithIndent).indent),
        },
        content: [
          {
            type: "paragraph",
            attrs: {
              textAlign: block.style.align,
              hierarchy: block.style.hierarchy,
            },
            content: inlineNodes,
          },
        ],
      });
      return;
    }

    // 8. CodeBlock
    if (block.type === "code") {
      docContent.push({
        type: "codeBlock",
        attrs: {
          blockId: block.id,
          rank,
          language: normalizeCodeLanguage(block.content.language),
          decoration: block.style.decoration,
          color: block.style.color,
        },
        content:
          block.content.text.length > 0
            ? [{ type: "text", text: block.content.text }]
            : [],
      });
      return;
    }

    // 9. Image Block
    if (block.type === "image") {
      const imageSrc = block.content.imageSrc ?? "";
      const assetId =
        block.style.assetId ??
        block.content.assetId ??
        extractAssetIdFromSrc(imageSrc);
      const styleExtras = block.style as BlockStyleWithIndent;
      const contentExtras = block.content as BlockContentWithExtras;
      const rawObjectFit = styleExtras.objectFit ?? contentExtras.objectFit;
      const objectFit = rawObjectFit === "contain" ? "contain" : "cover";
      docContent.push({
        type: "craftImage",
        attrs: {
          blockId: block.id,
          rank,
          src: imageSrc,
          assetId,
          alt: block.content.imageAlt ?? "",
          caption: block.content.imageCaption ?? "",
          widthPreset: block.content.imageWidth ?? "standard",
          objectFit,
          decoration: block.style.decoration,
          color: block.style.color,
          textAlign: block.style.align,
        },
      });
      return;
    }

    // 10. Subpage Card NodeView (5 Layouts)
    if (block.type === "card") {
      docContent.push({
        type: "craftCard",
        attrs: {
          blockId: block.id,
          rank,
          title: block.content.title ?? block.content.text,
          secondaryText:
            block.content.secondaryText ?? block.content.subtitle ?? "",
          icon: block.content.icon ?? "🗂️",
          cardBadge: block.content.cardBadge ?? "Subpage Card",
          cardTheme: block.content.cardTheme ?? "subtle",
          cardLayout: coerceCardLayout(block.style.cardLayout),
          decoration: "block",
          color: block.style.color,
        },
      });
      return;
    }

    // 11. Table Block
    if (block.type === "table") {
      const rawTable = block.style.tableData ?? block.content.tableData;
      const tableData = rawTable
        ? normalizeTableData(rawTable)
        : createDefaultTableData(3, 3);
      docContent.push({
        type: "craftTable",
        attrs: {
          blockId: block.id,
          rank,
          tableData,
          decoration:
            block.style.decoration === "none"
              ? "block"
              : block.style.decoration,
          color: block.style.color,
        },
      });
      return;
    }

    // 12. Equation Block
    if (block.type === "equation") {
      docContent.push({
        type: "craftEquation",
        attrs: {
          blockId: block.id,
          rank,
          latex: block.content.text ?? "",
          decoration:
            block.style.decoration === "none"
              ? "block"
              : block.style.decoration,
          color: block.style.color,
          textAlign: block.style.align ?? "center",
        },
      });
      return;
    }

    // 13. Mermaid Diagram Block
    if (block.type === "mermaid") {
      docContent.push({
        type: "craftMermaid",
        attrs: {
          blockId: block.id,
          rank,
          code: block.content.text ?? "",
          decoration:
            block.style.decoration === "none"
              ? "block"
              : block.style.decoration,
          color: block.style.color,
          textAlign: block.style.align ?? "center",
        },
      });
      return;
    }

    // 14. File Attachment Block
    if (block.type === "file") {
      const assetId = block.style.assetId ?? block.content.assetId ?? "";
      const fileName =
        block.style.fileName ??
        block.content.fileName ??
        block.content.text ??
        "";
      const fileSize = block.style.fileSize ?? block.content.fileSize ?? 0;
      const fileMime =
        block.style.fileMime ??
        block.content.fileMime ??
        "application/octet-stream";

      docContent.push({
        type: "craftFile",
        attrs: {
          blockId: block.id,
          rank,
          assetId,
          fileName,
          fileSize,
          fileMime,
          decoration:
            block.style.decoration === "none"
              ? "block"
              : block.style.decoration,
          color: block.style.color,
        },
      });
      return;
    }

    // 15. PageBreak Block
    if (block.type === "pagebreak") {
      docContent.push({
        type: "craftPageBreak",
        attrs: {
          blockId: block.id,
          rank,
        },
      });
      return;
    }

    // 16. Divider / Horizontal Rule (4 line weights)
    if (block.type === "divider") {
      docContent.push({
        type: "horizontalRule",
        attrs: {
          blockId: block.id,
          rank,
          lineWeight: coerceLineWeight(block.style.lineWeight),
        },
      });
      return;
    }

    // 17. Standard Paragraph
    docContent.push({
      type: "paragraph",
      attrs: {
        blockId: block.id,
        rank,
        hierarchy: block.style.hierarchy,
        decoration: block.style.decoration,
        color: block.style.color,
        textAlign: block.style.align,
        indent: coerceIndent((block.style as BlockStyleWithIndent).indent),
      },
      content: inlineNodes,
    });
  });

  if (docContent.length === 0) {
    docContent.push({
      type: "paragraph",
      attrs: {
        blockId: createBlockId(),
        rank: "a1",
        hierarchy: "body",
        decoration: "none",
        color: "default",
        textAlign: "left",
      },
    });
  }

  return {
    type: "doc",
    content: docContent,
  };
}

function resolveSerializedRank(rawRank: unknown, out: Block[]): string {
  const prevRank = out.length > 0 ? (out[out.length - 1]?.rank ?? null) : null;
  if (typeof rawRank === "string" && rawRank.length > 0) {
    if (prevRank === null || rawRank > prevRank) {
      return rawRank;
    }
  }
  return generateRankBetween(prevRank, null);
}

function serializeListChildren(
  listNode: JSONContent,
  listStyle: "todo" | "bullet" | "numbered",
  parentDocId: string,
  out: Block[]
): void {
  const items = listNode.content ?? [];
  for (const item of items) {
    const itemAttrs = item.attrs ?? {};
    const firstPara = item.content?.find((c) => c.type === "paragraph");
    const paraAttrs = firstPara?.attrs ?? {};
    const inlineContent = firstPara?.content;
    const text = extractPlainTextFromContent(inlineContent);
    const id =
      typeof itemAttrs.blockId === "string" && itemAttrs.blockId.length > 0
        ? itemAttrs.blockId
        : createBlockId();
    const rank = resolveSerializedRank(itemAttrs.rank, out);

    const blockType: BlockType =
      listStyle === "todo"
        ? "todo"
        : listStyle === "bullet"
        ? "bullet"
        : "numbered";

    const todoState =
      listStyle === "todo"
        ? coerceTodoState(itemAttrs.todoState, Boolean(itemAttrs.checked))
        : undefined;
    const scheduleDate =
      listStyle === "todo" && typeof itemAttrs.scheduleDate === "string"
        ? itemAttrs.scheduleDate
        : undefined;
    const deadlineDate =
      listStyle === "todo" && typeof itemAttrs.deadlineDate === "string"
        ? itemAttrs.deadlineDate
        : undefined;
    const completedAt =
      listStyle === "todo" && typeof itemAttrs.completedAt === "number"
        ? itemAttrs.completedAt
        : undefined;

    out.push({
      id,
      parentId: parentDocId,
      type: blockType,
      rank,
      content: {
        text,
        inlineContent,
        ...(listStyle === "todo"
          ? {
              checked: todoState === "done",
              todoState,
              ...(scheduleDate ? { scheduleDate } : {}),
              ...(deadlineDate ? { deadlineDate } : {}),
              ...(completedAt !== undefined ? { completedAt } : {}),
            }
          : {}),
      },
      style: {
        hierarchy: coerceHierarchy(paraAttrs.hierarchy, "body"),
        decoration: coerceDecoration(
          itemAttrs.decoration ?? listNode.attrs?.decoration
        ),
        align: coerceAlignment(paraAttrs.textAlign),
        listStyle,
        color: coerceColor(itemAttrs.color ?? listNode.attrs?.color),
        ...(listStyle === "todo"
          ? {
              todoState,
              ...(scheduleDate ? { scheduleDate } : {}),
              ...(deadlineDate ? { deadlineDate } : {}),
              ...(completedAt !== undefined ? { completedAt } : {}),
            }
          : {}),
      },
    });

    for (const child of item.content ?? []) {
      if (child.type === "taskList") {
        serializeListChildren(child, "todo", parentDocId, out);
      } else if (child.type === "bulletList") {
        serializeListChildren(child, "bullet", parentDocId, out);
      } else if (child.type === "orderedList") {
        serializeListChildren(child, "numbered", parentDocId, out);
      }
    }
  }
}

/**
 * Converts TipTap's JSONContent back into canonical Craft Block[] while preserving
 * Fractional Indexing `rank` values for O(1) SQLite persistence.
 */
export function tiptapDocToBlocks(
  docJson: JSONContent,
  parentDocId: string
): Block[] {
  const out: Block[] = [];
  const topNodes = docJson.content ?? [];

  for (const node of topNodes) {
    const attrs = node.attrs ?? {};
    const blockId =
      typeof attrs.blockId === "string" && attrs.blockId.length > 0
        ? attrs.blockId
        : createBlockId();

    if (node.type === "taskList") {
      serializeListChildren(node, "todo", parentDocId, out);
      continue;
    }

    if (node.type === "bulletList") {
      serializeListChildren(node, "bullet", parentDocId, out);
      continue;
    }

    if (node.type === "orderedList") {
      serializeListChildren(node, "numbered", parentDocId, out);
      continue;
    }

    const rank = resolveSerializedRank(attrs.rank, out);

    if (node.type === "craftToggle") {
      const children = node.content ?? [];
      const headerNode = children[0];
      const bodyNodes = children.slice(1);
      const inlineContent = headerNode?.content;
      const text = extractPlainTextFromContent(inlineContent);
      const secondaryText =
        bodyNodes.length > 0 ? JSON.stringify(bodyNodes) : undefined;
      const toggleOpen = attrs.toggleOpen !== false;

      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "toggle",
        rank,
        content: {
          text,
          inlineContent,
          ...(secondaryText ? { secondaryText } : {}),
        },
        style: {
          hierarchy: coerceHierarchy(
            headerNode?.attrs?.hierarchy ?? attrs.hierarchy,
            "body"
          ),
          decoration: coerceDecoration(attrs.decoration),
          align: coerceAlignment(
            headerNode?.attrs?.textAlign ?? attrs.textAlign
          ),
          listStyle: "toggle",
          color: coerceColor(attrs.color),
          toggleOpen,
        },
      });
      continue;
    }

    if (node.type === "heading") {
      const level = Number(attrs.level ?? 1);
      const hierarchy: TextHierarchy =
        level === 1 ? "title" : level === 2 ? "subtitle" : "heading";
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "heading",
        rank,
        content: {
          text: extractPlainTextFromContent(node.content),
          inlineContent: node.content,
        },
        style: withOptionalIndent(
          {
            hierarchy,
            decoration: coerceDecoration(attrs.decoration),
            align: coerceAlignment(attrs.textAlign),
            listStyle: "none",
            color: coerceColor(attrs.color),
          },
          attrs.indent
        ),
      });
      continue;
    }

    if (node.type === "craftCallout") {
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "callout",
        rank,
        content: {
          text: extractPlainTextFromContent(node.content),
          inlineContent: node.content,
          calloutIcon: typeof attrs.icon === "string" ? attrs.icon : "💡",
        },
        style: withOptionalIndent(
          {
            hierarchy: coerceHierarchy(attrs.hierarchy, "body"),
            decoration: coerceDecoration(attrs.decoration ?? "block"),
            align: coerceAlignment(attrs.textAlign),
            listStyle: "none",
            color: coerceColor(attrs.color ?? "blue"),
          },
          attrs.indent
        ),
      });
      continue;
    }

    if (node.type === "blockquote") {
      const firstPara = node.content?.find((c) => c.type === "paragraph");
      const inlineContent = firstPara?.content ?? node.content;
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "quote",
        rank,
        content: {
          text: extractPlainTextFromContent(inlineContent),
          inlineContent,
        },
        style: withOptionalIndent(
          {
            hierarchy: coerceHierarchy(
              firstPara?.attrs?.hierarchy ?? attrs.hierarchy,
              "body"
            ),
            decoration: coerceDecoration(attrs.decoration ?? "focus"),
            align: coerceAlignment(firstPara?.attrs?.textAlign ?? attrs.textAlign),
            listStyle: "none",
            color: coerceColor(attrs.color),
          },
          attrs.indent
        ),
      });
      continue;
    }

    if (node.type === "codeBlock") {
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "code",
        rank,
        content: {
          text: extractPlainTextFromContent(node.content),
          language: normalizeCodeLanguage(
            typeof attrs.language === "string" ? attrs.language : "typescript"
          ),
        },
        style: {
          hierarchy: "caption",
          decoration: coerceDecoration(attrs.decoration ?? "block"),
          align: "left",
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
      });
      continue;
    }

    if (node.type === "craftImage") {
      const caption = typeof attrs.caption === "string" ? attrs.caption : "";
      const alt = typeof attrs.alt === "string" ? attrs.alt : "";
      const imageSrc = typeof attrs.src === "string" ? attrs.src : "";
      const assetId =
        (typeof attrs.assetId === "string" && attrs.assetId.length > 0
          ? attrs.assetId
          : extractAssetIdFromSrc(imageSrc)) || "";
      const objectFit: "cover" | "contain" | undefined =
        attrs.objectFit === "contain"
          ? "contain"
          : attrs.objectFit === "cover"
          ? "cover"
          : undefined;
      const contentObj: BlockContentWithExtras = {
        text: caption || alt || "图片块",
        imageSrc,
        imageAlt: alt,
        imageCaption: caption,
        imageWidth: coerceImageWidth(attrs.widthPreset),
        ...(assetId ? { assetId } : {}),
        ...(objectFit === "contain" ? { objectFit } : {}),
      };
      const styleObj: BlockStyleWithIndent = {
        hierarchy: "caption",
        decoration: coerceDecoration(attrs.decoration),
        align: coerceAlignment(attrs.textAlign),
        listStyle: "none",
        color: coerceColor(attrs.color),
        ...(assetId ? { assetId } : {}),
        ...(objectFit === "contain" ? { objectFit } : {}),
      };
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "image",
        rank,
        content: contentObj,
        style: styleObj,
      });
      continue;
    }

    if (node.type === "craftCard") {
      const titleText =
        typeof attrs.title === "string" && attrs.title.trim().length > 0
          ? attrs.title
          : "未命名子卡片";
      const secondary =
        typeof attrs.secondaryText === "string" ? attrs.secondaryText : "";
      const cardLayout = coerceCardLayout(attrs.cardLayout);
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "card",
        rank,
        content: {
          text: titleText,
          title: titleText,
          secondaryText: secondary,
          subtitle: secondary,
          icon: typeof attrs.icon === "string" ? attrs.icon : "🗂️",
          cardBadge:
            typeof attrs.cardBadge === "string"
              ? attrs.cardBadge
              : "Subpage Card",
          cardTheme: coerceCardTheme(attrs.cardTheme),
        },
        style: {
          hierarchy: "strong",
          decoration: "block",
          align: "left",
          listStyle: "none",
          color: coerceColor(attrs.color),
          cardLayout,
        },
      });
      continue;
    }

    if (node.type === "craftTable") {
      const tableData = normalizeTableData(attrs.tableData);
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "table",
        rank,
        content: {
          text: serializeTableToMarkdownText(tableData),
          tableData,
        },
        style: {
          hierarchy: "body",
          decoration: coerceDecoration(attrs.decoration ?? "block"),
          align: "left",
          listStyle: "none",
          color: coerceColor(attrs.color),
          tableData,
        },
      });
      continue;
    }

    if (node.type === "craftEquation") {
      const latex = typeof attrs.latex === "string" ? attrs.latex : "";
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "equation",
        rank,
        content: {
          text: latex,
        },
        style: {
          hierarchy: "body",
          decoration: coerceDecoration(attrs.decoration ?? "block"),
          align: coerceAlignment(attrs.textAlign ?? "center"),
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
      });
      continue;
    }

    if (node.type === "craftMermaid") {
      const code = typeof attrs.code === "string" ? attrs.code : "";
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "mermaid",
        rank,
        content: {
          text: code,
          language: "mermaid",
        },
        style: {
          hierarchy: "caption",
          decoration: coerceDecoration(attrs.decoration ?? "block"),
          align: coerceAlignment(attrs.textAlign ?? "center"),
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
      });
      continue;
    }

    if (node.type === "craftFile") {
      const assetId = typeof attrs.assetId === "string" ? attrs.assetId : "";
      const fileName =
        typeof attrs.fileName === "string" ? attrs.fileName : "";
      const fileSize =
        typeof attrs.fileSize === "number" ? attrs.fileSize : 0;
      const fileMime =
        typeof attrs.fileMime === "string"
          ? attrs.fileMime
          : "application/octet-stream";

      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "file",
        rank,
        content: {
          text: fileName || "attachment",
          assetId,
          fileName,
          fileSize,
          fileMime,
        },
        style: {
          hierarchy: "body",
          decoration: coerceDecoration(attrs.decoration ?? "block"),
          align: "left",
          listStyle: "none",
          color: coerceColor(attrs.color),
          assetId,
          fileName,
          fileSize,
          fileMime,
        },
      });
      continue;
    }

    if (node.type === "craftPageBreak") {
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "pagebreak",
        rank,
        content: { text: "===" },
        style: {
          hierarchy: "body",
          decoration: "none",
          align: "left",
          listStyle: "none",
          color: "default",
        },
      });
      continue;
    }

    if (node.type === "horizontalRule") {
      const lineWeight = coerceLineWeight(attrs.lineWeight);
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "divider",
        rank,
        content: { text: "---" },
        style: {
          hierarchy: "body",
          decoration: "none",
          align: "left",
          listStyle: "none",
          color: "default",
          lineWeight,
        },
      });
      continue;
    }

    // Default: Paragraph
    out.push({
      id: blockId,
      parentId: parentDocId,
      type: "text",
      rank,
      content: {
        text: extractPlainTextFromContent(node.content),
        inlineContent: node.content,
      },
      style: withOptionalIndent(
        {
          hierarchy: coerceHierarchy(attrs.hierarchy, "body"),
          decoration: coerceDecoration(attrs.decoration),
          align: coerceAlignment(attrs.textAlign),
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
        attrs.indent
      ),
    });
  }

  return out;
}

/**
 * Resolves the active block ID at the current ProseMirror cursor / node selection.
 */
export function resolveActiveBlockId(editor: Editor): string | null {
  const { selection } = editor.state;
  const { $from } = selection;

  if ("node" in selection && selection.node) {
    const selectedNode = selection.node as PMNode;
    const nodeBlockId = selectedNode.attrs?.blockId;
    if (typeof nodeBlockId === "string" && nodeBlockId.length > 0) {
      return nodeBlockId;
    }
  }

  for (let depth = $from.depth; depth >= 1; depth -= 1) {
    const ancestor = $from.node(depth);
    if (
      ancestor.type.name === "taskItem" ||
      ancestor.type.name === "listItem" ||
      ancestor.type.name === "craftToggle"
    ) {
      const id = ancestor.attrs?.blockId;
      if (typeof id === "string" && id.length > 0) {
        return id;
      }
    }
  }

  if ($from.depth >= 1) {
    const topNode = $from.node(1);
    const id = topNode.attrs?.blockId;
    if (typeof id === "string" && id.length > 0) {
      return id;
    }
  }

  return null;
}

interface LocatedBlockNode {
  node: PMNode;
  pos: number;
  parentNode: PMNode | null;
}

export function findNodeByBlockId(
  doc: PMNode,
  targetBlockId: string | null
): LocatedBlockNode | null {
  if (!targetBlockId) return null;
  let found: LocatedBlockNode | null = null;

  doc.descendants((node, pos, parent) => {
    if (found) return false;
    if (node.attrs?.blockId === targetBlockId) {
      found = { node, pos, parentNode: parent };
      return false;
    }
    return true;
  });

  return found;
}

const SEARCH_PULSE_KEY = new PluginKey<string | null>("craftSearchPulse");
const searchPulseTimers = new WeakMap<Editor, ReturnType<typeof setTimeout>>();

export function createSearchPulsePlugin(): Plugin<string | null> {
  return new Plugin<string | null>({
    key: SEARCH_PULSE_KEY,
    state: {
      init: () => null,
      apply: (tr, prev) => {
        const meta = tr.getMeta(SEARCH_PULSE_KEY) as
          | { blockId: string | null }
          | undefined;
        return meta !== undefined ? meta.blockId : prev;
      },
    },
    props: {
      decorations: (state) => {
        const targetId = SEARCH_PULSE_KEY.getState(state);
        if (!targetId) return null;
        const located = findNodeByBlockId(state.doc, targetId);
        if (!located) return null;
        return DecorationSet.create(state.doc, [
          Decoration.node(located.pos, located.pos + located.node.nodeSize, {
            "data-craft-search-pulse": "true",
          }),
        ]);
      },
    },
  });
}

export function triggerSearchPulseInEditor(
  editor: Editor | null | undefined,
  blockId: string,
  durationMs = 1400
): boolean {
  if (!editor || editor.isDestroyed || !editor.view) return false;
  const located = findNodeByBlockId(editor.state.doc, blockId);
  if (!located) return false;

  const prevTimer = searchPulseTimers.get(editor);
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer);
  }
  editor.view.dispatch(
    editor.state.tr.setMeta(SEARCH_PULSE_KEY, { blockId })
  );
  const timer = setTimeout(() => {
    searchPulseTimers.delete(editor);
    if (editor.isDestroyed || !editor.view) return;
    if (SEARCH_PULSE_KEY.getState(editor.state) === blockId) {
      editor.view.dispatch(
        editor.state.tr.setMeta(SEARCH_PULSE_KEY, { blockId: null })
      );
    }
  }, durationMs);
  searchPulseTimers.set(editor, timer);
  return true;
}

export interface ConvertedCardInfo {
  cardId: string;
  title: string;
  secondaryText: string;
  icon: string;
  color: BlockColorId;
  cardTheme: CardCoverTheme;
  rank: string;
}

/**
 * Converts any existing block in the live ProseMirror document (paragraph, heading, callout,
 * quote, code, or list item) into a `craftCard` node in-place, preserving its `blockId` & `rank`.
 */
export function replaceBlockWithCardInEditor(
  editor: Editor,
  targetBlockId: string | null,
  overrides?: Partial<{
    title: string;
    secondaryText: string;
    icon: string;
    cardTheme: CardCoverTheme;
    color: BlockColorId;
    cardLayout: CardLayoutStyle;
  }>
): ConvertedCardInfo | null {
  const { state, view } = editor;
  const resolvedId = targetBlockId ?? resolveActiveBlockId(editor);
  const located = findNodeByBlockId(state.doc, resolvedId);
  if (!located) return null;

  const cardType = state.schema.nodes.craftCard;
  if (!cardType) return null;

  // Already a card -> just select it and return its metadata
  if (located.node.type.name === "craftCard") {
    return {
      cardId: String(located.node.attrs.blockId),
      title: String(located.node.attrs.title ?? "未命名子卡片"),
      secondaryText: String(located.node.attrs.secondaryText ?? ""),
      icon: String(located.node.attrs.icon ?? "🗂️"),
      color: coerceColor(located.node.attrs.color),
      cardTheme: coerceCardTheme(located.node.attrs.cardTheme),
      rank: String(located.node.attrs.rank ?? "a1"),
    };
  }

  const rawText = located.node.textContent.trim();
  const title =
    overrides?.title ??
    (rawText.length > 0 ? rawText.slice(0, 72) : "新建灵感卡片");
  const secondaryText =
    overrides?.secondaryText ??
    (rawText.length > 72
      ? `${rawText.slice(72, 160)}…`
      : "点击展开子页面画布，收纳延伸思考与结构化细节");
  const icon =
    overrides?.icon ??
    (typeof located.node.attrs?.icon === "string"
      ? located.node.attrs.icon
      : "🗂️");
  const existingColor = coerceColor(located.node.attrs?.color);
  const color: BlockColorId =
    overrides?.color ?? (existingColor === "default" ? "amber" : existingColor);
  const defaultThemeMap: Record<BlockColorId, CardCoverTheme> = {
    default: "subtle",
    gray: "midnight",
    blue: "ocean",
    emerald: "forest",
    amber: "sunset",
    rose: "rose",
    violet: "lavender",
  };
  const cardTheme = overrides?.cardTheme ?? defaultThemeMap[color];
  const cardId = String(located.node.attrs?.blockId || createBlockId("card"));
  const rank =
    typeof located.node.attrs?.rank === "string" &&
    located.node.attrs.rank.length > 0
      ? located.node.attrs.rank
      : "a1";

  const cardNode = cardType.create({
    blockId: cardId,
    rank,
    title,
    secondaryText,
    icon,
    cardBadge: "Subpage Card",
    cardTheme,
    cardLayout: overrides?.cardLayout ?? "wide",
    decoration: "block",
    color,
  });

  // If converting an item inside a list (`taskItem` / `listItem`), check if single-item list or multi-item list
  if (
    located.parentNode &&
    (located.node.type.name === "taskItem" ||
      located.node.type.name === "listItem")
  ) {
    let listPos: number | null = null;
    state.doc.descendants((n, p) => {
      if (listPos !== null) return false;
      if (n === located.parentNode) {
        listPos = p;
        return false;
      }
      return true;
    });

    if (listPos !== null && located.parentNode.childCount === 1) {
      let tr = state.tr.replaceWith(
        listPos,
        listPos + located.parentNode.nodeSize,
        cardNode
      );
      if (tr.doc.nodeAt(listPos)) {
        tr = tr.setSelection(NodeSelection.create(tr.doc, listPos));
      }
      view.dispatch(tr);
    } else if (listPos !== null) {
      const insertAfterList = listPos + located.parentNode.nodeSize;
      let tr = state.tr.delete(located.pos, located.pos + located.node.nodeSize);
      const mappedInsert = tr.mapping.map(insertAfterList);
      tr = tr.insert(mappedInsert, cardNode);
      if (tr.doc.nodeAt(mappedInsert)) {
        tr = tr.setSelection(NodeSelection.create(tr.doc, mappedInsert));
      }
      view.dispatch(tr);
    }
  } else {
    let tr = state.tr.replaceWith(
      located.pos,
      located.pos + located.node.nodeSize,
      cardNode
    );
    if (tr.doc.nodeAt(located.pos)) {
      tr = tr.setSelection(NodeSelection.create(tr.doc, located.pos));
    }
    view.dispatch(tr);
  }

  return {
    cardId,
    title,
    secondaryText,
    icon,
    color,
    cardTheme,
    rank,
  };
}

/**
 * Synchronizes attributes on a `craftCard` node inside a mounted parent TipTap editor
 * when its subpage metadata (`title`, `subtitle`, `icon`, `cardTheme`, `color`, `cardLayout`) changes.
 */
export function patchCardNodeInEditor(
  editor: Editor,
  cardId: string,
  patch: Partial<{
    title: string;
    secondaryText: string;
    icon: string;
    cardTheme: CardCoverTheme;
    cardBadge: string;
    cardLayout: CardLayoutStyle;
    color: BlockColorId;
  }>
): void {
  const located = findNodeByBlockId(editor.state.doc, cardId);
  if (!located || located.node.type.name !== "craftCard") return;
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(located.pos, undefined, {
      ...located.node.attrs,
      ...patch,
    })
  );
}

/**
 * Applies a BlockStyleConfig patch from the Right Style Inspector directly onto the
 * live TipTap editor node so alignment, decoration, block color, heading hierarchy,
 * list style, lineWeight, cardLayout, todoState, schedule/deadline update instantaneously.
 */
export function applyBlockStylePatchToEditor(
  editor: Editor,
  targetBlockId: string | null,
  patch: Partial<BlockStyleConfig>
): boolean {
  const { state, view } = editor;
  const located = findNodeByBlockId(state.doc, targetBlockId);

  if (located) {
    const { selection } = state;
    const nodeStart = located.pos;
    const nodeEnd = located.pos + located.node.nodeSize;
    const selectionAlreadyInside =
      selection.from >= nodeStart && selection.to <= nodeEnd;

    if (!selectionAlreadyInside && !located.node.isAtom) {
      const safePos = Math.min(nodeStart + 1, state.doc.content.size);
      const resolved = state.doc.resolve(safePos);
      const nextSelection = TextSelection.near(resolved, 1);
      view.dispatch(state.tr.setSelection(nextSelection));
    }
  }

  const freshLocated = findNodeByBlockId(editor.state.doc, targetBlockId);

  // 1. Update direct node attributes (decoration, color, lineWeight, cardLayout, toggleOpen, tableData, todo fields)
  if (
    patch.decoration !== undefined ||
    patch.color !== undefined ||
    patch.lineWeight !== undefined ||
    patch.cardLayout !== undefined ||
    patch.toggleOpen !== undefined ||
    patch.tableData !== undefined ||
    patch.todoState !== undefined ||
    patch.scheduleDate !== undefined ||
    patch.deadlineDate !== undefined
  ) {
    const currentState = editor.state;
    const target = findNodeByBlockId(currentState.doc, targetBlockId);
    if (target) {
      const nextAttrs: Record<string, unknown> = { ...target.node.attrs };
      if (patch.decoration !== undefined) {
        nextAttrs.decoration = patch.decoration;
      }
      if (patch.color !== undefined) {
        nextAttrs.color = patch.color;
      }
      if (patch.lineWeight !== undefined && target.node.type.name === "horizontalRule") {
        nextAttrs.lineWeight = patch.lineWeight;
      }
      if (patch.cardLayout !== undefined && target.node.type.name === "craftCard") {
        nextAttrs.cardLayout = patch.cardLayout;
      }
      if (patch.toggleOpen !== undefined && target.node.type.name === "craftToggle") {
        nextAttrs.toggleOpen = patch.toggleOpen;
      }
      if (patch.tableData !== undefined && target.node.type.name === "craftTable") {
        nextAttrs.tableData = normalizeTableData(patch.tableData);
      }
      if (target.node.type.name === "taskItem") {
        if (patch.todoState !== undefined) {
          nextAttrs.todoState = patch.todoState;
          nextAttrs.checked = patch.todoState === "done";
          nextAttrs.completedAt =
            patch.todoState === "done" ? Date.now() : null;
        }
        if (patch.scheduleDate !== undefined) {
          nextAttrs.scheduleDate = patch.scheduleDate || null;
        }
        if (patch.deadlineDate !== undefined) {
          nextAttrs.deadlineDate = patch.deadlineDate || null;
        }
      }
      view.dispatch(
        currentState.tr.setNodeMarkup(target.pos, undefined, nextAttrs)
      );
    }
  }

  // 2. Update Text Alignment
  if (patch.align !== undefined) {
    const currentState = editor.state;
    const target = findNodeByBlockId(currentState.doc, targetBlockId);
    if (
      target &&
      (target.node.type.name === "taskItem" ||
        target.node.type.name === "listItem" ||
        target.node.type.name === "blockquote" ||
        target.node.type.name === "craftToggle")
    ) {
      const firstChild = target.node.firstChild;
      if (firstChild && firstChild.type.name === "paragraph") {
        view.dispatch(
          currentState.tr.setNodeMarkup(target.pos + 1, undefined, {
            ...firstChild.attrs,
            textAlign: patch.align,
          })
        );
      }
    } else if (target && "textAlign" in target.node.attrs) {
      view.dispatch(
        currentState.tr.setNodeMarkup(target.pos, undefined, {
          ...target.node.attrs,
          textAlign: patch.align,
        })
      );
    } else {
      editor.chain().setTextAlign(patch.align).run();
    }
  }

  // 3. Update Typography Hierarchy (H1 / H2 / H3 / Strong / Body / Caption)
  if (patch.hierarchy !== undefined) {
    const h = patch.hierarchy;
    const currentTarget =
      findNodeByBlockId(editor.state.doc, targetBlockId) ?? freshLocated;

    if (currentTarget?.node.isAtom) {
      return true;
    }

    if (
      currentTarget &&
      (currentTarget.node.type.name === "taskItem" ||
        currentTarget.node.type.name === "listItem" ||
        currentTarget.node.type.name === "craftToggle")
    ) {
      const firstChild = currentTarget.node.firstChild;
      if (firstChild && firstChild.type.name === "paragraph") {
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(currentTarget.pos + 1, undefined, {
            ...firstChild.attrs,
            hierarchy: h,
          })
        );
      }
    } else if (currentTarget && currentTarget.node.type.name === "craftCallout") {
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(currentTarget.pos, undefined, {
          ...currentTarget.node.attrs,
          hierarchy: h,
        })
      );
    } else if (currentTarget && currentTarget.node.type.name === "blockquote") {
      const children: PMNode[] = [];
      currentTarget.node.forEach((child) => children.push(child));
      const firstChild = children[0];
      const extraChildren = children.slice(1);
      const preservedAttrs = currentTarget.node.attrs ?? {};
      const sharedAttrs = {
        blockId: preservedAttrs.blockId ?? targetBlockId ?? createBlockId(),
        rank: preservedAttrs.rank ?? null,
        hierarchy: h,
        decoration: preservedAttrs.decoration ?? "none",
        color: preservedAttrs.color ?? "default",
        textAlign:
          firstChild?.attrs?.textAlign ?? preservedAttrs.textAlign ?? "left",
        indent: coerceIndent(preservedAttrs.indent),
      };
      const inlineContent = firstChild?.isTextblock
        ? firstChild.content
        : undefined;
      const isHeading = h === "title" || h === "subtitle" || h === "heading";
      const targetNodeType = isHeading
        ? editor.state.schema.nodes.heading
        : editor.state.schema.nodes.paragraph;
      if (targetNodeType) {
        const replacementHead = targetNodeType.create(
          isHeading
            ? {
                ...sharedAttrs,
                level: h === "title" ? 1 : h === "subtitle" ? 2 : 3,
              }
            : sharedAttrs,
          inlineContent
        );
        const replacementNodes = [replacementHead, ...extraChildren];
        let tr = editor.state.tr.replaceWith(
          currentTarget.pos,
          currentTarget.pos + currentTarget.node.nodeSize,
          replacementNodes
        );
        const focusPos = Math.min(currentTarget.pos + 1, tr.doc.content.size);
        tr = tr.setSelection(TextSelection.near(tr.doc.resolve(focusPos), 1));
        editor.view.dispatch(tr);
      }
    } else if (h === "title" || h === "subtitle" || h === "heading") {
      const level: 1 | 2 | 3 = h === "title" ? 1 : h === "subtitle" ? 2 : 3;
      const preservedAttrs = currentTarget?.node.attrs ?? {};
      editor
        .chain()
        .setHeading({ level })
        .updateAttributes("heading", {
          blockId: preservedAttrs.blockId ?? targetBlockId ?? createBlockId(),
          rank: preservedAttrs.rank ?? null,
          hierarchy: h,
          decoration: preservedAttrs.decoration ?? "none",
          color: preservedAttrs.color ?? "default",
          textAlign: preservedAttrs.textAlign ?? "left",
        })
        .run();
    } else {
      const preservedAttrs = currentTarget?.node.attrs ?? {};
      editor
        .chain()
        .setParagraph()
        .updateAttributes("paragraph", {
          blockId: preservedAttrs.blockId ?? targetBlockId ?? createBlockId(),
          rank: preservedAttrs.rank ?? null,
          hierarchy: h,
          decoration: preservedAttrs.decoration ?? "none",
          color: preservedAttrs.color ?? "default",
          textAlign: preservedAttrs.textAlign ?? "left",
        })
        .run();
    }
  }

  // 4. Update List Style (none / bullet / numbered / todo / toggle)
  if (patch.listStyle !== undefined) {
    const desired: ListStyleType = patch.listStyle;
    if (desired === "bullet") {
      if (!editor.isActive("bulletList")) {
        editor.chain().toggleBulletList().run();
      }
    } else if (desired === "numbered") {
      if (!editor.isActive("orderedList")) {
        editor.chain().toggleOrderedList().run();
      }
    } else if (desired === "todo") {
      if (!editor.isActive("taskList")) {
        editor.chain().toggleTaskList().run();
      }
    } else if (desired === "toggle") {
      if (!editor.isActive("craftToggle")) {
        const currentTarget = findNodeByBlockId(editor.state.doc, targetBlockId);
        const toggleType = editor.state.schema.nodes.craftToggle;
        const paraType = editor.state.schema.nodes.paragraph;
        if (currentTarget && toggleType && paraType && !currentTarget.node.isAtom) {
          const targetNode = currentTarget.node;
          const targetTypeName = targetNode.type.name;

          if (targetTypeName === "blockquote") {
            const children: PMNode[] = [];
            targetNode.forEach((child) => children.push(child));
            const firstPara =
              children[0]?.type.name === "paragraph"
                ? children[0]
                : paraType.create({}, undefined);
            const bodyNodes =
              children[0]?.type.name === "paragraph"
                ? children.slice(1)
                : children;
            const toggleNode = toggleType.create(
              {
                blockId: targetNode.attrs.blockId ?? createBlockId(),
                rank: targetNode.attrs.rank ?? null,
                toggleOpen: true,
                decoration: targetNode.attrs.decoration ?? "none",
                color: targetNode.attrs.color ?? "default",
                hierarchy: firstPara.attrs.hierarchy ?? "body",
                textAlign: firstPara.attrs.textAlign ?? "left",
              },
              [firstPara, ...bodyNodes]
            );
            editor.view.dispatch(
              editor.state.tr.replaceWith(
                currentTarget.pos,
                currentTarget.pos + targetNode.nodeSize,
                toggleNode
              )
            );
          } else if (
            targetTypeName === "taskItem" ||
            targetTypeName === "listItem"
          ) {
            const firstChild = targetNode.firstChild;
            const headerPara =
              firstChild && firstChild.type.name === "paragraph"
                ? firstChild
                : paraType.create({});
            const extraChildren: PMNode[] = [];
            targetNode.forEach((child, _offset, index) => {
              if (index > 0) extraChildren.push(child);
            });
            const toggleNode = toggleType.create(
              {
                blockId: targetNode.attrs.blockId ?? createBlockId(),
                rank: targetNode.attrs.rank ?? null,
                toggleOpen: true,
                decoration: targetNode.attrs.decoration ?? "none",
                color: targetNode.attrs.color ?? "default",
                hierarchy: headerPara.attrs.hierarchy ?? "body",
                textAlign: headerPara.attrs.textAlign ?? "left",
              },
              [headerPara, ...extraChildren]
            );

            if (currentTarget.parentNode) {
              let listPos: number | null = null;
              editor.state.doc.descendants((n, p) => {
                if (listPos !== null) return false;
                if (n === currentTarget.parentNode) {
                  listPos = p;
                  return false;
                }
                return true;
              });

              if (listPos !== null && currentTarget.parentNode.childCount === 1) {
                editor.view.dispatch(
                  editor.state.tr.replaceWith(
                    listPos,
                    listPos + currentTarget.parentNode.nodeSize,
                    toggleNode
                  )
                );
              } else if (listPos !== null) {
                const insertAfterList =
                  listPos + currentTarget.parentNode.nodeSize;
                let tr = editor.state.tr.delete(
                  currentTarget.pos,
                  currentTarget.pos + targetNode.nodeSize
                );
                const mappedInsert = tr.mapping.map(insertAfterList);
                tr = tr.insert(mappedInsert, toggleNode);
                editor.view.dispatch(tr);
              }
            }
          } else {
            const paraNode = paraType.create(
              {
                textAlign: targetNode.attrs.textAlign ?? "left",
                hierarchy: targetNode.attrs.hierarchy ?? "body",
              },
              targetNode.content
            );
            const toggleNode = toggleType.create(
              {
                blockId: targetNode.attrs.blockId ?? createBlockId(),
                rank: targetNode.attrs.rank ?? null,
                toggleOpen: true,
                decoration: targetNode.attrs.decoration ?? "none",
                color: targetNode.attrs.color ?? "default",
                hierarchy: targetNode.attrs.hierarchy ?? "body",
                textAlign: targetNode.attrs.textAlign ?? "left",
              },
              [paraNode]
            );
            editor.view.dispatch(
              editor.state.tr.replaceWith(
                currentTarget.pos,
                currentTarget.pos + targetNode.nodeSize,
                toggleNode
              )
            );
          }
        }
      }
    } else {
      const currentTarget = findNodeByBlockId(editor.state.doc, targetBlockId);
      if (
        editor.isActive("craftToggle") ||
        currentTarget?.node.type.name === "craftToggle"
      ) {
        const toggleTarget =
          currentTarget?.node.type.name === "craftToggle"
            ? currentTarget
            : (() => {
                const { $from } = editor.state.selection;
                for (let d = $from.depth; d >= 1; d -= 1) {
                  if ($from.node(d).type.name === "craftToggle") {
                    return {
                      node: $from.node(d),
                      pos: $from.before(d),
                      parentNode: $from.node(d - 1),
                    };
                  }
                }
                return null;
              })();

        const paraType = editor.state.schema.nodes.paragraph;
        if (toggleTarget && paraType) {
          const children: PMNode[] = [];
          toggleTarget.node.forEach((child) => children.push(child));
          const headerNode = children[0];
          const unwrappedHeader = paraType.create(
            {
              ...(headerNode?.attrs ?? {}),
              blockId: toggleTarget.node.attrs.blockId ?? createBlockId(),
              rank: toggleTarget.node.attrs.rank ?? null,
              decoration: toggleTarget.node.attrs.decoration ?? "none",
              color: toggleTarget.node.attrs.color ?? "default",
              hierarchy:
                headerNode?.attrs?.hierarchy ??
                toggleTarget.node.attrs.hierarchy ??
                "body",
              textAlign:
                headerNode?.attrs?.textAlign ??
                toggleTarget.node.attrs.textAlign ??
                "left",
            },
            headerNode?.content
          );
          const replacementNodes = [unwrappedHeader, ...children.slice(1)];
          let tr = editor.state.tr.replaceWith(
            toggleTarget.pos,
            toggleTarget.pos + toggleTarget.node.nodeSize,
            replacementNodes
          );
          const focusPos = Math.min(
            toggleTarget.pos + 1,
            tr.doc.content.size
          );
          tr = tr.setSelection(TextSelection.near(tr.doc.resolve(focusPos), 1));
          editor.view.dispatch(tr);
        }
      } else if (editor.isActive("bulletList")) {
        editor.chain().toggleBulletList().run();
      } else if (editor.isActive("orderedList")) {
        editor.chain().toggleOrderedList().run();
      } else if (editor.isActive("taskList")) {
        editor.chain().toggleTaskList().run();
      }
    }
  }

  return true;
}

/* ============================================================================
   F14 Multi-Block Selection & Bulk Command Helpers
   ============================================================================ */

export function collectOrderedSelectableBlockIds(doc: PMNode): string[] {
  const ids: string[] = [];
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    if (
      child.type.name === "taskList" ||
      child.type.name === "bulletList" ||
      child.type.name === "orderedList"
    ) {
      for (let j = 0; j < child.childCount; j += 1) {
        const item = child.child(j);
        const id = item.attrs?.blockId;
        if (typeof id === "string" && id.length > 0) {
          ids.push(id);
        }
      }
    } else {
      const id = child.attrs?.blockId;
      if (typeof id === "string" && id.length > 0) {
        ids.push(id);
      }
    }
  }
  return ids;
}

export function applyBulkStyleToBlocks(
  editor: Editor,
  blockIds: string[],
  patch: Partial<Pick<BlockStyleConfig, "decoration" | "color">>
): number {
  if (!editor.isEditable || blockIds.length === 0) return 0;
  const idSet = new Set(blockIds);
  let tr = editor.state.tr;
  let updated = 0;

  editor.state.doc.descendants((node, pos) => {
    const id = node.attrs?.blockId;
    if (typeof id === "string" && idSet.has(id)) {
      const nextAttrs: Record<string, unknown> = { ...node.attrs };
      if (patch.decoration !== undefined) nextAttrs.decoration = patch.decoration;
      if (patch.color !== undefined) nextAttrs.color = patch.color;
      tr = tr.setNodeMarkup(pos, undefined, nextAttrs);
      updated += 1;
      return false;
    }
    return true;
  });

  if (updated > 0) {
    editor.view.dispatch(tr);
  }
  return updated;
}

export function applyBulkTodoStateToBlocks(
  editor: Editor,
  blockIds: string[],
  nextState: TodoState
): number {
  if (!editor.isEditable || blockIds.length === 0) return 0;
  const idSet = new Set(blockIds);
  let tr = editor.state.tr;
  let updated = 0;
  const now = Date.now();

  editor.state.doc.descendants((node, pos) => {
    const id = node.attrs?.blockId;
    if (
      node.type.name === "taskItem" &&
      typeof id === "string" &&
      idSet.has(id)
    ) {
      tr = tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        todoState: nextState,
        checked: nextState === "done",
        completedAt: nextState === "done" ? now : null,
      });
      updated += 1;
      return false;
    }
    return true;
  });

  if (updated > 0) {
    editor.view.dispatch(tr);
  }
  return updated;
}

export function deleteBlocksByIds(editor: Editor, blockIds: string[]): number {
  if (!editor.isEditable || blockIds.length === 0) return 0;
  const idSet = new Set(blockIds);
  const ranges: Array<{ from: number; to: number }> = [];

  const { doc } = editor.state;
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const childPos = offset;
    offset += child.nodeSize;

    const isList =
      child.type.name === "taskList" ||
      child.type.name === "bulletList" ||
      child.type.name === "orderedList";

    if (isList) {
      const selectedItemRanges: Array<{ from: number; to: number }> = [];
      let itemOffset = childPos + 1;
      for (let j = 0; j < child.childCount; j += 1) {
        const item = child.child(j);
        const itemPos = itemOffset;
        itemOffset += item.nodeSize;
        if (
          typeof item.attrs?.blockId === "string" &&
          idSet.has(item.attrs.blockId)
        ) {
          selectedItemRanges.push({
            from: itemPos,
            to: itemPos + item.nodeSize,
          });
        }
      }
      if (selectedItemRanges.length === child.childCount) {
        ranges.push({ from: childPos, to: childPos + child.nodeSize });
      } else {
        ranges.push(...selectedItemRanges);
      }
    } else if (
      typeof child.attrs?.blockId === "string" &&
      idSet.has(child.attrs.blockId)
    ) {
      ranges.push({ from: childPos, to: childPos + child.nodeSize });
    }
  }

  if (ranges.length === 0) return 0;
  ranges.sort((a, b) => b.from - a.from);
  let tr = editor.state.tr;
  for (const r of ranges) {
    tr = tr.delete(r.from, r.to);
  }
  editor.view.dispatch(tr);
  return ranges.length;
}

export function extractBlocksSnapshotByIds(
  doc: PMNode,
  parentDocId: string,
  blockIds: string[]
): Block[] {
  const idSet = new Set(blockIds);
  const allBlocks = tiptapDocToBlocks(doc.toJSON() as JSONContent, parentDocId);
  return allBlocks.filter((b) => idSet.has(b.id));
}

export function groupBlocksIntoCardInEditor(
  editor: Editor,
  _parentDocId: string,
  blockIds: string[]
): { cardInfo: ConvertedCardInfo; childBlocks: Block[] } | null {
  if (!editor.isEditable || blockIds.length === 0) return null;
  const cardType = editor.state.schema.nodes.craftCard;
  if (!cardType) return null;

  interface GroupEditOp {
    from: number;
    to: number;
    replacement?: PMNode[];
    isAnchorSplit?: boolean;
    leadingSize?: number;
  }

  const idSet = new Set(blockIds);
  const { doc } = editor.state;
  const cardId = createBlockId("card");
  const childJsonNodes: JSONContent[] = [];
  const editOps: GroupEditOp[] = [];
  let insertTargetPos: number | null = null;
  let anchorRank: string | null = null;

  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    const childPos = offset;
    offset += child.nodeSize;

    const isList =
      child.type.name === "taskList" ||
      child.type.name === "bulletList" ||
      child.type.name === "orderedList";

    if (isList) {
      const selectedItems: JSONContent[] = [];
      const itemRanges: Array<{ from: number; to: number }> = [];
      let firstSelectedIdx = -1;
      let lastSelectedIdx = -1;
      let firstSelectedRank: string | null = null;

      let itemOffset = childPos + 1;
      for (let j = 0; j < child.childCount; j += 1) {
        const item = child.child(j);
        const itemPos = itemOffset;
        itemOffset += item.nodeSize;
        if (
          typeof item.attrs?.blockId === "string" &&
          idSet.has(item.attrs.blockId)
        ) {
          if (firstSelectedIdx === -1) {
            firstSelectedIdx = j;
            firstSelectedRank =
              typeof item.attrs?.rank === "string" ? item.attrs.rank : null;
          }
          lastSelectedIdx = j;
          selectedItems.push(item.toJSON() as JSONContent);
          itemRanges.push({ from: itemPos, to: itemPos + item.nodeSize });
        }
      }

      if (selectedItems.length > 0) {
        childJsonNodes.push({
          type: child.type.name,
          content: selectedItems,
        });

        if (selectedItems.length === child.childCount) {
          if (insertTargetPos === null) {
            insertTargetPos = childPos;
            anchorRank = firstSelectedRank;
          }
          editOps.push({ from: childPos, to: childPos + child.nodeSize });
        } else if (firstSelectedIdx === 0) {
          // Leading prefix (and possibly non-contiguous items) selected -> card goes before remaining list
          if (insertTargetPos === null) {
            insertTargetPos = childPos;
            anchorRank = firstSelectedRank;
          }
          for (const r of itemRanges) {
            editOps.push({ from: r.from, to: r.to });
          }
        } else if (
          lastSelectedIdx === child.childCount - 1 &&
          selectedItems.length === child.childCount - firstSelectedIdx
        ) {
          // Contiguous trailing suffix selected -> card goes AFTER the unselected leading items
          if (insertTargetPos === null) {
            insertTargetPos = childPos + child.nodeSize;
            anchorRank = firstSelectedRank;
          }
          for (const r of itemRanges) {
            editOps.push({ from: r.from, to: r.to });
          }
        } else {
          // Unselected items exist both before and after -> split the list around the card
          const leadingUnselected: PMNode[] = [];
          const trailingUnselected: PMNode[] = [];
          for (let j = 0; j < child.childCount; j += 1) {
            const item = child.child(j);
            const isSel =
              typeof item.attrs?.blockId === "string" &&
              idSet.has(item.attrs.blockId);
            if (!isSel) {
              if (j < firstSelectedIdx) {
                leadingUnselected.push(item);
              } else {
                trailingUnselected.push(item);
              }
            }
          }
          const leadingList = child.type.create(child.attrs, leadingUnselected);
          const trailingList = child.type.create(
            { ...child.attrs, blockId: createBlockId("list") },
            trailingUnselected
          );
          const isFirstAnchor = insertTargetPos === null;
          if (isFirstAnchor) {
            insertTargetPos = childPos + leadingList.nodeSize;
            anchorRank = firstSelectedRank;
          }
          editOps.push({
            from: childPos,
            to: childPos + child.nodeSize,
            replacement: [leadingList, trailingList],
            isAnchorSplit: isFirstAnchor,
            leadingSize: leadingList.nodeSize,
          });
        }
      }
    } else if (
      typeof child.attrs?.blockId === "string" &&
      idSet.has(child.attrs.blockId)
    ) {
      if (insertTargetPos === null) {
        insertTargetPos = childPos;
        anchorRank =
          typeof child.attrs?.rank === "string" ? child.attrs.rank : null;
      }
      childJsonNodes.push(child.toJSON() as JSONContent);
      editOps.push({ from: childPos, to: childPos + child.nodeSize });
    }
  }

  if (childJsonNodes.length === 0 || insertTargetPos === null) return null;

  const rawChildBlocks = tiptapDocToBlocks(
    { type: "doc", content: childJsonNodes },
    cardId
  );
  if (rawChildBlocks.length === 0) return null;

  const childBlocks: Block[] = rawChildBlocks.map((b, idx) => ({
    ...b,
    id: createBlockId(),
    parentId: cardId,
    rank: generateRankAt(idx),
  }));

  const firstTitleSource =
    childBlocks.find((b) => b.content.text.trim().length > 0)?.content.text ??
    "分组子卡片";
  const title = firstTitleSource.trim().slice(0, 64) || "分组子卡片";
  const secondaryText = `包含 ${childBlocks.length} 个已分组内容块`;
  const rank = anchorRank ?? generateRankAt(0);

  const cardNode = cardType.create({
    blockId: cardId,
    rank,
    title,
    secondaryText,
    icon: "🗂️",
    cardBadge: "Grouped Card",
    cardTheme: "ocean",
    cardLayout: "wide",
    decoration: "block",
    color: "blue",
  });

  // Apply edits in reverse order, tracking mapped anchor position
  editOps.sort((a, b) => b.from - a.from);
  let tr = editor.state.tr;
  let mappedAnchor = insertTargetPos;
  for (const op of editOps) {
    if (op.replacement) {
      tr = tr.replaceWith(op.from, op.to, op.replacement);
      if (op.isAnchorSplit && op.leadingSize !== undefined) {
        mappedAnchor = op.from + op.leadingSize;
      } else {
        mappedAnchor = tr.mapping.map(mappedAnchor);
      }
    } else {
      tr = tr.delete(op.from, op.to);
      mappedAnchor = tr.mapping.map(mappedAnchor);
    }
  }
  const safeInsertPos = Math.min(mappedAnchor, tr.doc.content.size);
  tr = tr.insert(safeInsertPos, cardNode);
  if (tr.doc.nodeAt(safeInsertPos)) {
    tr = tr.setSelection(NodeSelection.create(tr.doc, safeInsertPos));
  }
  editor.view.dispatch(tr);

  return {
    cardInfo: {
      cardId,
      title,
      secondaryText,
      icon: "🗂️",
      color: "blue",
      cardTheme: "ocean",
      rank,
    },
    childBlocks,
  };
}

export function setAllTogglesOpenInEditor(
  editor: Editor,
  open: boolean
): number {
  if (!editor.isEditable) return 0;
  let tr = editor.state.tr;
  let count = 0;

  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "craftToggle") {
      if (Boolean(node.attrs.toggleOpen) !== open) {
        tr = tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          toggleOpen: open,
        });
        count += 1;
      }
      return false;
    }
    return true;
  });

  if (count > 0) {
    editor.view.dispatch(tr);
  }
  return count;
}

export function clearMultiBlockSelectionDecoration(
  _parentDocId?: string
): void {
  // Placeholder helper if needed by external hooks; actual decorations live in CraftMultiSelectPlugin.
}

const INDENTABLE_NODE_TYPES = new Set([
  "paragraph",
  "heading",
  "blockquote",
  "craftCallout",
]);

export function adjustActiveBlockIndent(
  editor: Editor,
  delta: 1 | -1
): boolean {
  if (!editor.isEditable) return false;
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (INDENTABLE_NODE_TYPES.has(node.type.name)) {
      const pos = $from.before(d);
      const current = coerceIndent(node.attrs?.indent);
      const next = Math.max(0, Math.min(6, current + delta));
      if (next === current) return true;
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          indent: next,
        })
      );
      return true;
    }
  }
  return false;
}

export function clearBlockAndInlineFormatting(editor: Editor): void {
  if (!editor.isEditable) return;
  editor
    .chain()
    .focus()
    .unsetAllMarks()
    .clearNodes()
    .updateAttributes("paragraph", {
      hierarchy: "body",
      decoration: "none",
      color: "default",
      textAlign: "left",
      indent: 0,
    })
    .run();
}

export function insertDateBadgeAtSelection(
  editor: Editor,
  isoDate: string,
  label?: string
): boolean {
  if (!editor.isEditable) return false;
  return editor
    .chain()
    .focus()
    .insertContent([
      {
        type: "dateBadge",
        attrs: {
          date: isoDate,
          label: label ?? isoDate,
        },
      },
      { type: "text", text: " " },
    ])
    .run();
}

export function insertWikiLinkAtSelection(
  editor: Editor,
  attrs: {
    targetId: string;
    label: string;
    linkType?: "wikilink" | "block" | "mention";
    icon?: string;
    targetPageId?: string;
  }
): boolean {
  if (!editor.isEditable) return false;
  return editor
    .chain()
    .focus()
    .insertContent([
      {
        type: "wikiLink",
        attrs: {
          targetId: attrs.targetId,
          label: attrs.label,
          linkType: attrs.linkType ?? "wikilink",
          icon: attrs.icon ?? "📄",
          targetPageId: attrs.targetPageId ?? attrs.targetId,
        },
      },
      { type: "text", text: " " },
    ])
    .run();
}
