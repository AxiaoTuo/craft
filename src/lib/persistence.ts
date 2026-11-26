import { createBlockId, generateRankAt } from "@/lib/fractionalRank";
import {
  invokeDeleteBlock,
  invokeMoveBlock,
  invokeUpsertBlock,
  isTauriRuntime,
  type BlockRecordDto,
  type WorkspaceTreeDto,
} from "@/lib/tauri";
import type {
  Block,
  BlockColorId,
  BlockStyleConfig,
  CardCoverTheme,
  DocumentPage,
  PageStyleConfig,
  SaveStatus,
} from "@/types/block";

const DEFAULT_PAGE_STYLE: PageStyleConfig = {
  fontFamily: "sans",
  backdrop: "default",
  pageWidth: "standard",
  showCoverBand: true,
  showSubtitleMeta: true,
};

const DEFAULT_BLOCK_STYLE: BlockStyleConfig = {
  hierarchy: "body",
  decoration: "none",
  align: "left",
  listStyle: "none",
  color: "default",
};

interface PersistedBlockDigest {
  rank: string;
  parentId: string | null;
  payloadHash: string;
}

/**
 * Tracks the last persisted snapshot per page/card container (`pageId -> Map<blockId, digest>`)
 * so 300ms debounced saves only emit minimal delta IPC calls:
 * - Drag reorder -> O(1) `move_block` on the single moved block
 * - Content/style edit -> `upsert_block` only on modified blocks
 * - Deleted block -> `delete_block` only on removed blocks
 */
const persistedSnapshots = new Map<string, Map<string, PersistedBlockDigest>>();
const blockDebounceTimers = new Map<string, number>();
const metaDebounceTimers = new Map<string, number>();

const DEBOUNCE_MS = 300;

function computeBlockPayloadHash(block: Block): string {
  return JSON.stringify({
    type: block.type,
    content: block.content,
    style: block.style,
  });
}

export function formatRelativeTimestamp(updatedAtMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - updatedAtMs) / 1000));
  if (diffSec < 15) return "刚刚保存";
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const date = new Date(updatedAtMs);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function resolvePageStyle(raw: BlockStyleConfig | undefined): PageStyleConfig {
  const ps = raw?.pageStyle;
  return {
    fontFamily: ps?.fontFamily ?? DEFAULT_PAGE_STYLE.fontFamily,
    backdrop: ps?.backdrop ?? DEFAULT_PAGE_STYLE.backdrop,
    pageWidth: ps?.pageWidth ?? DEFAULT_PAGE_STYLE.pageWidth,
    showCoverBand: ps?.showCoverBand ?? DEFAULT_PAGE_STYLE.showCoverBand,
    showSubtitleMeta: ps?.showSubtitleMeta ?? DEFAULT_PAGE_STYLE.showSubtitleMeta,
  };
}

function recordToBlock(rec: BlockRecordDto): Block {
  return {
    id: rec.id,
    parentId: rec.parentId,
    type: rec.type,
    rank: rec.rank,
    content: {
      ...rec.content,
      text: rec.content?.text ?? rec.content?.title ?? "",
    },
    style: {
      hierarchy: rec.style?.hierarchy ?? DEFAULT_BLOCK_STYLE.hierarchy,
      decoration: rec.style?.decoration ?? DEFAULT_BLOCK_STYLE.decoration,
      align: rec.style?.align ?? DEFAULT_BLOCK_STYLE.align,
      listStyle: rec.style?.listStyle ?? DEFAULT_BLOCK_STYLE.listStyle,
      color: rec.style?.color ?? DEFAULT_BLOCK_STYLE.color,
      pageStyle: rec.style?.pageStyle,
    },
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export function hasPendingLocalChanges(docId: string): boolean {
  return blockDebounceTimers.has(docId) || metaDebounceTimers.has(docId);
}

function buildDocumentPagesFromTree(
  tree: WorkspaceTreeDto
): Array<{ doc: DocumentPage; snapshot: Map<string, PersistedBlockDigest> }> {
  const childrenByParent = new Map<string, BlockRecordDto[]>();
  const containers: BlockRecordDto[] = [];

  for (const row of tree.blocks) {
    if (row.type === "page" || row.type === "card") {
      containers.push(row);
    }
    if (row.parentId && !row.isDeleted) {
      const list = childrenByParent.get(row.parentId) ?? [];
      list.push(row);
      childrenByParent.set(row.parentId, list);
    }
  }

  // Sort each container's direct children strictly by Fractional Indexing `rank`
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  }

  containers.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));

  return containers.map((container) => {
    const isCard = container.type === "card";
    const childDtos = childrenByParent.get(container.id) ?? [];
    const childBlocks = childDtos.map(recordToBlock);

    const snapshot = new Map<string, PersistedBlockDigest>();
    for (const blk of childBlocks) {
      snapshot.set(blk.id, {
        rank: blk.rank,
        parentId: blk.parentId,
        payloadHash: computeBlockPayloadHash(blk),
      });
    }

    const title =
      container.content?.title ??
      container.content?.text ??
      (isCard ? "未命名子卡片" : "未命名文档");
    const subtitle =
      container.content?.subtitle ?? container.content?.secondaryText ?? "";
    const icon = container.content?.icon ?? (isCard ? "🗂️" : "📝");
    const cardTheme = (container.content?.cardTheme ?? "subtle") as CardCoverTheme;
    const cardColor = (container.style?.color ?? "amber") as BlockColorId;

    const doc: DocumentPage = {
      id: container.id,
      parentId: container.parentId,
      isCardSubpage: isCard,
      spaceId: container.spaceId,
      folderId: container.folderId,
      title,
      subtitle,
      icon,
      rank: container.rank,
      updatedAt: formatRelativeTimestamp(container.updatedAt),
      updatedAtMs: container.updatedAt,
      dailyDate: container.content?.dailyDate,
      starred: Boolean(container.content?.starred),
      trashed: container.isDeleted,
      cardTheme,
      cardColor,
      cardBadge: container.content?.cardBadge ?? "Subpage Card",
      pageStyle: resolvePageStyle(container.style),
      blocks: childBlocks,
    };

    return { doc, snapshot };
  });
}

/**
 * Hydrates SQLite `WorkspaceTreeDto` into canonical `DocumentPage[]` (both root Pages and nested Card subpages)
 * and primes `persistedSnapshots` for O(1) incremental diffing.
 */
export function hydrateWorkspaceDocuments(tree: WorkspaceTreeDto): DocumentPage[] {
  persistedSnapshots.clear();
  const entries = buildDocumentPagesFromTree(tree);
  for (const { doc, snapshot } of entries) {
    persistedSnapshots.set(doc.id, snapshot);
  }
  return entries.map((e) => e.doc);
}

/**
 * Reconciles external Agent writes from `db:blocks-changed` into `DocumentPage[]` and `persistedSnapshots`
 * without clobbering any unrelated page that currently has a local 300ms keystroke debounce in flight.
 */
export function reconcileRemoteWorkspaceTree(
  tree: WorkspaceTreeDto,
  existingDocs: DocumentPage[],
  forcedRefreshIds: string[]
): DocumentPage[] {
  const forcedSet = new Set(forcedRefreshIds);
  const existingMap = new Map(existingDocs.map((d) => [d.id, d]));
  const entries = buildDocumentPagesFromTree(tree);

  return entries.map(({ doc, snapshot }) => {
    const existing = existingMap.get(doc.id);
    if (existing && hasPendingLocalChanges(doc.id) && !forcedSet.has(doc.id)) {
      return existing;
    }
    persistedSnapshots.set(doc.id, snapshot);
    return doc;
  });
}

/**
 * Registers a newly created page/card in `persistedSnapshots` and persists it immediately to SQLite.
 */
export async function persistContainerImmediately(
  doc: DocumentPage,
  onStatus?: (status: SaveStatus) => void
): Promise<void> {
  if (!isTauriRuntime()) {
    onStatus?.("saved");
    return;
  }

  onStatus?.("saving");
  try {
    await invokeUpsertBlock({
      id: doc.id,
      parentId: doc.parentId,
      spaceId: doc.spaceId,
      folderId: doc.folderId,
      type: doc.isCardSubpage ? "card" : "page",
      rank: doc.rank,
      isDeleted: doc.trashed,
      content: {
        title: doc.title,
        text: doc.title,
        subtitle: doc.subtitle,
        secondaryText: doc.subtitle,
        icon: doc.icon,
        starred: doc.starred,
        dailyDate: doc.dailyDate,
        cardTheme: doc.cardTheme ?? "subtle",
        cardBadge: doc.cardBadge ?? "Subpage Card",
      },
      style: {
        hierarchy: doc.isCardSubpage ? "strong" : "title",
        decoration: doc.isCardSubpage ? "block" : "none",
        align: "left",
        listStyle: "none",
        color: doc.cardColor ?? "default",
        pageStyle: doc.pageStyle,
      },
    });

    const snap = persistedSnapshots.get(doc.id) ?? new Map<string, PersistedBlockDigest>();
    for (const blk of doc.blocks) {
      await invokeUpsertBlock({
        id: blk.id,
        parentId: doc.id,
        spaceId: doc.spaceId,
        type: blk.type,
        rank: blk.rank,
        isDeleted: false,
        content: blk.content,
        style: blk.style,
      });
      snap.set(blk.id, {
        rank: blk.rank,
        parentId: doc.id,
        payloadHash: computeBlockPayloadHash(blk),
      });
    }
    persistedSnapshots.set(doc.id, snap);

    // If this container is a Card inside a parent page, keep parent's snapshot aware of it too
    if (doc.parentId) {
      const parentSnap =
        persistedSnapshots.get(doc.parentId) ?? new Map<string, PersistedBlockDigest>();
      const asCardBlock: Block = {
        id: doc.id,
        parentId: doc.parentId,
        type: "card",
        rank: doc.rank,
        content: {
          text: doc.title,
          title: doc.title,
          secondaryText: doc.subtitle,
          subtitle: doc.subtitle,
          icon: doc.icon,
          cardBadge: doc.cardBadge ?? "Subpage Card",
          cardTheme: doc.cardTheme ?? "subtle",
        },
        style: {
          hierarchy: "strong",
          decoration: "block",
          align: "left",
          listStyle: "none",
          color: doc.cardColor ?? "amber",
          pageStyle: doc.pageStyle,
        },
      };
      parentSnap.set(doc.id, {
        rank: doc.rank,
        parentId: doc.parentId,
        payloadHash: computeBlockPayloadHash(asCardBlock),
      });
      persistedSnapshots.set(doc.parentId, parentSnap);
    }

    onStatus?.("saved");
  } catch (err) {
    console.error("[XT Craft SQLite] Failed to persist container:", err);
    onStatus?.("error");
  }
}

/**
 * Schedules a 300ms debounced save for page/card header metadata (`title`, `subtitle`, `icon`, `pageStyle`, `starred`).
 */
export function scheduleDebouncedPageMetaSave(
  doc: DocumentPage,
  onStatus?: (status: SaveStatus) => void
): void {
  const existingTimer = metaDebounceTimers.get(doc.id);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
  }

  onStatus?.("saving");
  const timerId = window.setTimeout(async () => {
    metaDebounceTimers.delete(doc.id);
    if (!isTauriRuntime()) {
      onStatus?.("saved");
      return;
    }

    try {
      await invokeUpsertBlock({
        id: doc.id,
        parentId: doc.parentId,
        spaceId: doc.spaceId,
        folderId: doc.folderId,
        type: doc.isCardSubpage ? "card" : "page",
        rank: doc.rank,
        isDeleted: doc.trashed,
        content: {
          title: doc.title,
          text: doc.title,
          subtitle: doc.subtitle,
          secondaryText: doc.subtitle,
          icon: doc.icon,
          starred: doc.starred,
          dailyDate: doc.dailyDate,
          cardTheme: doc.cardTheme ?? "subtle",
          cardBadge: doc.cardBadge ?? "Subpage Card",
        },
        style: {
          hierarchy: doc.isCardSubpage ? "strong" : "title",
          decoration: doc.isCardSubpage ? "block" : "none",
          align: "left",
          listStyle: "none",
          color: doc.cardColor ?? "default",
          pageStyle: doc.pageStyle,
        },
      });
      onStatus?.("saved");
    } catch (err) {
      console.error("[XT Craft SQLite] Debounced meta save failed:", err);
      onStatus?.("error");
    }
  }, DEBOUNCE_MS);

  metaDebounceTimers.set(doc.id, timerId);
}

/**
 * Schedules a 300ms debounced incremental block diff save for `doc.blocks`:
 * - Uses `move_block` for O(1) Fractional Indexing rank-only changes
 * - Uses `upsert_block` for new or modified blocks
 * - Uses `delete_block` for removed blocks
 */
export function scheduleDebouncedBlocksSave(
  doc: DocumentPage,
  allDocuments: DocumentPage[],
  onStatus?: (status: SaveStatus) => void,
  onCardDeletedFromParent?: (cardId: string) => void
): void {
  const existingTimer = blockDebounceTimers.get(doc.id);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
  }

  onStatus?.("saving");
  const timerId = window.setTimeout(async () => {
    blockDebounceTimers.delete(doc.id);

    const prevMap =
      persistedSnapshots.get(doc.id) ?? new Map<string, PersistedBlockDigest>();
    const nextIds = new Set<string>();

    // Determine removed blocks even in browser mode so deleted Card subpages stay clean
    const removedIds: string[] = [];
    for (const blk of doc.blocks) {
      nextIds.add(blk.id);
    }
    for (const oldId of prevMap.keys()) {
      if (!nextIds.has(oldId)) {
        removedIds.push(oldId);
      }
    }

    for (const removedId of removedIds) {
      const wasCardSubpage = allDocuments.some(
        (d) => d.id === removedId && d.isCardSubpage
      );
      if (wasCardSubpage) {
        onCardDeletedFromParent?.(removedId);
      }
    }

    if (!isTauriRuntime()) {
      const nextSnap = new Map<string, PersistedBlockDigest>();
      for (const blk of doc.blocks) {
        nextSnap.set(blk.id, {
          rank: blk.rank,
          parentId: doc.id,
          payloadHash: computeBlockPayloadHash(blk),
        });
      }
      persistedSnapshots.set(doc.id, nextSnap);
      onStatus?.("saved");
      return;
    }

    try {
      const nextSnap = new Map<string, PersistedBlockDigest>();

      // 1. Soft-delete blocks removed from this page
      for (const removedId of removedIds) {
        await invokeDeleteBlock({ id: removedId, isDeleted: true });
      }

      // 2. Diff surviving / newly added blocks
      for (const blk of doc.blocks) {
        const nextHash = computeBlockPayloadHash(blk);
        const prev = prevMap.get(blk.id);

        if (!prev) {
          // Brand-new block -> upsert_block
          // If it's a Card block that already has a subpage container, preserve its pageStyle & metadata
          const cardDoc =
            blk.type === "card"
              ? allDocuments.find((d) => d.id === blk.id)
              : undefined;

          await invokeUpsertBlock({
            id: blk.id,
            parentId: doc.id,
            spaceId: doc.spaceId,
            type: blk.type,
            rank: blk.rank,
            isDeleted: false,
            content: cardDoc
              ? {
                  ...blk.content,
                  title: cardDoc.title,
                  text: cardDoc.title,
                  subtitle: cardDoc.subtitle,
                  secondaryText: cardDoc.subtitle,
                  icon: cardDoc.icon,
                  starred: cardDoc.starred,
                  cardTheme: cardDoc.cardTheme ?? blk.content.cardTheme ?? "subtle",
                  cardBadge: cardDoc.cardBadge ?? blk.content.cardBadge ?? "Subpage Card",
                }
              : blk.content,
            style: cardDoc
              ? {
                  ...blk.style,
                  color: cardDoc.cardColor ?? blk.style.color,
                  pageStyle: cardDoc.pageStyle,
                }
              : blk.style,
          });
        } else if (prev.payloadHash !== nextHash) {
          // Content or style changed -> upsert_block
          const cardDoc =
            blk.type === "card"
              ? allDocuments.find((d) => d.id === blk.id)
              : undefined;

          await invokeUpsertBlock({
            id: blk.id,
            parentId: doc.id,
            spaceId: doc.spaceId,
            type: blk.type,
            rank: blk.rank,
            isDeleted: false,
            content: cardDoc
              ? {
                  ...blk.content,
                  title: blk.content.text || cardDoc.title,
                  text: blk.content.text || cardDoc.title,
                  subtitle: blk.content.secondaryText ?? cardDoc.subtitle,
                  secondaryText: blk.content.secondaryText ?? cardDoc.subtitle,
                  icon: blk.content.icon ?? cardDoc.icon,
                  starred: cardDoc.starred,
                  cardTheme: blk.content.cardTheme ?? cardDoc.cardTheme ?? "subtle",
                  cardBadge: blk.content.cardBadge ?? cardDoc.cardBadge ?? "Subpage Card",
                }
              : blk.content,
            style: cardDoc
              ? {
                  ...blk.style,
                  pageStyle: cardDoc.pageStyle,
                }
              : blk.style,
          });
        } else if (prev.rank !== blk.rank || prev.parentId !== doc.id) {
          // Pure reorder / reparent -> O(1) single-row Fractional Indexing `move_block`!
          await invokeMoveBlock({
            id: blk.id,
            parentId: doc.id,
            newRank: blk.rank,
          });
        }

        nextSnap.set(blk.id, {
          rank: blk.rank,
          parentId: doc.id,
          payloadHash: nextHash,
        });
      }

      persistedSnapshots.set(doc.id, nextSnap);
      onStatus?.("saved");
    } catch (err) {
      console.error("[XT Craft SQLite] Debounced block save failed:", err);
      onStatus?.("error");
    }
  }, DEBOUNCE_MS);

  blockDebounceTimers.set(doc.id, timerId);
}

export async function persistTrashStateImmediately(
  docId: string,
  trashed: boolean,
  onStatus?: (status: SaveStatus) => void
): Promise<void> {
  if (!isTauriRuntime()) {
    onStatus?.("saved");
    return;
  }
  onStatus?.("saving");
  try {
    await invokeDeleteBlock({
      id: docId,
      isDeleted: trashed,
      permanent: false,
    });
    onStatus?.("saved");
  } catch (err) {
    console.error("[XT Craft SQLite] Failed to toggle trash state:", err);
    onStatus?.("error");
  }
}

export function clearPersistedSnapshotsForIds(docIds: string[]): void {
  for (const id of docIds) {
    const blkTimer = blockDebounceTimers.get(id);
    if (blkTimer !== undefined) {
      window.clearTimeout(blkTimer);
      blockDebounceTimers.delete(id);
    }
    const metaTimer = metaDebounceTimers.get(id);
    if (metaTimer !== undefined) {
      window.clearTimeout(metaTimer);
      metaDebounceTimers.delete(id);
    }
    persistedSnapshots.delete(id);
  }
}

export async function persistPermanentDeleteImmediately(
  docId: string,
  onStatus?: (status: SaveStatus) => void
): Promise<void> {
  clearPersistedSnapshotsForIds([docId]);
  if (!isTauriRuntime()) {
    onStatus?.("saved");
    return;
  }
  onStatus?.("saving");
  try {
    await invokeDeleteBlock({
      id: docId,
      permanent: true,
    });
    onStatus?.("saved");
  } catch (err) {
    console.error("[XT Craft SQLite] Failed to permanently delete block:", err);
    onStatus?.("error");
  }
}

/**
 * Clean local Markdown serializer used as browser-mode fallback when running outside Tauri.
 */
export function serializeDocumentToMarkdown(doc: DocumentPage): string {
  const lines: string[] = [];
  const cleanTitle = doc.title.trim() || "未命名文档";
  lines.push(`# ${cleanTitle}`);

  if (doc.subtitle.trim().length > 0) {
    lines.push("");
    lines.push(`> ${doc.subtitle.trim()}`);
  }

  let numberedIndex = 0;
  for (const block of doc.blocks) {
    if (block.type !== "numbered") {
      numberedIndex = 0;
    }

    const text = (block.content.text ?? "").trimEnd();
    switch (block.type) {
      case "heading": {
        const prefix =
          block.style.hierarchy === "title"
            ? "# "
            : block.style.hierarchy === "subtitle"
            ? "## "
            : "### ";
        lines.push("", `${prefix}${text}`);
        break;
      }
      case "todo": {
        const box = block.content.checked ? "[x]" : "[ ]";
        lines.push(`- ${box} ${text}`);
        break;
      }
      case "bullet": {
        lines.push(`- ${text}`);
        break;
      }
      case "numbered": {
        numberedIndex += 1;
        lines.push(`${numberedIndex}. ${text}`);
        break;
      }
      case "quote": {
        lines.push("", `> ${text}`);
        break;
      }
      case "callout": {
        const iconPrefix = block.content.calloutIcon
          ? `${block.content.calloutIcon} `
          : "";
        lines.push("", `> ${iconPrefix}${text}`);
        break;
      }
      case "code": {
        const lang = block.content.language ?? "";
        lines.push("", `\`\`\`${lang}`, text, "```");
        break;
      }
      case "image": {
        const alt = block.content.imageAlt ?? block.content.imageCaption ?? "image";
        const src = block.content.imageSrc ?? "";
        lines.push("", `![${alt}](${src})`);
        break;
      }
      case "divider": {
        lines.push("", "---");
        break;
      }
      case "card": {
        const cardTitle = block.content.title ?? text;
        const sub = block.content.secondaryText ?? block.content.subtitle;
        lines.push("", `### ${block.content.icon ? `${block.content.icon} ` : ""}${cardTitle}`);
        if (sub) {
          lines.push(`> ${sub}`);
        }
        break;
      }
      case "text":
      default: {
        if (text.length > 0) {
          lines.push("", text);
        }
        break;
      }
    }
  }

  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

/**
 * Parses Markdown content into structured `Block[]` for browser-mode fallback import.
 */
export function parseMarkdownToLocalBlocks(
  pageId: string,
  markdown: string
): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];

  const pushBlock = (
    type: Block["type"],
    content: Block["content"],
    stylePatch?: Partial<BlockStyleConfig>
  ) => {
    blocks.push({
      id: createBlockId("blk"),
      parentId: pageId,
      type,
      rank: generateRankAt(blocks.length),
      content,
      style: {
        ...DEFAULT_BLOCK_STYLE,
        ...stylePatch,
      },
    });
  };

  let inCodeFence = false;
  let codeLang = "";
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (trimmed.startsWith("```")) {
      if (!inCodeFence) {
        inCodeFence = true;
        codeLang = trimmed.slice(3).trim();
        codeLines = [];
      } else {
        pushBlock(
          "code",
          { text: codeLines.join("\n"), language: codeLang || "plaintext" },
          { decoration: "block", color: "gray" }
        );
        inCodeFence = false;
        codeLang = "";
        codeLines = [];
      }
      continue;
    }

    if (inCodeFence) {
      codeLines.push(rawLine);
      continue;
    }

    if (trimmed.length === 0) {
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      pushBlock("divider", { text: "" });
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 2;
      const text = (headingMatch[2] ?? "").trim();
      pushBlock(
        "heading",
        { text },
        {
          hierarchy: level === 1 ? "title" : level === 2 ? "subtitle" : "heading",
        }
      );
      continue;
    }

    const todoMatch = /^[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(trimmed);
    if (todoMatch) {
      pushBlock(
        "todo",
        {
          text: (todoMatch[2] ?? "").trim(),
          checked: (todoMatch[1] ?? " ").toLowerCase() === "x",
        },
        { listStyle: "todo" }
      );
      continue;
    }

    const bulletMatch = /^[-*+•]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      pushBlock(
        "bullet",
        { text: (bulletMatch[1] ?? "").trim() },
        { listStyle: "bullet" }
      );
      continue;
    }

    const numberedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (numberedMatch) {
      pushBlock(
        "numbered",
        { text: (numberedMatch[1] ?? "").trim() },
        { listStyle: "numbered" }
      );
      continue;
    }

    const imageMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
    if (imageMatch) {
      pushBlock("image", {
        text: imageMatch[1] ?? "",
        imageAlt: imageMatch[1] ?? "",
        imageSrc: imageMatch[2] ?? "",
        imageWidth: "standard",
      });
      continue;
    }

    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      pushBlock(
        "quote",
        { text: (quoteMatch[1] ?? "").trim() },
        { decoration: "focus", color: "blue" }
      );
      continue;
    }

    pushBlock("text", { text: trimmed });
  }

  if (inCodeFence && codeLines.length > 0) {
    pushBlock(
      "code",
      { text: codeLines.join("\n"), language: codeLang || "plaintext" },
      { decoration: "block", color: "gray" }
    );
  }

  if (blocks.length === 0) {
    pushBlock("text", { text: "" });
  }

  return blocks;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const previousFocus = document.activeElement as HTMLElement | null;
    const field = document.createElement("textarea");
    field.value = text;
    field.setAttribute("readonly", "");
    field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } finally {
      field.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }
}

export function downloadMarkdownFile(title: string, markdown: string): void {
  const safeName =
    title
      .trim()
      .replace(/[\\/:*?"<>|]/g, "-")
      .replace(/\s+/g, " ")
      .slice(0, 80) || "document";
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeName}.md`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
