import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "framer-motion";
import {
  Calendar,
  Check,
  ChevronsUpDown,
  Files,
  FolderPlus,
  PanelLeftClose,
  Plus,
  Search,
  Sparkles,
  SquarePen,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { toggleNativeWindowMaximize } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { QuickNavKey } from "@/types/block";
import { FolderTreeItem } from "./FolderTreeItem";

export function Sidebar() {
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const createSpace = useAppStore((s) => s.createSpace);
  const createFolder = useAppStore((s) => s.createFolder);
  const folders = useAppStore((s) => s.folders);
  const documents = useAppStore((s) => s.documents);
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const selectSidebarItem = useAppStore((s) => s.selectSidebarItem);
  const ensureTodayDailyNote = useAppStore((s) => s.ensureTodayDailyNote);
  const setQuickSearchOpen = useAppStore((s) => s.setQuickSearchOpen);
  const createNewDocument = useAppStore((s) => s.createNewDocument);
  const setAgentModalOpen = useAppStore((s) => s.setAgentModalOpen);
  const saveStatus = useAppStore((s) => s.saveStatus);
  const todayBadge = `${new Date().getDate()}日`;

  const [isCreateSpaceOpen, setIsCreateSpaceOpen] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [newSpaceBadge, setNewSpaceBadge] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const newFolderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isCreatingFolder) {
      window.requestAnimationFrame(() => {
        newFolderInputRef.current?.focus();
      });
    }
  }, [isCreatingFolder]);

  const activeSpace =
    spaces.find((sp) => sp.id === activeSpaceId) ?? spaces[0];

  const spaceDocs = documents.filter((d) => d.spaceId === activeSpaceId);
  const allCount = spaceDocs.filter((d) => !d.isCardSubpage && !d.trashed).length;
  const starredCount = spaceDocs.filter((d) => d.starred && !d.trashed).length;
  const trashCount = spaceDocs.filter((d) => d.trashed).length;

  const spaceFolders = folders.filter((f) => f.spaceId === activeSpaceId);
  const rootFolders = spaceFolders.filter((f) => f.parentId === null);

  const previewBadge = (
    newSpaceBadge.trim() ||
    newSpaceName.trim().replace(/\s+/g, "").slice(0, 2) ||
    "SP"
  ).toUpperCase();

  const handleSubmitCreateSpace = async () => {
    const trimmed = newSpaceName.trim();
    if (!trimmed) return;
    await createSpace(trimmed, newSpaceBadge.trim() || undefined);
    setNewSpaceName("");
    setNewSpaceBadge("");
    setIsCreateSpaceOpen(false);
  };

  const handleSubmitCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    if (trimmed) {
      await createFolder(trimmed, null);
    }
    setNewFolderName("");
    setIsCreatingFolder(false);
  };

  const quickNavItems: Array<{
    key: QuickNavKey;
    label: string;
    icon: typeof Files;
    badge?: string | number;
    accentClass?: string;
  }> = [
    {
      key: "all",
      label: "All Docs",
      icon: Files,
      badge: allCount,
      accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    },
    {
      key: "daily",
      label: "Daily Notes",
      icon: Calendar,
      badge: todayBadge,
      accentClass: "text-[#F43F5E]",
    },
    {
      key: "starred",
      label: "Starred",
      icon: Star,
      badge: starredCount > 0 ? starredCount : undefined,
      accentClass: "text-[#F59E0B]",
    },
    {
      key: "trash",
      label: "Trash",
      icon: Trash2,
      badge: trashCount > 0 ? trashCount : undefined,
      accentClass: "text-[var(--text-muted)]",
    },
  ];

  return (
    <>
      <AnimatePresence initial={false}>
        {isSidebarOpen && (
          <motion.aside
            key="craft-left-sidebar"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 252, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={CRAFT_SPRING}
            className="relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] select-none"
          >
            <div className="flex h-full w-[252px] flex-col">
              {/* Top Drag Bar + macOS Traffic Lights Safe Margin (pl-[76px]) */}
              <div
                data-tauri-drag-region
                onDoubleClick={() => void toggleNativeWindowMaximize()}
                className="flex h-[52px] shrink-0 items-center justify-end gap-1 pl-[76px] pr-3"
              >
                <div
                  data-tauri-drag-region
                  className="flex-1 h-full"
                />

                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <button
                      type="button"
                      onClick={createNewDocument}
                      aria-label="新建文档 (⌘N)"
                      className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                    >
                      <SquarePen className="h-4 w-4 stroke-[1.8]" />
                    </button>
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Content
                      sideOffset={6}
                      className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
                    >
                      新建页面 <span className="ml-1 opacity-60">⌘N</span>
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>

                <Tooltip.Root>
                  <Tooltip.Trigger asChild>
                    <button
                      type="button"
                      onClick={toggleSidebar}
                      aria-label="收起侧边栏 (⌘\)"
                      className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                    >
                      <PanelLeftClose className="h-4 w-4 stroke-[1.8]" />
                    </button>
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Content
                      sideOffset={6}
                      className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
                    >
                      隐藏侧边栏 <span className="ml-1 opacity-60">⌘\</span>
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>
              </div>

              {/* Space Switcher */}
              <div className="px-3 pb-2.5">
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2.5 rounded-[10px] p-1.5 text-left transition-colors hover:bg-[var(--bg-sidebar-hover)]"
                    >
                      <div
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[11px] font-bold tracking-tight text-white shadow-xs"
                        style={{ background: activeSpace?.accentGradient }}
                      >
                        {activeSpace?.badge}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-semibold leading-tight text-[var(--text-primary)]">
                          {activeSpace?.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] leading-none text-[var(--text-muted)]">
                          <Sparkles className="h-2.5 w-2.5 text-[var(--craft-accent)]" />
                          <span className="truncate">{activeSpace?.roleLabel}</span>
                        </div>
                      </div>
                      <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    </button>
                  </DropdownMenu.Trigger>

                  <DropdownMenu.Portal>
                    <DropdownMenu.Content
                      align="start"
                      sideOffset={6}
                      className="z-50 w-[232px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                    >
                      <div className="px-2 py-1 text-[10.5px] font-medium tracking-wide text-[var(--text-muted)]">
                        切换本地知识空间
                      </div>
                      {spaces.map((space) => {
                        const selected = space.id === activeSpaceId;
                        return (
                          <DropdownMenu.Item
                            key={space.id}
                            onSelect={() => switchSpace(space.id)}
                            className="flex items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                          >
                            <div
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[10px] font-bold text-white"
                              style={{ background: space.accentGradient }}
                            >
                              {space.badge}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium">
                                {space.name}
                              </div>
                              <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                {space.roleLabel}
                              </div>
                            </div>
                            {selected && (
                              <Check className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
                            )}
                          </DropdownMenu.Item>
                        );
                      })}

                      <DropdownMenu.Separator className="my-1.5 h-[1px] bg-[var(--border-subtle)]" />

                      <DropdownMenu.Item
                        onSelect={() => {
                          setNewSpaceName("");
                          setNewSpaceBadge("");
                          setIsCreateSpaceOpen(true);
                        }}
                        className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] font-medium text-[var(--craft-accent)] outline-none data-[highlighted]:bg-[var(--craft-accent-soft)]"
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border border-dashed border-[var(--craft-accent)]/40 bg-[var(--craft-accent-soft)]">
                          <Plus className="h-3.5 w-3.5" />
                        </span>
                        <span>新建空间…</span>
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </div>

              {/* Search Trigger Button (Cmd+K) */}
              <div className="px-3 pb-3">
                <button
                  type="button"
                  onClick={() => setQuickSearchOpen(true)}
                  className="flex h-[32px] w-full items-center gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="flex-1 text-left">Search or Jump...</span>
                  <kbd className="rounded-[5px] border border-[var(--border-subtle)] bg-black/[0.03] px-1.5 py-0.5 font-craft-sans text-[10.5px] font-medium text-[var(--text-muted)] dark:bg-white/[0.05]">
                    ⌘K
                  </kbd>
                </button>
              </div>

              {/* Scrollable Navigation + Folder Tree */}
              <div className="craft-scroll flex-1 overflow-y-auto px-2.5 pb-4">
                {/* Quick Access Entries */}
                <div className="space-y-0.5">
                  {quickNavItems.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      sidebarSelection.kind === "quick" &&
                      sidebarSelection.key === item.key;

                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => {
                          if (item.key === "daily") {
                            ensureTodayDailyNote();
                          } else {
                            selectSidebarItem({ kind: "quick", key: item.key });
                          }
                        }}
                        className={`relative flex h-[31px] w-full items-center gap-2.5 rounded-[8px] px-2.5 text-[13px] transition-colors ${
                          isActive
                            ? "font-medium text-[var(--text-primary)]"
                            : "font-normal text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {isActive && (
                          <motion.div
                            layoutId="sidebar-quick-pill"
                            transition={CRAFT_SNAPPY_SPRING}
                            className="absolute inset-0 rounded-[8px] bg-[var(--bg-sidebar-active)]"
                          />
                        )}
                        <Icon
                          className={`relative z-10 h-4 w-4 shrink-0 stroke-[1.85] ${item.accentClass}`}
                        />
                        <span className="relative z-10 flex-1 text-left truncate">
                          {item.label}
                        </span>
                        {item.badge !== undefined && (
                          <span className="relative z-10 rounded-full px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--text-muted)]">
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Folders & Documents Tree */}
                <div className="mt-5">
                  <div className="mb-1.5 flex items-center justify-between px-2.5">
                    <span className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                      文件夹
                    </span>
                    <div className="flex items-center gap-0.5">
                      <Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          <button
                            type="button"
                            onClick={() => {
                              setNewFolderName("");
                              setIsCreatingFolder(true);
                            }}
                            aria-label="新建文件夹"
                            className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                          >
                            <FolderPlus className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip.Trigger>
                        <Tooltip.Portal>
                          <Tooltip.Content
                            sideOffset={6}
                            className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
                          >
                            新建文件夹
                          </Tooltip.Content>
                        </Tooltip.Portal>
                      </Tooltip.Root>

                      <Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          <button
                            type="button"
                            onClick={createNewDocument}
                            aria-label="在当前空间新建文档"
                            className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip.Trigger>
                        <Tooltip.Portal>
                          <Tooltip.Content
                            sideOffset={6}
                            className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2 py-1 text-[11px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
                          >
                            新建页面
                          </Tooltip.Content>
                        </Tooltip.Portal>
                      </Tooltip.Root>
                    </div>
                  </div>

                  {/* Inline New Folder Creator */}
                  <AnimatePresence initial={false}>
                    {isCreatingFolder && (
                      <motion.div
                        key="inline-root-folder-creator"
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: "auto" }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={CRAFT_SNAPPY_SPRING}
                        className="mb-1.5 overflow-hidden px-1"
                      >
                        <div className="flex items-center gap-1 rounded-[8px] border border-[var(--craft-accent)]/45 bg-[var(--bg-elevated)] px-2 py-1 shadow-2xs">
                          <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[var(--craft-accent)]" />
                          <input
                            ref={newFolderInputRef}
                            type="text"
                            value={newFolderName}
                            onChange={(e) => setNewFolderName(e.target.value)}
                            placeholder="文件夹名称…"
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSubmitCreateFolder();
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setNewFolderName("");
                                setIsCreatingFolder(false);
                              }
                            }}
                            className="craft-selectable min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                          />
                          <button
                            type="button"
                            aria-label="确认创建文件夹"
                            onClick={() => void handleSubmitCreateFolder()}
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[var(--craft-accent)] hover:bg-[var(--craft-accent-soft)]"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="取消创建文件夹"
                            onClick={() => {
                              setNewFolderName("");
                              setIsCreatingFolder(false);
                            }}
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--bg-sidebar-hover)]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  <div className="space-y-0.5">
                    {rootFolders.map((folder) => (
                      <FolderTreeItem
                        key={folder.id}
                        folder={folder}
                        allFolders={spaceFolders}
                        documents={spaceDocs}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Bottom Local-First SQLite + Agent MCP Status Footer */}
              <button
                type="button"
                onClick={() => setAgentModalOpen(true)}
                className="flex h-[38px] w-full shrink-0 items-center justify-between border-t border-[var(--border-subtle)] px-3.5 text-left text-[11px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`h-1.5 w-1.5 rounded-full ${
                      saveStatus === "saving" || saveStatus === "hydrating"
                        ? "animate-pulse bg-amber-500"
                        : saveStatus === "error"
                        ? "bg-rose-500"
                        : "bg-emerald-500"
                    }`}
                  />
                  <span>
                    {saveStatus === "saving"
                      ? "SQLite · 自动保存中"
                      : "SQLite + MCP · Ready"}
                  </span>
                </div>
                <span className="font-craft-mono text-[10px] opacity-75">
                  9 MCP Tools
                </span>
              </button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Create New Space Dialog */}
      <Dialog.Root open={isCreateSpaceOpen} onOpenChange={setIsCreateSpaceOpen}>
        <AnimatePresence>
          {isCreateSpaceOpen && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay asChild>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={CRAFT_SNAPPY_SPRING}
                  className="fixed inset-0 z-50 bg-black/28 backdrop-blur-[3px] dark:bg-black/55"
                />
              </Dialog.Overlay>
              <Dialog.Content asChild>
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: -8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97, y: -6 }}
                  transition={CRAFT_SNAPPY_SPRING}
                  className="fixed left-1/2 top-[18%] z-50 w-[400px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <div
                        className="flex h-8 w-8 items-center justify-center rounded-[9px] text-[12px] font-bold text-white shadow-xs"
                        style={{
                          background:
                            "linear-gradient(135deg, #0087FF 0%, #5856D6 100%)",
                        }}
                      >
                        {previewBadge}
                      </div>
                      <div>
                        <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                          新建知识空间
                        </Dialog.Title>
                        <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                          隔离不同主题或项目的文档树与每日笔记
                        </Dialog.Description>
                      </div>
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭新建空间弹窗"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSubmitCreateSpace();
                    }}
                    className="space-y-3.5 px-4 py-4"
                  >
                    <div>
                      <label
                        htmlFor="craft-new-space-name"
                        className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        空间名称
                      </label>
                      <input
                        id="craft-new-space-name"
                        type="text"
                        autoFocus
                        value={newSpaceName}
                        onChange={(e) => setNewSpaceName(e.target.value)}
                        placeholder="例如：Product Studio、科研笔记…"
                        className="craft-selectable h-[34px] w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--craft-accent)]"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="craft-new-space-badge"
                        className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        徽标缩写（可选，最多 2 字符）
                      </label>
                      <input
                        id="craft-new-space-badge"
                        type="text"
                        maxLength={2}
                        value={newSpaceBadge}
                        onChange={(e) => setNewSpaceBadge(e.target.value)}
                        placeholder={previewBadge}
                        className="craft-selectable h-[34px] w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 font-craft-mono text-[12.5px] uppercase text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--craft-accent)]"
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <Dialog.Close asChild>
                        <button
                          type="button"
                          className="h-[31px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                        >
                          取消
                        </button>
                      </Dialog.Close>
                      <button
                        type="submit"
                        disabled={!newSpaceName.trim()}
                        className="h-[31px] rounded-[8px] bg-[var(--craft-accent)] px-3.5 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[var(--craft-accent-hover)] disabled:opacity-45"
                      >
                        创建空间
                      </button>
                    </div>
                  </form>
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>
    </>
  );
}
