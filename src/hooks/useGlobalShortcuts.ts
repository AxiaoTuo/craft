import { useEffect } from "react";
import { getAdjacentTabId, resolveTabIndexForShortcut } from "@/components/layout/TabBar";
import { vaultViewTitle } from "@/lib/vaultNavigation";
import { useShellStore } from "@/store/useShellStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultViewKind } from "@/types/vault";

const views: Record<string, VaultViewKind> = {
  "nav.all_docs": "all-notes",
  "nav.calendar": "calendar",
  "nav.tasks": "tasks",
  "nav.tags": "tags",
  "nav.templates": "templates",
};

export function dispatchMenuAction(action: string): boolean {
  const shell = useShellStore.getState();
  const mount = useVaultStore.getState().mount;
  const view = views[action];
  if (view && mount) {
    shell.openVaultTab(mount.id, { type: "view", view }, vaultViewTitle(view));
    return true;
  }
  const dialog = (detail: string) => window.dispatchEvent(new CustomEvent("xtcraft:shell-dialog", { detail }));
  switch (action) {
    case "app.settings": dialog("settings"); return true;
    case "help.mcp_setup": dialog("mcp"); return true;
    case "help.shortcuts": dialog("shortcuts"); return true;
    case "file.new_tab":
      if (mount) shell.openVaultTab(mount.id, { type: "view", view: "desk" }, "主编台", false, true);
      return true;
    case "file.close_tab": shell.closeTab(); return true;
    case "file.reopen_tab": shell.reopenClosedTab(); return true;
    case "file.export_pdf": window.print(); return true;
    case "nav.back": shell.navigateBack(); return true;
    case "nav.forward": shell.navigateForward(); return true;
    case "nav.quick_open":
    case "nav.search": shell.setQuickSearchOpen(Boolean(mount)); return true;
    case "view.toggle_sidebar":
      if (shell.focusMode) {
        shell.setFocusMode(false);
        shell.setSidebarOpen(true);
      } else shell.toggleSidebar();
      return true;
    case "view.toggle_inspector":
      if (shell.focusMode) {
        shell.setFocusMode(false);
        if (!shell.isInspectorOpen) shell.toggleInspector();
      } else shell.toggleInspector();
      return true;
    case "view.focus_mode": shell.setFocusMode(!shell.focusMode); return true;
    case "view.toggle_theme": shell.toggleTheme(); return true;
    case "edit.find":
    case "file.export_md":
      return !window.dispatchEvent(new CustomEvent(action, { cancelable: true }));
    default: return false;
  }
}

const modActions: Record<string, string> = {
  t: "file.new_tab", w: "file.close_tab", o: "nav.quick_open", k: "nav.search",
  "[": "nav.back", "]": "nav.forward", ".": "view.focus_mode",
  "\\": "view.toggle_sidebar", ",": "app.settings", f: "edit.find", p: "file.export_pdf",
};
const modShiftActions: Record<string, string> = { t: "file.reopen_tab", f: "nav.search", l: "view.toggle_theme" };
const modAltActions: Record<string, string> = {
  i: "view.toggle_inspector", ",": "help.shortcuts",
  "1": "nav.all_docs", "2": "nav.calendar", "3": "nav.tasks", "4": "nav.tags", "5": "nav.templates",
};

export function useGlobalShortcuts() {
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const state = useShellStore.getState();
      if (event.ctrlKey && event.key === "Tab") {
        const id = getAdjacentTabId(state.tabs, state.activeTabId, event.shiftKey ? -1 : 1);
        if (id) {
          event.preventDefault();
          state.switchTab(id);
        }
        return;
      }
      if (!event.metaKey && !event.ctrlKey) return;
      if (event.shiftKey && (event.code === "BracketLeft" || event.code === "BracketRight")) {
        const id = getAdjacentTabId(state.tabs, state.activeTabId, event.code === "BracketLeft" ? -1 : 1);
        if (id) {
          event.preventDefault();
          state.switchTab(id);
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (!event.altKey && !event.shiftKey && event.metaKey) {
        const index = resolveTabIndexForShortcut(key, state.tabs.length);
        if (index !== null) {
          event.preventDefault();
          state.switchTab(state.tabs[index].id);
          return;
        }
      }
      const action = (event.altKey ? modAltActions : event.shiftKey ? modShiftActions : modActions)[key];
      if (action && dispatchMenuAction(action)) event.preventDefault();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
}
