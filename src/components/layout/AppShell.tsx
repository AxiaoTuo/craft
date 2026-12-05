import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { Settings2 } from "lucide-react";
import { VaultMountDialog } from "@/components/vault/VaultActions";
import { VaultDialog } from "@/components/vault/VaultControls";
import { useVaultBootstrap, VaultSearch, VaultSidebar, VaultSurface, VaultTopBar } from "@/components/vault/VaultSurface";
import { CraftContextMenuHost } from "@/components/ui/CraftContextMenu";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useShellStore } from "@/store/useShellStore";
import { useVaultStore } from "@/store/useVaultStore";
import { AgentMcpModal } from "./AgentMcpModal";
import { TabBar } from "./TabBar";

type ShellDialog = "settings" | "mcp" | "shortcuts";

export function AppShell() {
  useVaultBootstrap();
  const mount = useVaultStore((state) => state.mount);
  const ready = useVaultStore((state) => state.mountReady);
  const error = useVaultStore((state) => state.error);
  const tab = useShellStore((state) => state.tabs.find((item) => item.id === state.activeTabId)?.vault);
  const toast = useShellStore((state) => state.toast);
  const [dialog, setDialog] = useState<ShellDialog | null>(null);

  useEffect(() => {
    const open = (event: Event) => setDialog((event as CustomEvent<ShellDialog>).detail);
    window.addEventListener("xtcraft:shell-dialog", open);
    return () => window.removeEventListener("xtcraft:shell-dialog", open);
  }, []);

  const close = () => setDialog(null);
  const openDesk = () => {
    if (mount) useShellStore.getState().openVaultTab(mount.id, { type: "view", view: "desk" }, "主编台");
  };
  return (
    <div className="flex h-screen w-screen overflow-hidden" onContextMenu={(event) => {
      if (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]")) return;
      event.preventDefault();
    }}>
      {tab && <VaultSidebar tab={tab} />}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {tab ? (
          <>
            <VaultTopBar tab={tab} />
            <TabBar />
            <VaultSurface key={mount?.rootPath} tab={tab} />
          </>
        ) : (
          <>
            <header className="vault-toolbar vault-traffic-inset" data-tauri-drag-region>
              <strong data-tauri-drag-region>XT Craft</strong>
              <div className="vault-toolbar-tail" data-tauri-drag-region />
              <button aria-label="Blog-Notes 设置" onClick={() => setDialog("settings")}><Settings2 size={16} /></button>
            </header>
            <section className="vault-center">
              <h2>Blog-Notes</h2>
              {error && <p className="vault-error" role="alert">{error}</p>}
              {mount ? <button onClick={openDesk}>打开主编台</button> : !ready ? (
                <p role="status">正在读取知识库…</p>
              ) : <button className="vault-primary" onClick={() => setDialog("settings")}>选择知识库目录</button>}
            </section>
          </>
        )}
      </main>
      {mount && <VaultSearch key={mount.id} vaultId={mount.id} />}
      {dialog === "settings" && <VaultMountDialog close={close} />}
      {dialog === "mcp" && <AgentMcpModal close={close} />}
      {dialog === "shortcuts" && (
        <VaultDialog title="快捷键" close={close}>
          <dl className="vault-form">
            <div><dt>搜索</dt><dd>⌘K</dd></div>
            <div><dt>新建标签页</dt><dd>⌘T</dd></div>
            <div><dt>关闭与恢复标签页</dt><dd>⌘W / ⇧⌘T</dd></div>
            <div><dt>前进与后退</dt><dd>⌘] / ⌘[</dd></div>
            <div><dt>专注模式</dt><dd>⌘.</dd></div>
            <div><dt>查找与替换正文</dt><dd>⌘F</dd></div>
          </dl>
        </VaultDialog>
      )}
      <AnimatePresence>
        {toast && (
          <motion.div
            key="toast"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={CRAFT_SNAPPY_SPRING}
            className="vault-toast"
            role="status"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
      <CraftContextMenuHost />
    </div>
  );
}
