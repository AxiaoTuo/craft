import * as Tooltip from "@radix-ui/react-tooltip";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { dispatchMenuAction, useGlobalShortcuts } from "@/hooks/useGlobalShortcuts";
import { subscribeUiPrefs, useShellStore } from "@/store/useShellStore";

export { dispatchMenuAction };

export function App() {
  const theme = useShellStore((state) => state.theme);
  const title = useShellStore((state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.title);
  useGlobalShortcuts();

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    void Promise.resolve().then(() => getCurrentWindow().setTheme(theme)).catch(() => undefined);
  }, [theme]);

  useEffect(() => { document.title = title ? `${title} | XT Craft` : "XT Craft"; }, [title]);
  useEffect(subscribeUiPrefs, []);
  useEffect(() => {
    let active = true;
    const pending = listen<{ action: string }>("menu:action", ({ payload }) => {
      if (active) dispatchMenuAction(payload.action);
    });
    void pending.catch(() => undefined);
    return () => {
      active = false;
      void pending.then((stop) => stop()).catch(() => undefined);
    };
  }, []);

  return (
    <Tooltip.Provider delayDuration={260} skipDelayDuration={120}>
      <AppShell />
    </Tooltip.Provider>
  );
}

export default App;
