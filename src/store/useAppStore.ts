import { create } from "zustand";
import {
  applyBlockStylePatchToEditor,
  getActiveEditorForDoc,
  patchCardNodeInEditor,
  replaceBlockWithCardInEditor,
  replaceEditorBlocksRemotely,
  type ConvertedCardInfo,
} from "@/lib/editorBridge";
import { createBlockId, generateRankBetween } from "@/lib/fractionalRank";
import {
  clearPersistedSnapshotsForIds,
  hydrateWorkspaceDocuments,
  parseMarkdownToLocalBlocks,
  persistContainerImmediately,
  persistPermanentDeleteImmediately,
  persistTrashStateImmediately,
  reconcileRemoteWorkspaceTree,
  scheduleDebouncedBlocksSave,
  scheduleDebouncedPageMetaSave,
  serializeDocumentToMarkdown,
} from "@/lib/persistence";
import { CARD_COVER_THEMES } from "@/lib/stylePresets";
import {
  invokeCreateFolder,
  invokeCreateSpace,
  invokeDeleteFolder,
  invokeEmptyTrash,
  invokeExportPageMarkdown,
  invokeGetAgentServerStatus,
  invokeGetWorkspaceTree,
  invokeImportMarkdownPage,
  invokeMovePageToFolder,
  invokeUpdateAgentAuthConfig,
  invokeUpdateFolder,
  isTauriRuntime,
  type AgentServerStatusDto,
  type BlocksChangedEventPayload,
  type UpdateMcpAuthPayload,
} from "@/lib/tauri";
import {
  INITIAL_DOCUMENTS,
  INITIAL_FOLDERS,
  INITIAL_SPACES,
} from "@/mocks/seedData";
import type {
  Block,
  BlockColorId,
  BlockStyleConfig,
  BlockType,
  CardCoverTheme,
  DocumentPage,
  FolderNode,
  KnowledgeSpace,
  PageStyleConfig,
  SaveStatus,
  SidebarSelection,
  ThemeMode,
  ViewMode,
} from "@/types/block";

export interface NavigationSnapshot {
  spaceId: string;
  sidebarSelection: SidebarSelection;
  viewMode: ViewMode;
  activeDocumentId: string | null;
}

export interface FocusedSearchTarget {
  pageId: string;
  blockId: string;
  query: string;
  nonce: number;
}

export interface AgentSyncBanner {
  summary: string;
  timestamp: number;
  nonce: number;
}

export interface ToastNotification {
  message: string;
  nonce: number;
}

const SPACE_GRADIENTS = [
  "linear-gradient(135deg, #0087FF 0%, #5856D6 100%)",
  "linear-gradient(135deg, #10B981 0%, #0EA5E9 100%)",
  "linear-gradient(135deg, #F59E0B 0%, #EF4444 100%)",
  "linear-gradient(135deg, #8B5CF6 0%, #EC4899 100%)",
  "linear-gradient(135deg, #06B6D4 0%, #3B82F6 100%)",
] as const;

const FOLDER_ACCENT_COLORS = [
  "#0087FF",
  "#8B5CF6",
  "#10B981",
  "#F59E0B",
  "#F43F5E",
  "#0EA5E9",
] as const;

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

let toastDismissTimer: number | null = null;

function collectDescendantIds(
  rootIds: string[],
  items: Array<{ id: string; parentId: string | null }>
): Set<string> {
  const result = new Set<string>(rootIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of items) {
      if (item.parentId && result.has(item.parentId) && !result.has(item.id)) {
        result.add(item.id);
        grew = true;
      }
    }
  }
  return result;
}

interface AppState {
  // Appearance & Chrome Panels
  theme: ThemeMode;
  isSidebarOpen: boolean;
  isInspectorOpen: boolean;
  isQuickSearchOpen: boolean;
  isAgentModalOpen: boolean;

  // SQLite & Local Agent MCP Server Status
  isHydrated: boolean;
  saveStatus: SaveStatus;
  dbPath: string | null;
  agentServerStatus: AgentServerStatusDto | null;
  lastAgentSyncBanner: AgentSyncBanner | null;
  toast: ToastNotification | null;

  // Workspace Data (Backed by Rust SQLite via Tauri IPC)
  spaces: KnowledgeSpace[];
  folders: FolderNode[];
  documents: DocumentPage[];

  // Navigation & Selection State
  activeSpaceId: string;
  sidebarSelection: SidebarSelection;
  expandedFolderIds: Record<string, boolean>;
  viewMode: ViewMode;
  activeDocumentId: string | null;
  selectedBlockId: string | null;
  focusedSearchTarget: FocusedSearchTarget | null;

  // History Stack (Cmd+[ / Cmd+])
  history: NavigationSnapshot[];
  historyIndex: number;

  // Actions
  hydrateFromSqlite: () => Promise<void>;
  refreshAgentServerStatus: () => Promise<void>;
  updateAgentAuthConfig: (
    patch: UpdateMcpAuthPayload
  ) => Promise<AgentServerStatusDto | null>;
  applyRemoteBlocksChange: (payload: BlocksChangedEventPayload) => Promise<void>;
  clearAgentSyncBanner: () => void;
  showToast: (message: string) => void;
  clearToast: () => void;
  setSaveStatus: (status: SaveStatus) => void;
  clearFocusedSearchTarget: () => void;

  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleInspector: () => void;
  setQuickSearchOpen: (open: boolean) => void;
  setAgentModalOpen: (open: boolean) => void;

  switchSpace: (spaceId: string) => void;
  createSpace: (name: string, badge?: string) => Promise<void>;
  createFolder: (
    name: string,
    parentId?: string | null,
    icon?: string,
    accentColor?: string
  ) => Promise<void>;
  renameFolder: (folderId: string, name: string) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;
  moveDocumentToFolder: (
    docId: string,
    folderId: string | null
  ) => Promise<void>;
  selectSidebarItem: (selection: SidebarSelection) => void;
  toggleFolderExpanded: (folderId: string) => void;

  openDocument: (docId: string) => void;
  openSearchResult: (pageId: string, blockId: string, query: string) => void;
  setViewMode: (mode: ViewMode) => void;
  navigateBack: () => void;
  navigateForward: () => void;
  navigateToParentDocument: () => void;

  selectBlock: (blockId: string | null) => void;
  syncDocumentBlocks: (
    docId: string,
    blocks: Block[],
    activeBlockId?: string | null
  ) => void;
  updateDocumentMeta: (
    docId: string,
    patch: Partial<Pick<DocumentPage, "title" | "subtitle" | "icon">>
  ) => void;
  ensureCardSubpage: (
    parentDocId: string,
    info: ConvertedCardInfo,
    initialBodyText?: string
  ) => DocumentPage;
  convertBlockToCard: (
    docId: string,
    blockId: string | null,
    openImmediately?: boolean
  ) => string | null;
  updateCardAppearance: (
    parentDocId: string,
    cardId: string,
    patch: Partial<{
      cardTheme: CardCoverTheme;
      color: BlockColorId;
      icon: string;
      cardBadge: string;
    }>
  ) => void;

  toggleBlockTodo: (docId: string, blockId: string) => void;
  toggleDocumentStar: (docId: string) => void;
  toggleDocumentTrash: (docId: string) => void;
  duplicateDocument: (docId: string) => void;
  permanentlyDeleteDocument: (docId: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  ensureTodayDailyNote: () => void;
  exportDocumentMarkdown: (docId: string) => Promise<string | null>;
  importMarkdownDocument: (
    title: string,
    markdown: string,
    folderId?: string | null
  ) => Promise<string | null>;
  createNewDocument: () => void;

  updatePageStyle: (docId: string, patch: Partial<PageStyleConfig>) => void;
  updateBlockStyle: (
    docId: string,
    blockId: string,
    patch: Partial<BlockStyleConfig>
  ) => void;
}

const initialSnapshot: NavigationSnapshot = {
  spaceId: "space-personal",
  sidebarSelection: { kind: "quick", key: "all" },
  viewMode: "document",
  activeDocumentId: "doc-craft-architecture",
};

function pushHistory(
  state: Pick<AppState, "history" | "historyIndex">,
  next: NavigationSnapshot
): Pick<AppState, "history" | "historyIndex"> {
  const current = state.history[state.historyIndex];
  if (
    current &&
    current.spaceId === next.spaceId &&
    current.viewMode === next.viewMode &&
    current.activeDocumentId === next.activeDocumentId &&
    JSON.stringify(current.sidebarSelection) ===
      JSON.stringify(next.sidebarSelection)
  ) {
    return {
      history: state.history,
      historyIndex: state.historyIndex,
    };
  }
  const sliced = state.history.slice(0, state.historyIndex + 1);
  sliced.push(next);
  return {
    history: sliced,
    historyIndex: sliced.length - 1,
  };
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: "light",
  isSidebarOpen: true,
  isInspectorOpen: true,
  isQuickSearchOpen: false,
  isAgentModalOpen: false,

  isHydrated: false,
  saveStatus: "ready",
  dbPath: null,
  agentServerStatus: null,
  lastAgentSyncBanner: null,
  toast: null,

  spaces: INITIAL_SPACES,
  folders: INITIAL_FOLDERS,
  documents: INITIAL_DOCUMENTS,

  activeSpaceId: initialSnapshot.spaceId,
  sidebarSelection: initialSnapshot.sidebarSelection,
  expandedFolderIds: {
    "folder-architecture": true,
    "folder-design-system": true,
    "folder-reading": true,
    "folder-mcp": true,
  },
  viewMode: initialSnapshot.viewMode,
  activeDocumentId: initialSnapshot.activeDocumentId,
  selectedBlockId: "blk-arch-1",
  focusedSearchTarget: null,

  history: [initialSnapshot],
  historyIndex: 0,

  setSaveStatus: (status) => set({ saveStatus: status }),
  clearFocusedSearchTarget: () => set({ focusedSearchTarget: null }),
  clearAgentSyncBanner: () => set({ lastAgentSyncBanner: null }),
  showToast: (message) => {
    if (toastDismissTimer !== null) {
      window.clearTimeout(toastDismissTimer);
    }
    const nonce = Date.now();
    set({ toast: { message, nonce } });
    toastDismissTimer = window.setTimeout(() => {
      toastDismissTimer = null;
      set((state) => (state.toast?.nonce === nonce ? { toast: null } : state));
    }, 2600);
  },
  clearToast: () => {
    if (toastDismissTimer !== null) {
      window.clearTimeout(toastDismissTimer);
      toastDismissTimer = null;
    }
    set({ toast: null });
  },

  refreshAgentServerStatus: async () => {
    const status = await invokeGetAgentServerStatus();
    if (status) {
      set({ agentServerStatus: status });
    }
  },

  updateAgentAuthConfig: async (patch) => {
    try {
      const nextStatus = await invokeUpdateAgentAuthConfig(patch);
      if (nextStatus) {
        set({ agentServerStatus: nextStatus });
        return nextStatus;
      }
    } catch (err) {
      console.error("[XT Craft MCP] Failed to update Agent auth config:", err);
    }
    return null;
  },

  applyRemoteBlocksChange: async (payload) => {
    try {
      const tree = await invokeGetWorkspaceTree();
      if (!tree) return;

      const state = get();
      const forcedIds = [
        ...payload.affectedPageIds,
        ...(payload.parentId ? [payload.parentId] : []),
      ];
      const forcedSet = new Set(forcedIds);

      const nextDocs = reconcileRemoteWorkspaceTree(
        tree,
        state.documents,
        forcedIds
      );

      set({
        spaces: tree.spaces.length > 0 ? tree.spaces : state.spaces,
        folders: tree.folders.length > 0 ? tree.folders : state.folders,
        documents: nextDocs,
        saveStatus: "saved",
        lastAgentSyncBanner: {
          summary: payload.summary,
          timestamp: payload.timestamp,
          nonce: Date.now(),
        },
      });

      // Hot-reload any mounted TipTap ProseMirror surfaces whose blocks were mutated by the Agent
      for (const doc of nextDocs) {
        if (payload.parentId === null || forcedSet.has(doc.id)) {
          const liveEditor = getActiveEditorForDoc(doc.id);
          if (liveEditor) {
            replaceEditorBlocksRemotely(liveEditor, doc.blocks);
          }
        }
      }
    } catch (err) {
      console.error("[XT Craft Live Sync] Failed to reconcile remote blocks:", err);
    }
  },

  hydrateFromSqlite: async () => {
    set({ saveStatus: "hydrating" });
    try {
      const tree = await invokeGetWorkspaceTree();
      if (!tree) {
        set({ isHydrated: true, saveStatus: "ready" });
        return;
      }

      const docs = hydrateWorkspaceDocuments(tree);
      const state = get();
      const preferredSpaceId =
        tree.spaces.find((s) => s.id === state.activeSpaceId)?.id ??
        tree.spaces[0]?.id ??
        "space-personal";

      const preferredDoc =
        docs.find(
          (d) =>
            d.id === state.activeDocumentId &&
            !d.trashed &&
            d.spaceId === preferredSpaceId
        ) ??
        docs.find(
          (d) => !d.isCardSubpage && !d.trashed && d.spaceId === preferredSpaceId
        ) ??
        docs[0] ??
        null;

      const bootSnap: NavigationSnapshot = {
        spaceId: preferredSpaceId,
        sidebarSelection: { kind: "quick", key: "all" },
        viewMode: preferredDoc ? "document" : "grid",
        activeDocumentId: preferredDoc?.id ?? null,
      };

      set({
        isHydrated: true,
        saveStatus: "saved",
        dbPath: tree.dbPath,
        spaces: tree.spaces.length > 0 ? tree.spaces : INITIAL_SPACES,
        folders: tree.folders.length > 0 ? tree.folders : INITIAL_FOLDERS,
        documents: docs,
        activeSpaceId: bootSnap.spaceId,
        viewMode: bootSnap.viewMode,
        activeDocumentId: bootSnap.activeDocumentId,
        selectedBlockId: preferredDoc?.blocks[0]?.id ?? null,
        history: [bootSnap],
        historyIndex: 0,
      });
    } catch (err) {
      console.error("[XT Craft] SQLite hydration failed, using local fallback:", err);
      set({ isHydrated: true, saveStatus: "error" });
    }
  },

  setTheme: (theme) => set({ theme }),
  toggleTheme: () =>
    set((state) => ({
      theme: state.theme === "light" ? "dark" : "light",
    })),

  toggleSidebar: () =>
    set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
  setSidebarOpen: (open) => set({ isSidebarOpen: open }),

  toggleInspector: () =>
    set((state) => ({ isInspectorOpen: !state.isInspectorOpen })),

  setQuickSearchOpen: (open) => set({ isQuickSearchOpen: open }),
  setAgentModalOpen: (open) => set({ isAgentModalOpen: open }),

  switchSpace: (spaceId) => {
    const state = get();
    if (state.activeSpaceId === spaceId) return;

    const firstDocInSpace =
      state.documents.find(
        (d) => d.spaceId === spaceId && !d.isCardSubpage && !d.trashed
      ) ?? null;

    const snapshot: NavigationSnapshot = {
      spaceId,
      sidebarSelection: { kind: "quick", key: "all" },
      viewMode: "grid",
      activeDocumentId: firstDocInSpace?.id ?? null,
    };

    set({
      activeSpaceId: spaceId,
      sidebarSelection: snapshot.sidebarSelection,
      viewMode: "grid",
      activeDocumentId: snapshot.activeDocumentId,
      selectedBlockId: firstDocInSpace?.blocks[0]?.id ?? null,
      ...pushHistory(state, snapshot),
    });
  },

  createSpace: async (name, badge) => {
    const trimmedName = name.trim();
    if (!trimmedName) return;

    const state = get();
    const derivedBadge = (
      badge?.trim() ||
      trimmedName.replace(/\s+/g, "").slice(0, 2) ||
      "SP"
    ).toUpperCase();
    const accentGradient =
      SPACE_GRADIENTS[state.spaces.length % SPACE_GRADIENTS.length] ??
      SPACE_GRADIENTS[0];
    const roleLabel = "Local-First Vault";

    set({ saveStatus: "saving" });
    try {
      const createdFromBackend = await invokeCreateSpace({
        name: trimmedName,
        badge: derivedBadge,
        accentGradient,
        roleLabel,
      });

      const lastRank = state.spaces[state.spaces.length - 1]?.rank ?? null;
      const newSpace: KnowledgeSpace = createdFromBackend ?? {
        id: createBlockId("space"),
        name: trimmedName,
        badge: derivedBadge,
        accentGradient,
        roleLabel,
        rank: generateRankBetween(lastRank, null),
      };

      const snapshot: NavigationSnapshot = {
        spaceId: newSpace.id,
        sidebarSelection: { kind: "quick", key: "all" },
        viewMode: "grid",
        activeDocumentId: null,
      };

      set((st) => ({
        spaces: [...st.spaces, newSpace],
        activeSpaceId: newSpace.id,
        sidebarSelection: snapshot.sidebarSelection,
        viewMode: "grid",
        activeDocumentId: null,
        selectedBlockId: null,
        saveStatus: "saved",
        ...pushHistory(st, snapshot),
      }));
      get().showToast(`已创建空间「${newSpace.name}」`);
    } catch (err) {
      console.error("[XT Craft SQLite] Failed to create space:", err);
      set({ saveStatus: "error" });
    }
  },

  createFolder: async (name, parentId = null, icon, accentColor) => {
    const trimmedName = name.trim();
    if (!trimmedName) return;

    const state = get();
    const spaceFolders = state.folders.filter(
      (f) => f.spaceId === state.activeSpaceId
    );
    const resolvedIcon = icon ?? "Folder";
    const resolvedAccent =
      accentColor ??
      FOLDER_ACCENT_COLORS[spaceFolders.length % FOLDER_ACCENT_COLORS.length] ??
      "#0087FF";

    set({ saveStatus: "saving" });
    try {
      const createdFromBackend = await invokeCreateFolder({
        spaceId: state.activeSpaceId,
        parentId: parentId ?? null,
        name: trimmedName,
        icon: resolvedIcon,
        accentColor: resolvedAccent,
      });

      const lastRank = spaceFolders[spaceFolders.length - 1]?.rank ?? null;
      const newFolder: FolderNode = createdFromBackend ?? {
        id: createBlockId("folder"),
        spaceId: state.activeSpaceId,
        parentId: parentId ?? null,
        name: trimmedName,
        icon: resolvedIcon,
        accentColor: resolvedAccent,
        rank: generateRankBetween(lastRank, null),
      };

      set((st) => ({
        folders: [...st.folders, newFolder],
        expandedFolderIds: {
          ...st.expandedFolderIds,
          ...(parentId ? { [parentId]: true } : {}),
          [newFolder.id]: true,
        },
        saveStatus: "saved",
      }));
      get().showToast(`已新建文件夹「${newFolder.name}」`);
    } catch (err) {
      console.error("[XT Craft SQLite] Failed to create folder:", err);
      set({ saveStatus: "error" });
    }
  },

  renameFolder: async (folderId, name) => {
    const trimmedName = name.trim();
    if (!trimmedName) return;

    set((st) => ({
      folders: st.folders.map((f) =>
        f.id === folderId ? { ...f, name: trimmedName } : f
      ),
      saveStatus: "saving",
    }));

    try {
      const updated = await invokeUpdateFolder({
        id: folderId,
        name: trimmedName,
      });
      if (updated) {
        set((st) => ({
          folders: st.folders.map((f) => (f.id === folderId ? updated : f)),
          saveStatus: "saved",
        }));
      } else {
        set({ saveStatus: "saved" });
      }
      get().showToast(`已重命名文件夹为「${trimmedName}」`);
    } catch (err) {
      console.error("[XT Craft SQLite] Failed to rename folder:", err);
      set({ saveStatus: "error" });
    }
  },

  deleteFolder: async (folderId) => {
    const state = get();
    const target = state.folders.find((f) => f.id === folderId);
    if (!target) return;

    const deletedIds = collectDescendantIds([folderId], state.folders);
    const shouldResetSelection =
      state.sidebarSelection.kind === "folder" &&
      deletedIds.has(state.sidebarSelection.folderId);

    set((st) => ({
      folders: st.folders.filter((f) => !deletedIds.has(f.id)),
      documents: st.documents.map((d) =>
        d.folderId && deletedIds.has(d.folderId) ? { ...d, folderId: null } : d
      ),
      sidebarSelection: shouldResetSelection
        ? { kind: "quick", key: "all" }
        : st.sidebarSelection,
      saveStatus: "saving",
    }));

    try {
      await invokeDeleteFolder({ id: folderId });
      set({ saveStatus: "saved" });
      get().showToast(`已删除文件夹「${target.name}」，文档已保留至根目录`);
    } catch (err) {
      console.error("[XT Craft SQLite] Failed to delete folder:", err);
      set({ saveStatus: "error" });
    }
  },

  moveDocumentToFolder: async (docId, folderId) => {
    const state = get();
    const targetDoc = state.documents.find((d) => d.id === docId);
    if (!targetDoc || targetDoc.folderId === folderId) return;

    const targetFolder = folderId
      ? state.folders.find((f) => f.id === folderId) ?? null
      : null;

    set((st) => ({
      documents: st.documents.map((d) =>
        d.id === docId
          ? { ...d, folderId, updatedAt: "刚刚保存", updatedAtMs: Date.now() }
          : d
      ),
      expandedFolderIds: folderId
        ? { ...st.expandedFolderIds, [folderId]: true }
        : st.expandedFolderIds,
      saveStatus: "saving",
    }));

    try {
      await invokeMovePageToFolder({ pageId: docId, folderId });
      set({ saveStatus: "saved" });
      get().showToast(
        targetFolder
          ? `已移至「${targetFolder.name}」`
          : "已移出文件夹（根目录）"
      );
    } catch (err) {
      console.error("[XT Craft SQLite] Failed to move page to folder:", err);
      set({ saveStatus: "error" });
    }
  },

  selectSidebarItem: (selection) => {
    const state = get();

    // Daily Notes auto-creates today's note if missing and jumps straight into it
    if (selection.kind === "quick" && selection.key === "daily") {
      get().ensureTodayDailyNote();
      return;
    }

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: selection,
      viewMode: "grid",
      activeDocumentId: state.activeDocumentId,
    };

    set({
      sidebarSelection: selection,
      viewMode: "grid",
      ...pushHistory(state, snapshot),
    });
  },

  toggleFolderExpanded: (folderId) =>
    set((state) => ({
      expandedFolderIds: {
        ...state.expandedFolderIds,
        [folderId]: !state.expandedFolderIds[folderId],
      },
    })),

  openDocument: (docId) => {
    const state = get();
    const target = state.documents.find((d) => d.id === docId);
    if (!target) return;

    const snapshot: NavigationSnapshot = {
      spaceId: target.spaceId,
      sidebarSelection: state.sidebarSelection,
      viewMode: "document",
      activeDocumentId: target.id,
    };

    set({
      activeSpaceId: target.spaceId,
      viewMode: "document",
      activeDocumentId: target.id,
      selectedBlockId: target.blocks[0]?.id ?? null,
      isQuickSearchOpen: false,
      ...pushHistory(state, snapshot),
    });
  },

  openSearchResult: (pageId, blockId, query) => {
    const state = get();
    const target = state.documents.find((d) => d.id === pageId);
    if (!target) return;

    const snapshot: NavigationSnapshot = {
      spaceId: target.spaceId,
      sidebarSelection: state.sidebarSelection,
      viewMode: "document",
      activeDocumentId: target.id,
    };

    const targetBlockId =
      blockId === pageId ? (target.blocks[0]?.id ?? null) : blockId;

    set({
      activeSpaceId: target.spaceId,
      viewMode: "document",
      activeDocumentId: target.id,
      selectedBlockId: targetBlockId,
      isQuickSearchOpen: false,
      focusedSearchTarget: {
        pageId: target.id,
        blockId,
        query,
        nonce: Date.now(),
      },
      ...pushHistory(state, snapshot),
    });
  },

  setViewMode: (mode) => {
    const state = get();
    if (state.viewMode === mode) return;

    let targetDocId = state.activeDocumentId;
    if (mode === "document" && !targetDocId) {
      targetDocId =
        state.documents.find(
          (d) =>
            d.spaceId === state.activeSpaceId && !d.isCardSubpage && !d.trashed
        )?.id ?? null;
    }

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: state.sidebarSelection,
      viewMode: mode,
      activeDocumentId: targetDocId,
    };

    const doc = state.documents.find((d) => d.id === targetDocId);

    set({
      viewMode: mode,
      activeDocumentId: targetDocId,
      selectedBlockId: state.selectedBlockId ?? doc?.blocks[0]?.id ?? null,
      ...pushHistory(state, snapshot),
    });
  },

  navigateBack: () => {
    const state = get();
    if (state.historyIndex > 0) {
      const nextIndex = state.historyIndex - 1;
      const snap = state.history[nextIndex];
      if (!snap) return;
      const doc = state.documents.find((d) => d.id === snap.activeDocumentId);
      set({
        historyIndex: nextIndex,
        activeSpaceId: snap.spaceId,
        sidebarSelection: snap.sidebarSelection,
        viewMode: snap.viewMode,
        activeDocumentId: snap.activeDocumentId,
        selectedBlockId: doc?.blocks[0]?.id ?? null,
      });
      return;
    }

    // Even if history stack is at index 0 (e.g. deep-linked into a subpage card),
    // pressing Cmd+[ inside a Card subpage always steps smoothly up to its parent page!
    const currentDoc = state.documents.find(
      (d) => d.id === state.activeDocumentId
    );
    if (currentDoc?.parentId) {
      get().openDocument(currentDoc.parentId);
    }
  },

  navigateForward: () => {
    const state = get();
    if (state.historyIndex >= state.history.length - 1) return;
    const nextIndex = state.historyIndex + 1;
    const snap = state.history[nextIndex];
    if (!snap) return;
    const doc = state.documents.find((d) => d.id === snap.activeDocumentId);
    set({
      historyIndex: nextIndex,
      activeSpaceId: snap.spaceId,
      sidebarSelection: snap.sidebarSelection,
      viewMode: snap.viewMode,
      activeDocumentId: snap.activeDocumentId,
      selectedBlockId: doc?.blocks[0]?.id ?? null,
    });
  },

  navigateToParentDocument: () => {
    const state = get();
    const currentDoc = state.documents.find(
      (d) => d.id === state.activeDocumentId
    );
    if (!currentDoc?.parentId) return;

    // Prefer history back if previous snapshot is the exact parent page so Forward (Cmd+]) stays intact
    const prevSnap =
      state.historyIndex > 0 ? state.history[state.historyIndex - 1] : null;
    if (
      prevSnap &&
      prevSnap.viewMode === "document" &&
      prevSnap.activeDocumentId === currentDoc.parentId
    ) {
      get().navigateBack();
      return;
    }

    get().openDocument(currentDoc.parentId);
  },

  selectBlock: (blockId) => set({ selectedBlockId: blockId }),

  syncDocumentBlocks: (docId, blocks, activeBlockId) => {
    let updatedDoc: DocumentPage | null = null;
    const newlyDiscoveredCards: Array<{
      parentDoc: DocumentPage;
      cardBlock: Block;
    }> = [];

    set((state) => {
      const existingIds = new Set(state.documents.map((d) => d.id));
      const parentDoc = state.documents.find((d) => d.id === docId);

      if (parentDoc) {
        for (const blk of blocks) {
          if (blk.type === "card" && !existingIds.has(blk.id)) {
            newlyDiscoveredCards.push({ parentDoc, cardBlock: blk });
          }
        }
      }

      const autoCreatedSubpages: DocumentPage[] = newlyDiscoveredCards.map(
        ({ parentDoc: pDoc, cardBlock }) => {
          const themePreset =
            CARD_COVER_THEMES[cardBlock.content.cardTheme ?? "sunset"] ??
            CARD_COVER_THEMES.sunset;
          const starterId = createBlockId();
          return {
            id: cardBlock.id,
            parentId: pDoc.id,
            isCardSubpage: true,
            spaceId: pDoc.spaceId,
            folderId: null,
            title: cardBlock.content.title ?? cardBlock.content.text ?? "新建灵感子卡片",
            subtitle:
              cardBlock.content.secondaryText ??
              "在此卡片子画布中自由延展结构化思考，按 ⌘[ 返回上级页面",
            icon: cardBlock.content.icon ?? "🗂️",
            rank: cardBlock.rank,
            updatedAt: "刚刚创建",
            starred: false,
            trashed: false,
            cardTheme: cardBlock.content.cardTheme ?? "sunset",
            cardColor: cardBlock.style.color,
            cardBadge: cardBlock.content.cardBadge ?? "Subpage Card",
            pageStyle: {
              fontFamily: pDoc.pageStyle.fontFamily,
              backdrop: themePreset.mappedBackdrop,
              pageWidth: "standard",
              showCoverBand: themePreset.hasCoverBand,
              showSubtitleMeta: true,
            },
            blocks: [
              {
                id: starterId,
                parentId: cardBlock.id,
                type: "text",
                rank: "a1",
                content: {
                  text: "在这里记录属于该卡片的深入内容，或继续输入 /card 创建下一层嵌套卡片…",
                },
                style: {
                  hierarchy: "body",
                  decoration: "focus",
                  align: "left",
                  listStyle: "none",
                  color: themePreset.mappedColor === "default" ? "blue" : themePreset.mappedColor,
                },
              },
            ],
          };
        }
      );

      const nextDocs = [
        ...state.documents.map((doc) => {
          if (doc.id === docId) {
            updatedDoc = {
              ...doc,
              blocks,
              updatedAt: "刚刚保存",
              updatedAtMs: Date.now(),
            };
            return updatedDoc;
          }
          // Keep existing Card subpage container's `rank` aligned if reordered in parent
          if (doc.parentId === docId && doc.isCardSubpage) {
            const matchingCardBlk = blocks.find((b) => b.id === doc.id);
            if (matchingCardBlk && matchingCardBlk.rank !== doc.rank) {
              return { ...doc, rank: matchingCardBlk.rank };
            }
          }
          return doc;
        }),
        ...autoCreatedSubpages,
      ];

      return {
        selectedBlockId:
          activeBlockId !== undefined ? activeBlockId : state.selectedBlockId,
        documents: nextDocs,
      };
    });

    // Immediately persist any brand-new subpage cards created via `/` slash command
    for (const { cardBlock } of newlyDiscoveredCards) {
      const createdSubpage = get().documents.find((d) => d.id === cardBlock.id);
      if (createdSubpage) {
        void persistContainerImmediately(createdSubpage, get().setSaveStatus);
      }
    }

    if (updatedDoc) {
      scheduleDebouncedBlocksSave(
        updatedDoc,
        get().documents,
        get().setSaveStatus,
        (deletedCardId) => {
          set((st) => ({
            documents: st.documents.map((d) =>
              d.id === deletedCardId ? { ...d, trashed: true } : d
            ),
          }));
        }
      );
    }
  },

  updateDocumentMeta: (docId, patch) => {
    let targetAfter: DocumentPage | null = null;
    let parentIdToPatch: string | null = null;

    set((state) => {
      const current = state.documents.find((d) => d.id === docId);
      parentIdToPatch = current?.parentId ?? null;

      const nextDocs = state.documents.map((doc) => {
        if (doc.id === docId) {
          targetAfter = {
            ...doc,
            ...patch,
            updatedAt: "刚刚保存",
            updatedAtMs: Date.now(),
          };
          return targetAfter;
        }

        // If `docId` is a Card subpage, keep its parent document's `blocks` card entry synchronized
        if (doc.id === current?.parentId) {
          return {
            ...doc,
            blocks: doc.blocks.map((blk) =>
              blk.id === docId
                ? {
                    ...blk,
                    content: {
                      ...blk.content,
                      text: patch.title ?? blk.content.text,
                      title: patch.title ?? blk.content.title ?? blk.content.text,
                      secondaryText:
                        patch.subtitle ?? blk.content.secondaryText,
                      subtitle: patch.subtitle ?? blk.content.subtitle,
                      icon: patch.icon ?? blk.content.icon,
                    },
                  }
                : blk
            ),
          };
        }

        return doc;
      });

      return { documents: nextDocs };
    });

    // Live-patch the parent TipTap editor's `craftCard` node if mounted in the ancestor stack
    if (parentIdToPatch && targetAfter) {
      const parentEditor = getActiveEditorForDoc(parentIdToPatch);
      if (parentEditor) {
        const updatedCard = targetAfter as DocumentPage;
        patchCardNodeInEditor(parentEditor, docId, {
          title: updatedCard.title,
          secondaryText: updatedCard.subtitle,
          icon: updatedCard.icon,
        });
      }
    }

    if (targetAfter) {
      scheduleDebouncedPageMetaSave(targetAfter, get().setSaveStatus);
    }
  },

  ensureCardSubpage: (parentDocId, info, initialBodyText) => {
    const state = get();
    const existing = state.documents.find((d) => d.id === info.cardId);
    if (existing) {
      if (existing.trashed) {
        set((st) => ({
          documents: st.documents.map((d) =>
            d.id === existing.id ? { ...d, trashed: false } : d
          ),
        }));
      }
      return existing;
    }

    const parentDoc = state.documents.find((d) => d.id === parentDocId);
    const themePreset =
      CARD_COVER_THEMES[info.cardTheme] ?? CARD_COVER_THEMES.sunset;
    const starterBlockId = createBlockId();

    const newCardDoc: DocumentPage = {
      id: info.cardId,
      parentId: parentDocId,
      isCardSubpage: true,
      spaceId: parentDoc?.spaceId ?? state.activeSpaceId,
      folderId: null,
      title: info.title,
      subtitle: info.secondaryText,
      icon: info.icon,
      rank: info.rank,
      updatedAt: "刚刚创建",
      updatedAtMs: Date.now(),
      starred: false,
      trashed: false,
      cardTheme: info.cardTheme,
      cardColor: info.color,
      cardBadge: "Subpage Card",
      pageStyle: {
        fontFamily: parentDoc?.pageStyle.fontFamily ?? "sans",
        backdrop: themePreset.mappedBackdrop,
        pageWidth: "standard",
        showCoverBand: themePreset.hasCoverBand,
        showSubtitleMeta: true,
      },
      blocks: [
        {
          id: starterBlockId,
          parentId: info.cardId,
          type: "text",
          rank: "a1",
          content: {
            text:
              initialBodyText && initialBodyText.trim().length > 0
                ? initialBodyText
                : "这是由文本块转换生成的专属卡片子页面。可自由排版标题、待办、代码与更多嵌套卡片，按 ⌘[ 缩回父级页面。",
          },
          style: {
            hierarchy: "body",
            decoration: "focus",
            align: "left",
            listStyle: "none",
            color: info.color === "default" ? "amber" : info.color,
          },
        },
      ],
    };

    set((st) => ({
      documents: [...st.documents, newCardDoc],
    }));

    void persistContainerImmediately(newCardDoc, get().setSaveStatus);
    return newCardDoc;
  },

  convertBlockToCard: (docId, blockId, openImmediately = false) => {
    const state = get();
    const doc = state.documents.find((d) => d.id === docId);
    if (!doc) return null;

    const sourceBlock =
      doc.blocks.find((b) => b.id === blockId) ?? doc.blocks[0] ?? null;
    const fullOriginalText = sourceBlock?.content.text ?? "";

    const liveEditor = getActiveEditorForDoc(docId);
    if (liveEditor) {
      const converted = replaceBlockWithCardInEditor(liveEditor, blockId);
      if (!converted) return null;

      const overflowText =
        fullOriginalText.length > 72 ? fullOriginalText : undefined;
      get().ensureCardSubpage(docId, converted, overflowText);
      set({ selectedBlockId: converted.cardId });

      if (openImmediately) {
        get().openDocument(converted.cardId);
      }
      return converted.cardId;
    }

    // Fallback if TipTap is not mounted (e.g. Grid View)
    if (!sourceBlock) return null;
    const title =
      fullOriginalText.trim().slice(0, 72) || "新建灵感子卡片";
    const secondary =
      fullOriginalText.length > 72
        ? `${fullOriginalText.slice(72, 160)}…`
        : "点击展开子页面画布";
    const cardInfo: ConvertedCardInfo = {
      cardId: sourceBlock.id,
      title,
      secondaryText: secondary,
      icon: "🗂️",
      color:
        sourceBlock.style.color === "default"
          ? "amber"
          : sourceBlock.style.color,
      cardTheme: "sunset",
      rank: sourceBlock.rank,
    };

    get().ensureCardSubpage(docId, cardInfo);
    set((st) => ({
      documents: st.documents.map((d) =>
        d.id === docId
          ? {
              ...d,
              blocks: d.blocks.map((b) =>
                b.id === sourceBlock.id
                  ? {
                      ...b,
                      type: "card",
                      content: {
                        ...b.content,
                        text: title,
                        title,
                        secondaryText: secondary,
                        subtitle: secondary,
                        icon: "🗂️",
                        cardBadge: "Subpage Card",
                        cardTheme: "sunset",
                      },
                      style: {
                        ...b.style,
                        hierarchy: "strong",
                        decoration: "block",
                        color: cardInfo.color,
                      },
                    }
                  : b
              ),
            }
          : d
      ),
    }));

    if (openImmediately) {
      get().openDocument(cardInfo.cardId);
    }
    return cardInfo.cardId;
  },

  updateCardAppearance: (parentDocId, cardId, patch) => {
    const themePreset = patch.cardTheme
      ? CARD_COVER_THEMES[patch.cardTheme]
      : undefined;
    const effectiveColor = patch.color ?? themePreset?.mappedColor;

    // 1. Update ProseMirror node inside parent editor if mounted
    const parentEditor = getActiveEditorForDoc(parentDocId);
    if (parentEditor) {
      patchCardNodeInEditor(parentEditor, cardId, {
        ...(patch.cardTheme ? { cardTheme: patch.cardTheme } : {}),
        ...(effectiveColor ? { color: effectiveColor } : {}),
        ...(patch.icon ? { icon: patch.icon } : {}),
        ...(patch.cardBadge ? { cardBadge: patch.cardBadge } : {}),
      });
    }

    // 2. Sync subpage container style & metadata
    let updatedCardDoc: DocumentPage | null = null;
    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id === cardId) {
          updatedCardDoc = {
            ...doc,
            icon: patch.icon ?? doc.icon,
            cardTheme: patch.cardTheme ?? doc.cardTheme ?? "subtle",
            cardColor: effectiveColor ?? doc.cardColor ?? "amber",
            cardBadge: patch.cardBadge ?? doc.cardBadge ?? "Subpage Card",
            pageStyle: themePreset
              ? {
                  ...doc.pageStyle,
                  backdrop: themePreset.mappedBackdrop,
                  showCoverBand: themePreset.hasCoverBand,
                }
              : doc.pageStyle,
          };
          return updatedCardDoc;
        }
        if (doc.id === parentDocId) {
          return {
            ...doc,
            blocks: doc.blocks.map((blk) =>
              blk.id === cardId
                ? {
                    ...blk,
                    content: {
                      ...blk.content,
                      icon: patch.icon ?? blk.content.icon,
                      cardTheme: patch.cardTheme ?? blk.content.cardTheme,
                      cardBadge: patch.cardBadge ?? blk.content.cardBadge,
                    },
                    style: {
                      ...blk.style,
                      color: effectiveColor ?? blk.style.color,
                    },
                  }
                : blk
            ),
          };
        }
        return doc;
      }),
    }));

    if (updatedCardDoc) {
      scheduleDebouncedPageMetaSave(updatedCardDoc, get().setSaveStatus);
    }
  },

  toggleBlockTodo: (docId, blockId) => {
    let updatedDoc: DocumentPage | null = null;
    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id !== docId) return doc;
        updatedDoc = {
          ...doc,
          blocks: doc.blocks.map((blk) =>
            blk.id === blockId
              ? {
                  ...blk,
                  content: {
                    ...blk.content,
                    checked: !blk.content.checked,
                  },
                }
              : blk
          ),
        };
        return updatedDoc;
      }),
    }));
    if (updatedDoc) {
      scheduleDebouncedBlocksSave(
        updatedDoc,
        get().documents,
        get().setSaveStatus
      );
    }
  },

  toggleDocumentStar: (docId) => {
    let updatedDoc: DocumentPage | null = null;
    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id !== docId) return doc;
        updatedDoc = { ...doc, starred: !doc.starred };
        return updatedDoc;
      }),
    }));
    if (updatedDoc) {
      scheduleDebouncedPageMetaSave(updatedDoc, get().setSaveStatus);
    }
  },

  toggleDocumentTrash: (docId) => {
    let nextTrashed = false;
    set((state) => {
      const nextDocs = state.documents.map((doc) => {
        if (doc.id !== docId) return doc;
        nextTrashed = !doc.trashed;
        return { ...doc, trashed: nextTrashed };
      });
      const isTrashingActiveDoc =
        nextTrashed &&
        state.viewMode === "document" &&
        state.activeDocumentId === docId;
      return {
        documents: nextDocs,
        ...(isTrashingActiveDoc ? { viewMode: "grid" as ViewMode } : {}),
      };
    });
    void persistTrashStateImmediately(docId, nextTrashed, get().setSaveStatus);
  },

  duplicateDocument: (docId) => {
    const state = get();
    const source = state.documents.find((d) => d.id === docId);
    if (!source) return;

    const newId = createBlockId("doc");
    const siblings = state.documents.filter(
      (d) => d.spaceId === source.spaceId && !d.isCardSubpage
    );
    const sourceIdx = siblings.findIndex((d) => d.id === source.id);
    const nextRank =
      sourceIdx >= 0
        ? generateRankBetween(
            siblings[sourceIdx]?.rank ?? null,
            siblings[sourceIdx + 1]?.rank ?? null
          )
        : generateRankBetween(null, siblings[0]?.rank ?? null);

    const clonedBlocks: Block[] = source.blocks.map((blk) => ({
      ...blk,
      id: createBlockId("blk"),
      parentId: newId,
      content: { ...blk.content },
      style: { ...blk.style },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }));

    const copyTitle = `${source.title} 副本`;
    const copyDoc: DocumentPage = {
      ...source,
      id: newId,
      parentId: null,
      isCardSubpage: false,
      title: copyTitle,
      rank: nextRank,
      updatedAt: "刚刚创建",
      updatedAtMs: Date.now(),
      dailyDate: undefined,
      starred: false,
      trashed: false,
      pageStyle: { ...source.pageStyle },
      blocks: clonedBlocks,
    };

    const shouldOpenCopy = state.viewMode === "document";
    const snapshot: NavigationSnapshot = {
      spaceId: copyDoc.spaceId,
      sidebarSelection: state.sidebarSelection,
      viewMode: shouldOpenCopy ? "document" : state.viewMode,
      activeDocumentId: shouldOpenCopy ? copyDoc.id : state.activeDocumentId,
    };

    set({
      documents: [copyDoc, ...state.documents],
      ...(shouldOpenCopy
        ? {
            viewMode: "document" as ViewMode,
            activeDocumentId: copyDoc.id,
            selectedBlockId: copyDoc.blocks[0]?.id ?? null,
            ...pushHistory(state, snapshot),
          }
        : {}),
    });

    void persistContainerImmediately(copyDoc, get().setSaveStatus);
    get().showToast(`已创建副本「${copyTitle}」`);
  },

  permanentlyDeleteDocument: async (docId) => {
    const state = get();
    const target = state.documents.find((d) => d.id === docId);
    if (!target) return;

    const removedIds = collectDescendantIds([docId], state.documents);
    clearPersistedSnapshotsForIds(Array.from(removedIds));

    const remainingDocs = state.documents.filter((d) => !removedIds.has(d.id));
    const wasActiveRemoved =
      state.activeDocumentId !== null && removedIds.has(state.activeDocumentId);

    set({
      documents: remainingDocs,
      ...(wasActiveRemoved
        ? {
            activeDocumentId:
              remainingDocs.find(
                (d) =>
                  d.spaceId === state.activeSpaceId &&
                  !d.isCardSubpage &&
                  !d.trashed
              )?.id ?? null,
            viewMode: "grid" as ViewMode,
            selectedBlockId: null,
          }
        : {}),
    });

    await persistPermanentDeleteImmediately(docId, get().setSaveStatus);
    get().showToast(`已彻底删除「${target.title}」`);
  },

  emptyTrash: async () => {
    const state = get();
    const trashedRoots = state.documents
      .filter((d) => d.spaceId === state.activeSpaceId && d.trashed)
      .map((d) => d.id);

    if (trashedRoots.length === 0) return;

    const removedIds = collectDescendantIds(trashedRoots, state.documents);
    clearPersistedSnapshotsForIds(Array.from(removedIds));

    const remainingDocs = state.documents.filter((d) => !removedIds.has(d.id));
    const wasActiveRemoved =
      state.activeDocumentId !== null && removedIds.has(state.activeDocumentId);

    set({
      documents: remainingDocs,
      saveStatus: "saving",
      ...(wasActiveRemoved
        ? {
            activeDocumentId:
              remainingDocs.find(
                (d) =>
                  d.spaceId === state.activeSpaceId &&
                  !d.isCardSubpage &&
                  !d.trashed
              )?.id ?? null,
            viewMode: "grid" as ViewMode,
            selectedBlockId: null,
          }
        : {}),
    });

    try {
      await invokeEmptyTrash({ spaceId: state.activeSpaceId });
      set({ saveStatus: "saved" });
      get().showToast(`已清空废纸篓（共 ${trashedRoots.length} 项）`);
    } catch (err) {
      console.error("[XT Craft SQLite] Failed to empty trash:", err);
      set({ saveStatus: "error" });
    }
  },

  ensureTodayDailyNote: () => {
    const state = get();
    const now = new Date();
    const month = now.getMonth() + 1;
    const day = now.getDate();
    const todayLabel = `${month}月${day}日`;
    const isoDate = `${now.getFullYear()}-${String(month).padStart(
      2,
      "0"
    )}-${String(day).padStart(2, "0")}`;
    const weekday = WEEKDAY_LABELS[now.getDay()] ?? "";
    const preferredId =
      state.activeSpaceId === "space-personal"
        ? `doc-daily-${isoDate}`
        : `doc-daily-${isoDate}-${state.activeSpaceId}`;

    const existingToday = state.documents.find(
      (d) =>
        d.spaceId === state.activeSpaceId &&
        !d.isCardSubpage &&
        !d.trashed &&
        (d.dailyDate === todayLabel || d.id === preferredId)
    );

    const dailySelection: SidebarSelection = { kind: "quick", key: "daily" };

    if (existingToday) {
      const snapshot: NavigationSnapshot = {
        spaceId: state.activeSpaceId,
        sidebarSelection: dailySelection,
        viewMode: "document",
        activeDocumentId: existingToday.id,
      };
      set({
        sidebarSelection: dailySelection,
        viewMode: "document",
        activeDocumentId: existingToday.id,
        selectedBlockId: existingToday.blocks[0]?.id ?? null,
        ...pushHistory(state, snapshot),
      });
      return;
    }

    const idOccupied = state.documents.some((d) => d.id === preferredId);
    const newId = idOccupied ? createBlockId("doc-daily") : preferredId;
    const rootDocsInSpace = state.documents.filter(
      (d) => d.spaceId === state.activeSpaceId && !d.isCardSubpage
    );
    const newPageRank = generateRankBetween(
      null,
      rootDocsInSpace[0]?.rank ?? null
    );

    const focusHeadingId = createBlockId("blk");
    const firstTodoId = createBlockId("blk");
    const logHeadingId = createBlockId("blk");
    const notesBlockId = createBlockId("blk");

    const newDailyDoc: DocumentPage = {
      id: newId,
      parentId: null,
      spaceId: state.activeSpaceId,
      folderId: null,
      title: `${todayLabel} · Daily Note`,
      subtitle: `${now.getFullYear()}年${todayLabel} ${weekday} · 今日聚焦、任务清单与工作流随记`,
      icon: "📅",
      rank: newPageRank,
      updatedAt: "刚刚创建",
      updatedAtMs: Date.now(),
      dailyDate: todayLabel,
      starred: false,
      trashed: false,
      pageStyle: {
        fontFamily: "sans",
        backdrop: "morning",
        pageWidth: "standard",
        showCoverBand: true,
        showSubtitleMeta: true,
      },
      blocks: [
        {
          id: focusHeadingId,
          parentId: newId,
          type: "heading",
          rank: "a1",
          content: { text: "今日核心聚焦" },
          style: {
            hierarchy: "subtitle",
            decoration: "none",
            align: "left",
            listStyle: "none",
            color: "default",
          },
        },
        {
          id: firstTodoId,
          parentId: newId,
          type: "todo",
          rank: "a2",
          content: {
            text: "完成今天最重要的一件事",
            checked: false,
          },
          style: {
            hierarchy: "body",
            decoration: "none",
            align: "left",
            listStyle: "todo",
            color: "default",
          },
        },
        {
          id: logHeadingId,
          parentId: newId,
          type: "heading",
          rank: "a3",
          content: { text: "灵感与 Agent 协同记录" },
          style: {
            hierarchy: "subtitle",
            decoration: "none",
            align: "left",
            listStyle: "none",
            color: "default",
          },
        },
        {
          id: notesBlockId,
          parentId: newId,
          type: "text",
          rank: "a4",
          content: {
            text: "随时记录今日想法、会议纪要，或由外部 Agent 通过 append_to_page(\"today\") 自动追加进展…",
          },
          style: {
            hierarchy: "body",
            decoration: "focus",
            align: "left",
            listStyle: "none",
            color: "amber",
          },
        },
      ],
    };

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: dailySelection,
      viewMode: "document",
      activeDocumentId: newId,
    };

    set({
      documents: [newDailyDoc, ...state.documents],
      sidebarSelection: dailySelection,
      viewMode: "document",
      activeDocumentId: newId,
      selectedBlockId: firstTodoId,
      ...pushHistory(state, snapshot),
    });

    void persistContainerImmediately(newDailyDoc, get().setSaveStatus);
    get().showToast(`已自动创建今日 Daily Note（${todayLabel}）`);
  },

  exportDocumentMarkdown: async (docId) => {
    const state = get();
    const doc = state.documents.find((d) => d.id === docId);
    if (!doc) return null;

    if (isTauriRuntime()) {
      try {
        const res = await invokeExportPageMarkdown(docId);
        if (res && typeof res.markdown === "string") {
          return res.markdown;
        }
      } catch (err) {
        console.error(
          "[XT Craft SQLite] export_page_markdown failed, falling back to local serializer:",
          err
        );
      }
    }

    return serializeDocumentToMarkdown(doc);
  },

  importMarkdownDocument: async (title, markdown, folderId) => {
    const state = get();
    const trimmedMarkdown = markdown.trim();
    const headingMatch = /^#\s+(.+)$/m.exec(trimmedMarkdown);
    const resolvedTitle =
      title.trim() || headingMatch?.[1]?.trim() || "导入的 Markdown 文档";

    const targetFolderId =
      folderId !== undefined
        ? folderId
        : state.sidebarSelection.kind === "folder"
        ? state.sidebarSelection.folderId
        : null;

    if (isTauriRuntime()) {
      set({ saveStatus: "saving" });
      try {
        const result = await invokeImportMarkdownPage({
          spaceId: state.activeSpaceId,
          folderId: targetFolderId,
          title: resolvedTitle,
          markdownContent: trimmedMarkdown,
          icon: "📄",
        });

        if (result) {
          const tree = await invokeGetWorkspaceTree();
          if (tree) {
            const nextDocs = reconcileRemoteWorkspaceTree(
              tree,
              get().documents,
              [result.pageId]
            );
            set({
              spaces: tree.spaces.length > 0 ? tree.spaces : state.spaces,
              folders: tree.folders.length > 0 ? tree.folders : state.folders,
              documents: nextDocs,
              saveStatus: "saved",
            });
          } else {
            set({ saveStatus: "saved" });
          }

          get().openDocument(result.pageId);
          get().showToast(`已导入「${result.title}」（${result.createdBlocks} 个块）`);
          return result.pageId;
        }
      } catch (err) {
        console.error("[XT Craft SQLite] import_markdown_page failed:", err);
        set({ saveStatus: "error" });
        return null;
      }
    }

    // Browser-mode local Markdown import fallback
    const newId = createBlockId("doc");
    const rootDocsInSpace = state.documents.filter(
      (d) => d.spaceId === state.activeSpaceId && !d.isCardSubpage
    );
    const newPageRank = generateRankBetween(
      null,
      rootDocsInSpace[0]?.rank ?? null
    );
    const parsedBlocks = parseMarkdownToLocalBlocks(newId, trimmedMarkdown);

    const newDoc: DocumentPage = {
      id: newId,
      parentId: null,
      spaceId: state.activeSpaceId,
      folderId: targetFolderId,
      title: resolvedTitle,
      subtitle: `从 Markdown 导入 · ${parsedBlocks.length} 个结构化块`,
      icon: "📄",
      rank: newPageRank,
      updatedAt: "刚刚导入",
      updatedAtMs: Date.now(),
      starred: false,
      trashed: false,
      pageStyle: {
        fontFamily: "sans",
        backdrop: "default",
        pageWidth: "standard",
        showCoverBand: true,
        showSubtitleMeta: true,
      },
      blocks: parsedBlocks,
    };

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: state.sidebarSelection,
      viewMode: "document",
      activeDocumentId: newId,
    };

    set({
      documents: [newDoc, ...state.documents],
      viewMode: "document",
      activeDocumentId: newId,
      selectedBlockId: parsedBlocks[0]?.id ?? null,
      saveStatus: "saved",
      ...pushHistory(state, snapshot),
    });

    get().showToast(`已导入「${resolvedTitle}」（${parsedBlocks.length} 个块）`);
    return newId;
  },

  createNewDocument: () => {
    const state = get();
    const folderId =
      state.sidebarSelection.kind === "folder"
        ? state.sidebarSelection.folderId
        : null;
    const newId = createBlockId("doc");
    const firstBlockId = createBlockId();

    const rootDocsInSpace = state.documents.filter(
      (d) => d.spaceId === state.activeSpaceId && !d.isCardSubpage
    );
    const firstExistingRank = rootDocsInSpace[0]?.rank ?? null;
    const newPageRank = generateRankBetween(null, firstExistingRank);

    const newDoc: DocumentPage = {
      id: newId,
      parentId: null,
      spaceId: state.activeSpaceId,
      folderId,
      title: "未命名灵感文档",
      subtitle: "使用 / 唤出斜杠命令，或将任意段落转为嵌套卡片子画布",
      icon: "✨",
      rank: newPageRank,
      updatedAt: "刚刚创建",
      updatedAtMs: Date.now(),
      starred: false,
      trashed: false,
      pageStyle: {
        fontFamily: "sans",
        backdrop: "default",
        pageWidth: "standard",
        showCoverBand: true,
        showSubtitleMeta: true,
      },
      blocks: [
        {
          id: firstBlockId,
          parentId: newId,
          type: "text",
          rank: "a1",
          content: {
            text: "输入 /card 插入嵌套卡片，或选中段落按 ⌘⇧G 体验「块转卡片」与 Framer Motion Hero 转场。",
          },
          style: {
            hierarchy: "body",
            decoration: "focus",
            align: "left",
            listStyle: "none",
            color: "blue",
          },
        },
      ],
    };

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: state.sidebarSelection,
      viewMode: "document",
      activeDocumentId: newId,
    };

    set({
      documents: [newDoc, ...state.documents],
      viewMode: "document",
      activeDocumentId: newId,
      selectedBlockId: firstBlockId,
      ...pushHistory(state, snapshot),
    });

    void persistContainerImmediately(newDoc, get().setSaveStatus);
  },

  updatePageStyle: (docId, patch) => {
    let updatedDoc: DocumentPage | null = null;
    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id !== docId) return doc;
        updatedDoc = {
          ...doc,
          pageStyle: { ...doc.pageStyle, ...patch },
        };
        return updatedDoc;
      }),
    }));
    if (updatedDoc) {
      scheduleDebouncedPageMetaSave(updatedDoc, get().setSaveStatus);
    }
  },

  updateBlockStyle: (docId, blockId, patch) => {
    const liveEditor = getActiveEditorForDoc(docId);
    if (liveEditor) {
      applyBlockStylePatchToEditor(liveEditor, blockId, patch);
      return;
    }

    let updatedDoc: DocumentPage | null = null;
    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id !== docId) return doc;
        updatedDoc = {
          ...doc,
          blocks: doc.blocks.map((blk) => {
            if (blk.id !== blockId) return blk;
            const nextStyle = { ...blk.style, ...patch };
            let nextType: BlockType = blk.type;

            if (patch.listStyle !== undefined) {
              if (patch.listStyle === "todo") nextType = "todo";
              else if (patch.listStyle === "bullet") nextType = "bullet";
              else if (patch.listStyle === "numbered") nextType = "numbered";
              else if (
                blk.type === "todo" ||
                blk.type === "bullet" ||
                blk.type === "numbered"
              ) {
                nextType = "text";
              }
            } else if (patch.hierarchy !== undefined) {
              if (
                patch.hierarchy === "title" ||
                patch.hierarchy === "subtitle" ||
                patch.hierarchy === "heading"
              ) {
                nextType = "heading";
              } else if (blk.type === "heading") {
                nextType = "text";
              }
            }

            return {
              ...blk,
              type: nextType,
              style: nextStyle,
            };
          }),
        };
        return updatedDoc;
      }),
    }));

    if (updatedDoc) {
      scheduleDebouncedBlocksSave(
        updatedDoc,
        get().documents,
        get().setSaveStatus
      );
    }
  },
}));
