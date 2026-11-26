import * as Tooltip from "@radix-ui/react-tooltip";
import { useEffect } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import {
  fetchRuntimeInfo,
  subscribeBlocksChangedEvent,
  syncNativeWindowTheme,
} from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";

export function App() {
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

  // Auto-dismiss transient Agent Live Sync pill after 3.8s
  useEffect(() => {
    if (!lastAgentSyncBanner) return;
    const timer = window.setTimeout(() => {
      clearAgentSyncBanner();
    }, 3800);
    return () => window.clearTimeout(timer);
  }, [clearAgentSyncBanner, lastAgentSyncBanner]);

  // Keep SPA document.title synchronized with active page/card transition (modern-web-guidance `accessibility`)
  useEffect(() => {
    if (viewMode === "grid") {
      document.title = "卡片画布 | XT Craft";
      return;
    }
    const activeDoc = documents.find((d) => d.id === activeDocumentId);
    document.title = activeDoc
      ? `${activeDoc.title} | XT Craft`
      : "XT Craft";
  }, [activeDocumentId, documents, viewMode]);

  return (
    <Tooltip.Provider delayDuration={260} skipDelayDuration={120}>
      <AppShell />
    </Tooltip.Provider>
  );
}

export default App;
