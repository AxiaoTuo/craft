import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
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
  BlockDecoration,
  BlockStyleConfig,
  BlockType,
  CardCoverTheme,
  ImageWidthPreset,
  ListStyleType,
  TextHierarchy,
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

export function unregisterEditorInstance(docId: string, editor: Editor | null): void {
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
        : block.style.listStyle;

    // 1. TaskList item
    if (block.type === "todo" || listStyle === "todo") {
      const taskItemNode: JSONContent = {
        type: "taskItem",
        attrs: {
          blockId: block.id,
          rank,
          checked: Boolean(block.content.checked),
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

    // 2. BulletList item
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

    // 3. OrderedList item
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

    // 4. Heading (H1 - H3)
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
        },
        content: inlineNodes,
      });
      return;
    }

    // 5. Callout Card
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
        },
        content: inlineNodes,
      });
      return;
    }

    // 6. Blockquote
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

    // 7. CodeBlock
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

    // 8. Image Block
    if (block.type === "image") {
      docContent.push({
        type: "craftImage",
        attrs: {
          blockId: block.id,
          rank,
          src: block.content.imageSrc ?? "",
          alt: block.content.imageAlt ?? "",
          caption: block.content.imageCaption ?? "",
          widthPreset: block.content.imageWidth ?? "standard",
          decoration: block.style.decoration,
          color: block.style.color,
          textAlign: block.style.align,
        },
      });
      return;
    }

    // 9. Subpage Card NodeView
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
          decoration: "block",
          color: block.style.color,
        },
      });
      return;
    }

    // 10. Divider / Horizontal Rule
    if (block.type === "divider") {
      docContent.push({
        type: "horizontalRule",
        attrs: {
          blockId: block.id,
          rank,
        },
      });
      return;
    }

    // 11. Standard Paragraph
    docContent.push({
      type: "paragraph",
      attrs: {
        blockId: block.id,
        rank,
        hierarchy: block.style.hierarchy,
        decoration: block.style.decoration,
        color: block.style.color,
        textAlign: block.style.align,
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

    out.push({
      id,
      parentId: parentDocId,
      type: blockType,
      rank,
      content: {
        text,
        inlineContent,
        checked: listStyle === "todo" ? Boolean(itemAttrs.checked) : undefined,
      },
      style: {
        hierarchy: coerceHierarchy(paraAttrs.hierarchy, "body"),
        decoration: coerceDecoration(
          itemAttrs.decoration ?? listNode.attrs?.decoration
        ),
        align: coerceAlignment(paraAttrs.textAlign),
        listStyle,
        color: coerceColor(itemAttrs.color ?? listNode.attrs?.color),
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
        style: {
          hierarchy,
          decoration: coerceDecoration(attrs.decoration),
          align: coerceAlignment(attrs.textAlign),
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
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
        style: {
          hierarchy: coerceHierarchy(attrs.hierarchy, "body"),
          decoration: coerceDecoration(attrs.decoration ?? "block"),
          align: coerceAlignment(attrs.textAlign),
          listStyle: "none",
          color: coerceColor(attrs.color ?? "blue"),
        },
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
        style: {
          hierarchy: coerceHierarchy(
            firstPara?.attrs?.hierarchy ?? attrs.hierarchy,
            "body"
          ),
          decoration: coerceDecoration(attrs.decoration ?? "focus"),
          align: coerceAlignment(firstPara?.attrs?.textAlign ?? attrs.textAlign),
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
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
      out.push({
        id: blockId,
        parentId: parentDocId,
        type: "image",
        rank,
        content: {
          text: caption || alt || "图片块",
          imageSrc: typeof attrs.src === "string" ? attrs.src : "",
          imageAlt: alt,
          imageCaption: caption,
          imageWidth: coerceImageWidth(attrs.widthPreset),
        },
        style: {
          hierarchy: "caption",
          decoration: coerceDecoration(attrs.decoration),
          align: coerceAlignment(attrs.textAlign),
          listStyle: "none",
          color: coerceColor(attrs.color),
        },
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
        },
      });
      continue;
    }

    if (node.type === "horizontalRule") {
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
      style: {
        hierarchy: coerceHierarchy(attrs.hierarchy, "body"),
        decoration: coerceDecoration(attrs.decoration),
        align: coerceAlignment(attrs.textAlign),
        listStyle: "none",
        color: coerceColor(attrs.color),
      },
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
    if (ancestor.type.name === "taskItem" || ancestor.type.name === "listItem") {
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
    overrides?.title ?? (rawText.length > 0 ? rawText.slice(0, 72) : "新建灵感卡片");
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
    decoration: "block",
    color,
  });

  // If converting an item inside a list (`taskItem` / `listItem`), check if single-item list or multi-item list
  if (
    located.parentNode &&
    (located.node.type.name === "taskItem" ||
      located.node.type.name === "listItem")
  ) {
    // Find the parent list wrapper pos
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
 * when its subpage metadata (`title`, `subtitle`, `icon`, `cardTheme`, `color`) changes.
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
 * and list style update instantaneously in real time.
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

  // 1. Update Decoration & Color attributes directly via transaction on the exact node
  if (patch.decoration !== undefined || patch.color !== undefined) {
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
        target.node.type.name === "blockquote")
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
        currentTarget.node.type.name === "listItem")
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

  // 4. Update List Style (none / bullet / numbered / todo)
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
    } else {
      if (editor.isActive("bulletList")) {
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
