import type { AppSurface, VaultTab, VaultTabTarget } from "@/types/vault";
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
import { vaultViewTitle } from "@/lib/vaultNavigation";
import {
  clearPersistedSnapshotsForIds,
  collectInFlightSavePromises,
  DEFAULT_APP_SETTINGS,
  findDailyNoteForDate,
  flushAllPendingSaves,
  flushPendingBlockSave,
  flushPendingPageMetaSave,
  hydrateWorkspaceDocuments,
  loadAppSettingsFallback,
  parseMarkdownToLocalBlocks,
  persistContainerImmediately,
  persistPermanentDeleteImmediately,
  persistTrashStateImmediately,
  primePersistedSnapshotsForDocuments,
  queryLocalBacklinks,
  queryLocalTags,
  queryLocalTasks,
  readLocalAssetFallback,
  reconcileRemoteWorkspaceTree,
  saveAppSettingsFallback,
  saveLocalAssetFallback,
  scheduleDebouncedBlocksSave,
  scheduleDebouncedPageMetaSave,
  serializeDocumentToHtml,
  serializeDocumentToMarkdown,
} from "@/lib/persistence";
import {
  applyAppSettingsToDocument,
  CARD_COVER_THEMES,
} from "@/lib/stylePresets";
import {
  invokeCreateFolder,
  invokeCreatePageFromTemplate,
  invokeCreateSpace,
  invokeCreateTemplate,
  invokeDeleteFolder,
  invokeDeleteTemplate,
  invokeEmptyTrash,
  invokeExportPageHtml,
  invokeExportPageMarkdown,
  invokeExportPageTextBundle,
  invokeGetAgentServerStatus,
  invokeGetAppSettings,
  invokeGetBacklinks,
  invokeGetWorkspaceTree,
  invokeImportMarkdownPage,
  invokeListAllTags,
  invokeListAllTasks,
  invokeListTemplates,
  invokeMovePageToFolder,
  invokeReadLocalAsset,
  invokeSaveLocalAsset,
  invokeUpdateAgentAuthConfig,
  invokeUpdateAppSettings,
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
  INITIAL_TEMPLATES,
} from "@/mocks/seedData";
import type {
  AppSettingsDto,
  AssetDataDto,
  AssetDto,
  BacklinkDto,
  Block,
  BlockColorId,
  BlockStyleConfig,
  BlockType,
  CardCoverTheme,
  CreateTemplateRequest,
  DocumentPage,
  ExportPayloadDto,
  FolderNode,
  KnowledgeSpace,
  PageStyleConfig,
  SaveStatus,
  SettingsThemeMode,
  SidebarSection,
  SidebarSelection,
  TagSummaryDto,
  TaskItemDto,
  TemplateDto,
  ThemeMode,
  TodoState,
  ViewMode,
  WorkspaceTab,
} from "@/types/block";

export interface NavigationSnapshot {
  vault?: VaultTab;
  spaceId: string;
  sidebarSelection: SidebarSelection;
  activeSidebarSection: SidebarSection;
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
const TRASH_READ_ONLY_MSG = "废纸篓中的文档处于只读状态，请先恢复后再编辑";

let toastDismissTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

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

export function isDocumentOrAncestorTrashed(
  documents: DocumentPage[],
  docId: string | null | undefined
): boolean {
  if (!docId) return false;
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const visited = new Set<string>();
  let cursor: string | null = docId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const doc = docMap.get(cursor);
    if (!doc) return false;
    if (doc.trashed) return true;
    cursor = doc.parentId;
  }
  return false;
}

export function selectUnsortedRootDocuments(
  documents: DocumentPage[],
  spaceId: string
): DocumentPage[] {
  return documents.filter(
    (d) =>
      d.spaceId === spaceId &&
      !d.isCardSubpage &&
      !d.trashed &&
      d.folderId === null
  );
}

function resolveThemeMode(mode: SettingsThemeMode): ThemeMode {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function persistSettingsSilently(settings: AppSettingsDto): void {
  if (isTauriRuntime()) {
    void invokeUpdateAppSettings(settings).catch((err) => {
      console.error("[XT Craft SQLite] Failed to persist app_settings:", err);
    });
    return;
  }
  saveAppSettingsFallback(settings);
}

interface AppState {
  // Appearance & Chrome Panels
  theme: ThemeMode;
  isSidebarOpen: boolean;
  isInspectorOpen: boolean;
  focusMode: boolean;
  isQuickSearchOpen: boolean;
  isAgentModalOpen: boolean;
  appSettings: AppSettingsDto;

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
  templates: TemplateDto[];

  // Navigation, Tabs & Selection State
  activeSpaceId: string;
  openVaultTab: (vaultId: string, target: VaultTabTarget, title: string, background?: boolean) => void;
  clearVaultTabs: (vaultId: string) => void;
  sidebarSelection: SidebarSelection;
  activeSidebarSection: SidebarSection;
  expandedFolderIds: Record<string, boolean>;
  viewMode: ViewMode;
  activeDocumentId: string | null;
  selectedBlockId: string | null;
  focusedSearchTarget: FocusedSearchTarget | null;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  closedTabs: WorkspaceTab[];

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
  toggleFocusMode: () => void;
  setFocusMode: (focus: boolean) => void;
  updateAppSettings: (patch: Partial<AppSettingsDto>) => Promise<AppSettingsDto>;
  setQuickSearchOpen: (open: boolean) => void;
  setAgentModalOpen: (open: boolean) => void;

  // Multi-Tab Actions
  openTab: (
    target?: Partial<
      Pick<
        WorkspaceTab,
        | "docId"
        | "viewMode"
        | "sidebarSection"
        | "folderId"
        | "title"
        | "icon"
        | "spaceId"
      >
    >
  ) => string;
  closeTab: (tabId?: string) => void;
  reopenClosedTab: () => void;
  switchTab: (tabId: string) => void;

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
  setActiveSidebarSection: (section: SidebarSection) => void;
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
  updateTaskBlock: (
    docId: string,
    blockId: string,
    patch: {
      todoState?: TodoState;
      scheduleDate?: string | null;
      deadlineDate?: string | null;
      text?: string;
    }
  ) => void;
  toggleDocumentStar: (docId: string) => void;
  toggleDocumentTrash: (docId: string) => void;
  duplicateDocument: (docId: string) => void;
  permanentlyDeleteDocument: (docId: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  ensureTodayDailyNote: () => void;
  exportDocumentMarkdown: (docId: string) => Promise<string | null>;
  exportDocumentHtml: (docId: string) => Promise<ExportPayloadDto | null>;
  exportDocumentTextBundle: (
    docId: string,
    targetDir: string
  ) => Promise<string | null>;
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

  // F5-F8 Knowledge Actions
  getBacklinks: (blockId: string) => Promise<BacklinkDto[]>;
  listWorkspaceTasks: (spaceId?: string) => Promise<TaskItemDto[]>;
  listWorkspaceTags: (spaceId?: string) => Promise<TagSummaryDto[]>;
  loadTemplates: (spaceId?: string | null) => Promise<TemplateDto[]>;
  createTemplate: (payload: CreateTemplateRequest) => Promise<TemplateDto | null>;
  deleteTemplate: (id: string) => Promise<boolean>;
  createPageFromTemplate: (
    templateId: string,
    options?: {
      spaceId?: string;
      folderId?: string | null;
      title?: string | null;
    }
  ) => Promise<string | null>;
  saveLocalAsset: (input: {
    spaceId?: string;
    filename: string;
    mimeType: string;
    base64Data: string;
  }) => Promise<AssetDto | null>;
  readLocalAsset: (assetId: string) => Promise<AssetDataDto | null>;
}

const initialSettings = loadAppSettingsFallback();

const initialSnapshot: NavigationSnapshot = {
  spaceId: "space-personal",
  sidebarSelection: { kind: "quick", key: "all" },
  activeSidebarSection: "all",
  viewMode: "document",
  activeDocumentId: "doc-craft-architecture",
};

const initialDoc =
  INITIAL_DOCUMENTS.find((d) => d.id === initialSnapshot.activeDocumentId) ??
  INITIAL_DOCUMENTS[0];

const initialTab: WorkspaceTab = {
  id: "tab-initial",
  docId: initialDoc?.id ?? null,
  viewMode: "document",
  sidebarSection: "all",
  folderId: null,
  title: initialDoc?.title ?? "All Documents",
  icon: initialDoc?.icon ?? "📝",
  spaceId: initialSnapshot.spaceId,
};

const SIDEBAR_SECTION_TAB_META: Record<
  SidebarSection,
  { title: string; icon: string }
> = {
  all: { title: "All Documents", icon: "📚" },
  unsorted: { title: "Unsorted", icon: "📥" },
  daily: { title: "Daily Notes", icon: "📅" },
  calendar: { title: "Calendar", icon: "🗓️" },
  tasks: { title: "Tasks", icon: "✅" },
  tags: { title: "Tags", icon: "🏷️" },
  templates: { title: "Templates", icon: "🧩" },
  starred: { title: "Starred", icon: "⭐" },
  trash: { title: "Trash", icon: "🗑️" },
};

export function activeSurface(state: Pick<AppState, "tabs" | "activeTabId" | "activeSpaceId">): AppSurface {
  const vault = state.tabs.find((tab) => tab.id === state.activeTabId)?.vault;
  return vault ? { kind: "vault", vaultId: vault.vaultId } : { kind: "space", spaceId: state.activeSpaceId };
}

function vaultTabFor(state: AppState, vault: VaultTab, title: string): WorkspaceTab {
  const existing = state.tabs.find((tab) => {
    if (tab.vault?.vaultId !== vault.vaultId) return false;
    const old = tab.vault.target;
    const next = vault.target;
    if (old.type === "note" && next.type === "note") return old.noteId === next.noteId;
    return old.type === "view" && next.type === "view" && old.view === next.view && old.filter === next.filter;
  });
  return { id: existing?.id ?? createBlockId("tab"), docId: null, viewMode: "grid",
    sidebarSection: "all", spaceId: vault.vaultId, title, icon: "", vault };
}

function withVaultTab(state: AppState, tab: WorkspaceTab) {
  return state.tabs.some((candidate) => candidate.id === tab.id)
    ? state.tabs.map((candidate) => candidate.id === tab.id ? tab : candidate)
    : [...state.tabs, tab];
}

function currentLocation(state: AppState): NavigationSnapshot {
  return { spaceId: state.activeSpaceId, viewMode: state.viewMode, activeDocumentId: state.activeDocumentId,
    activeSidebarSection: state.activeSidebarSection, sidebarSelection: state.sidebarSelection,
    vault: state.tabs.find((tab) => tab.id === state.activeTabId)?.vault };
}

function syncActiveTab(
  tabs: WorkspaceTab[],
  activeTabId: string | null,
  patch: Partial<WorkspaceTab>
): WorkspaceTab[] {
  if (!activeTabId) return tabs;
  return tabs.map((t) => (t.id === activeTabId ? { ...t, ...patch } : t));
}

function upsertActiveTab(
  tabs: WorkspaceTab[],
  activeTabId: string | null,
  patch: {
    docId: string | null;
    viewMode: ViewMode;
    sidebarSection?: SidebarSection;
    folderId?: string | null;
    title: string;
    icon: string;
    spaceId: string;
  },
  fallbackSection: SidebarSection = "all"
): { tabs: WorkspaceTab[]; activeTabId: string } {
  if (activeTabId && tabs.some((t) => t.id === activeTabId && !t.vault)) {
    return {
      tabs: syncActiveTab(tabs, activeTabId, patch),
      activeTabId,
    };
  }
  const newTab: WorkspaceTab = {
    id: createBlockId("tab"),
    docId: patch.docId,
    viewMode: patch.viewMode,
    sidebarSection: patch.sidebarSection ?? fallbackSection,
    folderId: patch.folderId ?? null,
    title: patch.title,
    icon: patch.icon,
    spaceId: patch.spaceId,
  };
  return {
    tabs: [...tabs, newTab],
    activeTabId: newTab.id,
  };
}

function resolveTabSidebarState(
  tab: WorkspaceTab,
  folders: FolderNode[]
): {
  sidebarSelection: SidebarSelection;
  tabPatch: Partial<WorkspaceTab> | null;
} {
  const sectionMeta = SIDEBAR_SECTION_TAB_META[tab.sidebarSection];
  if (tab.viewMode === "grid" && tab.folderId) {
    const folder = folders.find(
      (f) => f.id === tab.folderId && f.spaceId === tab.spaceId
    );
    if (folder) {
      const needsMetaSync = tab.title !== folder.name || tab.icon !== "📁";
      return {
        sidebarSelection: { kind: "folder", folderId: folder.id },
        tabPatch: needsMetaSync ? { title: folder.name, icon: "📁" } : null,
      };
    }
    return {
      sidebarSelection: { kind: "quick", key: tab.sidebarSection },
      tabPatch: {
        folderId: null,
        title: sectionMeta.title,
        icon: sectionMeta.icon,
      },
    };
  }

  return {
    sidebarSelection: { kind: "quick", key: tab.sidebarSection },
    tabPatch: tab.folderId ? { folderId: null } : null,
  };
}

function resolveSidebarSelectionForSpace(
  selection: SidebarSelection,
  folders: FolderNode[],
  spaceId: string,
  fallbackSection: SidebarSection
): SidebarSelection {
  if (selection.kind !== "folder") {
    return selection;
  }
  const folderId = selection.folderId;
  const belongsToSpace = folders.some(
    (f) => f.id === folderId && f.spaceId === spaceId
  );
  return belongsToSpace ? selection : { kind: "quick", key: fallbackSection };
}

function resolveFolderIdForSpace(
  selection: SidebarSelection,
  folders: FolderNode[],
  spaceId: string,
  explicitFolderId?: string | null
): string | null {
  const candidate =
    explicitFolderId !== undefined
      ? explicitFolderId
      : selection.kind === "folder"
      ? selection.folderId
      : null;
  if (!candidate) return null;
  return folders.some((f) => f.id === candidate && f.spaceId === spaceId)
    ? candidate
    : null;
}

function pushHistory(
  state: Pick<AppState, "history" | "historyIndex">,
  next: NavigationSnapshot
): Pick<AppState, "history" | "historyIndex"> {
  const current = state.history[state.historyIndex];
  if (
    current &&
    JSON.stringify(current.vault) === JSON.stringify(next.vault) &&
    current.spaceId === next.spaceId &&
    current.viewMode === next.viewMode &&
    current.activeDocumentId === next.activeDocumentId &&
    current.activeSidebarSection === next.activeSidebarSection &&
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

function buildHistoryRestorePatch(
  state: AppState,
  nextIndex: number,
  snap: NavigationSnapshot
): Partial<AppState> {
  if (snap.vault) {
    const target = snap.vault.target;
    const title = state.tabs.find((tab) => JSON.stringify(tab.vault) === JSON.stringify(snap.vault))?.title
      ?? (target.type === "note" ? target.noteId.split("/").at(-1) ?? "笔记" : vaultViewTitle(target.view, target.filter));
    const tab = vaultTabFor(state, snap.vault, title);
    return { historyIndex: nextIndex, tabs: withVaultTab(state, tab), activeTabId: tab.id, activeDocumentId: null, selectedBlockId: null };
  }
  if (activeSurface(state).kind === "vault") {
    const craftTab = state.tabs.find((tab) => !tab.vault && tab.spaceId === snap.spaceId &&
      tab.docId === snap.activeDocumentId && tab.viewMode === snap.viewMode &&
      tab.sidebarSection === snap.activeSidebarSection &&
      (tab.folderId ?? null) === (snap.sidebarSelection.kind === "folder" ? snap.sidebarSelection.folderId : null));
    state = { ...state, activeTabId: craftTab?.id ?? null };
    if (!craftTab && snap.viewMode === "grid") {
      const tab: WorkspaceTab = { id: createBlockId("tab"), docId: snap.activeDocumentId, spaceId: snap.spaceId,
        viewMode: "grid", sidebarSection: snap.activeSidebarSection, title: SIDEBAR_SECTION_TAB_META[snap.activeSidebarSection].title,
        icon: SIDEBAR_SECTION_TAB_META[snap.activeSidebarSection].icon };
      state = { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
    }
  }
  const snapDoc = snap.activeDocumentId
    ? state.documents.find((d) => d.id === snap.activeDocumentId)
    : undefined;
  const nextSidebarSection = snap.activeSidebarSection;
  const snapSelection = snap.sidebarSelection;
  const resolvedFolder =
    snapSelection.kind === "folder"
      ? state.folders.find(
          (f) => f.id === snapSelection.folderId && f.spaceId === snap.spaceId
        )
      : undefined;
  const nextSidebarSelection: SidebarSelection =
    snapSelection.kind === "folder" && !resolvedFolder
      ? { kind: "quick", key: nextSidebarSection }
      : snapSelection;

  if (snap.viewMode === "document" && snapDoc) {
    const nextTabState = upsertActiveTab(
      state.tabs,
      state.activeTabId,
      {
        docId: snapDoc.id,
        viewMode: "document",
        sidebarSection: nextSidebarSection,
        folderId: null,
        title: snapDoc.title,
        icon: snapDoc.icon,
        spaceId: snapDoc.spaceId,
      },
      nextSidebarSection
    );
    return {
      historyIndex: nextIndex,
      activeSpaceId: snap.spaceId,
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: nextSidebarSection,
      viewMode: "document",
      activeDocumentId: snapDoc.id,
      selectedBlockId: snapDoc.blocks[0]?.id ?? null,
      ...nextTabState,
    };
  }

  const sectionMeta = SIDEBAR_SECTION_TAB_META[nextSidebarSection];
  const folderTitle = resolvedFolder?.name;
  const nextFolderId = resolvedFolder ? resolvedFolder.id : null;
  const nextDocId = snap.viewMode === "grid" ? (snapDoc?.id ?? null) : null;
  const hasActiveTab =
    state.activeTabId !== null &&
    state.tabs.some((t) => t.id === state.activeTabId);

  return {
    historyIndex: nextIndex,
    activeSpaceId: snap.spaceId,
    sidebarSelection: nextSidebarSelection,
    activeSidebarSection: nextSidebarSection,
    viewMode: "grid",
    activeDocumentId: nextDocId,
    selectedBlockId: snapDoc?.blocks[0]?.id ?? null,
    activeTabId: state.activeTabId,
    ...(hasActiveTab
      ? {
          tabs: syncActiveTab(state.tabs, state.activeTabId, {
            docId: nextDocId,
            viewMode: "grid",
            sidebarSection: nextSidebarSection,
            folderId: nextFolderId,
            spaceId: snap.spaceId,
            title: folderTitle ?? sectionMeta.title,
            icon: folderTitle ? "📁" : sectionMeta.icon,
          }),
        }
      : {}),
  };
}

export const useAppStore = create<AppState>((set, get) => ({
  theme: resolveThemeMode(initialSettings.theme),
  isSidebarOpen: initialSettings.isSidebarOpen,
  isInspectorOpen: initialSettings.isInspectorOpen,
  focusMode: false,
  isQuickSearchOpen: false,
  isAgentModalOpen: false,
  appSettings: initialSettings,

  isHydrated: false,
  saveStatus: "ready",
  dbPath: null,
  agentServerStatus: null,
  lastAgentSyncBanner: null,
  toast: null,

  spaces: INITIAL_SPACES,
  folders: INITIAL_FOLDERS,
  documents: INITIAL_DOCUMENTS,
  templates: INITIAL_TEMPLATES,

  activeSpaceId: initialSnapshot.spaceId,
  sidebarSelection: initialSnapshot.sidebarSelection,
  activeSidebarSection: initialSnapshot.activeSidebarSection,
  expandedFolderIds: { ...initialSettings.expandedFolderIds },
  viewMode: initialSnapshot.viewMode,
  activeDocumentId: initialSnapshot.activeDocumentId,
  selectedBlockId: "blk-arch-1",
  focusedSearchTarget: null,
  tabs: [initialTab],
  activeTabId: initialTab.id,
  closedTabs: [],

  history: [initialSnapshot],
  historyIndex: 0,

  setSaveStatus: (status) => set({ saveStatus: status }),
  clearFocusedSearchTarget: () => set({ focusedSearchTarget: null }),
  clearAgentSyncBanner: () => set({ lastAgentSyncBanner: null }),
  showToast: (message) => {
    if (toastDismissTimer !== null) {
      globalThis.clearTimeout(toastDismissTimer);
    }
    const nonce = Date.now();
    set({ toast: { message, nonce } });
    toastDismissTimer = globalThis.setTimeout(() => {
      toastDismissTimer = null;
      set((state) => (state.toast?.nonce === nonce ? { toast: null } : state));
    }, 2600);
  },
  clearToast: () => {
    if (toastDismissTimer !== null) {
      globalThis.clearTimeout(toastDismissTimer);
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
      const [tree, remoteSettings, remoteTemplates] = await Promise.all([
        invokeGetWorkspaceTree(),
        isTauriRuntime() ? invokeGetAppSettings() : Promise.resolve(null),
        isTauriRuntime() ? invokeListTemplates(null) : Promise.resolve(null),
      ]);

      const resolvedSettings: AppSettingsDto = remoteSettings
        ? {
            ...DEFAULT_APP_SETTINGS,
            ...remoteSettings,
            expandedFolderIds: {
              ...DEFAULT_APP_SETTINGS.expandedFolderIds,
              ...(remoteSettings.expandedFolderIds ?? {}),
            },
          }
        : isTauriRuntime()
        ? {
            ...DEFAULT_APP_SETTINGS,
            expandedFolderIds: { ...DEFAULT_APP_SETTINGS.expandedFolderIds },
          }
        : loadAppSettingsFallback();
      if (!isTauriRuntime()) {
        saveAppSettingsFallback(resolvedSettings);
      }

      const resolvedTheme = resolveThemeMode(resolvedSettings.theme);
      if (typeof document !== "undefined") {
        document.documentElement.classList.toggle(
          "dark",
          resolvedTheme === "dark"
        );
        applyAppSettingsToDocument(resolvedSettings, resolvedTheme);
      }

      if (!tree) {
        set({
          appSettings: resolvedSettings,
          theme: resolvedTheme,
          isSidebarOpen: resolvedSettings.isSidebarOpen,
          isInspectorOpen: resolvedSettings.isInspectorOpen,
          expandedFolderIds: resolvedSettings.expandedFolderIds,
          templates: remoteTemplates ?? get().templates,
          isHydrated: true,
          saveStatus: "ready",
        });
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
        activeSidebarSection: "all",
        viewMode: preferredDoc ? "document" : "grid",
        activeDocumentId: preferredDoc?.id ?? null,
      };

      const bootTab: WorkspaceTab = {
        id: state.activeTabId ?? "tab-initial",
        docId: bootSnap.activeDocumentId,
        viewMode: bootSnap.viewMode,
        sidebarSection: "all",
        folderId: null,
        title: preferredDoc?.title ?? "All Documents",
        icon: preferredDoc?.icon ?? "📝",
        spaceId: preferredSpaceId,
      };

      set({
        isHydrated: true,
        saveStatus: "saved",
        dbPath: tree.dbPath,
        appSettings: resolvedSettings,
        theme: resolveThemeMode(resolvedSettings.theme),
        isSidebarOpen: resolvedSettings.isSidebarOpen,
        isInspectorOpen: resolvedSettings.isInspectorOpen,
        expandedFolderIds: resolvedSettings.expandedFolderIds,
        templates:
          remoteTemplates && remoteTemplates.length > 0
            ? remoteTemplates
            : state.templates,
        spaces: tree.spaces.length > 0 ? tree.spaces : INITIAL_SPACES,
        folders: tree.folders.length > 0 ? tree.folders : INITIAL_FOLDERS,
        documents: docs,
        activeSpaceId: bootSnap.spaceId,
        activeSidebarSection: "all",
        viewMode: bootSnap.viewMode,
        activeDocumentId: bootSnap.activeDocumentId,
        selectedBlockId: preferredDoc?.blocks[0]?.id ?? null,
        tabs: [bootTab],
        activeTabId: bootTab.id,
        history: [bootSnap],
        historyIndex: 0,
      });
    } catch (err) {
      console.error("[XT Craft] SQLite hydration failed, using local fallback:", err);
      set({ isHydrated: true, saveStatus: "error" });
    }
  },

  setTheme: (theme) =>
    set((state) => {
      const nextSettings: AppSettingsDto = {
        ...state.appSettings,
        theme,
        updatedAt: Date.now(),
      };
      persistSettingsSilently(nextSettings);
      return { theme, appSettings: nextSettings };
    }),
  toggleTheme: () =>
    set((state) => {
      const nextTheme: ThemeMode = state.theme === "light" ? "dark" : "light";
      const nextSettings: AppSettingsDto = {
        ...state.appSettings,
        theme: nextTheme,
        updatedAt: Date.now(),
      };
      persistSettingsSilently(nextSettings);
      return { theme: nextTheme, appSettings: nextSettings };
    }),

  toggleSidebar: () =>
    set((state) => {
      const nextOpen = !state.isSidebarOpen;
      const nextSettings: AppSettingsDto = {
        ...state.appSettings,
        isSidebarOpen: nextOpen,
        updatedAt: Date.now(),
      };
      persistSettingsSilently(nextSettings);
      return { isSidebarOpen: nextOpen, appSettings: nextSettings };
    }),
  setSidebarOpen: (open) =>
    set((state) => {
      const nextSettings: AppSettingsDto = {
        ...state.appSettings,
        isSidebarOpen: open,
        updatedAt: Date.now(),
      };
      persistSettingsSilently(nextSettings);
      return { isSidebarOpen: open, appSettings: nextSettings };
    }),

  toggleInspector: () =>
    set((state) => {
      const nextOpen = !state.isInspectorOpen;
      const nextSettings: AppSettingsDto = {
        ...state.appSettings,
        isInspectorOpen: nextOpen,
        updatedAt: Date.now(),
      };
      persistSettingsSilently(nextSettings);
      return { isInspectorOpen: nextOpen, appSettings: nextSettings };
    }),

  toggleFocusMode: () => set((state) => ({ focusMode: !state.focusMode })),
  setFocusMode: (focus) => set({ focusMode: focus }),

  updateAppSettings: async (patch) => {
    const state = get();
    const merged: AppSettingsDto = {
      ...state.appSettings,
      ...patch,
      expandedFolderIds: patch.expandedFolderIds
        ? { ...patch.expandedFolderIds }
        : { ...state.appSettings.expandedFolderIds },
      updatedAt: Date.now(),
    };
    if (!isTauriRuntime()) {
      saveAppSettingsFallback(merged);
    }
    set({
      appSettings: merged,
      theme: resolveThemeMode(merged.theme),
      isSidebarOpen: merged.isSidebarOpen,
      isInspectorOpen: merged.isInspectorOpen,
      expandedFolderIds: merged.expandedFolderIds,
    });
    if (isTauriRuntime()) {
      try {
        const persisted = await invokeUpdateAppSettings(merged);
        if (persisted) {
          set({
            appSettings: persisted,
            theme: resolveThemeMode(persisted.theme),
            isSidebarOpen: persisted.isSidebarOpen,
            isInspectorOpen: persisted.isInspectorOpen,
            expandedFolderIds: persisted.expandedFolderIds,
          });
          return persisted;
        }
      } catch (err) {
        console.error("[XT Craft SQLite] update_app_settings failed:", err);
      }
    }
    return merged;
  },

  setQuickSearchOpen: (open) => set({ isQuickSearchOpen: open }),
  setAgentModalOpen: (open) => set({ isAgentModalOpen: open }),

  openVaultTab: (vaultId, target, title, background) => {
    const state = get();
    const vault = { vaultId, target };
    const tab = vaultTabFor(state, vault, title);
    if (background && tab.id !== state.activeTabId) {
      set({ tabs: withVaultTab(state, tab) });
      return;
    }
    const current = currentLocation(state);
    const history = pushHistory(state, current);
    set({ tabs: withVaultTab(state, tab), activeTabId: tab.id, activeDocumentId: null, selectedBlockId: null,
      ...pushHistory(history, { ...current, vault, activeDocumentId: null }) });
  },
  clearVaultTabs: (vaultId) => {
    const state = get();
    const tabs = state.tabs.filter((tab) => tab.vault?.vaultId !== vaultId);
    const active = tabs.find((tab) => tab.id === state.activeTabId) ?? tabs.at(-1);
    const current = currentLocation(state);
    const history = state.history.filter((snap) => snap.vault?.vaultId !== vaultId);
    set({ tabs, activeTabId: null, closedTabs: state.closedTabs.filter((tab) => tab.vault?.vaultId !== vaultId),
      history: history.length ? history : [{ ...current, vault: undefined }], historyIndex: Math.max(0, history.length - 1) });
    if (active) get().switchTab(active.id);
    else get().openTab({ docId: null, viewMode: "grid", sidebarSection: "all" });
  },

  openTab: (target) => {
    const state = get();
    const explicitDocId = target?.docId;
    const targetDoc =
      explicitDocId === null
        ? undefined
        : explicitDocId
        ? state.documents.find((d) => d.id === explicitDocId)
        : state.documents.find((d) => d.id === state.activeDocumentId);

    const viewMode: ViewMode =
      target?.viewMode ??
      (explicitDocId === null
        ? "grid"
        : explicitDocId
        ? "document"
        : state.viewMode);
    const sidebarSection: SidebarSection =
      target?.sidebarSection ?? state.activeSidebarSection;
    const docId =
      explicitDocId !== undefined
        ? explicitDocId
        : viewMode === "document"
        ? targetDoc?.id ?? null
        : null;
    const spaceId =
      target?.spaceId ??
      (docId !== null ? targetDoc?.spaceId : undefined) ??
      state.activeSpaceId;

    const sectionMeta = SIDEBAR_SECTION_TAB_META[sidebarSection];
    const requestedFolder =
      viewMode === "grid" && target?.folderId
        ? state.folders.find(
            (f) => f.id === target.folderId && f.spaceId === spaceId
          )
        : undefined;
    const folderId = requestedFolder ? requestedFolder.id : null;
    const nextSidebarSelection: SidebarSelection = requestedFolder
      ? { kind: "folder", folderId: requestedFolder.id }
      : { kind: "quick", key: sidebarSection };

    const resolvedTitle =
      target?.title ??
      (viewMode === "document" && docId !== null
        ? targetDoc?.title
        : undefined) ??
      (requestedFolder ? requestedFolder.name : sectionMeta.title);
    const resolvedIcon =
      target?.icon ??
      (viewMode === "document" && docId !== null
        ? targetDoc?.icon
        : undefined) ??
      (requestedFolder ? "📁" : sectionMeta.icon);

    const history = activeSurface(state).kind === "vault"
      ? pushHistory(state, { spaceId, viewMode, activeDocumentId: docId, sidebarSelection: nextSidebarSelection, activeSidebarSection: sidebarSection })
      : {};

    if (viewMode === "document" && docId !== null) {
      const existingTab = state.tabs.find(
        (t) => t.viewMode === "document" && t.docId === docId
      );
      if (existingTab) {
        const refreshedTabs = state.tabs.map((t) =>
          t.id === existingTab.id
            ? {
                ...t,
                viewMode,
                sidebarSection,
                folderId,
                title: resolvedTitle,
                icon: resolvedIcon,
                spaceId,
              }
            : t
        );
        set({
          ...history,
          tabs: refreshedTabs,
          activeTabId: existingTab.id,
          activeSpaceId: spaceId,
          viewMode,
          activeDocumentId: docId,
          activeSidebarSection: sidebarSection,
          sidebarSelection: nextSidebarSelection,
          selectedBlockId: targetDoc?.blocks[0]?.id ?? state.selectedBlockId,
        });
        return existingTab.id;
      }
    }

    const newTab: WorkspaceTab = {
      id: createBlockId("tab"),
      docId,
      viewMode,
      sidebarSection,
      folderId,
      title: resolvedTitle,
      icon: resolvedIcon,
      spaceId,
    };

    set({
      ...history,
      tabs: [...state.tabs, newTab],
      activeTabId: newTab.id,
      activeSpaceId: spaceId,
      viewMode,
      activeDocumentId: docId,
      activeSidebarSection: sidebarSection,
      sidebarSelection: nextSidebarSelection,
      selectedBlockId:
        docId !== null
          ? targetDoc?.blocks[0]?.id ?? state.selectedBlockId
          : null,
    });

    return newTab.id;
  },

  switchTab: (tabId) => {
    const state = get();
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.vault) {
      get().openVaultTab(tab.vault.vaultId, tab.vault.target, tab.title);
      return;
    }
    const doc = tab.docId
      ? state.documents.find((d) => d.id === tab.docId)
      : undefined;
    const { sidebarSelection, tabPatch } = resolveTabSidebarState(
      tab,
      state.folders
    );
    const history = activeSurface(state).kind === "vault"
      ? pushHistory(state, { spaceId: tab.spaceId, viewMode: tab.viewMode, activeDocumentId: tab.docId,
          activeSidebarSection: tab.sidebarSection, sidebarSelection })
      : {};
    set({
      ...(tabPatch ? { tabs: syncActiveTab(state.tabs, tab.id, tabPatch) } : {}),
      ...history,
      activeTabId: tab.id,
      activeSpaceId: tab.spaceId,
      viewMode: tab.viewMode,
      activeDocumentId: tab.docId,
      activeSidebarSection: tab.sidebarSection,
      sidebarSelection,
      selectedBlockId: doc?.blocks[0]?.id ?? null,
    });
  },

  closeTab: (tabId) => {
    const state = get();
    const targetId = tabId ?? state.activeTabId;
    if (!targetId) return;
    const idx = state.tabs.findIndex((t) => t.id === targetId);
    if (idx === -1) return;
    const closing = state.tabs[idx];
    const remaining = state.tabs.filter((t) => t.id !== targetId);
    const nextClosed = closing
      ? [closing, ...state.closedTabs].slice(0, 20)
      : state.closedTabs;

    if (remaining.length === 0) {
      set({
        tabs: [],
        activeTabId: null,
        closedTabs: nextClosed,
        viewMode: "grid",
        activeDocumentId: null,
      });
      return;
    }

    if (state.activeTabId === targetId) {
      const nextActive = remaining[Math.min(idx, remaining.length - 1)]!;
      if (nextActive.vault) {
        set({ tabs: remaining, closedTabs: nextClosed });
        get().switchTab(nextActive.id);
        return;
      }
      const doc = nextActive.docId
        ? state.documents.find((d) => d.id === nextActive.docId)
        : undefined;
      const { sidebarSelection, tabPatch } = resolveTabSidebarState(
        nextActive,
        state.folders
      );
      const nextTabs = tabPatch
        ? remaining.map((t) =>
            t.id === nextActive.id ? { ...t, ...tabPatch } : t
          )
        : remaining;
      set({
        tabs: nextTabs,
        activeTabId: nextActive.id,
        closedTabs: nextClosed,
        activeSpaceId: nextActive.spaceId,
        viewMode: nextActive.viewMode,
        activeDocumentId: nextActive.docId,
        activeSidebarSection: nextActive.sidebarSection,
        sidebarSelection,
        selectedBlockId: doc?.blocks[0]?.id ?? null,
      });
    } else {
      set({
        tabs: remaining,
        closedTabs: nextClosed,
      });
    }
  },

  reopenClosedTab: () => {
    const state = get();
    const [latest, ...restClosed] = state.closedTabs;
    if (!latest) return;
    if (latest.vault) {
      set({ closedTabs: restClosed });
      get().openVaultTab(latest.vault.vaultId, latest.vault.target, latest.title);
      return;
    }
    const doc = latest.docId
      ? state.documents.find((d) => d.id === latest.docId)
      : undefined;
    const { sidebarSelection, tabPatch } = resolveTabSidebarState(
      latest,
      state.folders
    );
    const restoredTab = tabPatch ? { ...latest, ...tabPatch } : latest;
    set({
      tabs: [...state.tabs, restoredTab],
      activeTabId: restoredTab.id,
      closedTabs: restClosed,
      activeSpaceId: restoredTab.spaceId,
      viewMode: restoredTab.viewMode,
      activeDocumentId: restoredTab.docId,
      activeSidebarSection: restoredTab.sidebarSection,
      sidebarSelection,
      selectedBlockId: doc?.blocks[0]?.id ?? null,
    });
  },

  switchSpace: (spaceId) => {
    const state = get();
    if (activeSurface(state).kind === "vault") {
      const tab = state.tabs.find((candidate) => !candidate.vault && candidate.spaceId === spaceId);
      if (tab) get().switchTab(tab.id);
      else get().openTab({ spaceId, docId: null, viewMode: "grid", sidebarSection: "all" });
      return;
    }
    if (state.activeSpaceId === spaceId) return;

    const firstDocInSpace =
      state.documents.find(
        (d) => d.spaceId === spaceId && !d.isCardSubpage && !d.trashed
      ) ?? null;

    const snapshot: NavigationSnapshot = {
      spaceId,
      sidebarSelection: { kind: "quick", key: "all" },
      activeSidebarSection: "all",
      viewMode: "grid",
      activeDocumentId: firstDocInSpace?.id ?? null,
    };

    set({
      activeSpaceId: spaceId,
      sidebarSelection: snapshot.sidebarSelection,
      activeSidebarSection: "all",
      viewMode: "grid",
      activeDocumentId: snapshot.activeDocumentId,
      selectedBlockId: firstDocInSpace?.blocks[0]?.id ?? null,
      tabs: syncActiveTab(state.tabs, state.activeTabId, {
        spaceId,
        viewMode: "grid",
        sidebarSection: "all",
        folderId: null,
        docId: snapshot.activeDocumentId,
        title: SIDEBAR_SECTION_TAB_META.all.title,
        icon: SIDEBAR_SECTION_TAB_META.all.icon,
      }),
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
        activeSidebarSection: "all",
        viewMode: "grid",
        activeDocumentId: null,
      };

      set((st) => ({
        spaces: [...st.spaces, newSpace],
        activeSpaceId: newSpace.id,
        sidebarSelection: snapshot.sidebarSelection,
        activeSidebarSection: "all",
        viewMode: "grid",
        activeDocumentId: null,
        selectedBlockId: null,
        tabs: syncActiveTab(st.tabs, st.activeTabId, {
          spaceId: newSpace.id,
          viewMode: "grid",
          sidebarSection: "all",
          folderId: null,
          docId: null,
          title: SIDEBAR_SECTION_TAB_META.all.title,
          icon: SIDEBAR_SECTION_TAB_META.all.icon,
        }),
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
      tabs: st.tabs.map((t) =>
        t.viewMode === "grid" && t.folderId === folderId
          ? { ...t, title: trimmedName }
          : t
      ),
      closedTabs: st.closedTabs.map((t) =>
        t.viewMode === "grid" && t.folderId === folderId
          ? { ...t, title: trimmedName }
          : t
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
    const clearDeletedFolderFromTab = (t: WorkspaceTab): WorkspaceTab => {
      if (!t.folderId || !deletedIds.has(t.folderId)) return t;
      if (t.viewMode === "grid") {
        const meta = SIDEBAR_SECTION_TAB_META[t.sidebarSection];
        return {
          ...t,
          folderId: null,
          title: meta.title,
          icon: meta.icon,
        };
      }
      return { ...t, folderId: null };
    };

    set((st) => ({
      folders: st.folders.filter((f) => !deletedIds.has(f.id)),
      documents: st.documents.map((d) =>
        d.folderId && deletedIds.has(d.folderId) ? { ...d, folderId: null } : d
      ),
      tabs: st.tabs.map(clearDeletedFolderFromTab),
      closedTabs: st.closedTabs.map(clearDeletedFolderFromTab),
      sidebarSelection: shouldResetSelection
        ? { kind: "quick", key: "all" }
        : st.sidebarSelection,
      activeSidebarSection: shouldResetSelection ? "all" : st.activeSidebarSection,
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
    if (isDocumentOrAncestorTrashed(state.documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }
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
      await flushPendingPageMetaSave(docId);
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

    const nextSection: SidebarSection =
      selection.kind === "quick" ? selection.key : "all";
    const resolvedFolder =
      selection.kind === "folder"
        ? state.folders.find(
            (f) => f.id === selection.folderId && f.spaceId === state.activeSpaceId
          )
        : undefined;
    const nextSelection: SidebarSelection =
      selection.kind === "folder" && !resolvedFolder
        ? { kind: "quick", key: "all" }
        : selection;
    const folderTitle = resolvedFolder?.name;
    const nextFolderId = resolvedFolder ? resolvedFolder.id : null;
    const sectionMeta = SIDEBAR_SECTION_TAB_META[nextSection];

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: nextSelection,
      activeSidebarSection: nextSection,
      viewMode: "grid",
      activeDocumentId: null,
    };

    set({
      sidebarSelection: nextSelection,
      activeSidebarSection: nextSection,
      viewMode: "grid",
      activeDocumentId: null,
      selectedBlockId: null,
      tabs: syncActiveTab(state.tabs, state.activeTabId, {
        viewMode: "grid",
        docId: null,
        sidebarSection: nextSection,
        folderId: nextFolderId,
        title: folderTitle ?? sectionMeta.title,
        icon: folderTitle ? "📁" : sectionMeta.icon,
      }),
      ...pushHistory(state, snapshot),
    });
  },

  setActiveSidebarSection: (section) => {
    const state = get();
    if (section === "daily") {
      get().ensureTodayDailyNote();
      return;
    }

    const selection: SidebarSelection = { kind: "quick", key: section };
    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: selection,
      activeSidebarSection: section,
      viewMode: "grid",
      activeDocumentId: null,
    };

    const sectionMeta = SIDEBAR_SECTION_TAB_META[section];

    set({
      activeSidebarSection: section,
      sidebarSelection: selection,
      viewMode: "grid",
      activeDocumentId: null,
      selectedBlockId: null,
      tabs: syncActiveTab(state.tabs, state.activeTabId, {
        viewMode: "grid",
        docId: null,
        sidebarSection: section,
        folderId: null,
        title: sectionMeta.title,
        icon: sectionMeta.icon,
      }),
      ...pushHistory(state, snapshot),
    });
  },

  toggleFolderExpanded: (folderId) =>
    set((state) => {
      const nextExpanded = {
        ...state.expandedFolderIds,
        [folderId]: !state.expandedFolderIds[folderId],
      };
      const nextSettings: AppSettingsDto = {
        ...state.appSettings,
        expandedFolderIds: nextExpanded,
        updatedAt: Date.now(),
      };
      persistSettingsSilently(nextSettings);
      return {
        expandedFolderIds: nextExpanded,
        appSettings: nextSettings,
      };
    }),

  openDocument: (docId) => {
    const state = get();
    const target = state.documents.find((d) => d.id === docId);
    if (!target) return;

    const nextSidebarSelection = resolveSidebarSelectionForSpace(
      state.sidebarSelection,
      state.folders,
      target.spaceId,
      state.activeSidebarSection
    );

    const snapshot: NavigationSnapshot = {
      spaceId: target.spaceId,
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: state.activeSidebarSection,
      viewMode: "document",
      activeDocumentId: target.id,
    };

    const nextTabState = upsertActiveTab(
      state.tabs,
      state.activeTabId,
      {
        docId: target.id,
        viewMode: "document",
        sidebarSection: state.activeSidebarSection,
        folderId: null,
        title: target.title,
        icon: target.icon,
        spaceId: target.spaceId,
      },
      state.activeSidebarSection
    );

    set({
      activeSpaceId: target.spaceId,
      sidebarSelection: nextSidebarSelection,
      viewMode: "document",
      activeDocumentId: target.id,
      selectedBlockId: target.blocks[0]?.id ?? null,
      isQuickSearchOpen: false,
      ...nextTabState,
      ...pushHistory(state, snapshot),
    });
  },

  openSearchResult: (pageId, blockId, query) => {
    const state = get();
    const target = state.documents.find((d) => d.id === pageId);
    if (!target) return;

    const nextSidebarSelection = resolveSidebarSelectionForSpace(
      state.sidebarSelection,
      state.folders,
      target.spaceId,
      state.activeSidebarSection
    );

    const snapshot: NavigationSnapshot = {
      spaceId: target.spaceId,
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: state.activeSidebarSection,
      viewMode: "document",
      activeDocumentId: target.id,
    };

    const targetBlockId =
      blockId === pageId ? (target.blocks[0]?.id ?? null) : blockId;

    const nextTabState = upsertActiveTab(
      state.tabs,
      state.activeTabId,
      {
        docId: target.id,
        viewMode: "document",
        sidebarSection: state.activeSidebarSection,
        folderId: null,
        title: target.title,
        icon: target.icon,
        spaceId: target.spaceId,
      },
      state.activeSidebarSection
    );

    set({
      activeSpaceId: target.spaceId,
      sidebarSelection: nextSidebarSelection,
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
      ...nextTabState,
      ...pushHistory(state, snapshot),
    });
  },

  setViewMode: (mode) => {
    const state = get();
    if (state.viewMode === mode) return;

    let doc = state.activeDocumentId
      ? state.documents.find((d) => d.id === state.activeDocumentId)
      : undefined;
    if (mode === "document" && !doc) {
      doc = state.documents.find(
        (d) =>
          d.spaceId === state.activeSpaceId && !d.isCardSubpage && !d.trashed
      );
    }
    const targetDocId = doc?.id ?? null;

    if (mode === "document" && (!targetDocId || !doc)) {
      return;
    }

    const sectionMeta = SIDEBAR_SECTION_TAB_META[state.activeSidebarSection];
    const activeFolder =
      mode === "grid" && state.sidebarSelection.kind === "folder"
        ? state.folders.find(
            (f) =>
              f.id ===
                (state.sidebarSelection as { kind: "folder"; folderId: string })
                  .folderId && f.spaceId === state.activeSpaceId
          )
        : undefined;
    const nextSidebarSelection: SidebarSelection =
      mode === "grid" &&
      state.sidebarSelection.kind === "folder" &&
      !activeFolder
        ? { kind: "quick", key: state.activeSidebarSection }
        : state.sidebarSelection;

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: state.activeSidebarSection,
      viewMode: mode,
      activeDocumentId: targetDocId,
    };

    const nextTabState =
      mode === "document" && doc
        ? upsertActiveTab(
            state.tabs,
            state.activeTabId,
            {
              docId: doc.id,
              viewMode: "document",
              sidebarSection: state.activeSidebarSection,
              folderId: null,
              title: doc.title,
              icon: doc.icon,
              spaceId: doc.spaceId,
            },
            state.activeSidebarSection
          )
        : {
            tabs: syncActiveTab(state.tabs, state.activeTabId, {
              viewMode: "grid",
              docId: targetDocId,
              spaceId: state.activeSpaceId,
              sidebarSection: state.activeSidebarSection,
              folderId: activeFolder ? activeFolder.id : null,
              title: activeFolder ? activeFolder.name : sectionMeta.title,
              icon: activeFolder ? "📁" : sectionMeta.icon,
            }),
          };

    set({
      viewMode: mode,
      sidebarSelection: nextSidebarSelection,
      activeDocumentId: targetDocId,
      selectedBlockId: state.selectedBlockId ?? doc?.blocks[0]?.id ?? null,
      ...nextTabState,
      ...pushHistory(state, snapshot),
    });
  },

  navigateBack: () => {
    const state = get();
    if (state.historyIndex > 0) {
      const nextIndex = state.historyIndex - 1;
      const snap = state.history[nextIndex];
      if (!snap) return;
      set(buildHistoryRestorePatch(state, nextIndex, snap));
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
    set(buildHistoryRestorePatch(state, nextIndex, snap));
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
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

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
              blockSpacing: state.appSettings.blockSpacing,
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
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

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

      const activeTabMatches = state.tabs.some(
        (t) => t.id === state.activeTabId && t.docId === docId
      );
      return {
        documents: nextDocs,
        ...(activeTabMatches && targetAfter
          ? {
              tabs: syncActiveTab(state.tabs, state.activeTabId, {
                title: (targetAfter as DocumentPage).title,
                icon: (targetAfter as DocumentPage).icon,
              }),
            }
          : {}),
      };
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
      if (existing.trashed || isDocumentOrAncestorTrashed(state.documents, existing.id)) {
        get().showToast(TRASH_READ_ONLY_MSG);
      }
      return existing;
    }

    const parentDoc = state.documents.find((d) => d.id === parentDocId);
    const themePreset =
      CARD_COVER_THEMES[info.cardTheme] ?? CARD_COVER_THEMES.sunset;
    const starterBlockId = createBlockId();
    const parentTrashed = isDocumentOrAncestorTrashed(state.documents, parentDocId);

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
      trashed: parentTrashed,
      cardTheme: info.cardTheme,
      cardColor: info.color,
      cardBadge: "Subpage Card",
      pageStyle: {
        fontFamily: parentDoc?.pageStyle.fontFamily ?? state.appSettings.defaultFont,
        backdrop: themePreset.mappedBackdrop,
        pageWidth: "standard",
        showCoverBand: themePreset.hasCoverBand,
        showSubtitleMeta: true,
        blockSpacing: state.appSettings.blockSpacing,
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

    if (parentTrashed) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return newCardDoc;
    }

    set((st) => ({
      documents: [...st.documents, newCardDoc],
    }));

    void persistContainerImmediately(newCardDoc, get().setSaveStatus);
    return newCardDoc;
  },

  convertBlockToCard: (docId, blockId, openImmediately = false) => {
    const state = get();
    if (isDocumentOrAncestorTrashed(state.documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return null;
    }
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
    const state = get();
    if (
      isDocumentOrAncestorTrashed(state.documents, parentDocId) ||
      isDocumentOrAncestorTrashed(state.documents, cardId)
    ) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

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
    set((st) => ({
      documents: st.documents.map((doc) => {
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
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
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
            const nextChecked = !blk.content.checked;
            const nextTodoState: TodoState = nextChecked ? "done" : "open";
            return {
              ...blk,
              content: {
                ...blk.content,
                checked: nextChecked,
                todoState: nextTodoState,
                completedAt: nextChecked ? Date.now() : undefined,
              },
              style: {
                ...blk.style,
                todoState: nextTodoState,
                completedAt: nextChecked ? Date.now() : undefined,
              },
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
      void flushPendingBlockSave(docId);
    }
  },

  updateTaskBlock: (docId, blockId, patch) => {
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

    let updatedDoc: DocumentPage | null = null;
    set((state) => ({
      documents: state.documents.map((doc) => {
        if (doc.id !== docId) return doc;
        updatedDoc = {
          ...doc,
          updatedAt: "刚刚保存",
          updatedAtMs: Date.now(),
          blocks: doc.blocks.map((blk) => {
            if (blk.id !== blockId) return blk;
            const nextTodoState =
              patch.todoState ??
              blk.style.todoState ??
              blk.content.todoState ??
              (blk.content.checked ? "done" : "open");
            const nextChecked = nextTodoState === "done";
            const nextCompletedAt =
              patch.todoState !== undefined
                ? nextTodoState === "done"
                  ? Date.now()
                  : undefined
                : blk.style.completedAt ?? blk.content.completedAt;
            const nextSchedule =
              patch.scheduleDate === undefined
                ? blk.style.scheduleDate ?? blk.content.scheduleDate
                : patch.scheduleDate ?? undefined;
            const nextDeadline =
              patch.deadlineDate === undefined
                ? blk.style.deadlineDate ?? blk.content.deadlineDate
                : patch.deadlineDate ?? undefined;
            const nextText =
              patch.text !== undefined ? patch.text : blk.content.text;

            return {
              ...blk,
              updatedAt: Date.now(),
              content: {
                ...blk.content,
                text: nextText,
                checked: nextChecked,
                todoState: nextTodoState,
                scheduleDate: nextSchedule,
                deadlineDate: nextDeadline,
                completedAt: nextCompletedAt,
              },
              style: {
                ...blk.style,
                listStyle: "todo",
                todoState: nextTodoState,
                scheduleDate: nextSchedule,
                deadlineDate: nextDeadline,
                completedAt: nextCompletedAt,
              },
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
      void flushPendingBlockSave(docId);
    }
  },

  toggleDocumentStar: (docId) => {
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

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
    let foundTarget = false;
    let parentIdToFlush: string | null = null;
    const idsToClear = new Set<string>();
    let restoredDocs: DocumentPage[] = [];

    set((state) => {
      const target = state.documents.find((d) => d.id === docId);
      if (!target) return {};
      foundTarget = true;
      nextTrashed = !target.trashed;
      const affectedIds = collectDescendantIds([docId], state.documents);
      for (const id of affectedIds) {
        idsToClear.add(id);
      }
      for (const d of state.documents) {
        if (affectedIds.has(d.id)) {
          for (const blk of d.blocks) {
            idsToClear.add(blk.id);
          }
        }
      }
      if (nextTrashed && target.parentId && !affectedIds.has(target.parentId)) {
        parentIdToFlush = target.parentId;
      }

      const nextDocs = state.documents.map((doc) =>
        affectedIds.has(doc.id) ? { ...doc, trashed: nextTrashed } : doc
      );
      if (!nextTrashed) {
        restoredDocs = nextDocs.filter((doc) => affectedIds.has(doc.id));
      }
      const isTrashingActiveDoc =
        nextTrashed &&
        state.viewMode === "document" &&
        state.activeDocumentId !== null &&
        affectedIds.has(state.activeDocumentId);
      const sectionMeta = SIDEBAR_SECTION_TAB_META[state.activeSidebarSection];
      const activeFolder =
        state.sidebarSelection.kind === "folder"
          ? state.folders.find(
              (f) =>
                f.id ===
                  (state.sidebarSelection as { kind: "folder"; folderId: string })
                    .folderId && f.spaceId === state.activeSpaceId
            )
          : undefined;
      const nextSidebarSelection = resolveSidebarSelectionForSpace(
        state.sidebarSelection,
        state.folders,
        state.activeSpaceId,
        state.activeSidebarSection
      );
      return {
        documents: nextDocs,
        ...(isTrashingActiveDoc
          ? {
              viewMode: "grid" as ViewMode,
              activeDocumentId: null,
              selectedBlockId: null,
              sidebarSelection: nextSidebarSelection,
              tabs: syncActiveTab(state.tabs, state.activeTabId, {
                viewMode: "grid",
                docId: null,
                folderId: activeFolder ? activeFolder.id : null,
                title: activeFolder ? activeFolder.name : sectionMeta.title,
                icon: activeFolder ? "📁" : sectionMeta.icon,
              }),
            }
          : {}),
      };
    });

    if (!foundTarget) return;

    const clearList = Array.from(idsToClear);
    clearPersistedSnapshotsForIds(clearList);
    if (!nextTrashed && restoredDocs.length > 0) {
      primePersistedSnapshotsForDocuments(restoredDocs);
    }

    const inFlight = collectInFlightSavePromises(clearList);
    if (parentIdToFlush) {
      const pid = parentIdToFlush;
      void flushPendingBlockSave(pid)
        .then(() => (inFlight.length > 0 ? Promise.all(inFlight) : undefined))
        .then(() => persistTrashStateImmediately(docId, nextTrashed, get().setSaveStatus));
      return;
    }

    if (inFlight.length > 0) {
      void Promise.all(inFlight).then(() => {
        if (!nextTrashed && restoredDocs.length > 0) {
          primePersistedSnapshotsForDocuments(restoredDocs, { onlyIfIdle: true });
        }
        return persistTrashStateImmediately(docId, nextTrashed, get().setSaveStatus);
      });
      return;
    }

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
    const nextSidebarSelection = shouldOpenCopy
      ? resolveSidebarSelectionForSpace(
          state.sidebarSelection,
          state.folders,
          copyDoc.spaceId,
          state.activeSidebarSection
        )
      : state.sidebarSelection;
    const snapshot: NavigationSnapshot = {
      spaceId: copyDoc.spaceId,
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: state.activeSidebarSection,
      viewMode: shouldOpenCopy ? "document" : state.viewMode,
      activeDocumentId: shouldOpenCopy ? copyDoc.id : state.activeDocumentId,
    };

    const nextTabState = shouldOpenCopy
      ? upsertActiveTab(
          state.tabs,
          state.activeTabId,
          {
            docId: copyDoc.id,
            viewMode: "document",
            sidebarSection: state.activeSidebarSection,
            folderId: null,
            title: copyDoc.title,
            icon: copyDoc.icon,
            spaceId: copyDoc.spaceId,
          },
          state.activeSidebarSection
        )
      : {};

    set({
      documents: [copyDoc, ...state.documents],
      ...(shouldOpenCopy
        ? {
            activeSpaceId: copyDoc.spaceId,
            sidebarSelection: nextSidebarSelection,
            viewMode: "document" as ViewMode,
            activeDocumentId: copyDoc.id,
            selectedBlockId: copyDoc.blocks[0]?.id ?? null,
            ...nextTabState,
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

    const updateTabsForPermanentDelete = (
      tabList: WorkspaceTab[]
    ): WorkspaceTab[] =>
      tabList.flatMap((t) => {
        if (t.docId && removedIds.has(t.docId)) {
          if (t.viewMode === "document") {
            return [];
          }
          return [{ ...t, docId: null }];
        }
        return [t];
      });

    const remainingDocs = state.documents.filter((d) => !removedIds.has(d.id));
    let remainingTabs = updateTabsForPermanentDelete(state.tabs);
    const remainingClosedTabs = updateTabsForPermanentDelete(state.closedTabs);

    const activeTabRemoved =
      state.activeTabId !== null &&
      !remainingTabs.some((t) => t.id === state.activeTabId);
    const wasActiveRemoved =
      state.activeDocumentId !== null && removedIds.has(state.activeDocumentId);

    let nextActiveTabId = state.activeTabId;
    let nextActiveSpaceId = state.activeSpaceId;
    let nextActiveSidebarSection = state.activeSidebarSection;
    let nextSidebarSelection = state.sidebarSelection;
    let nextViewMode = state.viewMode;
    let nextActiveDocumentId = state.activeDocumentId;
    let nextSelectedBlockId = state.selectedBlockId;

    if (activeTabRemoved) {
      const closedIdx = state.tabs.findIndex((t) => t.id === state.activeTabId);
      const nextTab =
        remainingTabs.length > 0
          ? remainingTabs[
              Math.min(Math.max(closedIdx, 0), remainingTabs.length - 1)
            ]!
          : null;
      if (nextTab) {
        const nextTabDoc = nextTab.docId
          ? remainingDocs.find((d) => d.id === nextTab.docId)
          : undefined;
        const { sidebarSelection: resolvedSelection, tabPatch } =
          resolveTabSidebarState(nextTab, state.folders);
        if (tabPatch) {
          remainingTabs = remainingTabs.map((t) =>
            t.id === nextTab.id ? { ...t, ...tabPatch } : t
          );
        }
        nextActiveTabId = nextTab.id;
        if (!nextTab.vault) nextActiveSpaceId = nextTab.spaceId;
        nextActiveSidebarSection = nextTab.sidebarSection;
        nextSidebarSelection = resolvedSelection;
        nextViewMode = nextTab.viewMode;
        nextActiveDocumentId = nextTab.docId;
        nextSelectedBlockId = nextTabDoc?.blocks[0]?.id ?? null;
      } else {
        nextActiveTabId = null;
        nextViewMode = "grid";
        nextActiveDocumentId = null;
        nextSelectedBlockId = null;
      }
    } else if (wasActiveRemoved) {
      nextViewMode = "grid";
      nextActiveDocumentId = null;
      nextSelectedBlockId = null;
      remainingTabs = syncActiveTab(remainingTabs, nextActiveTabId, {
        viewMode: nextViewMode,
        docId: null,
      });
    }

    set({
      documents: remainingDocs,
      tabs: remainingTabs,
      closedTabs: remainingClosedTabs,
      activeTabId: nextActiveTabId,
      activeSpaceId: nextActiveSpaceId,
      activeSidebarSection: nextActiveSidebarSection,
      sidebarSelection: nextSidebarSelection,
      viewMode: nextViewMode,
      activeDocumentId: nextActiveDocumentId,
      selectedBlockId: nextSelectedBlockId,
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

    const updateTabsForPermanentDelete = (
      tabList: WorkspaceTab[]
    ): WorkspaceTab[] =>
      tabList.flatMap((t) => {
        if (t.docId && removedIds.has(t.docId)) {
          if (t.viewMode === "document") {
            return [];
          }
          return [{ ...t, docId: null }];
        }
        return [t];
      });

    const remainingDocs = state.documents.filter((d) => !removedIds.has(d.id));
    let remainingTabs = updateTabsForPermanentDelete(state.tabs);
    const remainingClosedTabs = updateTabsForPermanentDelete(state.closedTabs);
    const activeTabRemoved =
      state.activeTabId !== null &&
      !remainingTabs.some((t) => t.id === state.activeTabId);
    const wasActiveRemoved =
      state.activeDocumentId !== null && removedIds.has(state.activeDocumentId);

    let nextActiveTabId = state.activeTabId;
    let nextActiveSpaceId = state.activeSpaceId;
    let nextActiveSidebarSection = state.activeSidebarSection;
    let nextSidebarSelection = state.sidebarSelection;
    let nextViewMode = state.viewMode;
    let nextActiveDocumentId = state.activeDocumentId;
    let nextSelectedBlockId = state.selectedBlockId;

    if (activeTabRemoved) {
      const closedIdx = state.tabs.findIndex((t) => t.id === state.activeTabId);
      const nextTab =
        remainingTabs.length > 0
          ? remainingTabs[
              Math.min(Math.max(closedIdx, 0), remainingTabs.length - 1)
            ]!
          : null;
      if (nextTab) {
        const nextTabDoc = nextTab.docId
          ? remainingDocs.find((d) => d.id === nextTab.docId)
          : undefined;
        const { sidebarSelection: resolvedSelection, tabPatch } =
          resolveTabSidebarState(nextTab, state.folders);
        if (tabPatch) {
          remainingTabs = remainingTabs.map((t) =>
            t.id === nextTab.id ? { ...t, ...tabPatch } : t
          );
        }
        nextActiveTabId = nextTab.id;
        if (!nextTab.vault) nextActiveSpaceId = nextTab.spaceId;
        nextActiveSidebarSection = nextTab.sidebarSection;
        nextSidebarSelection = resolvedSelection;
        nextViewMode = nextTab.viewMode;
        nextActiveDocumentId = nextTab.docId;
        nextSelectedBlockId = nextTabDoc?.blocks[0]?.id ?? null;
      } else {
        nextActiveTabId = null;
        nextViewMode = "grid";
        nextActiveDocumentId = null;
        nextSelectedBlockId = null;
      }
    } else if (wasActiveRemoved) {
      nextViewMode = "grid";
      nextActiveDocumentId = null;
      nextSelectedBlockId = null;
      remainingTabs = syncActiveTab(remainingTabs, nextActiveTabId, {
        viewMode: nextViewMode,
        docId: null,
      });
    }

    set({
      documents: remainingDocs,
      tabs: remainingTabs,
      closedTabs: remainingClosedTabs,
      activeTabId: nextActiveTabId,
      activeSpaceId: nextActiveSpaceId,
      activeSidebarSection: nextActiveSidebarSection,
      sidebarSelection: nextSidebarSelection,
      viewMode: nextViewMode,
      activeDocumentId: nextActiveDocumentId,
      selectedBlockId: nextSelectedBlockId,
      saveStatus: "saving",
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

    const existingToday = findDailyNoteForDate(
      state.documents,
      state.activeSpaceId,
      isoDate
    );

    const dailySelection: SidebarSelection = { kind: "quick", key: "daily" };

    if (existingToday) {
      const snapshot: NavigationSnapshot = {
        spaceId: state.activeSpaceId,
        sidebarSelection: dailySelection,
        activeSidebarSection: "daily",
        viewMode: "document",
        activeDocumentId: existingToday.id,
      };
      const nextTabState = upsertActiveTab(
        state.tabs,
        state.activeTabId,
        {
          docId: existingToday.id,
          viewMode: "document",
          sidebarSection: "daily",
          folderId: null,
          title: existingToday.title,
          icon: existingToday.icon,
          spaceId: existingToday.spaceId,
        },
        "daily"
      );
      set({
        sidebarSelection: dailySelection,
        activeSidebarSection: "daily",
        viewMode: "document",
        activeDocumentId: existingToday.id,
        selectedBlockId: existingToday.blocks[0]?.id ?? null,
        ...nextTabState,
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

    const pageTitle = `${now.getFullYear()}年${todayLabel} · Daily Note`;
    const templateId = state.appSettings.dailyNoteTemplateId;
    const tpl = templateId
      ? state.templates.find((t) => t.id === templateId)
      : undefined;

    const focusHeadingId = createBlockId("blk");
    const firstTodoId = createBlockId("blk");
    const logHeadingId = createBlockId("blk");
    const notesBlockId = createBlockId("blk");

    const blocks = tpl
      ? parseMarkdownToLocalBlocks(
          newId,
          tpl.contentMarkdown
            .replace(/\{\{date\}\}/g, isoDate)
            .replace(/\{\{cn_date\}\}/g, todayLabel)
            .replace(/\{\{weekday\}\}/g, weekday)
            .replace(/\{\{title\}\}/g, pageTitle)
        )
      : [
          {
            id: focusHeadingId,
            parentId: newId,
            type: "heading" as const,
            rank: "a1",
            content: { text: "今日核心聚焦" },
            style: {
              hierarchy: "subtitle" as const,
              decoration: "none" as const,
              align: "left" as const,
              listStyle: "none" as const,
              color: "default" as const,
            },
          },
          {
            id: firstTodoId,
            parentId: newId,
            type: "todo" as const,
            rank: "a2",
            content: {
              text: "完成今天最重要的一件事",
              checked: false,
            },
            style: {
              hierarchy: "body" as const,
              decoration: "none" as const,
              align: "left" as const,
              listStyle: "todo" as const,
              todoState: "open" as const,
              color: "default" as const,
            },
          },
          {
            id: logHeadingId,
            parentId: newId,
            type: "heading" as const,
            rank: "a3",
            content: { text: "灵感与 Agent 协同记录" },
            style: {
              hierarchy: "subtitle" as const,
              decoration: "none" as const,
              align: "left" as const,
              listStyle: "none" as const,
              color: "default" as const,
            },
          },
          {
            id: notesBlockId,
            parentId: newId,
            type: "text" as const,
            rank: "a4",
            content: {
              text: "随时记录今日想法、会议纪要，或由外部 Agent 通过 append_to_page(\"today\") 自动追加进展…",
            },
            style: {
              hierarchy: "body" as const,
              decoration: "focus" as const,
              align: "left" as const,
              listStyle: "none" as const,
              color: "amber" as const,
            },
          },
        ];

    const newDailyDoc: DocumentPage = {
      id: newId,
      parentId: null,
      spaceId: state.activeSpaceId,
      folderId: null,
      title: pageTitle,
      subtitle: `${now.getFullYear()}年${todayLabel} ${weekday} · 今日聚焦、任务清单与工作流随记`,
      icon: "📅",
      rank: newPageRank,
      updatedAt: "刚刚创建",
      updatedAtMs: Date.now(),
      dailyDate: todayLabel,
      starred: false,
      trashed: false,
      pageStyle: {
        fontFamily: state.appSettings.defaultFont,
        backdrop: "morning",
        pageWidth: state.appSettings.defaultPageWidth,
        showCoverBand: true,
        showSubtitleMeta: true,
        blockSpacing: state.appSettings.blockSpacing,
      },
      blocks,
    };

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: dailySelection,
      activeSidebarSection: "daily",
      viewMode: "document",
      activeDocumentId: newId,
    };

    const nextTabState = upsertActiveTab(
      state.tabs,
      state.activeTabId,
      {
        docId: newId,
        viewMode: "document",
        sidebarSection: "daily",
        folderId: null,
        title: newDailyDoc.title,
        icon: newDailyDoc.icon,
        spaceId: newDailyDoc.spaceId,
      },
      "daily"
    );

    set({
      documents: [newDailyDoc, ...state.documents],
      sidebarSelection: dailySelection,
      activeSidebarSection: "daily",
      viewMode: "document",
      activeDocumentId: newId,
      selectedBlockId: tpl ? (blocks[0]?.id ?? null) : firstTodoId,
      ...nextTabState,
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
      const relatedIds = Array.from(
        collectDescendantIds([docId], get().documents)
      );
      await Promise.all(
        relatedIds.flatMap((id) => [
          flushPendingPageMetaSave(id),
          flushPendingBlockSave(id),
        ])
      );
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

  exportDocumentHtml: async (docId) => {
    const state = get();
    const doc = state.documents.find((d) => d.id === docId);
    if (!doc) return null;

    if (isTauriRuntime()) {
      const relatedIds = Array.from(
        collectDescendantIds([docId], get().documents)
      );
      await Promise.all(
        relatedIds.flatMap((id) => [
          flushPendingPageMetaSave(id),
          flushPendingBlockSave(id),
        ])
      );
      try {
        const res = await invokeExportPageHtml(docId);
        if (res) return res;
      } catch (err) {
        console.error(
          "[XT Craft SQLite] export_page_html failed, falling back to local serializer:",
          err
        );
      }
    }

    return serializeDocumentToHtml(doc);
  },

  exportDocumentTextBundle: async (docId, targetDir) => {
    if (!isTauriRuntime()) {
      get().showToast("TextBundle 导出需在桌面端应用中使用");
      return null;
    }
    const relatedIds = Array.from(
      collectDescendantIds([docId], get().documents)
    );
    await Promise.all(
      relatedIds.flatMap((id) => [
        flushPendingPageMetaSave(id),
        flushPendingBlockSave(id),
      ])
    );
    try {
      const bundlePath = await invokeExportPageTextBundle(docId, targetDir);
      if (bundlePath) {
        get().showToast("已导出 TextBundle 归档包");
      }
      return bundlePath;
    } catch (err) {
      console.error("[XT Craft SQLite] export_page_textbundle failed:", err);
      get().showToast("TextBundle 导出失败");
      return null;
    }
  },

  importMarkdownDocument: async (title, markdown, folderId) => {
    const state = get();
    const trimmedMarkdown = markdown.trim();
    const headingMatch = /^#\s+(.+)$/m.exec(trimmedMarkdown);
    const resolvedTitle =
      title.trim() || headingMatch?.[1]?.trim() || "导入的 Markdown 文档";

    const targetFolderId = resolveFolderIdForSpace(
      state.sidebarSelection,
      state.folders,
      state.activeSpaceId,
      folderId
    );
    const nextSidebarSelection = resolveSidebarSelectionForSpace(
      state.sidebarSelection,
      state.folders,
      state.activeSpaceId,
      state.activeSidebarSection
    );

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
        fontFamily: state.appSettings.defaultFont,
        backdrop: "default",
        pageWidth: state.appSettings.defaultPageWidth,
        showCoverBand: true,
        showSubtitleMeta: true,
        blockSpacing: state.appSettings.blockSpacing,
      },
      blocks: parsedBlocks,
    };

    const snapshot: NavigationSnapshot = {
      spaceId: state.activeSpaceId,
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: state.activeSidebarSection,
      viewMode: "document",
      activeDocumentId: newId,
    };

    const nextTabState = upsertActiveTab(
      state.tabs,
      state.activeTabId,
      {
        docId: newId,
        viewMode: "document",
        sidebarSection: state.activeSidebarSection,
        folderId: null,
        title: newDoc.title,
        icon: newDoc.icon,
        spaceId: newDoc.spaceId,
      },
      state.activeSidebarSection
    );

    set({
      documents: [newDoc, ...state.documents],
      sidebarSelection: nextSidebarSelection,
      viewMode: "document",
      activeDocumentId: newId,
      selectedBlockId: parsedBlocks[0]?.id ?? null,
      saveStatus: "saved",
      ...nextTabState,
      ...pushHistory(state, snapshot),
    });

    get().showToast(`已导入「${resolvedTitle}」（${parsedBlocks.length} 个块）`);
    return newId;
  },

  createNewDocument: () => {
    const state = get();
    const folderId = resolveFolderIdForSpace(
      state.sidebarSelection,
      state.folders,
      state.activeSpaceId
    );
    const nextSidebarSelection = resolveSidebarSelectionForSpace(
      state.sidebarSelection,
      state.folders,
      state.activeSpaceId,
      state.activeSidebarSection
    );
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
        fontFamily: state.appSettings.defaultFont,
        backdrop: "default",
        pageWidth: state.appSettings.defaultPageWidth,
        showCoverBand: true,
        showSubtitleMeta: true,
        blockSpacing: state.appSettings.blockSpacing,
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
      sidebarSelection: nextSidebarSelection,
      activeSidebarSection: state.activeSidebarSection,
      viewMode: "document",
      activeDocumentId: newId,
    };

    const nextTabState = upsertActiveTab(
      state.tabs,
      state.activeTabId,
      {
        docId: newId,
        viewMode: "document",
        sidebarSection: state.activeSidebarSection,
        folderId: null,
        title: newDoc.title,
        icon: newDoc.icon,
        spaceId: newDoc.spaceId,
      },
      state.activeSidebarSection
    );

    set({
      documents: [newDoc, ...state.documents],
      sidebarSelection: nextSidebarSelection,
      viewMode: "document",
      activeDocumentId: newId,
      selectedBlockId: firstBlockId,
      ...nextTabState,
      ...pushHistory(state, snapshot),
    });

    void persistContainerImmediately(newDoc, get().setSaveStatus);
  },

  updatePageStyle: (docId, patch) => {
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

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
    if (isDocumentOrAncestorTrashed(get().documents, docId)) {
      get().showToast(TRASH_READ_ONLY_MSG);
      return;
    }

    const liveEditor = getActiveEditorForDoc(docId);
    if (liveEditor) {
      applyBlockStylePatchToEditor(liveEditor, blockId, patch);
      void flushPendingBlockSave(docId);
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
              else if (patch.listStyle === "toggle") nextType = "toggle";
              else if (
                blk.type === "todo" ||
                blk.type === "bullet" ||
                blk.type === "numbered" ||
                blk.type === "toggle"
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
      void flushPendingBlockSave(docId);
    }
  },

  getBacklinks: async (blockId) => {
    if (isTauriRuntime()) {
      await flushAllPendingSaves();
      try {
        const res = await invokeGetBacklinks(blockId);
        if (res) return res;
      } catch (err) {
        console.error("[XT Craft SQLite] get_backlinks failed:", err);
      }
    }
    return queryLocalBacklinks(get().documents, blockId);
  },

  listWorkspaceTasks: async (spaceId) => {
    const targetSpace = spaceId ?? get().activeSpaceId;
    if (isTauriRuntime()) {
      await flushAllPendingSaves();
      try {
        const res = await invokeListAllTasks(targetSpace);
        if (res) return res;
      } catch (err) {
        console.error("[XT Craft SQLite] list_all_tasks failed:", err);
      }
    }
    return queryLocalTasks(get().documents, targetSpace);
  },

  listWorkspaceTags: async (spaceId) => {
    const targetSpace = spaceId ?? get().activeSpaceId;
    if (isTauriRuntime()) {
      await flushAllPendingSaves();
      try {
        const res = await invokeListAllTags(targetSpace);
        if (res) return res;
      } catch (err) {
        console.error("[XT Craft SQLite] list_all_tags failed:", err);
      }
    }
    return queryLocalTags(get().documents, targetSpace);
  },

  loadTemplates: async (spaceId) => {
    const targetSpace = spaceId === undefined ? get().activeSpaceId : spaceId;
    if (isTauriRuntime()) {
      try {
        const res = await invokeListTemplates(targetSpace);
        if (res) {
          set({ templates: res });
          return res;
        }
      } catch (err) {
        console.error("[XT Craft SQLite] list_templates failed:", err);
      }
    }
    return get().templates;
  },

  createTemplate: async (payload) => {
    const cleanName = payload.name.trim();
    if (!cleanName) return null;

    if (isTauriRuntime()) {
      try {
        const created = await invokeCreateTemplate(payload);
        if (created) {
          set((st) => ({ templates: [created, ...st.templates] }));
          get().showToast(`已保存模板「${created.name}」`);
          return created;
        }
      } catch (err) {
        console.error("[XT Craft SQLite] create_template failed:", err);
        return null;
      }
    }

    const now = Date.now();
    const localTpl: TemplateDto = {
      id: createBlockId("tpl"),
      spaceId: payload.spaceId ?? null,
      name: cleanName,
      category: payload.category.trim() || "Custom",
      icon: payload.icon?.trim() || "📄",
      description: payload.description?.trim() ?? "",
      contentMarkdown: payload.contentMarkdown,
      isBuiltin: false,
      createdAt: now,
      updatedAt: now,
    };
    set((st) => ({ templates: [localTpl, ...st.templates] }));
    get().showToast(`已保存模板「${localTpl.name}」`);
    return localTpl;
  },

  deleteTemplate: async (id) => {
    const target = get().templates.find((t) => t.id === id);
    if (!target) return false;
    if (target.isBuiltin) {
      get().showToast("内置模板不可删除");
      return false;
    }

    if (isTauriRuntime()) {
      try {
        await invokeDeleteTemplate(id);
      } catch (err) {
        console.error("[XT Craft SQLite] delete_template failed:", err);
        return false;
      }
    }

    set((st) => ({
      templates: st.templates.filter((t) => t.id !== id),
    }));
    get().showToast(`已删除模板「${target.name}」`);
    return true;
  },

  createPageFromTemplate: async (templateId, options) => {
    const state = get();
    const spaceId = options?.spaceId ?? state.activeSpaceId;
    const folderId = resolveFolderIdForSpace(
      state.sidebarSelection,
      state.folders,
      spaceId,
      options?.folderId
    );

    if (isTauriRuntime()) {
      try {
        const created = await invokeCreatePageFromTemplate({
          templateId,
          spaceId,
          folderId,
          title: options?.title ?? null,
        });
        if (created) {
          const tree = await invokeGetWorkspaceTree();
          if (tree) {
            const nextDocs = reconcileRemoteWorkspaceTree(
              tree,
              get().documents,
              [created.id]
            );
            set({
              spaces: tree.spaces.length > 0 ? tree.spaces : state.spaces,
              folders: tree.folders.length > 0 ? tree.folders : state.folders,
              documents: nextDocs,
              saveStatus: "saved",
            });
          }
          get().openDocument(created.id);
          return created.id;
        }
      } catch (err) {
        console.error(
          "[XT Craft SQLite] create_page_from_template failed:",
          err
        );
        return null;
      }
    }

    const tpl = state.templates.find((t) => t.id === templateId);
    if (!tpl) return null;

    const now = new Date();
    const dateIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
      2,
      "0"
    )}-${String(now.getDate()).padStart(2, "0")}`;
    const cnDate = `${now.getMonth() + 1}月${now.getDate()}日`;
    const weekday = WEEKDAY_LABELS[now.getDay()] ?? "";
    const resolvedTitle = options?.title?.trim() || tpl.name;
    const expandedMd = tpl.contentMarkdown
      .replace(/\{\{date\}\}/g, dateIso)
      .replace(/\{\{cn_date\}\}/g, cnDate)
      .replace(/\{\{weekday\}\}/g, weekday)
      .replace(/\{\{title\}\}/g, resolvedTitle);

    const newId = createBlockId("doc");
    const parsedBlocks = parseMarkdownToLocalBlocks(
      newId,
      expandedMd,
      resolvedTitle
    );
    const rootDocsInSpace = state.documents.filter(
      (d) => d.spaceId === spaceId && !d.isCardSubpage
    );
    const newPageRank = generateRankBetween(
      null,
      rootDocsInSpace[0]?.rank ?? null
    );

    const newDoc: DocumentPage = {
      id: newId,
      parentId: null,
      spaceId,
      folderId,
      title: resolvedTitle,
      subtitle: tpl.description,
      icon: tpl.icon,
      rank: newPageRank,
      updatedAt: "刚刚创建",
      updatedAtMs: Date.now(),
      starred: false,
      trashed: false,
      pageStyle: {
        fontFamily: state.appSettings.defaultFont,
        backdrop: "default",
        pageWidth: state.appSettings.defaultPageWidth,
        showCoverBand: true,
        showSubtitleMeta: true,
        blockSpacing: state.appSettings.blockSpacing,
      },
      blocks: parsedBlocks,
    };

    set((st) => ({
      documents: [newDoc, ...st.documents],
    }));
    get().openDocument(newId);
    get().showToast(`已从模板「${tpl.name}」创建文档`);
    return newId;
  },

  saveLocalAsset: async (input) => {
    const spaceId = input.spaceId ?? get().activeSpaceId;
    if (isTauriRuntime()) {
      try {
        return await invokeSaveLocalAsset({
          spaceId,
          filename: input.filename,
          mimeType: input.mimeType,
          base64Data: input.base64Data,
        });
      } catch (err) {
        console.error("[XT Craft SQLite] save_local_asset failed:", err);
        return null;
      }
    }
    return saveLocalAssetFallback({
      spaceId,
      filename: input.filename,
      mimeType: input.mimeType,
      base64Data: input.base64Data,
    });
  },

  readLocalAsset: async (assetId) => {
    if (isTauriRuntime()) {
      try {
        return await invokeReadLocalAsset(assetId);
      } catch (err) {
        console.error("[XT Craft SQLite] read_local_asset failed:", err);
        return null;
      }
    }
    return readLocalAssetFallback(assetId);
  },
}));
