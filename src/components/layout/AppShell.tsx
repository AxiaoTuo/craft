import { MainCanvas } from "@/components/canvas/MainCanvas";
import { CraftContextMenuHost } from "@/components/ui/CraftContextMenu";
import { AgentMcpModal } from "./AgentMcpModal";
import { Inspector } from "./Inspector";
import { QuickSearchModal } from "./QuickSearchModal";
import { Sidebar } from "./Sidebar";

export function AppShell() {
  return (
    <div
      onContextMenu={(e) => {
        if (!e.defaultPrevented) {
          e.preventDefault();
        }
      }}
      className="flex h-screen w-screen overflow-hidden bg-transparent text-[var(--text-primary)] select-none"
    >
      <Sidebar />
      <MainCanvas />
      <Inspector />
      <QuickSearchModal />
      <AgentMcpModal />
      <CraftContextMenuHost />
    </div>
  );
}
