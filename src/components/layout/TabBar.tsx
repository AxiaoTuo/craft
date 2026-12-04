import { LayoutDashboard, Lock, PenLine } from "lucide-react";
import { getVaultZoneEditPolicy } from "@/lib/vaultWorkspaceBridge";
import { useVaultStore } from "@/store/useVaultStore";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "framer-motion";
import { Plus, RotateCcw, X } from "lucide-react";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";
import type { WorkspaceTab } from "@/types/block";

export function resolveTabIndexForShortcut(
  key: string,
  tabCount: number
): number | null {
  if (tabCount <= 0) return null;
  if (!/^[1-9]$/.test(key)) return null;
  const num = Number(key);
  if (num === 9) {
    return tabCount - 1;
  }
  const idx = num - 1;
  return idx < tabCount ? idx : null;
}

export function getAdjacentTabId(
  tabs: WorkspaceTab[],
  activeTabId: string | null,
  direction: 1 | -1
): string | null {
  if (tabs.length === 0) return null;
  const currentIdx = activeTabId
    ? tabs.findIndex((t) => t.id === activeTabId)
    : -1;
  if (currentIdx === -1) {
    return tabs[0]?.id ?? null;
  }
  const nextIdx = (currentIdx + direction + tabs.length) % tabs.length;
  return tabs[nextIdx]?.id ?? null;
}

export function TabBar() {
  const focusMode = useAppStore((s) => s.focusMode);
  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const closedTabs = useAppStore((s) => s.closedTabs);
  const openTab = useAppStore((s) => s.openTab);
  const switchTab = useAppStore((s) => s.switchTab);
  const closeTab = useAppStore((s) => s.closeTab);
  const reopenClosedTab = useAppStore((s) => s.reopenClosedTab);

  if (focusMode) {
    return null;
  }

  const handleTabContextMenu = (e: React.MouseEvent, tab: WorkspaceTab) => {
    const otherTabs = tabs.filter((t) => t.id !== tab.id);
    const items: CraftContextMenuItem[] = [
      {
        type: "item",
        id: `tab-close-${tab.id}`,
        label: "关闭标签页 (⌘W)",
        shortcut: "⌘W",
        onSelect: () => closeTab(tab.id),
      },
      {
        type: "item",
        id: `tab-close-others-${tab.id}`,
        label: "关闭其他标签页",
        disabled: otherTabs.length === 0,
        onSelect: () => {
          switchTab(tab.id);
          for (const other of otherTabs) {
            closeTab(other.id);
          }
        },
      },
      { type: "separator", id: `tab-sep-${tab.id}` },
      {
        type: "item",
        id: `tab-reopen-${tab.id}`,
        label: "重新打开关闭的标签页",
        shortcut: "⇧⌘T",
        disabled: closedTabs.length === 0,
        onSelect: () => reopenClosedTab(),
      },
    ];
    openCraftContextMenu(e, items);
  };

  return (
    <div
      role="tablist"
      aria-label="工作区标签栏"
      className="relative z-10 flex h-[34px] shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/60 px-2.5 backdrop-blur-md select-none"
    >
      <div className="craft-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
        <AnimatePresence initial={false}>
          {tabs.map((tab, idx) => {
            const isActive = tab.id === activeTabId;
            return (
              <motion.div
                key={tab.id}
                layout="position"
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.92 }}
                transition={CRAFT_SNAPPY_SPRING}
                onContextMenu={(e) => handleTabContextMenu(e, tab)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeTab(tab.id);
                  }
                }}
                className={`group relative flex h-[26px] max-w-[200px] min-w-[96px] shrink-0 items-center rounded-[7px] px-2 text-[12px] transition-colors ${
                  isActive
                    ? "font-medium text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)]"
                }`}
              >
                {isActive && (
                  <motion.div
                    layoutId="craft-tab-active"
                    transition={CRAFT_SNAPPY_SPRING}
                    className="absolute inset-0 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                  />
                )}

                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  title={`${tab.title}${idx < 8 ? ` (⌘${idx + 1})` : ""}`}
                  onClick={() => switchTab(tab.id)}
                  className="relative z-10 flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  <span className="shrink-0 text-[12.5px] leading-none">
                    {tab.vault ? (
                      tab.vault.target.type === "view" ? (
                        <LayoutDashboard size={12} />
                      ) : (() => {
                        const targetNoteId = tab.vault.target.noteId;
                        const note = useVaultStore
                          .getState()
                          .snapshot?.notes.find((n) => n.id === targetNoteId);
                        const editable = note
                          ? getVaultZoneEditPolicy(note).editableByDefault
                          : targetNoteId.startsWith("30_Me/") ||
                            targetNoteId.startsWith("40_Content/ideas/") ||
                            targetNoteId.startsWith("40_Content/drafts/");
                        return editable ? (
                          <PenLine aria-label="可编辑" size={12} />
                        ) : (
                          <Lock aria-label="默认只读" size={12} />
                        );
                      })()
                    ) : (
                      tab.icon
                    )}
                  </span>
                  <span className="truncate">{tab.title}</span>
                </button>

                <button
                  type="button"
                  aria-label={`关闭标签页 ${tab.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className={`relative z-10 ml-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] transition-opacity hover:bg-black/8 hover:text-[var(--text-primary)] dark:hover:bg-white/12 ${
                    isActive
                      ? "opacity-70 hover:opacity-100"
                      : "opacity-0 group-hover:opacity-80 hover:!opacity-100"
                  }`}
                >
                  <X className="h-2.5 w-2.5 stroke-[2.3]" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* Reopen Closed Tab & New Tab Actions */}
      <div className="flex shrink-0 items-center gap-1 pl-1">
        {closedTabs.length > 0 && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                aria-label="重新打开关闭的标签页 (⇧⌘T)"
                onClick={reopenClosedTab}
                className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content
                sideOffset={6}
                className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
              >
                恢复关闭的标签页 <span className="craft-shortcut-hint ml-1 opacity-60">⇧⌘T</span>
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        )}

        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              aria-label="新建标签页 (⌘T)"
              onClick={() =>
                openTab({
                  viewMode: "grid",
                  docId: null,
                  sidebarSection: "all",
                })
              }
              className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2]" />
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              sideOffset={6}
              className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
            >
              新建标签页 <span className="craft-shortcut-hint ml-1 opacity-60">⌘T</span>
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
    </div>
  );
}
