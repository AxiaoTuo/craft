import * as Tooltip from "@radix-ui/react-tooltip";
import { useEffect } from "react";
import {
  formatIsoDate,
  openOrCreateDailyNoteForDate,
} from "@/components/canvas/CalendarView";
import { AppShell } from "@/components/layout/AppShell";
import { resolveGridSectionTitle } from "@/components/layout/TopBar";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { downloadMarkdownFile } from "@/lib/persistence";
import {
  fetchRuntimeInfo,
  listenMenuAction,
  subscribeBlocksChangedEvent,
  syncNativeWindowTheme,
} from "@/lib/tauri";
import { activeSurface, useAppStore } from "@/store/useAppStore";
import type { TextHierarchy } from "@/types/block";

export const ALL_NATIVE_MENU_ACTION_IDS = [
  "app.settings",
  "file.new_doc",
  "file.new_from_template",
  "file.new_daily_note",
  "file.new_folder",
  "file.new_tab",
  "file.close_tab",
  "file.reopen_tab",
  "file.import_md",
  "file.export_md",
  "file.export_html",
  "file.export_textbundle",
  "file.export_pdf",
  "edit.find",
  "edit.group_card",
  "insert.toggle",
  "insert.table",
  "insert.equation",
  "insert.mermaid",
  "insert.code",
  "insert.callout",
  "insert.card",
  "insert.divider",
  "insert.pagebreak",
  "insert.file",
  "insert.block_link",
  "insert.date_today",
  "format.bold",
  "format.italic",
  "format.underline",
  "format.strike",
  "format.code",
  "format.highlight",
  "format.title",
  "format.subtitle",
  "format.heading",
  "format.body",
  "format.caption",
  "view.toggle_sidebar",
  "view.toggle_inspector",
  "view.focus_mode",
  "view.toggle_theme",
  "nav.quick_open",
  "nav.search",
  "nav.back",
  "nav.forward",
  "nav.all_docs",
  "nav.calendar",
  "nav.tasks",
  "nav.tags",
  "nav.templates",
  "help.shortcuts",
  "help.mcp_setup",
] as const;

export type NativeMenuActionId = (typeof ALL_NATIVE_MENU_ACTION_IDS)[number];

const FORMAT_HIERARCHY_MAP: Readonly<Record<string, TextHierarchy>> = {
  "format.title": "title",
  "format.subtitle": "subtitle",
  "format.heading": "heading",
  "format.body": "body",
  "format.caption": "caption",
};

function dispatchEditorCommandEvent(action: string): CustomEvent<{ action: string }> {
  const ev = new CustomEvent("xtcraft:editor-command", {
    detail: { action },
    cancelable: true,
  });
  window.dispatchEvent(ev);
  return ev;
}

export async function dispatchMenuAction(action: string): Promise<boolean> {
  const st = useAppStore.getState();
  const surface = activeSurface(st);
  if (surface.kind === "vault") {
    const vaultViewByMenu: Record<string, "all-notes" | "calendar" | "tasks" | "tags" | "templates"> = {
      "nav.all_docs": "all-notes",
      "nav.calendar": "calendar",
      "nav.tasks": "tasks",
      "nav.tags": "tags",
      "nav.templates": "templates",
    };
    const mappedView = vaultViewByMenu[action];
    if (mappedView) {
      const titles: Record<typeof mappedView, string> = {
        "all-notes": "全部文档",
        calendar: "时间线日历",
        tasks: "待办与队列",
        tags: "层级标签",
        templates: "规范模板库",
      };
      st.openVaultTab(surface.vaultId, { type: "view", view: mappedView }, titles[mappedView]);
      return true;
    }
    if (
      ["file.new_doc", "file.new_from_template", "file.new_daily_note", "file.new_folder", "file.import_md", "file.export_md", "file.export_html", "file.export_textbundle"].includes(action)
      || action.startsWith("insert.") || action.startsWith("format.") || action === "edit.group_card"
    ) return true;
  }

  switch (action) {
    case "app.settings":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-modal", {
          detail: { modal: "settings" },
        })
      );
      return true;

    case "file.new_doc":
      st.createNewDocument();
      return true;

    case "file.new_from_template":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-modal", {
          detail: { modal: "template-picker" },
        })
      );
      return true;

    case "file.new_daily_note":
      openOrCreateDailyNoteForDate(formatIsoDate(new Date()));
      return true;

    case "file.new_folder":
      if (st.focusMode) st.setFocusMode(false);
      if (!st.isSidebarOpen) st.setSidebarOpen(true);
      window.dispatchEvent(
        new CustomEvent("xtcraft:sidebar-action", {
          detail: { action: "new_folder" },
        })
      );
      return true;

    case "file.new_tab":
      st.openTab({ viewMode: "grid", docId: null, sidebarSection: "all" });
      return true;

    case "file.close_tab":
      st.closeTab();
      return true;

    case "file.reopen_tab":
      st.reopenClosedTab();
      return true;

    case "file.import_md":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-modal", {
          detail: { modal: "import-markdown" },
        })
      );
      return true;

    case "file.export_md": {
      if (!st.activeDocumentId) {
        st.showToast("请先打开要导出的文档");
        return true;
      }
      const doc = st.documents.find((d) => d.id === st.activeDocumentId);
      const md = await st.exportDocumentMarkdown(st.activeDocumentId);
      if (md) {
        downloadMarkdownFile(doc?.title ?? "document", md);
        st.showToast(`已导出 ${doc?.title ?? "document"}.md`);
      }
      return true;
    }

    case "file.export_html": {
      if (!st.activeDocumentId) {
        st.showToast("请先打开要导出的文档");
        return true;
      }
      const payload = await st.exportDocumentHtml(st.activeDocumentId);
      if (payload) {
        const blob = new Blob([payload.content], {
          type: payload.mimeType || "text/html;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = payload.filename;
        document.body.append(link);
        link.click();
        link.remove();
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
        st.showToast(`已导出 ${payload.filename}`);
      }
      return true;
    }

    case "file.export_textbundle":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-modal", {
          detail: { modal: "export-textbundle" },
        })
      );
      return true;

    case "file.export_pdf":
      if (st.activeDocumentId && st.viewMode !== "document") {
        st.setViewMode("document");
      }
      window.print();
      return true;

    case "edit.find": {
      const ev = dispatchEditorCommandEvent(action);
      if (!ev.defaultPrevented && st.viewMode !== "document") {
        st.showToast("请先打开文档后再使用页内查找");
      }
      return true;
    }

    case "edit.group_card": {
      const ev = dispatchEditorCommandEvent(action);
      if (!ev.defaultPrevented) {
        if (st.viewMode === "document" && st.activeDocumentId && st.selectedBlockId) {
          st.convertBlockToCard(st.activeDocumentId, st.selectedBlockId, false);
        } else if (st.viewMode !== "document") {
          st.showToast("请先打开文档并选中文本块后再转为卡片");
        }
      }
      return true;
    }

    case "insert.toggle":
    case "insert.table":
    case "insert.equation":
    case "insert.mermaid":
    case "insert.code":
    case "insert.callout":
    case "insert.card":
    case "insert.divider":
    case "insert.pagebreak":
    case "insert.file":
    case "insert.block_link":
    case "insert.date_today":
    case "format.bold":
    case "format.italic":
    case "format.underline":
    case "format.strike":
    case "format.code":
    case "format.highlight": {
      const ev = dispatchEditorCommandEvent(action);
      if (!ev.defaultPrevented && st.viewMode !== "document") {
        st.showToast("请先打开文档后再执行编辑或插入操作");
      }
      return true;
    }

    case "format.title":
    case "format.subtitle":
    case "format.heading":
    case "format.body":
    case "format.caption": {
      const ev = dispatchEditorCommandEvent(action);
      const hierarchy = FORMAT_HIERARCHY_MAP[action];
      if (!ev.defaultPrevented) {
        if (
          hierarchy &&
          st.viewMode === "document" &&
          st.activeDocumentId &&
          st.selectedBlockId
        ) {
          st.updateBlockStyle(st.activeDocumentId, st.selectedBlockId, {
            hierarchy,
          });
        } else if (st.viewMode !== "document") {
          st.showToast("请先打开文档后再调整段落样式");
        }
      }
      return true;
    }

    case "view.toggle_sidebar":
      if (st.focusMode) {
        st.setFocusMode(false);
        st.setSidebarOpen(true);
      } else {
        st.toggleSidebar();
      }
      return true;

    case "view.toggle_inspector":
      if (st.focusMode) {
        st.setFocusMode(false);
      }
      st.toggleInspector();
      return true;

    case "view.focus_mode":
      st.toggleFocusMode();
      return true;

    case "view.toggle_theme":
      st.toggleTheme();
      return true;

    case "nav.quick_open":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-quick-search", {
          detail: { mode: "quick-open" },
        })
      );
      st.setQuickSearchOpen(true);
      return true;

    case "nav.search":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-quick-search", {
          detail: { mode: "search" },
        })
      );
      st.setQuickSearchOpen(true);
      return true;

    case "nav.back":
      st.navigateBack();
      return true;

    case "nav.forward":
      st.navigateForward();
      return true;

    case "nav.all_docs":
      st.selectSidebarItem({ kind: "quick", key: "all" });
      return true;

    case "nav.calendar":
      st.selectSidebarItem({ kind: "quick", key: "calendar" });
      return true;

    case "nav.tasks":
      st.selectSidebarItem({ kind: "quick", key: "tasks" });
      return true;

    case "nav.tags":
      st.selectSidebarItem({ kind: "quick", key: "tags" });
      return true;

    case "nav.templates":
      st.selectSidebarItem({ kind: "quick", key: "templates" });
      return true;

    case "help.shortcuts":
      window.dispatchEvent(
        new CustomEvent("xtcraft:open-modal", {
          detail: { modal: "shortcuts" },
        })
      );
      return true;

    case "help.mcp_setup":
      st.setAgentModalOpen(true);
      return true;

    case "window.close":
      return true;

    default:
      return false;
  }
}

export function App() {
  const isHydrated = useAppStore((s) => s.isHydrated);
  const theme = useAppStore((s) => s.theme);
  const hydrateFromSqlite = useAppStore((s) => s.hydrateFromSqlite);
  const refreshAgentServerStatus = useAppStore(
    (s) => s.refreshAgentServerStatus
  );
  const applyRemoteBlocksChange = useAppStore((s) => s.applyRemoteBlocksChange);
  const lastAgentSyncBanner = useAppStore((s) => s.lastAgentSyncBanner);
  const clearAgentSyncBanner = useAppStore((s) => s.clearAgentSyncBanner);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const documents = useAppStore((s) => s.documents);
  const folders = useAppStore((s) => s.folders);
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const viewMode = useAppStore((s) => s.viewMode);

  useGlobalShortcuts();

  // Keep HTML .dark class and macOS native NSWindow vibrancy appearance synchronized
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    void syncNativeWindowTheme(theme);
  }, [theme]);

  // Hydrate workspace & local MCP Server status on startup
  useEffect(() => {
    void fetchRuntimeInfo();
    void hydrateFromSqlite();
    void refreshAgentServerStatus();
  }, [hydrateFromSqlite, refreshAgentServerStatus]);

  // Phase 4 Live Sync: listen for `db:blocks-changed` emitted by Rust Axum MCP/HTTP Server
  useEffect(() => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    void subscribeBlocksChangedEvent((payload) => {
      if (!disposed) {
        void applyRemoteBlocksChange(payload);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten?.();
      } else {
        unlistenFn = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, [applyRemoteBlocksChange]);

  // Native macOS menu:action listener (all 53 emitted menu IDs from src-tauri/src/menu.rs)
  useEffect(() => {
    let disposed = false;
    let unlistenFn: (() => void) | null = null;

    void listenMenuAction((payload) => {
      if (!disposed && payload?.action) {
        void dispatchMenuAction(payload.action);
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten?.();
      } else {
        unlistenFn = unlisten;
      }
    });

    return () => {
      disposed = true;
      unlistenFn?.();
    };
  }, []);

  // Auto-dismiss transient Agent Live Sync pill after 3.8s
  useEffect(() => {
    if (!lastAgentSyncBanner) return;
    const timer = window.setTimeout(() => {
      clearAgentSyncBanner();
    }, 3800);
    return () => window.clearTimeout(timer);
  }, [clearAgentSyncBanner, lastAgentSyncBanner]);

  const activeTab = useAppStore((s) => s.tabs.find((t) => t.id === s.activeTabId));

  // Keep SPA document.title synchronized with active page/card/view transition
  useEffect(() => {
    if (activeTab?.vault) {
      document.title = `${activeTab.title} | Blog-Notes`;
      return;
    }
    if (viewMode === "grid") {
      const sectionTitle = resolveGridSectionTitle(sidebarSelection, folders);
      document.title = `${sectionTitle} | XT Craft`;
      return;
    }
    const activeDoc = documents.find((d) => d.id === activeDocumentId);
    document.title = activeDoc
      ? `${activeDoc.title} | XT Craft`
      : "XT Craft";
  }, [activeDocumentId, activeTab, documents, folders, sidebarSelection, viewMode]);

  return (
    <Tooltip.Provider delayDuration={260} skipDelayDuration={120}>
      {isHydrated ? (
        <AppShell />
      ) : (
        <div
          data-hydrating="true"
          className="h-screen w-screen bg-transparent select-none"
        />
      )}
    </Tooltip.Provider>
  );
}

export default App;
