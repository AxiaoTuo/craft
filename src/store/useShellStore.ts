import { loadUiPrefs, saveUiPrefs } from "@/lib/tauri";
import { create } from "zustand";
import type { VaultTab, VaultTabTarget } from "@/types/vault";

export type ThemeMode = "light" | "dark";
export type ShellTab = { id: string; title: string; vault: VaultTab };
type HistoryEntry = Pick<ShellTab, "id" | "title" | "vault">;
type UiPrefs = { theme: ThemeMode; isSidebarOpen: boolean; isInspectorOpen: boolean };

type ShellState = UiPrefs & {
  tabs: ShellTab[];
  activeTabId: string | null;
  closedTabs: ShellTab[];
  history: HistoryEntry[];
  historyIndex: number;
  focusMode: boolean;
  isQuickSearchOpen: boolean;
  toast: string;
  openVaultTab: (vaultId: string, target: VaultTabTarget, title: string, background?: boolean, newTab?: boolean) => void;
  clearVaultTabs: (vaultId: string) => void;
  relocateNotes: (vaultId: string, moved: Record<string, string>) => void;
  switchTab: (id: string) => void;
  closeTab: (id?: string) => void;
  reopenClosedTab: () => void;
  navigateBack: () => void;
  navigateForward: () => void;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  toggleInspector: () => void;
  setFocusMode: (focus: boolean) => void;
  toggleTheme: () => void;
  setQuickSearchOpen: (open: boolean) => void;
  showToast: (message: string) => void;
};

const defaults: UiPrefs = { theme: "light", isSidebarOpen: true, isInspectorOpen: true };
let toastTimer: ReturnType<typeof setTimeout> | undefined;

function sameTargetExact(left: VaultTabTarget, right: VaultTabTarget): boolean {
  if (left.type === "view" && right.type === "view") {
    return left.view === right.view && left.filter === right.filter;
  }
  if (left.type === "note" && right.type === "note") {
    return left.noteId === right.noteId && left.segment === right.segment && left.heading === right.heading;
  }
  return false;
}

function historyFor(state: ShellState, tab: ShellTab) {
  const current = state.history[state.historyIndex];
  if (
    current?.id === tab.id &&
    current.vault.vaultId === tab.vault.vaultId &&
    sameTargetExact(current.vault.target, tab.vault.target)
  ) {
    return {};
  }
  const history = [...state.history.slice(0, state.historyIndex + 1), tab];
  return { history, historyIndex: history.length - 1 };
}

function sameTarget(left: VaultTabTarget, right: VaultTabTarget) {
  if (left.type === "view" && right.type === "view") return left.view === right.view && left.filter === right.filter;
  return left.type === "note" && right.type === "note" && left.noteId === right.noteId;
}

export const useShellStore = create<ShellState>((set, get) => {
  const navigate = (direction: -1 | 1) => {
    const state = get();
    const historyIndex = state.historyIndex + direction;
    const entry = state.history[historyIndex];
    if (!entry) return;
    const tabs = state.tabs.some((tab) => tab.id === entry.id)
      ? state.tabs.map((tab) => tab.id === entry.id ? entry : tab)
      : [...state.tabs, entry];
    set({ tabs, activeTabId: entry.id, historyIndex });
  };
  return {
    ...defaults,
    tabs: [],
    activeTabId: null,
    closedTabs: [],
    history: [],
    historyIndex: -1,
    focusMode: false,
    isQuickSearchOpen: false,
    toast: "",
    openVaultTab(vaultId, target, title, background = false, newTab = false) {
      const state = get();
      const entry = newTab ? undefined : state.tabs.find((tab) =>
        tab.vault.vaultId === vaultId && sameTarget(tab.vault.target, target)
      );
      const tab = { id: entry?.id ?? crypto.randomUUID(), title, vault: { vaultId, target } };
      const tabs = entry ? state.tabs.map((candidate) => candidate.id === tab.id ? tab : candidate) : [...state.tabs, tab];
      set(background && state.activeTabId ? { tabs } : { tabs, activeTabId: tab.id, ...historyFor(state, tab) });
    },
    clearVaultTabs(vaultId) {
      const state = get();
      const tabs = state.tabs.filter((tab) => tab.vault.vaultId !== vaultId);
      const keep = (entry: HistoryEntry) => entry.vault.vaultId !== vaultId;
      const history = state.history.filter(keep);
      const historyIndex = state.history.slice(0, state.historyIndex + 1).filter(keep).length - 1;
      const activeTabId = tabs.some((tab) => tab.id === state.activeTabId) ? state.activeTabId : tabs.at(-1)?.id ?? null;
      set({ tabs, activeTabId, history, historyIndex, closedTabs: state.closedTabs.filter(keep), isQuickSearchOpen: false });
    },
    relocateNotes(vaultId, moved) {
      const move = (entry: ShellTab) => {
        const { vault } = entry;
        if (vault.vaultId !== vaultId || vault.target.type !== "note") return entry;
        const noteId = moved[vault.target.noteId];
        return noteId ? { ...entry, vault: { ...vault, target: { ...vault.target, noteId } } } : entry;
      };
      set((state) => ({ tabs: state.tabs.map(move), closedTabs: state.closedTabs.map(move), history: state.history.map(move) }));
    },
    switchTab(id) {
      const state = get();
      const tab = state.tabs.find((candidate) => candidate.id === id);
      if (tab && id !== state.activeTabId) set({ activeTabId: id, ...historyFor(state, tab) });
    },
    closeTab(id = get().activeTabId ?? "") {
      const state = get();
      const at = state.tabs.findIndex((tab) => tab.id === id);
      if (at === -1) return;
      const closed = state.tabs[at];
      const tabs = state.tabs.filter((tab) => tab.id !== id);
      const closedTabs = [closed, ...state.closedTabs.filter((tab) => tab.id !== id)].slice(0, 20);
      if (id !== state.activeTabId) {
        set({ tabs, closedTabs });
        return;
      }
      const next = tabs[at] ?? tabs.at(-1);
      set({ tabs, closedTabs, activeTabId: next?.id ?? null, ...(next ? historyFor(state, next) : {}) });
    },
    reopenClosedTab() {
      const state = get();
      const [tab, ...closedTabs] = state.closedTabs;
      if (!tab) return;
      const tabs = state.tabs.some((candidate) => candidate.id === tab.id) ? state.tabs : [...state.tabs, tab];
      set({ tabs, closedTabs, activeTabId: tab.id, ...historyFor(state, tab) });
    },
    navigateBack: () => navigate(-1),
    navigateForward: () => navigate(1),
    setSidebarOpen: (isSidebarOpen) => set({ isSidebarOpen }),
    toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
    toggleInspector: () => set((state) => ({ isInspectorOpen: !state.isInspectorOpen })),
    setFocusMode: (focusMode) => set({ focusMode }),
    toggleTheme: () => set((state) => ({ theme: state.theme === "light" ? "dark" : "light" })),
    setQuickSearchOpen: (isQuickSearchOpen) => set({ isQuickSearchOpen }),
    showToast(message) {
      clearTimeout(toastTimer);
      set({ toast: message });
      toastTimer = setTimeout(() => set({ toast: "" }), 3000);
    },
  };
});

function prefs({ theme, isSidebarOpen, isInspectorOpen }: UiPrefs): UiPrefs {
  return { theme, isSidebarOpen, isInspectorOpen };
}

export function subscribeUiPrefs() {
  let active = true;
  const updated = new Set<keyof UiPrefs>();
  let pending = Promise.resolve();
  const stop = useShellStore.subscribe((state, previous) => {
    const current = prefs(state);
    for (const key of Object.keys(current) as (keyof UiPrefs)[]) {
      if (current[key] !== previous[key]) updated.add(key);
    }
    if (JSON.stringify(current) === JSON.stringify(prefs(previous))) return;
    pending = pending.then(() => saveUiPrefs(current)).catch((error: unknown) => {
      if (active) useShellStore.getState().showToast(`界面偏好保存失败：${String(error)}`);
    });
  });
  void loadUiPrefs<UiPrefs>().then((saved) => {
    if (!active) return;
    const current = useShellStore.getState();
    useShellStore.setState({
      theme: updated.has("theme") ? current.theme : saved.theme,
      isSidebarOpen: updated.has("isSidebarOpen") ? current.isSidebarOpen : saved.isSidebarOpen,
      isInspectorOpen: updated.has("isInspectorOpen") ? current.isInspectorOpen : saved.isInspectorOpen,
    });
  }).catch(() => undefined);
  return () => { active = false; stop(); };
}
