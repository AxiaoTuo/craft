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
  AppSettingsDto,
  AssetDataDto,
  AssetDto,
  BacklinkDto,
  Block,
  BlockAlignment,
  BlockColorId,
  BlockContent,
  BlockStyleConfig,
  CardCoverTheme,
  DividerLineWeight,
  DocumentPage,
  ExportPayloadDto,
  PageStyleConfig,
  SaveStatus,
  TableBlockData,
  TableCellData,
  TagOccurrenceDto,
  TagSummaryDto,
  TaskItemDto,
  TodoState,
} from "@/types/block";
import type { JSONContent } from "@tiptap/core";

const DEFAULT_PAGE_STYLE: PageStyleConfig = {
  fontFamily: "sans",
  backdrop: "default",
  pageWidth: "standard",
  showCoverBand: true,
  showSubtitleMeta: true,
  blockSpacing: "classic",
};

const DEFAULT_BLOCK_STYLE: BlockStyleConfig = {
  hierarchy: "body",
  decoration: "none",
  align: "left",
  listStyle: "none",
  color: "default",
};

export const DEFAULT_APP_SETTINGS: AppSettingsDto = {
  theme: "light",
  accentColor: "#0087FF",
  isSidebarOpen: true,
  isInspectorOpen: true,
  expandedFolderIds: {
    "folder-architecture": true,
    "folder-design-system": true,
    "folder-reading": true,
    "folder-mcp": true,
  },
  defaultFont: "sans",
  defaultPageWidth: "standard",
  completedTaskStyle: "strikethrough",
  showShortcutHints: true,
  dailyNoteTemplateId: null,
  blockSpacing: "classic",
};

const APP_SETTINGS_STORAGE_KEY = "xt-craft:app-settings:v1";

function getBrowserLocalStorage(): Storage | null {
  if (typeof window === "undefined" || isTauriRuntime()) {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadAppSettingsFallback(): AppSettingsDto {
  const storage = getBrowserLocalStorage();
  if (!storage) {
    return {
      ...DEFAULT_APP_SETTINGS,
      expandedFolderIds: { ...DEFAULT_APP_SETTINGS.expandedFolderIds },
    };
  }
  try {
    const raw = storage.getItem(APP_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_APP_SETTINGS,
        expandedFolderIds: { ...DEFAULT_APP_SETTINGS.expandedFolderIds },
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettingsDto>;
    return {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      expandedFolderIds: {
        ...DEFAULT_APP_SETTINGS.expandedFolderIds,
        ...(parsed.expandedFolderIds ?? {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_APP_SETTINGS,
      expandedFolderIds: { ...DEFAULT_APP_SETTINGS.expandedFolderIds },
    };
  }
}

export function saveAppSettingsFallback(settings: AppSettingsDto): void {
  const storage = getBrowserLocalStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors in restricted preview environments
  }
}

interface PersistedBlockDigest {
  rank: string;
  parentId: string | null;
  payloadHash: string;
}

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

/**
 * Tracks the last persisted snapshot per page/card container (`pageId -> Map<blockId, digest>`)
 * so 300ms debounced saves only emit minimal delta IPC calls:
 * - Drag reorder -> O(1) `move_block` on the single moved block
 * - Content/style edit -> `upsert_block` only on modified blocks
 * - Deleted block -> `delete_block` only on removed blocks
 */
const persistedSnapshots = new Map<string, Map<string, PersistedBlockDigest>>();
const blockDebounceTimers = new Map<string, TimerHandle>();
const pendingBlockFlushes = new Map<string, () => Promise<void>>();
const inFlightBlockSaves = new Map<string, Promise<void>>();
const metaDebounceTimers = new Map<string, TimerHandle>();
const pendingPageMetaFlushes = new Map<string, () => Promise<void>>();
const inFlightPageMetaSaves = new Map<string, Promise<void>>();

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

function normalizeTableData(raw: unknown): TableBlockData | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.rows)) return undefined;
  const alternating =
    typeof obj.alternatingRows === "boolean"
      ? obj.alternatingRows
      : typeof obj.stripedRows === "boolean"
      ? obj.stripedRows
      : true;
  return {
    rows: obj.rows as TableCellData[][],
    hasHeaderRow: typeof obj.hasHeaderRow === "boolean" ? obj.hasHeaderRow : true,
    hasHeaderColumn:
      typeof obj.hasHeaderColumn === "boolean" ? obj.hasHeaderColumn : false,
    alternatingRows: alternating,
    ...(Array.isArray(obj.colWidths)
      ? { colWidths: obj.colWidths as number[] }
      : {}),
  };
}

function resolvePageStyle(raw: BlockStyleConfig | undefined): PageStyleConfig {
  const ps = raw?.pageStyle;
  return {
    ...DEFAULT_PAGE_STYLE,
    ...(ps ?? {}),
    fontFamily: ps?.fontFamily ?? DEFAULT_PAGE_STYLE.fontFamily,
    backdrop: ps?.backdrop ?? DEFAULT_PAGE_STYLE.backdrop,
    pageWidth: ps?.pageWidth ?? DEFAULT_PAGE_STYLE.pageWidth,
    showCoverBand: ps?.showCoverBand ?? DEFAULT_PAGE_STYLE.showCoverBand,
    showSubtitleMeta:
      ps?.showSubtitleMeta ?? DEFAULT_PAGE_STYLE.showSubtitleMeta,
  };
}

function recordToBlock(rec: BlockRecordDto): Block {
  const rawStyle = (rec.style ?? {}) as Partial<BlockStyleConfig>;
  const rawContent = (rec.content ?? {}) as Partial<BlockContent>;
  const normalizedTable =
    normalizeTableData(rawStyle.tableData) ??
    normalizeTableData(rawContent.tableData);

  return {
    id: rec.id,
    parentId: rec.parentId,
    type: rec.type,
    rank: rec.rank,
    content: {
      ...rawContent,
      text: rawContent.text ?? rawContent.title ?? "",
      ...(normalizedTable ? { tableData: normalizedTable } : {}),
    },
    style: {
      ...rawStyle,
      hierarchy: rawStyle.hierarchy ?? DEFAULT_BLOCK_STYLE.hierarchy,
      decoration: rawStyle.decoration ?? DEFAULT_BLOCK_STYLE.decoration,
      align: rawStyle.align ?? DEFAULT_BLOCK_STYLE.align,
      listStyle: rawStyle.listStyle ?? DEFAULT_BLOCK_STYLE.listStyle,
      color: rawStyle.color ?? DEFAULT_BLOCK_STYLE.color,
      pageStyle: rawStyle.pageStyle,
      ...(normalizedTable ? { tableData: normalizedTable } : {}),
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
  const containerById = new Map<string, BlockRecordDto>();
  const childrenByParent = new Map<string, BlockRecordDto[]>();
  const containers: BlockRecordDto[] = [];

  for (const row of tree.blocks) {
    if (row.type === "page" || row.type === "card") {
      containers.push(row);
      containerById.set(row.id, row);
    }
  }

  for (const row of tree.blocks) {
    if (!row.parentId) continue;
    const parentDoc = containerById.get(row.parentId);
    if (!row.isDeleted || parentDoc?.isDeleted) {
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
  const prevMetaTask = inFlightPageMetaSaves.get(doc.id);
  const containerTask = (async () => {
    if (prevMetaTask) {
      await prevMetaTask.catch(() => {});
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
  })();

  inFlightPageMetaSaves.set(doc.id, containerTask);
  try {
    await containerTask;
  } finally {
    if (inFlightPageMetaSaves.get(doc.id) === containerTask) {
      inFlightPageMetaSaves.delete(doc.id);
    }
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
    globalThis.clearTimeout(existingTimer);
  }

  onStatus?.("saving");
  const runMetaSave = async () => {
    metaDebounceTimers.delete(doc.id);
    if (pendingPageMetaFlushes.get(doc.id) === runMetaSave) {
      pendingPageMetaFlushes.delete(doc.id);
    }
    if (!isTauriRuntime()) {
      onStatus?.("saved");
      return;
    }

    const prevTask = inFlightPageMetaSaves.get(doc.id);
    const saveTask = (async () => {
      if (prevTask) {
        await prevTask.catch(() => {});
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
    })();

    inFlightPageMetaSaves.set(doc.id, saveTask);
    try {
      await saveTask;
    } finally {
      if (inFlightPageMetaSaves.get(doc.id) === saveTask) {
        inFlightPageMetaSaves.delete(doc.id);
      }
    }
  };

  pendingPageMetaFlushes.set(doc.id, runMetaSave);
  const timerId = globalThis.setTimeout(() => {
    void runMetaSave();
  }, DEBOUNCE_MS);

  metaDebounceTimers.set(doc.id, timerId);
}

export async function flushPendingPageMetaSave(docId: string): Promise<void> {
  const timer = metaDebounceTimers.get(docId);
  if (timer !== undefined) {
    globalThis.clearTimeout(timer);
    metaDebounceTimers.delete(docId);
  }
  const flushFn = pendingPageMetaFlushes.get(docId);
  if (flushFn) {
    pendingPageMetaFlushes.delete(docId);
    await flushFn();
  } else {
    const inFlight = inFlightPageMetaSaves.get(docId);
    if (inFlight) {
      await inFlight;
    }
  }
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
    globalThis.clearTimeout(existingTimer);
  }

  onStatus?.("saving");
  const runSave = async () => {
    blockDebounceTimers.delete(doc.id);
    if (pendingBlockFlushes.get(doc.id) === runSave) {
      pendingBlockFlushes.delete(doc.id);
    }

    const prevTask = inFlightBlockSaves.get(doc.id);
    const saveTask = (async () => {
      if (prevTask) {
        await prevTask.catch(() => {});
      }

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
    })();

    inFlightBlockSaves.set(doc.id, saveTask);
    try {
      await saveTask;
    } finally {
      if (inFlightBlockSaves.get(doc.id) === saveTask) {
        inFlightBlockSaves.delete(doc.id);
      }
    }
  };

  pendingBlockFlushes.set(doc.id, runSave);
  const timerId = globalThis.setTimeout(() => {
    void runSave();
  }, DEBOUNCE_MS);

  blockDebounceTimers.set(doc.id, timerId);
}

export async function flushPendingBlockSave(docId: string): Promise<void> {
  const timer = blockDebounceTimers.get(docId);
  if (timer !== undefined) {
    globalThis.clearTimeout(timer);
    blockDebounceTimers.delete(docId);
  }
  const flushFn = pendingBlockFlushes.get(docId);
  if (flushFn) {
    pendingBlockFlushes.delete(docId);
    await flushFn();
  } else {
    const inFlight = inFlightBlockSaves.get(docId);
    if (inFlight) {
      await inFlight;
    }
  }
}

export async function flushAllPendingSaves(): Promise<void> {
  const docIds = new Set<string>([
    ...blockDebounceTimers.keys(),
    ...pendingBlockFlushes.keys(),
    ...inFlightBlockSaves.keys(),
    ...metaDebounceTimers.keys(),
    ...pendingPageMetaFlushes.keys(),
    ...inFlightPageMetaSaves.keys(),
  ]);
  if (docIds.size === 0) return;
  await Promise.all(
    Array.from(docIds).flatMap((id) => [
      flushPendingPageMetaSave(id),
      flushPendingBlockSave(id),
    ])
  );
}

export function collectInFlightSavePromises(ids: string[]): Promise<void>[] {
  const promises: Promise<void>[] = [];
  const seen = new Set<Promise<void>>();
  for (const id of ids) {
    const blk = inFlightBlockSaves.get(id);
    if (blk && !seen.has(blk)) {
      seen.add(blk);
      promises.push(blk);
    }
    const meta = inFlightPageMetaSaves.get(id);
    if (meta && !seen.has(meta)) {
      seen.add(meta);
      promises.push(meta);
    }
  }
  return promises;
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

export function primePersistedSnapshotsForDocuments(
  docs: DocumentPage[],
  options?: { onlyIfIdle?: boolean }
): void {
  const onlyIfIdle = Boolean(options?.onlyIfIdle);
  for (const doc of docs) {
    if (onlyIfIdle && inFlightBlockSaves.has(doc.id)) {
      continue;
    }
    const snapshot = new Map<string, PersistedBlockDigest>();
    for (const blk of doc.blocks) {
      snapshot.set(blk.id, {
        rank: blk.rank,
        parentId: doc.id,
        payloadHash: computeBlockPayloadHash(blk),
      });
    }
    persistedSnapshots.set(doc.id, snapshot);
  }
}

export function clearPersistedSnapshotsForIds(docIds: string[]): void {
  for (const id of docIds) {
    const blkTimer = blockDebounceTimers.get(id);
    if (blkTimer !== undefined) {
      globalThis.clearTimeout(blkTimer);
      blockDebounceTimers.delete(id);
    }
    pendingBlockFlushes.delete(id);
    const metaTimer = metaDebounceTimers.get(id);
    if (metaTimer !== undefined) {
      globalThis.clearTimeout(metaTimer);
      metaDebounceTimers.delete(id);
    }
    pendingPageMetaFlushes.delete(id);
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

const DEFAULT_HIGHLIGHT_COLOR = "rgba(250, 204, 21, 0.36)";

function serializeInlineNodesToMarkdown(content: BlockContent): string {
  const nodes = content.inlineContent;
  if (!nodes || nodes.length === 0) {
    return (content.text ?? "").trimEnd();
  }

  let out = "";
  for (const node of nodes) {
    if (node.type === "hardBreak") {
      out += "\n";
      continue;
    }
    if (
      node.type === "wikiLink" ||
      node.type === "blockLink" ||
      node.type === "mention"
    ) {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const target = String(
        attrs.targetId ?? attrs.blockId ?? attrs.id ?? ""
      ).trim();
      const label = String(attrs.label ?? attrs.text ?? target).trim();
      if (target && label && target !== label) {
        out += `[[${target}|${label}]]`;
      } else if (label) {
        out += `[[${label}]]`;
      } else if (target) {
        out += `[[${target}]]`;
      }
      continue;
    }
    if (node.type === "dateBadge") {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const date = String(attrs.date ?? "").trim();
      const label = String(attrs.label ?? "").trim();
      if (date) {
        out += `@${date}`;
      } else if (label) {
        out += `@${label}`;
      }
      continue;
    }
    if (node.type === "inlineEquation") {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const latex = String(attrs.latex ?? "").trim();
      if (latex) {
        out += `$${latex}$`;
      }
      continue;
    }
    if (node.type !== "text" || !node.text) {
      continue;
    }
    const marks = node.marks ?? [];
    let isCode = false;
    let isBold = false;
    let isItalic = false;
    let isUnderline = false;
    let isStrike = false;
    let highlightColor: string | null = null;
    let textColor: string | null = null;
    let linkHref: string | null = null;

    for (const mark of marks) {
      const attrs = (mark.attrs ?? {}) as Record<string, unknown>;
      switch (mark.type) {
        case "code":
          isCode = true;
          break;
        case "bold":
          isBold = true;
          break;
        case "italic":
          isItalic = true;
          break;
        case "underline":
          isUnderline = true;
          break;
        case "strike":
          isStrike = true;
          break;
        case "highlight":
          highlightColor =
            typeof attrs.color === "string" && attrs.color.trim()
              ? attrs.color.trim()
              : DEFAULT_HIGHLIGHT_COLOR;
          break;
        case "textStyle":
          if (typeof attrs.color === "string" && attrs.color.trim()) {
            textColor = attrs.color.trim();
          }
          break;
        case "link":
          if (typeof attrs.href === "string" && attrs.href.trim()) {
            linkHref = attrs.href.trim();
          }
          break;
        default:
          break;
      }
    }

    let piece = isCode ? `\`${node.text}\`` : node.text;
    if (!isCode) {
      if (isBold && isItalic) piece = `***${piece}***`;
      else if (isBold) piece = `**${piece}**`;
      else if (isItalic) piece = `*${piece}*`;
      if (isUnderline) piece = `<u>${piece}</u>`;
      if (isStrike) piece = `~~${piece}~~`;
      if (highlightColor) {
        if (
          highlightColor === DEFAULT_HIGHLIGHT_COLOR ||
          highlightColor.toLowerCase() === "yellow"
        ) {
          piece = `==${piece}==`;
        } else {
          piece = `<mark style="background-color:${highlightColor}">${piece}</mark>`;
        }
      }
      if (textColor) {
        piece = `<span style="color:${textColor}">${piece}</span>`;
      }
    }
    if (linkHref) {
      piece = `[${piece}](${linkHref})`;
    }
    out += piece;
  }
  return out.trimEnd();
}

function serializeTableDataToMarkdown(block: Block): string {
  const td = block.style.tableData ?? block.content.tableData;
  if (!td || !Array.isArray(td.rows) || td.rows.length === 0) {
    return (block.content.text ?? "").trimEnd();
  }
  const colCount = Math.max(
    1,
    ...td.rows.map((r) => (Array.isArray(r) ? r.length : 0))
  );
  const lines: string[] = [];
  for (let r = 0; r < td.rows.length; r += 1) {
    const row = td.rows[r] ?? [];
    const cells: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const cellText = (row[c]?.text ?? "")
        .replace(/\\/g, "\\\\")
        .replace(/\|/g, "\\|")
        .replace(/\n/g, " ");
      cells.push(cellText);
    }
    lines.push(`| ${cells.join(" | ")} |`);
    if (r === 0 && td.hasHeaderRow) {
      const seps: string[] = [];
      for (let c = 0; c < colCount; c += 1) {
        const align = row[c]?.align ?? "left";
        seps.push(
          align === "center" ? ":---:" : align === "right" ? "---:" : "---"
        );
      }
      lines.push(`| ${seps.join(" | ")} |`);
    }
  }
  return lines.join("\n");
}

function resolveTodoState(block: Block): TodoState {
  const raw = block.style.todoState ?? block.content.todoState;
  if (raw === "open" || raw === "done" || raw === "cancelled") {
    return raw;
  }
  return block.content.checked ? "done" : "open";
}

function serializeTiptapNodeInline(node: Record<string, unknown>): string {
  const arr = node.content;
  if (Array.isArray(arr)) {
    const rendered = serializeInlineNodesToMarkdown({
      text: "",
      inlineContent: arr as JSONContent[],
    });
    if (rendered) return rendered;
  }
  return typeof node.text === "string" ? node.text : "";
}

function collectTiptapBodyMarkdownLines(
  node: Record<string, unknown>,
  out: string[]
): void {
  const ntype = typeof node.type === "string" ? node.type : "";
  const content = Array.isArray(node.content)
    ? (node.content as Record<string, unknown>[])
    : [];
  switch (ntype) {
    case "bulletList":
      for (const item of content) {
        const firstChild = Array.isArray(item.content)
          ? (item.content[0] as Record<string, unknown> | undefined)
          : undefined;
        const txt = serializeTiptapNodeInline(firstChild ?? item);
        if (txt.trim()) out.push(`- ${txt.replace(/\n/g, " ")}`);
      }
      break;
    case "orderedList":
      content.forEach((item, idx) => {
        const firstChild = Array.isArray(item.content)
          ? (item.content[0] as Record<string, unknown> | undefined)
          : undefined;
        const txt = serializeTiptapNodeInline(firstChild ?? item);
        if (txt.trim()) out.push(`${idx + 1}. ${txt.replace(/\n/g, " ")}`);
      });
      break;
    case "taskList":
      for (const item of content) {
        const attrs =
          item.attrs && typeof item.attrs === "object"
            ? (item.attrs as Record<string, unknown>)
            : {};
        const checked = Boolean(attrs.checked);
        const firstChild = Array.isArray(item.content)
          ? (item.content[0] as Record<string, unknown> | undefined)
          : undefined;
        const txt = serializeTiptapNodeInline(firstChild ?? item);
        if (txt.trim()) {
          out.push(`- ${checked ? "[x]" : "[ ]"} ${txt.replace(/\n/g, " ")}`);
        }
      }
      break;
    case "blockquote":
      if (content.length > 0) {
        for (const child of content) {
          const txt = serializeTiptapNodeInline(child);
          for (const line of txt.split("\n")) {
            out.push(`> ${line}`);
          }
        }
      } else {
        const txt = serializeTiptapNodeInline(node);
        if (txt.trim()) out.push(`> ${txt}`);
      }
      break;
    case "heading": {
      const attrs =
        node.attrs && typeof node.attrs === "object"
          ? (node.attrs as Record<string, unknown>)
          : {};
      const level = Math.max(1, Math.min(6, Number(attrs.level ?? 3) || 3));
      const txt = serializeTiptapNodeInline(node);
      if (txt.trim()) out.push(`${"#".repeat(level)} ${txt}`);
      break;
    }
    case "codeBlock": {
      const attrs =
        node.attrs && typeof node.attrs === "object"
          ? (node.attrs as Record<string, unknown>)
          : {};
      const lang = typeof attrs.language === "string" ? attrs.language : "plaintext";
      const txt = serializeTiptapNodeInline(node);
      out.push(`\`\`\`${lang}`);
      for (const line of txt.split("\n")) out.push(line);
      out.push("```");
      break;
    }
    default: {
      const txt = serializeTiptapNodeInline(node);
      for (const line of txt.split("\n")) {
        if (line.trim()) out.push(line);
      }
      break;
    }
  }
}

function extractToggleBodyMarkdownLines(
  secondaryText: string | undefined
): string[] {
  if (!secondaryText || !secondaryText.trim()) return [];
  const trimmed = secondaryText.trim();
  const lines: string[] = [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object") {
            collectTiptapBodyMarkdownLines(
              item as Record<string, unknown>,
              lines
            );
          }
        }
        return lines;
      }
    } catch {
      // Fall through to plain lines
    }
  }
  for (const line of secondaryText.split("\n")) {
    if (line.trim()) lines.push(line);
  }
  return lines;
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

    const text = serializeInlineNodesToMarkdown(block.content);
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
        const state = resolveTodoState(block);
        const box =
          state === "cancelled" ? "[-]" : state === "done" ? "[x]" : "[ ]";
        lines.push(`- ${box} ${text}`);
        break;
      }
      case "toggle": {
        lines.push(`+ ${text}`);
        for (const subLine of extractToggleBodyMarkdownLines(
          block.content.secondaryText
        )) {
          lines.push(`  ${subLine}`);
        }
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
        lines.push("", `\`\`\`${lang}`, (block.content.text ?? "").trimEnd(), "```");
        break;
      }
      case "mermaid": {
        lines.push(
          "",
          "```mermaid",
          (block.content.text ?? "").trimEnd(),
          "```"
        );
        break;
      }
      case "equation": {
        lines.push("", "$$", (block.content.text ?? "").trimEnd(), "$$");
        break;
      }
      case "table": {
        const tbl = serializeTableDataToMarkdown(block);
        if (tbl.trim().length > 0) {
          lines.push("", tbl);
        }
        break;
      }
      case "file": {
        const fileName =
          block.style.fileName ??
          block.content.fileName ??
          block.content.text ??
          "attachment";
        const assetId = block.style.assetId ?? block.content.assetId ?? "";
        lines.push("", `[📎 ${fileName}](asset://${assetId})`);
        break;
      }
      case "image": {
        const alt = block.content.imageAlt ?? block.content.imageCaption ?? "image";
        const src = block.content.imageSrc ?? "";
        const caption = block.content.imageCaption ?? "";
        lines.push("", caption ? `![${alt}](${src} "${caption}")` : `![${alt}](${src})`);
        break;
      }
      case "divider": {
        const weight = block.style.lineWeight ?? "regular";
        const dividerStr =
          weight === "extralight"
            ? "..-"
            : weight === "light"
            ? ".--"
            : weight === "strong"
            ? "=--"
            : "---";
        lines.push("", dividerStr);
        break;
      }
      case "pagebreak": {
        lines.push("", "===");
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

export function isSafeCssColor(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return false;
  if (/[;{}<>'"\\]/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower.includes("url(") || lower.includes("expression(")) return false;
  if (lower.startsWith("#")) {
    return /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(lower);
  }
  if (/^(?:rgba?|hsla?)\([0-9a-z.,%\s-]+\)$/.test(lower)) {
    return true;
  }
  if (/^var\(--[a-z0-9_-]+\)$/.test(lower)) {
    return true;
  }
  return /^[a-z]+$/i.test(trimmed);
}

function parseInlineMarkdownToLocal(raw: string): {
  text: string;
  inlineContent?: JSONContent[];
} {
  const nodes: JSONContent[] = [];
  let plain = "";

  const pushText = (seg: string, marks: NonNullable<JSONContent["marks"]>) => {
    if (!seg) return;
    plain += seg;
    const prev = nodes[nodes.length - 1];
    if (
      prev &&
      prev.type === "text" &&
      JSON.stringify(prev.marks ?? []) === JSON.stringify(marks)
    ) {
      prev.text = `${prev.text ?? ""}${seg}`;
      return;
    }
    if (marks.length === 0) {
      nodes.push({ type: "text", text: seg });
    } else {
      nodes.push({ type: "text", text: seg, marks });
    }
  };

  const walk = (
    input: string,
    marks: NonNullable<JSONContent["marks"]>
  ): void => {
    let i = 0;
    let buf = "";
    const flush = () => {
      if (buf) {
        pushText(buf, marks);
        buf = "";
      }
    };

    while (i < input.length) {
      const rest = input.slice(i);
      const ch = input[i] ?? "";

      if (ch === "`") {
        const end = rest.indexOf("`", 1);
        if (end > 1) {
          flush();
          const codeTxt = rest.slice(1, end);
          pushText(codeTxt, [...marks, { type: "code" }]);
          i += end + 1;
          continue;
        }
      }

      if (rest.startsWith("<u>")) {
        const end = rest.indexOf("</u>", 3);
        if (end !== -1) {
          flush();
          walk(rest.slice(3, end), [...marks, { type: "underline" }]);
          i += end + 4;
          continue;
        }
      }

      const markMatch = /^<mark([^>]*)>([\s\S]*?)<\/mark>/i.exec(rest);
      if (markMatch) {
        flush();
        const attrsStr = markMatch[1] ?? "";
        const colorMatch =
          /(?:background-color|background|data-color)\s*[:=]\s*["']?([^;"'>]+)/i.exec(
            attrsStr
          );
        const rawColor = colorMatch?.[1]?.trim() ?? "";
        const color = isSafeCssColor(rawColor)
          ? rawColor
          : DEFAULT_HIGHLIGHT_COLOR;
        walk(markMatch[2] ?? "", [
          ...marks,
          { type: "highlight", attrs: { color } },
        ]);
        i += markMatch[0].length;
        continue;
      }

      const spanMatch =
        /^<span[^>]*style\s*=\s*["'][^"']*color\s*:\s*([^;"']+)[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(
          rest
        );
      if (spanMatch && isSafeCssColor((spanMatch[1] ?? "").trim())) {
        flush();
        const color = (spanMatch[1] ?? "").trim();
        walk(spanMatch[2] ?? "", [
          ...marks,
          { type: "textStyle", attrs: { color } },
        ]);
        i += spanMatch[0].length;
        continue;
      }

      const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
      if (linkMatch) {
        flush();
        walk(linkMatch[1] ?? "", [
          ...marks,
          { type: "link", attrs: { href: linkMatch[2] ?? "" } },
        ]);
        i += linkMatch[0].length;
        continue;
      }

      if (rest.startsWith("***")) {
        const end = rest.indexOf("***", 3);
        if (end > 3 && rest.slice(3, end).trim().length > 0) {
          flush();
          walk(rest.slice(3, end), [
            ...marks,
            { type: "bold" },
            { type: "italic" },
          ]);
          i += end + 3;
          continue;
        }
      }

      if (rest.startsWith("**")) {
        const end = rest.indexOf("**", 2);
        if (end > 2) {
          flush();
          walk(rest.slice(2, end), [...marks, { type: "bold" }]);
          i += end + 2;
          continue;
        }
      }

      if (rest.startsWith("~~")) {
        const end = rest.indexOf("~~", 2);
        if (end > 2) {
          flush();
          walk(rest.slice(2, end), [...marks, { type: "strike" }]);
          i += end + 2;
          continue;
        }
      }

      if (rest.startsWith("==")) {
        const end = rest.indexOf("==", 2);
        if (end > 2) {
          flush();
          walk(rest.slice(2, end), [
            ...marks,
            { type: "highlight", attrs: { color: DEFAULT_HIGHLIGHT_COLOR } },
          ]);
          i += end + 2;
          continue;
        }
      }

      if (rest.startsWith("::")) {
        const prevCh = i > 0 ? (input[i - 1] ?? "") : "";
        const prevAlnumOrColon = /^[A-Za-z0-9:]$/.test(prevCh);
        if (!prevAlnumOrColon) {
          const end = rest.indexOf("::", 2);
          if (end > 2) {
            const inner = rest.slice(2, end);
            const nextCh = rest[end + 2] ?? "";
            const nextAlnumOrColon = /^[A-Za-z0-9:]$/.test(nextCh);
            if (
              inner.trim().length > 0 &&
              !inner.startsWith(" ") &&
              !inner.endsWith(" ") &&
              !inner.includes("\n") &&
              !nextAlnumOrColon
            ) {
              flush();
              walk(inner, [
                ...marks,
                { type: "highlight", attrs: { color: DEFAULT_HIGHLIGHT_COLOR } },
              ]);
              i += end + 2;
              continue;
            }
          }
        }
      }

      if (ch === "*") {
        const end = rest.indexOf("*", 1);
        if (end > 1 && !rest.slice(1, end).startsWith(" ")) {
          flush();
          walk(rest.slice(1, end), [...marks, { type: "italic" }]);
          i += end + 1;
          continue;
        }
      }

      if (ch === "@") {
        const prevCh = i > 0 ? (input[i - 1] ?? "") : "";
        const prevOk =
          i === 0 || /^[\s(\[{（【「『《<"'“‘,:;，、；：]$/.test(prevCh);
        if (prevOk) {
          const dateMatch = /^@(\d{4})-(\d{2})-(\d{2})/.exec(rest);
          if (dateMatch) {
            const month = Number(dateMatch[2]);
            const day = Number(dateMatch[3]);
            const after = rest.slice(11);
            const nextCh = after[0] ?? "";
            const followerOk =
              after.length === 0 ||
              (nextCh === "."
                ? after.length === 1 || !/[\p{L}\p{N}]/u.test(after[1] ?? "")
                : /^[\s,;:!?\)\]\}>"'”’，。；：！？）】」』》、]$/.test(
                    nextCh
                  ));
            if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && followerOk) {
              flush();
              const dateStr = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
              plain += `@${dateStr}`;
              nodes.push({
                type: "dateBadge",
                attrs: { date: dateStr, label: dateStr },
              });
              i += 11;
              continue;
            }
          }
        }
      }

      buf += ch;
      i += 1;
    }
    flush();
  };

  walk(raw, []);
  return nodes.length > 0 &&
    nodes.some((n) => n.type !== "text" || (n.marks?.length ?? 0) > 0)
    ? { text: plain, inlineContent: nodes }
    : { text: plain };
}

function isMarkdownTableLine(trimmed: string): boolean {
  return trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length >= 3;
}

function splitMarkdownTableCells(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) {
    inner = inner.slice(1);
  }
  if (inner.endsWith("|")) {
    let backslashes = 0;
    for (let k = inner.length - 2; k >= 0 && inner[k] === "\\"; k -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) {
      inner = inner.slice(0, -1);
    }
  }

  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? "";
    if (ch === "\\" && inner[i + 1] === "\\") {
      current += "\\";
      i += 1;
      continue;
    }
    if (ch === "\\" && inner[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparatorAligns(
  line: string
): BlockAlignment[] | null {
  const cells = splitMarkdownTableCells(line);
  if (cells.length === 0) return null;
  const aligns: BlockAlignment[] = [];
  for (const cell of cells) {
    const trimmedCell = cell.trim();
    if (!/^\s*:?-{2,}:?\s*$/.test(trimmedCell)) return null;
    if (trimmedCell.startsWith(":") && trimmedCell.endsWith(":")) {
      aligns.push("center");
    } else if (trimmedCell.endsWith(":")) {
      aligns.push("right");
    } else {
      aligns.push("left");
    }
  }
  return aligns;
}

function blockInlineNodesOrText(block: Block): JSONContent[] {
  if (block.content.inlineContent && block.content.inlineContent.length > 0) {
    return block.content.inlineContent;
  }
  const txt = block.content.text ?? "";
  return txt ? [{ type: "text", text: txt }] : [];
}

function localBlocksToTiptapNodes(blocks: Block[]): JSONContent[] {
  const nodes: JSONContent[] = [];
  let idx = 0;
  while (idx < blocks.length) {
    const blk = blocks[idx];
    if (!blk) {
      idx += 1;
      continue;
    }
    if (blk.type === "bullet") {
      const items: JSONContent[] = [];
      while (idx < blocks.length && blocks[idx]?.type === "bullet") {
        const cur = blocks[idx]!;
        items.push({
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: blockInlineNodesOrText(cur),
            },
          ],
        });
        idx += 1;
      }
      nodes.push({ type: "bulletList", content: items });
      continue;
    }
    if (blk.type === "numbered") {
      const items: JSONContent[] = [];
      while (idx < blocks.length && blocks[idx]?.type === "numbered") {
        const cur = blocks[idx]!;
        items.push({
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: blockInlineNodesOrText(cur),
            },
          ],
        });
        idx += 1;
      }
      nodes.push({ type: "orderedList", content: items });
      continue;
    }
    if (blk.type === "todo") {
      const items: JSONContent[] = [];
      while (idx < blocks.length && blocks[idx]?.type === "todo") {
        const cur = blocks[idx]!;
        const todoState = cur.style.todoState ?? cur.content.todoState;
        items.push({
          type: "taskItem",
          attrs: {
            checked: Boolean(cur.content.checked),
            ...(todoState === "cancelled" ? { todoState: "cancelled" } : {}),
          },
          content: [
            {
              type: "paragraph",
              content: blockInlineNodesOrText(cur),
            },
          ],
        });
        idx += 1;
      }
      nodes.push({ type: "taskList", content: items });
      continue;
    }
    if (blk.type === "heading") {
      const level =
        blk.style.hierarchy === "title"
          ? 1
          : blk.style.hierarchy === "subtitle"
          ? 2
          : 3;
      nodes.push({
        type: "heading",
        attrs: { level },
        content: blockInlineNodesOrText(blk),
      });
      idx += 1;
      continue;
    }
    if (blk.type === "quote" || blk.type === "callout") {
      nodes.push({
        type: "blockquote",
        content: [
          {
            type: "paragraph",
            content: blockInlineNodesOrText(blk),
          },
        ],
      });
      idx += 1;
      continue;
    }
    if (blk.type === "code" || blk.type === "mermaid") {
      const lang = blk.content.language || "plaintext";
      const txt = blk.content.text ?? "";
      nodes.push({
        type: "codeBlock",
        attrs: { language: lang },
        content: txt ? [{ type: "text", text: txt }] : [],
      });
      idx += 1;
      continue;
    }
    nodes.push({
      type: "paragraph",
      content: blockInlineNodesOrText(blk),
    });
    idx += 1;
  }
  return nodes;
}

/**
 * Parses Markdown content into structured `Block[]` for browser-mode fallback import.
 */
export function parseMarkdownToLocalBlocks(
  pageId: string,
  markdown: string,
  stripLeadingTitle?: string
): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let checkedFirstHeading = false;

  const pushBlock = (
    type: Block["type"],
    content: Block["content"],
    stylePatch?: Partial<BlockStyleConfig>
  ) => {
    checkedFirstHeading = true;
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
      checkedFirstHeading = true;
      if (!inCodeFence) {
        inCodeFence = true;
        codeLang = trimmed.slice(3).trim();
        codeLines = [];
      } else {
        if (codeLang.toLowerCase() === "mermaid") {
          pushBlock(
            "mermaid",
            { text: codeLines.join("\n"), language: "mermaid" },
            { hierarchy: "caption", decoration: "block", align: "center" }
          );
        } else {
          pushBlock(
            "code",
            { text: codeLines.join("\n"), language: codeLang || "plaintext" },
            { decoration: "block", color: "gray" }
          );
        }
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

    // Equation block (`$$ ... $$`)
    if (trimmed.startsWith("$$")) {
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        pushBlock(
          "equation",
          { text: trimmed.slice(2, -2).trim() },
          { decoration: "block", align: "center" }
        );
        continue;
      }
      const eqLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) eqLines.push(firstRest);
      i += 1;
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        if (cur === "$$") {
          break;
        }
        if (cur.endsWith("$$")) {
          const prefix = cur.slice(0, -2).trim();
          if (prefix) eqLines.push(prefix);
          break;
        }
        eqLines.push(lines[i] ?? "");
        i += 1;
      }
      pushBlock(
        "equation",
        { text: eqLines.join("\n").trim() },
        { decoration: "block", align: "center" }
      );
      continue;
    }

    // Page break (`===`)
    if (/^={3,}$/.test(trimmed)) {
      pushBlock("pagebreak", { text: "===" });
      continue;
    }

    // Divider (`..-`, `.--`, `=--`, `---`, `***`, `___`)
    let dividerWeight: DividerLineWeight | null = null;
    if (trimmed === "..-") dividerWeight = "extralight";
    else if (trimmed === ".--") dividerWeight = "light";
    else if (trimmed === "=--") dividerWeight = "strong";
    else if (/^([-*_])\1{2,}$/.test(trimmed)) dividerWeight = "regular";
    if (dividerWeight) {
      pushBlock("divider", { text: "" }, { lineWeight: dividerWeight });
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 2;
      const parsed = parseInlineMarkdownToLocal((headingMatch[2] ?? "").trim());
      if (!checkedFirstHeading && level === 1 && stripLeadingTitle) {
        checkedFirstHeading = true;
        if (
          parsed.text.trim().toLowerCase() ===
          stripLeadingTitle.trim().toLowerCase()
        ) {
          continue;
        }
      }
      checkedFirstHeading = true;
      pushBlock("heading", parsed, {
        hierarchy: level === 1 ? "title" : level === 2 ? "subtitle" : "heading",
      });
      continue;
    }

    checkedFirstHeading = true;

    // File attachment (`[📎 name](asset://id)` or `craft-asset://id`)
    const fileMatch = /^\[(?:📎\s*)?([^\]]+)\]\((?:asset|craft-asset):\/\/([^)\s]+)\)$/.exec(
      trimmed
    );
    if (fileMatch) {
      const fileName = (fileMatch[1] ?? "attachment").trim();
      const assetId = (fileMatch[2] ?? "").trim();
      pushBlock(
        "file",
        { text: fileName, fileName, assetId },
        { decoration: "block", fileName, assetId }
      );
      continue;
    }

    // Image (`![alt](url)` or `![alt](url "caption")`)
    const imageMatch = /^!\[([^\]]*)\]\((.+)\)$/.exec(trimmed);
    if (imageMatch) {
      const alt = (imageMatch[1] ?? "").trim();
      const inside = (imageMatch[2] ?? "").trim();
      if (inside.length > 0) {
        let imageSrc = inside;
        let imageCaption = "";
        const quoteIdx = inside.indexOf('"');
        if (quoteIdx !== -1) {
          imageSrc = inside.slice(0, quoteIdx).trim();
          imageCaption = inside
            .slice(quoteIdx + 1)
            .replace(/"$/, "")
            .trim();
        }
        if (imageSrc.length > 0) {
          pushBlock("image", {
            text: imageCaption || alt || "图片块",
            imageAlt: alt,
            imageSrc,
            ...(imageCaption ? { imageCaption } : {}),
            imageWidth: "standard",
          });
          continue;
        }
      }
    }

    // Todo (`- [ ]`, `- [x]`, `- [-]`, `+ [ ]`, `+ [x]`, `+ [-]`, incl. empty tasks)
    const todoMatch = /^[-*+]\s+\[([ xX-])\](?:\s+(.*))?$/.exec(trimmed);
    if (todoMatch) {
      const marker = (todoMatch[1] ?? " ").toLowerCase();
      const todoState: TodoState =
        marker === "-" ? "cancelled" : marker === "x" ? "done" : "open";
      const parsed = parseInlineMarkdownToLocal((todoMatch[2] ?? "").trim());
      pushBlock(
        "todo",
        {
          ...parsed,
          checked: todoState === "done",
          todoState,
        },
        {
          listStyle: "todo",
          todoState,
          color:
            todoState === "done"
              ? "emerald"
              : todoState === "cancelled"
              ? "gray"
              : "default",
        }
      );
      continue;
    }

    // Toggle (`+ ...`, MUST be matched before bullet!)
    const toggleMatch = /^\+\s+(.+)$/.exec(trimmed);
    if (toggleMatch) {
      const parsed = parseInlineMarkdownToLocal((toggleMatch[1] ?? "").trim());
      const indentedLines: string[] = [];
      while (i + 1 < lines.length) {
        const nextRaw = lines[i + 1] ?? "";
        if (nextRaw.startsWith("  ")) {
          indentedLines.push(nextRaw.slice(2));
          i += 1;
        } else if (nextRaw.startsWith("\t")) {
          indentedLines.push(nextRaw.slice(1));
          i += 1;
        } else {
          break;
        }
      }
      let secondaryText: string | undefined;
      if (indentedLines.some((line) => line.trim().length > 0)) {
        const innerMd = indentedLines.join("\n");
        const innerBlocks = parseMarkdownToLocalBlocks(pageId, innerMd);
        const bodyNodes = localBlocksToTiptapNodes(innerBlocks);
        if (bodyNodes.length > 0) {
          secondaryText = JSON.stringify(bodyNodes);
        }
      }
      pushBlock(
        "toggle",
        secondaryText ? { ...parsed, secondaryText } : parsed,
        { listStyle: "toggle", toggleOpen: true }
      );
      continue;
    }

    // Bullet (`- `, `* `, `• `)
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      const parsed = parseInlineMarkdownToLocal((bulletMatch[1] ?? "").trim());
      pushBlock("bullet", parsed, { listStyle: "bullet" });
      continue;
    }

    // Numbered (`1. `)
    const numberedMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (numberedMatch) {
      const parsed = parseInlineMarkdownToLocal(
        (numberedMatch[1] ?? "").trim()
      );
      pushBlock("numbered", parsed, { listStyle: "numbered" });
      continue;
    }

    // GFM Table (`| A | B |`)
    if (isMarkdownTableLine(trimmed)) {
      const tblLines: string[] = [trimmed];
      while (
        i + 1 < lines.length &&
        isMarkdownTableLine((lines[i + 1] ?? "").trim())
      ) {
        i += 1;
        tblLines.push((lines[i] ?? "").trim());
      }
      let hasHeaderRow = false;
      let alignments: BlockAlignment[] = [];
      const dataRows: string[][] = [];
      for (let r = 0; r < tblLines.length; r += 1) {
        const line = tblLines[r] ?? "";
        if (r === 1) {
          const aligns = parseTableSeparatorAligns(line);
          if (aligns) {
            hasHeaderRow = true;
            alignments = aligns;
            continue;
          }
        }
        dataRows.push(splitMarkdownTableCells(line));
      }
      const colCount = Math.max(
        1,
        alignments.length,
        ...dataRows.map((r) => r.length)
      );
      const tableRows: TableCellData[][] = dataRows.map((row) =>
        Array.from({ length: colCount }, (_, cIdx) => ({
          text: row[cIdx] ?? "",
          align: alignments[cIdx] ?? "left",
        }))
      );
      const tableData: TableBlockData = {
        rows: tableRows,
        hasHeaderRow,
        hasHeaderColumn: false,
        alternatingRows: true,
      };
      pushBlock(
        "table",
        { text: tblLines.join("\n"), tableData },
        { decoration: "block", tableData }
      );
      continue;
    }

    // Quote
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      const parsed = parseInlineMarkdownToLocal((quoteMatch[1] ?? "").trim());
      pushBlock("quote", parsed, { decoration: "focus", color: "blue" });
      continue;
    }

    // Paragraph text
    const parsed = parseInlineMarkdownToLocal(trimmed);
    pushBlock("text", parsed);
  }

  if (inCodeFence && codeLines.length > 0) {
    if (codeLang.toLowerCase() === "mermaid") {
      pushBlock(
        "mermaid",
        { text: codeLines.join("\n"), language: "mermaid" },
        { hierarchy: "caption", decoration: "block", align: "center" }
      );
    } else {
      pushBlock(
        "code",
        { text: codeLines.join("\n"), language: codeLang || "plaintext" },
        { decoration: "block", color: "gray" }
      );
    }
  }

  if (blocks.length === 0) {
    pushBlock("text", { text: "" });
  }

  return blocks;
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeRasterDataImageUrl(lower: string): boolean {
  return /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,/.test(lower);
}

export function sanitizeExportUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("mailto:") ||
    isSafeRasterDataImageUrl(lower) ||
    lower.startsWith("asset://") ||
    lower.startsWith("craft-asset://") ||
    lower.startsWith("#") ||
    lower.startsWith("/")
  ) {
    return trimmed;
  }
  return null;
}

function sanitizeExportLinkUrl(raw: string): string | null {
  const safe = sanitizeExportUrl(raw);
  if (!safe || safe.toLowerCase().startsWith("data:")) {
    return null;
  }
  return safe;
}

function renderInlineContentToHtml(content: BlockContent): string {
  if (!content.inlineContent || content.inlineContent.length === 0) {
    return escapeHtmlText(content.text ?? "").replace(/\n/g, "<br/>");
  }
  let html = "";
  for (const node of content.inlineContent) {
    if (node.type === "hardBreak") {
      html += "<br/>";
      continue;
    }
    if (
      node.type === "wikiLink" ||
      node.type === "blockLink" ||
      node.type === "mention"
    ) {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const label = String(attrs.label ?? attrs.text ?? "");
      html += `<span class="craft-wikilink">${escapeHtmlText(label)}</span>`;
      continue;
    }
    if (node.type === "dateBadge") {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const date = String(attrs.date ?? "").trim();
      const label = String(attrs.label ?? "").trim();
      const display = label || date;
      if (display) {
        html += `<span class="craft-date-badge" data-date="${escapeHtmlText(date)}">${escapeHtmlText(display)}</span>`;
      }
      continue;
    }
    if (node.type === "inlineEquation") {
      const attrs = (node.attrs ?? {}) as Record<string, unknown>;
      const latex = String(attrs.latex ?? "").trim();
      if (latex) {
        html += `<code class="craft-inline-equation">${escapeHtmlText(latex)}</code>`;
      }
      continue;
    }
    if (node.type !== "text" || !node.text) continue;
    let piece = escapeHtmlText(node.text);
    for (const mark of node.marks ?? []) {
      const attrs = (mark.attrs ?? {}) as Record<string, unknown>;
      if (mark.type === "code") piece = `<code>${piece}</code>`;
      else if (mark.type === "bold") piece = `<strong>${piece}</strong>`;
      else if (mark.type === "italic") piece = `<em>${piece}</em>`;
      else if (mark.type === "underline") piece = `<u>${piece}</u>`;
      else if (mark.type === "strike") piece = `<del>${piece}</del>`;
      else if (mark.type === "highlight") {
        const rawColor = typeof attrs.color === "string" ? attrs.color : "";
        const c = isSafeCssColor(rawColor) ? rawColor : DEFAULT_HIGHLIGHT_COLOR;
        piece = `<mark style="background-color:${escapeHtmlText(c)}">${piece}</mark>`;
      } else if (
        mark.type === "textStyle" &&
        typeof attrs.color === "string" &&
        isSafeCssColor(attrs.color)
      ) {
        piece = `<span style="color:${escapeHtmlText(attrs.color)}">${piece}</span>`;
      } else if (mark.type === "link" && typeof attrs.href === "string") {
        const safe = sanitizeExportLinkUrl(attrs.href);
        if (safe) {
          piece = `<a href="${escapeHtmlText(safe)}" target="_blank" rel="noopener noreferrer">${piece}</a>`;
        }
      }
    }
    html += piece;
  }
  return html;
}

function renderTiptapNodeInlineHtml(node: Record<string, unknown>): string {
  const arr = node.content;
  if (Array.isArray(arr)) {
    const rendered = renderInlineContentToHtml({
      text: "",
      inlineContent: arr as JSONContent[],
    });
    if (rendered) return rendered;
  }
  const plain = typeof node.text === "string" ? node.text : "";
  return escapeHtmlText(plain).replace(/\n/g, "<br/>");
}

function renderTiptapBodyNodeHtml(node: Record<string, unknown>): string {
  const ntype = typeof node.type === "string" ? node.type : "";
  const content = Array.isArray(node.content)
    ? (node.content as Record<string, unknown>[])
    : [];
  switch (ntype) {
    case "bulletList": {
      const items = content
        .map((item) => {
          const firstChild = Array.isArray(item.content)
            ? (item.content[0] as Record<string, unknown> | undefined)
            : undefined;
          const txt = renderTiptapNodeInlineHtml(firstChild ?? item);
          return txt ? `<li>${txt}</li>` : "";
        })
        .filter(Boolean);
      return items.length > 0 ? `<ul>${items.join("\n")}</ul>` : "";
    }
    case "orderedList": {
      const items = content
        .map((item) => {
          const firstChild = Array.isArray(item.content)
            ? (item.content[0] as Record<string, unknown> | undefined)
            : undefined;
          const txt = renderTiptapNodeInlineHtml(firstChild ?? item);
          return txt ? `<li>${txt}</li>` : "";
        })
        .filter(Boolean);
      return items.length > 0 ? `<ol>${items.join("\n")}</ol>` : "";
    }
    case "taskList": {
      const items = content
        .map((item) => {
          const attrs =
            item.attrs && typeof item.attrs === "object"
              ? (item.attrs as Record<string, unknown>)
              : {};
          const checked = Boolean(attrs.checked);
          const state = checked ? "done" : "open";
          const marker = checked ? "☑" : "☐";
          const firstChild = Array.isArray(item.content)
            ? (item.content[0] as Record<string, unknown> | undefined)
            : undefined;
          const txt = renderTiptapNodeInlineHtml(firstChild ?? item);
          return txt
            ? `<li class="todo-${state}"><span>${marker}</span> <span>${txt}</span></li>`
            : "";
        })
        .filter(Boolean);
      return items.length > 0 ? `<ul>${items.join("\n")}</ul>` : "";
    }
    case "blockquote": {
      const body =
        content.length > 0
          ? content.map(renderTiptapNodeInlineHtml).filter(Boolean).join("<br/>")
          : renderTiptapNodeInlineHtml(node);
      return body ? `<blockquote>${body}</blockquote>` : "";
    }
    case "heading": {
      const attrs =
        node.attrs && typeof node.attrs === "object"
          ? (node.attrs as Record<string, unknown>)
          : {};
      const level = Math.max(1, Math.min(6, Number(attrs.level ?? 3) || 3));
      const body = renderTiptapNodeInlineHtml(node);
      return body ? `<h${level}>${body}</h${level}>` : "";
    }
    case "codeBlock": {
      const attrs =
        node.attrs && typeof node.attrs === "object"
          ? (node.attrs as Record<string, unknown>)
          : {};
      const lang = typeof attrs.language === "string" ? attrs.language : "plaintext";
      const txt = serializeTiptapNodeInline(node);
      return `<pre><code class="language-${escapeHtmlText(lang)}">${escapeHtmlText(txt)}</code></pre>`;
    }
    default: {
      const body = renderTiptapNodeInlineHtml(node);
      return body ? `<p>${body}</p>` : "";
    }
  }
}

function renderToggleSecondaryHtml(secondaryText: string | undefined): string {
  if (!secondaryText || !secondaryText.trim()) return "";
  const trimmed = secondaryText.trim();
  const parts: string[] = [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object") {
            const html = renderTiptapBodyNodeHtml(
              item as Record<string, unknown>
            );
            if (html) parts.push(html);
          }
        }
        return parts.join("\n");
      }
    } catch {
      // Fall through to plain lines
    }
  }
  for (const line of secondaryText.split("\n")) {
    if (line.trim()) parts.push(`<p>${escapeHtmlText(line)}</p>`);
  }
  return parts.join("\n");
}

export function serializeDocumentToHtml(doc: DocumentPage): ExportPayloadDto {
  const title = doc.title.trim() || "未命名文档";
  const safeName =
    title
      .replace(/[\\/:*?"<>|]/g, "-")
      .replace(/\s+/g, " ")
      .slice(0, 80) || "document";

  const bodyParts: string[] = [];
  for (const blk of doc.blocks) {
    const body = renderInlineContentToHtml(blk.content);
    switch (blk.type) {
      case "heading":
        bodyParts.push(
          blk.style.hierarchy === "title" || blk.style.hierarchy === "subtitle"
            ? `<h2>${body}</h2>`
            : `<h3>${body}</h3>`
        );
        break;
      case "todo": {
        const st = resolveTodoState(blk);
        const box = st === "done" ? "☑" : st === "cancelled" ? "☒" : "☐";
        bodyParts.push(
          `<div class="todo-${st}"><span>${box}</span> <span>${body}</span></div>`
        );
        break;
      }
      case "toggle": {
        const innerHtml = renderToggleSecondaryHtml(blk.content.secondaryText);
        bodyParts.push(
          innerHtml
            ? `<details open><summary>${body}</summary><div class="craft-toggle-body">${innerHtml}</div></details>`
            : `<details open><summary>${body}</summary></details>`
        );
        break;
      }
      case "bullet":
        bodyParts.push(`<ul><li>${body}</li></ul>`);
        break;
      case "numbered":
        bodyParts.push(`<ol><li>${body}</li></ol>`);
        break;
      case "quote":
        bodyParts.push(`<blockquote>${body}</blockquote>`);
        break;
      case "callout":
        bodyParts.push(
          `<div class="callout">${escapeHtmlText(blk.content.calloutIcon ?? "💡")} ${body}</div>`
        );
        break;
      case "code":
      case "mermaid":
        bodyParts.push(
          `<pre><code class="language-${escapeHtmlText(blk.content.language ?? (blk.type === "mermaid" ? "mermaid" : "plaintext"))}">${escapeHtmlText(blk.content.text ?? "")}</code></pre>`
        );
        break;
      case "equation":
        bodyParts.push(
          `<div class="equation"><code>${escapeHtmlText(blk.content.text ?? "")}</code></div>`
        );
        break;
      case "table": {
        const td = blk.style.tableData ?? blk.content.tableData;
        if (td && td.rows.length > 0) {
          const rowsHtml = td.rows
            .map((row, rIdx) => {
              const tag = rIdx === 0 && td.hasHeaderRow ? "th" : "td";
              return `<tr>${row
                .map((cell) => {
                  const safeAlign =
                    cell.align === "center" ||
                    cell.align === "right" ||
                    cell.align === "justify"
                      ? cell.align
                      : "left";
                  return `<${tag} style="text-align:${safeAlign}">${escapeHtmlText(cell.text)}</${tag}>`;
                })
                .join("")}</tr>`;
            })
            .join("\n");
          bodyParts.push(`<table>${rowsHtml}</table>`);
        }
        break;
      }
      case "file":
        bodyParts.push(
          `<div class="file">📎 ${escapeHtmlText(blk.style.fileName ?? blk.content.fileName ?? blk.content.text)}</div>`
        );
        break;
      case "image": {
        const safeSrc = sanitizeExportUrl(blk.content.imageSrc ?? "");
        if (safeSrc) {
          bodyParts.push(
            `<figure><img src="${escapeHtmlText(safeSrc)}" alt="${escapeHtmlText(blk.content.imageAlt ?? "image")}" /></figure>`
          );
        }
        break;
      }
      case "divider":
        bodyParts.push("<hr/>");
        break;
      case "pagebreak":
        bodyParts.push('<div class="craft-pagebreak"></div>');
        break;
      default:
        if (body.trim()) bodyParts.push(`<p>${body}</p>`);
        break;
    }
  }

  const content = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtmlText(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; max-width: 760px; margin: 40px auto; padding: 0 24px; line-height: 1.65; color: #1f2225; }
  table { border-collapse: collapse; width: 100%; margin: 16px 0; }
  th, td { border: 1px solid rgba(0,0,0,0.1); padding: 8px 12px; }
  .craft-pagebreak { border-top: 2px dashed rgba(0,0,0,0.12); margin: 28px 0; break-after: page; }
</style>
</head>
<body>
  <h1>${escapeHtmlText(doc.icon)} ${escapeHtmlText(title)}</h1>
  ${doc.subtitle.trim() ? `<p class="subtitle">${escapeHtmlText(doc.subtitle.trim())}</p>` : ""}
  ${bodyParts.join("\n  ")}
</body>
</html>`;

  return {
    pageId: doc.id,
    title,
    filename: `${safeName}.html`,
    mimeType: "text/html;charset=utf-8",
    content,
  };
}

function isDocOrAncestorTrashedLocal(
  docMap: Map<string, DocumentPage>,
  docId: string
): boolean {
  const visited = new Set<string>();
  let cursor: string | null = docId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const doc = docMap.get(cursor);
    if (!doc) return true;
    if (doc.trashed) return true;
    cursor = doc.parentId;
  }
  return false;
}

function resolveRootFolderIdLocal(
  docMap: Map<string, DocumentPage>,
  doc: DocumentPage
): string | null {
  if (doc.folderId) return doc.folderId;
  const visited = new Set<string>([doc.id]);
  let cursor = doc.parentId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const parent = docMap.get(cursor);
    if (!parent) break;
    if (parent.folderId) return parent.folderId;
    cursor = parent.parentId;
  }
  return null;
}

const TAG_PRECEDER_RE = /^[\s()\[\]「」【】（）,;:*_~=，。；：！？]$/;

function scanValidTagsWithOffsets(
  raw: string
): Array<{ tag: string; start: number }> {
  const stripped = raw
    .replace(/`[^`\n]+`/g, (m) => "\uFFFC".repeat(m.length))
    .replace(/https?:\/\/\S+/g, (m) => " ".repeat(m.length));
  const tags: Array<{ tag: string; start: number }> = [];
  const regex =
    /(?:^|[\s()\[\]「」【】（）,;:*_~=，。；：！？])(#([\p{L}\p{N}_/-]+))/gu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stripped)) !== null) {
    const fullWithHash = match[1] ?? "";
    const candidate = match[2] ?? "";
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
    const hashStart = match.index + (match[0].length - fullWithHash.length);
    tags.push({ tag: candidate, start: hashStart });
  }
  return tags;
}

/**
 * Enforces Craft `TagRules/rules.json`:
 * - Supports `#tag` and `#parent/child` (max 1 `/`, no spaces/punctuation/emoji)
 * - Ignores pure numbers (`#123`) and 3/4/6/8-digit CSS hex colors (`#fff`, `#0087FF`)
 * - Strips inline code spans and `http(s)://...` URLs before scanning
 */
export function extractValidTagsFromText(raw: string): string[] {
  return scanValidTagsWithOffsets(raw).map((m) => m.tag);
}

export function extractValidTagsFromBlockContent(content: BlockContent): string[] {
  if (content.inlineContent && content.inlineContent.length > 0) {
    const out: string[] = [];
    let prevChar = "";
    for (const node of content.inlineContent) {
      if (node.type !== "text") {
        prevChar = node.type === "hardBreak" ? "\n" : " ";
        continue;
      }
      if (!node.text) {
        prevChar = "";
        continue;
      }
      const skip = (node.marks ?? []).some(
        (m) => m.type === "code" || m.type === "link"
      );
      if (!skip) {
        for (const hit of scanValidTagsWithOffsets(node.text)) {
          if (
            hit.start === 0 &&
            prevChar !== "" &&
            !TAG_PRECEDER_RE.test(prevChar)
          ) {
            continue;
          }
          out.push(hit.tag);
        }
      }
      prevChar = node.text.slice(-1);
    }
    return out;
  }
  return extractValidTagsFromText(
    [content.text, content.title, content.subtitle].filter(Boolean).join(" ")
  );
}

export function queryLocalTasks(
  documents: DocumentPage[],
  spaceId: string
): TaskItemDto[] {
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const tasks: TaskItemDto[] = [];

  for (const doc of documents) {
    if (doc.spaceId !== spaceId || isDocOrAncestorTrashedLocal(docMap, doc.id)) {
      continue;
    }
    const folderId = resolveRootFolderIdLocal(docMap, doc);
    for (const blk of doc.blocks) {
      if (blk.type !== "todo" && blk.style.listStyle !== "todo") {
        continue;
      }
      const todoState = resolveTodoState(blk);
      tasks.push({
        blockId: blk.id,
        pageId: doc.id,
        pageTitle: doc.title,
        pageIcon: doc.icon,
        folderId,
        spaceId: doc.spaceId,
        text: blk.content.text ?? "",
        todoState,
        scheduleDate:
          blk.style.scheduleDate ?? blk.content.scheduleDate ?? null,
        deadlineDate:
          blk.style.deadlineDate ?? blk.content.deadlineDate ?? null,
        completedAt: blk.style.completedAt ?? blk.content.completedAt ?? null,
        rank: blk.rank,
        updatedAt: blk.updatedAt ?? doc.updatedAtMs ?? 0,
      });
    }
  }

  tasks.sort((a, b) => b.updatedAt - a.updatedAt || (a.rank < b.rank ? -1 : 1));
  return tasks;
}

export function queryLocalTags(
  documents: DocumentPage[],
  spaceId: string
): TagSummaryDto[] {
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const byKey = new Map<
    string,
    { tag: string; occurrences: TagOccurrenceDto[]; blockIds: Set<string> }
  >();

  for (const doc of documents) {
    if (doc.spaceId !== spaceId || isDocOrAncestorTrashedLocal(docMap, doc.id)) {
      continue;
    }

    const docHeaderTags = extractValidTagsFromText(
      `${doc.title} ${doc.subtitle}`
    );
    for (const rawTag of docHeaderTags) {
      const key = rawTag.toLowerCase();
      const entry = byKey.get(key) ?? {
        tag: rawTag,
        occurrences: [],
        blockIds: new Set<string>(),
      };
      if (!entry.blockIds.has(doc.id)) {
        entry.blockIds.add(doc.id);
        entry.occurrences.push({
          blockId: doc.id,
          pageId: doc.id,
          pageTitle: doc.title,
          pageIcon: doc.icon,
          snippet: doc.title.slice(0, 120),
          updatedAt: doc.updatedAtMs ?? 0,
        });
      }
      byKey.set(key, entry);
    }

    for (const blk of doc.blocks) {
      if (
        blk.type === "code" ||
        blk.type === "divider" ||
        blk.type === "image" ||
        blk.type === "file" ||
        blk.type === "mermaid" ||
        blk.type === "equation"
      ) {
        continue;
      }
      const tags = extractValidTagsFromBlockContent(blk.content);
      for (const rawTag of tags) {
        const key = rawTag.toLowerCase();
        const entry = byKey.get(key) ?? {
          tag: rawTag,
          occurrences: [],
          blockIds: new Set<string>(),
        };
        if (!entry.blockIds.has(blk.id)) {
          entry.blockIds.add(blk.id);
          entry.occurrences.push({
            blockId: blk.id,
            pageId: doc.id,
            pageTitle: doc.title,
            pageIcon: doc.icon,
            snippet: (blk.content.text ?? "").slice(0, 120),
            updatedAt: blk.updatedAt ?? doc.updatedAtMs ?? 0,
          });
        }
        byKey.set(key, entry);
      }
    }
  }

  return Array.from(byKey.values())
    .map((entry) => {
      const slashIdx = entry.tag.indexOf("/");
      return {
        tag: entry.tag,
        parentTag: slashIdx > 0 ? entry.tag.slice(0, slashIdx) : null,
        count: entry.occurrences.length,
        occurrences: entry.occurrences,
      };
    })
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function queryLocalBacklinks(
  documents: DocumentPage[],
  targetBlockId: string
): BacklinkDto[] {
  const cleanTarget = targetBlockId.trim();
  if (!cleanTarget) return [];
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const targetDoc = docMap.get(cleanTarget);
  const targetTitleLower = targetDoc?.title.trim().toLowerCase() ?? "";

  const out: BacklinkDto[] = [];
  const seen = new Set<string>();

  for (const doc of documents) {
    if (isDocOrAncestorTrashedLocal(docMap, doc.id)) continue;

    for (const blk of doc.blocks) {
      if (blk.id === cleanTarget) continue;
      let matchedType: string | null = null;
      let matchedLabel = cleanTarget;

      for (const node of blk.content.inlineContent ?? []) {
        if (
          node.type === "wikiLink" ||
          node.type === "blockLink" ||
          node.type === "mention"
        ) {
          const attrs = (node.attrs ?? {}) as Record<string, unknown>;
          const tid = String(
            attrs.targetId ?? attrs.blockId ?? attrs.id ?? ""
          ).trim();
          if (tid === cleanTarget) {
            matchedType = node.type === "mention" ? "mention" : "wikilink";
            matchedLabel = String(attrs.label ?? attrs.text ?? cleanTarget);
            break;
          }
        }
        for (const mark of node.marks ?? []) {
          if (mark.type === "link") {
            const href = String(
              (mark.attrs as Record<string, unknown> | undefined)?.href ?? ""
            );
            if (
              href === `craft://block/${cleanTarget}` ||
              href === `craftdocs://open?blockId=${cleanTarget}`
            ) {
              matchedType = "deeplink";
              matchedLabel = node.text ?? cleanTarget;
              break;
            }
            if (href === `#block:${cleanTarget}`) {
              matchedType = "inline_link";
              matchedLabel = node.text ?? cleanTarget;
              break;
            }
          }
        }
        if (matchedType) break;
      }

      if (!matchedType) {
        const text = blk.content.text ?? "";
        if (
          text.includes(`craft://block/${cleanTarget}`) ||
          text.includes(`craftdocs://open?blockId=${cleanTarget}`)
        ) {
          matchedType = "deeplink";
        } else if (text.includes(`@block:${cleanTarget}`)) {
          matchedType = "mention";
        } else {
          const wikiRegex = /\[\[([^\]\n]+)\]\]/g;
          let m: RegExpExecArray | null;
          while ((m = wikiRegex.exec(text)) !== null) {
            const inside = (m[1] ?? "").trim();
            const [leftRaw, rightRaw] = inside.split("|");
            const left = (leftRaw ?? "").trim();
            if (
              left === cleanTarget ||
              (targetTitleLower && left.toLowerCase() === targetTitleLower)
            ) {
              matchedType = "wikilink";
              matchedLabel = (rightRaw ?? left).trim();
              break;
            }
          }
        }
      }

      if (matchedType) {
        const key = `${blk.id}:${matchedType}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: `lnk-${blk.id}-${cleanTarget}`,
          sourceBlockId: blk.id,
          sourcePageId: doc.id,
          sourcePageTitle: doc.title,
          sourcePageIcon: doc.icon,
          targetBlockId: cleanTarget,
          linkType: matchedType,
          label: matchedLabel,
          snippet: (blk.content.text ?? "").slice(0, 120),
          createdAt: blk.updatedAt ?? doc.updatedAtMs ?? Date.now(),
        });
      }
    }
  }

  return out.sort((a, b) => b.createdAt - a.createdAt);
}

const fallbackAssetStore = new Map<string, AssetDataDto>();

export function saveLocalAssetFallback(input: {
  spaceId: string;
  filename: string;
  mimeType: string;
  base64Data: string;
}): AssetDto {
  const cleanB64 = input.base64Data
    .trim()
    .replace(/^(?:data:[^;]*(?:;[^;,=]+=[^;,]+)*;base64,)/i, "")
    .replace(/\s+/g, "");
  if (cleanB64.length % 4 !== 0) {
    throw new Error("Invalid base64 length");
  }
  const padLen = cleanB64.endsWith("==") ? 2 : cleanB64.endsWith("=") ? 1 : 0;
  const approxBytes = Math.max(0, (cleanB64.length / 4) * 3 - padLen);
  if (approxBytes > 20 * 1024 * 1024) {
    throw new Error("Asset exceeds 20 MiB limit");
  }
  if (cleanB64.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64)) {
    throw new Error("Invalid base64 payload");
  }
  const safeName =
    input.filename
      .split(/[/\\]/)
      .pop()
      ?.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/\.{2,}/g, "_")
      .trim() || "attachment.bin";
  const id = createBlockId("asset");
  const relPath = `${id}_${safeName}`;
  const createdAt = Date.now();
  const mimeType = input.mimeType.trim() || "application/octet-stream";
  const record: AssetDataDto = {
    id,
    spaceId: input.spaceId,
    filename: safeName,
    mimeType,
    byteSize: approxBytes,
    relPath,
    createdAt,
    base64Data: cleanB64,
    dataUrl: `data:${mimeType};base64,${cleanB64}`,
  };
  fallbackAssetStore.set(id, record);
  return {
    id: record.id,
    spaceId: record.spaceId,
    filename: record.filename,
    mimeType: record.mimeType,
    byteSize: record.byteSize,
    relPath: record.relPath,
    createdAt: record.createdAt,
  };
}

export function readLocalAssetFallback(assetId: string): AssetDataDto | null {
  return fallbackAssetStore.get(assetId.trim()) ?? null;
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
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseIsoDateParts(isoDate: string): {
  year: number;
  month: number;
  day: number;
} {
  const [yRaw, mRaw, dRaw] = isoDate.split("-");
  const year = Number(yRaw) || new Date().getFullYear();
  const month = Number(mRaw) || 1;
  const day = Number(dRaw) || 1;
  return { year, month, day };
}

export function formatCnMonthDay(isoDate: string): string {
  const { month, day } = parseIsoDateParts(isoDate);
  return `${month}月${day}日`;
}

function extractExplicitYears(text: string): string[] {
  return Array.from(
    text.matchAll(/(?:^|\D)(20\d{2})(?=\D|$)/g),
    (m) => m[1] ?? ""
  ).filter((y) => y.length === 4);
}

function extractIdYears(id: string): string[] {
  return Array.from(
    id.matchAll(/(?:^|[^0-9a-zA-Z])(20\d{2})(?=[^0-9a-zA-Z]|$)/g),
    (m) => m[1] ?? ""
  ).filter((y) => y.length === 4);
}

function extractLeadingOrDateYear(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fullDateMatch = trimmed.match(
    /(?:^|\D)(20\d{2})\s*(?:年|[-\/.])\s*\d{1,2}\s*(?:月|[-\/.])\s*\d{1,2}(?=\D|$)/
  );
  if (fullDateMatch?.[1]) return fullDateMatch[1];
  const leadingMatch = trimmed.match(/^(20\d{2})(?=\D|$)/);
  if (leadingMatch?.[1]) return leadingMatch[1];
  return null;
}

type DailyYearMatchKind = "explicit" | "updatedAt" | "legacySeed" | "reject";

function classifyDailyNoteYearMatch(
  doc: DocumentPage,
  year: number,
  yearStr: string
): DailyYearMatchKind {
  const idYears = extractIdYears(doc.id);
  if (idYears.length > 0) {
    return idYears.every((y) => y === yearStr) ? "explicit" : "reject";
  }

  const dailyDateYears = extractExplicitYears(doc.dailyDate ?? "");
  if (dailyDateYears.length > 0) {
    return dailyDateYears.every((y) => y === yearStr) ? "explicit" : "reject";
  }

  const subtitleLeadingOrDateYear = extractLeadingOrDateYear(doc.subtitle);
  if (subtitleLeadingOrDateYear !== null) {
    return subtitleLeadingOrDateYear === yearStr ? "explicit" : "reject";
  }

  const titleLeadingOrDateYear = extractLeadingOrDateYear(doc.title);
  if (titleLeadingOrDateYear !== null) {
    return titleLeadingOrDateYear === yearStr ? "explicit" : "reject";
  }

  const subtitleYears = extractExplicitYears(doc.subtitle);
  if (subtitleYears.length > 0) {
    return subtitleYears.every((y) => y === yearStr) ? "explicit" : "reject";
  }

  if (doc.updatedAtMs !== undefined) {
    return new Date(doc.updatedAtMs).getFullYear() === year
      ? "updatedAt"
      : "reject";
  }

  return year === new Date().getFullYear() ? "legacySeed" : "reject";
}

export function findDailyNoteForDate(
  documents: DocumentPage[],
  spaceId: string,
  isoDate: string
): DocumentPage | null {
  const { year } = parseIsoDateParts(isoDate);
  const yearStr = String(year);
  const cnLabel = formatCnMonthDay(isoDate);
  const preferredId =
    spaceId === "space-personal"
      ? `doc-daily-${isoDate}`
      : `doc-daily-${isoDate}-${spaceId}`;

  const candidates = documents.filter(
    (d) => d.spaceId === spaceId && !d.isCardSubpage && !d.trashed
  );

  const byExactId = candidates.find(
    (d) =>
      d.id === preferredId ||
      d.id === `doc-daily-${isoDate}` ||
      d.dailyDate === isoDate
  );
  if (byExactId) return byExactId;

  const matchingCn = candidates.filter(
    (d) =>
      d.dailyDate === cnLabel || d.dailyDate === `${yearStr}年${cnLabel}`
  );
  if (matchingCn.length === 0) return null;

  const classified = matchingCn
    .map((doc) => ({
      doc,
      kind: classifyDailyNoteYearMatch(doc, year, yearStr),
    }))
    .filter((item) => item.kind !== "reject");

  return (
    classified.find((item) => item.kind === "explicit")?.doc ??
    classified.find((item) => item.kind === "updatedAt")?.doc ??
    classified.find((item) => item.kind === "legacySeed")?.doc ??
    null
  );
}
