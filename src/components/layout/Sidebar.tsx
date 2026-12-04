import { VaultSwitchEntry } from "@/components/vault/VaultSurface";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDown,
  ArrowUp,
  Calendar,
  CalendarDays,
  Check,
  CheckSquare,
  ChevronsUpDown,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  Files,
  FileText,
  FolderPlus,
  Hash,
  Inbox,
  LayoutTemplate,
  PanelLeftClose,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  formatIsoDate,
  openOrCreateDailyNoteForDate,
} from "@/components/canvas/CalendarView";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { copyTextToClipboard, queryLocalTasks } from "@/lib/persistence";
import { toggleNativeWindowMaximize } from "@/lib/tauri";
import {
  selectUnsortedRootDocuments,
  useAppStore,
} from "@/store/useAppStore";
import type { DocumentPage, QuickNavKey, SidebarSection } from "@/types/block";
import { FolderTreeItem } from "./FolderTreeItem";

export const SIDEBAR_SECTION_DEFAULT_ORDER: readonly SidebarSection[] = [
  "all",
  "unsorted",
  "daily",
  "calendar",
  "tasks",
  "tags",
  "templates",
  "starred",
  "trash",
];

export const OPTIONAL_CUSTOMIZABLE_SECTIONS: readonly SidebarSection[] = [
  "unsorted",
  "calendar",
  "tasks",
  "tags",
  "templates",
  "starred",
];

export function getVisibleOrderedSidebarSections(
  order: readonly SidebarSection[],
  hidden: readonly SidebarSection[]
): SidebarSection[] {
  const hiddenSet = new Set(
    hidden.filter((s) => OPTIONAL_CUSTOMIZABLE_SECTIONS.includes(s))
  );
  const normalizedOrder: SidebarSection[] = [];
  const seen = new Set<SidebarSection>();

  for (const s of order) {
    if (SIDEBAR_SECTION_DEFAULT_ORDER.includes(s) && !seen.has(s)) {
      seen.add(s);
      normalizedOrder.push(s);
    }
  }
  for (const s of SIDEBAR_SECTION_DEFAULT_ORDER) {
    if (!seen.has(s)) {
      seen.add(s);
      normalizedOrder.push(s);
    }
  }

  return normalizedOrder.filter((s) => !hiddenSet.has(s));
}

export function moveSidebarSection(
  order: readonly SidebarSection[],
  section: SidebarSection,
  direction: -1 | 1
): SidebarSection[] {
  const next = [...order];
  const idx = next.indexOf(section);
  if (idx === -1) return next;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= next.length) return next;
  const current = next[idx];
  const swap = next[targetIdx];
  if (!current || !swap) return next;
  next[idx] = swap;
  next[targetIdx] = current;
  return next;
}

export const SIDEBAR_PREFS_STORAGE_KEY = "xt-craft:sidebar-prefs:v1";

export interface SidebarPreferences {
  sectionOrder: SidebarSection[];
  hiddenSections: SidebarSection[];
}

export function normalizeSidebarPreferences(
  raw: Partial<SidebarPreferences> | null | undefined
): SidebarPreferences {
  const orderInput = Array.isArray(raw?.sectionOrder) ? raw.sectionOrder : [];
  const seen = new Set<SidebarSection>();
  const sectionOrder: SidebarSection[] = [];

  for (const item of orderInput) {
    if (
      typeof item === "string" &&
      SIDEBAR_SECTION_DEFAULT_ORDER.includes(item as SidebarSection) &&
      !seen.has(item as SidebarSection)
    ) {
      seen.add(item as SidebarSection);
      sectionOrder.push(item as SidebarSection);
    }
  }
  for (const def of SIDEBAR_SECTION_DEFAULT_ORDER) {
    if (!seen.has(def)) {
      seen.add(def);
      sectionOrder.push(def);
    }
  }

  const hiddenInput = Array.isArray(raw?.hiddenSections)
    ? raw.hiddenSections
    : [];
  const hiddenSet = new Set<SidebarSection>();
  for (const item of hiddenInput) {
    if (
      typeof item === "string" &&
      OPTIONAL_CUSTOMIZABLE_SECTIONS.includes(item as SidebarSection)
    ) {
      hiddenSet.add(item as SidebarSection);
    }
  }

  return {
    sectionOrder,
    hiddenSections: Array.from(hiddenSet),
  };
}

export function toggleSidebarSectionHidden(
  hidden: readonly SidebarSection[],
  section: SidebarSection
): SidebarSection[] {
  if (!OPTIONAL_CUSTOMIZABLE_SECTIONS.includes(section)) {
    return [...hidden];
  }
  return hidden.includes(section)
    ? hidden.filter((s) => s !== section)
    : [...hidden, section];
}

export function loadSidebarPreferences(): SidebarPreferences {
  try {
    if (typeof globalThis.localStorage === "undefined") {
      return normalizeSidebarPreferences(null);
    }
    const raw = globalThis.localStorage.getItem(SIDEBAR_PREFS_STORAGE_KEY);
    if (!raw) return normalizeSidebarPreferences(null);
    const parsed = JSON.parse(raw) as Partial<SidebarPreferences>;
    return normalizeSidebarPreferences(parsed);
  } catch {
    return normalizeSidebarPreferences(null);
  }
}

export function saveSidebarPreferences(prefs: SidebarPreferences): void {
  try {
    if (typeof globalThis.localStorage === "undefined") return;
    const normalized = normalizeSidebarPreferences(prefs);
    globalThis.localStorage.setItem(
      SIDEBAR_PREFS_STORAGE_KEY,
      JSON.stringify(normalized)
    );
  } catch {
    // Ignore storage quota or restricted environments
  }
}

export function resolveTasksBadgeCount(options: {
  isHydrated: boolean;
  localCount: number;
  remoteCount: number | null;
}): number {
  if (options.isHydrated) {
    return options.localCount;
  }
  return options.localCount > 0
    ? options.localCount
    : options.remoteCount ?? 0;
}

export function Sidebar() {
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const focusMode = useAppStore((s) => s.focusMode);
  const setFocusMode = useAppStore((s) => s.setFocusMode);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const isHydrated = useAppStore((s) => s.isHydrated);
  const spaces = useAppStore((s) => s.spaces);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const createSpace = useAppStore((s) => s.createSpace);
  const createFolder = useAppStore((s) => s.createFolder);
  const folders = useAppStore((s) => s.folders);
  const documents = useAppStore((s) => s.documents);
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const viewMode = useAppStore((s) => s.viewMode);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const selectSidebarItem = useAppStore((s) => s.selectSidebarItem);
  const setQuickSearchOpen = useAppStore((s) => s.setQuickSearchOpen);
  const createNewDocument = useAppStore((s) => s.createNewDocument);
  const openDocument = useAppStore((s) => s.openDocument);
  const openTab = useAppStore((s) => s.openTab);
  const toggleDocumentStar = useAppStore((s) => s.toggleDocumentStar);
  const duplicateDocument = useAppStore((s) => s.duplicateDocument);
  const toggleDocumentTrash = useAppStore((s) => s.toggleDocumentTrash);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const listWorkspaceTasks = useAppStore((s) => s.listWorkspaceTasks);
  const showToast = useAppStore((s) => s.showToast);
  const setAgentModalOpen = useAppStore((s) => s.setAgentModalOpen);
  const saveStatus = useAppStore((s) => s.saveStatus);
  const todayBadge = `${new Date().getDate()}日`;

  const [isCreateSpaceOpen, setIsCreateSpaceOpen] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [newSpaceBadge, setNewSpaceBadge] = useState("");
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const newFolderInputRef = useRef<HTMLInputElement | null>(null);

  const initialPrefs = useMemo(() => loadSidebarPreferences(), []);
  const [sectionOrder, setSectionOrder] = useState<SidebarSection[]>(
    initialPrefs.sectionOrder
  );
  const [hiddenSections, setHiddenSections] = useState<SidebarSection[]>(
    initialPrefs.hiddenSections
  );
  const [isCustomizeOpen, setIsCustomizeOpen] = useState(false);
  const [customizePos, setCustomizePos] = useState<{
    top: number;
    left: number;
  }>({ top: 140, left: 260 });
  const customizeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const customizePanelRef = useRef<HTMLDivElement | null>(null);
  const navScrollRef = useRef<HTMLDivElement | null>(null);
  const [remoteTaskCount, setRemoteTaskCount] = useState<number | null>(null);

  useEffect(() => {
    saveSidebarPreferences({ sectionOrder, hiddenSections });
  }, [hiddenSections, sectionOrder]);

  useEffect(() => {
    if (!isSidebarOpen || focusMode) {
      setIsCustomizeOpen(false);
    }
  }, [focusMode, isSidebarOpen]);

  useEffect(() => {
    if (!isCustomizeOpen || !isSidebarOpen || focusMode) return;
    const updatePosition = () => {
      const rect = customizeTriggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const maxTop =
        typeof window !== "undefined" ? Math.max(16, window.innerHeight - 360) : rect.top;
      setCustomizePos({
        top: Math.min(rect.top, maxTop),
        left: rect.right + 8,
      });
    };
    updatePosition();

    const handleNavScroll = () => {
      const containerRect = navScrollRef.current?.getBoundingClientRect();
      const triggerRect = customizeTriggerRef.current?.getBoundingClientRect();
      if (
        containerRect &&
        triggerRect &&
        (triggerRect.bottom < containerRect.top ||
          triggerRect.top > containerRect.bottom)
      ) {
        setIsCustomizeOpen(false);
        return;
      }
      updatePosition();
    };

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        customizePanelRef.current?.contains(target) ||
        customizeTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setIsCustomizeOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsCustomizeOpen(false);
        customizeTriggerRef.current?.focus();
      }
    };

    const navScrollEl = navScrollRef.current;
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", updatePosition);
    navScrollEl?.addEventListener("scroll", handleNavScroll, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", updatePosition);
      navScrollEl?.removeEventListener("scroll", handleNavScroll);
    };
  }, [focusMode, isCustomizeOpen, isSidebarOpen]);

  useEffect(() => {
    if (isCreatingFolder && isSidebarOpen && !focusMode) {
      const rafId = window.requestAnimationFrame(() => {
        newFolderInputRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(rafId);
    }
    return undefined;
  }, [focusMode, isCreatingFolder, isSidebarOpen]);

  // Listen for `xtcraft:sidebar-action` (`{ action: "new_folder" }`)
  useEffect(() => {
    const onSidebarAction = (e: Event) => {
      const detail = (e as CustomEvent<{ action?: string }>).detail;
      if (detail?.action === "new_folder") {
        const st = useAppStore.getState();
        if (st.focusMode) {
          setFocusMode(false);
        }
        if (!st.isSidebarOpen) {
          setSidebarOpen(true);
        }
        setNewFolderName("");
        setIsCreatingFolder(true);
      }
    };
    window.addEventListener("xtcraft:sidebar-action", onSidebarAction);
    return () =>
      window.removeEventListener("xtcraft:sidebar-action", onSidebarAction);
  }, [setFocusMode, setSidebarOpen]);

  // Hydrate task count for Tasks badge on space change
  useEffect(() => {
    let cancelled = false;
    setRemoteTaskCount(null);
    void listWorkspaceTasks(activeSpaceId).then((tasks) => {
      if (!cancelled) {
        const todayIso = formatIsoDate(new Date());
        const dueToday = tasks.filter(
          (t) =>
            t.todoState === "open" &&
            t.scheduleDate !== null &&
            t.scheduleDate <= todayIso
        ).length;
        const count =
          dueToday > 0
            ? dueToday
            : tasks.filter((t) => t.todoState === "open").length;
        setRemoteTaskCount(count);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, listWorkspaceTasks]);

  const activeSpace =
    spaces.find((sp) => sp.id === activeSpaceId) ?? spaces[0];

  const spaceDocs = useMemo(
    () => documents.filter((d) => d.spaceId === activeSpaceId),
    [activeSpaceId, documents]
  );
  const allCount = spaceDocs.filter((d) => !d.isCardSubpage && !d.trashed).length;
  const unsortedDocs = useMemo(
    () => selectUnsortedRootDocuments(documents, activeSpaceId),
    [activeSpaceId, documents]
  );
  const starredCount = spaceDocs.filter((d) => d.starred && !d.trashed).length;
  const trashCount = spaceDocs.filter((d) => d.trashed).length;

  const localOpenOrTodayTaskCount = useMemo(() => {
    const todayIso = formatIsoDate(new Date());
    const localTasks = queryLocalTasks(documents, activeSpaceId);
    const dueToday = localTasks.filter(
      (t) =>
        t.todoState === "open" &&
        t.scheduleDate !== null &&
        t.scheduleDate <= todayIso
    ).length;
    if (dueToday > 0) return dueToday;
    return localTasks.filter((t) => t.todoState === "open").length;
  }, [activeSpaceId, documents]);

  const tasksBadgeCount = resolveTasksBadgeCount({
    isHydrated,
    localCount: localOpenOrTodayTaskCount,
    remoteCount: remoteTaskCount,
  });

  const spaceFolders = folders.filter((f) => f.spaceId === activeSpaceId);
  const rootFolders = spaceFolders.filter((f) => f.parentId === null);

  const isRootAncestorOfActive = (rootDocId: string): boolean => {
    if (activeDocumentId === rootDocId) return true;
    const byId = new Map(documents.map((d) => [d.id, d]));
    let cur = activeDocumentId ? byId.get(activeDocumentId) : undefined;
    let guard = 0;
    while (cur && guard < 16) {
      guard += 1;
      if (cur.id === rootDocId) return true;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return false;
  };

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

  const handleUnsortedDocContextMenu = (
    e: React.MouseEvent,
    doc: DocumentPage
  ) => {
    const items: CraftContextMenuItem[] = [
      {
        type: "item",
        id: `unsorted-open-${doc.id}`,
        label: "打开",
        icon: FileText,
        onSelect: () => openDocument(doc.id),
      },
      {
        type: "item",
        id: `unsorted-open-tab-${doc.id}`,
        label: "在新标签页中打开",
        icon: Copy,
        onSelect: () => openTab({ viewMode: "document", docId: doc.id }),
      },
      {
        type: "item",
        id: `unsorted-star-${doc.id}`,
        label: doc.starred ? "取消星标" : "设为星标",
        icon: Star,
        checked: doc.starred,
        onSelect: () => toggleDocumentStar(doc.id),
      },
      {
        type: "item",
        id: `unsorted-dup-${doc.id}`,
        label: "复制副本",
        icon: Copy,
        onSelect: () => duplicateDocument(doc.id),
      },
      {
        type: "item",
        id: `unsorted-export-md-${doc.id}`,
        label: "导出 Markdown",
        icon: FileCode2,
        onSelect: () => {
          void (async () => {
            const md = await exportDocumentMarkdown(doc.id);
            if (!md) return;
            const ok = await copyTextToClipboard(md);
            showToast(ok ? "已复制 Markdown 到剪贴板" : "Markdown 复制失败");
          })();
        },
      },
      { type: "separator", id: `unsorted-sep-${doc.id}` },
      {
        type: "item",
        id: `unsorted-trash-${doc.id}`,
        label: "移入废纸篓",
        icon: Trash2,
        destructive: true,
        onSelect: () => {
          toggleDocumentTrash(doc.id);
          showToast(`已将「${doc.title}」移入废纸篓`);
        },
      },
    ];
    openCraftContextMenu(e, items);
  };

  const navCatalog: Record<
    QuickNavKey,
    {
      key: QuickNavKey;
      label: string;
      icon: typeof Files;
      badge?: string | number;
      accentClass?: string;
    }
  > = {
    all: {
      key: "all",
      label: "All Docs",
      icon: Files,
      badge: allCount,
      accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    },
    unsorted: {
      key: "unsorted",
      label: "Unsorted",
      icon: Inbox,
      badge: unsortedDocs.length > 0 ? unsortedDocs.length : undefined,
      accentClass: "text-[#0EA5E9]",
    },
    daily: {
      key: "daily",
      label: "Daily Notes",
      icon: Calendar,
      badge: todayBadge,
      accentClass: "text-[#F43F5E]",
    },
    calendar: {
      key: "calendar",
      label: "Calendar",
      icon: CalendarDays,
      accentClass: "text-[#FB7185]",
    },
    tasks: {
      key: "tasks",
      label: "Tasks",
      icon: CheckSquare,
      badge: tasksBadgeCount > 0 ? tasksBadgeCount : undefined,
      accentClass: "text-[#10B981]",
    },
    tags: {
      key: "tags",
      label: "Tags",
      icon: Hash,
      accentClass: "text-[#8B5CF6]",
    },
    templates: {
      key: "templates",
      label: "Templates",
      icon: LayoutTemplate,
      accentClass: "text-[#6366F1]",
    },
    starred: {
      key: "starred",
      label: "Starred",
      icon: Star,
      badge: starredCount > 0 ? starredCount : undefined,
      accentClass: "text-[#F59E0B]",
    },
    trash: {
      key: "trash",
      label: "Trash",
      icon: Trash2,
      badge: trashCount > 0 ? trashCount : undefined,
      accentClass: "text-[var(--text-muted)]",
    },
  };

  const visibleSections = useMemo(
    () => getVisibleOrderedSidebarSections(sectionOrder, hiddenSections),
    [hiddenSections, sectionOrder]
  );

  const toggleSectionVisibility = (section: SidebarSection) => {
    if (!OPTIONAL_CUSTOMIZABLE_SECTIONS.includes(section)) return;
    const willHide = !hiddenSections.includes(section);
    setHiddenSections((prev) => toggleSidebarSectionHidden(prev, section));
    if (
      willHide &&
      sidebarSelection.kind === "quick" &&
      sidebarSelection.key === section
    ) {
      selectSidebarItem({ kind: "quick", key: "all" });
    }
  };

  return (
    <>
      <AnimatePresence initial={false}>
        {isSidebarOpen && !focusMode && (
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
                <div data-tauri-drag-region className="h-full flex-1" />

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
                      新建页面 <span className="craft-shortcut-hint ml-1 opacity-60">⌘N</span>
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
                      隐藏侧边栏 <span className="craft-shortcut-hint ml-1 opacity-60">⌘\</span>
                    </Tooltip.Content>
                  </Tooltip.Portal>
                </Tooltip.Root>
              </div>
              <VaultSwitchEntry />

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
                          <span className="truncate">
                            {activeSpace?.roleLabel}
                          </span>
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

              {/* Search Trigger Button (Cmd+K / Cmd+O) */}
              <div className="px-3 pb-3">
                <button
                  type="button"
                  onClick={() => {
                    window.dispatchEvent(
                      new CustomEvent("xtcraft:open-quick-search", {
                        detail: { mode: "search" },
                      })
                    );
                    setQuickSearchOpen(true);
                  }}
                  className="flex h-[32px] w-full items-center gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                  <span className="flex-1 text-left">Search or Jump...</span>
                  <kbd className="craft-shortcut-hint rounded-[5px] border border-[var(--border-subtle)] bg-black/[0.03] px-1.5 py-0.5 font-craft-sans text-[10.5px] font-medium text-[var(--text-muted)] dark:bg-white/[0.05]">
                    ⌘K
                  </kbd>
                </button>
              </div>

              {/* Scrollable Navigation + Folder Tree */}
              <div
                ref={navScrollRef}
                className="craft-scroll flex-1 overflow-y-auto px-2.5 pb-4"
              >
                {/* Workspace Sections Header + Customize Sidebar Controlled Popover */}
                <div className="mb-1 flex items-center justify-between px-2.5">
                  <span className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                    工作区视图
                  </span>
                  <button
                    ref={customizeTriggerRef}
                    type="button"
                    aria-label="自定义侧边栏"
                    aria-expanded={isCustomizeOpen}
                    aria-haspopup="dialog"
                    title="自定义侧边栏视图与顺序"
                    onClick={() => setIsCustomizeOpen((v) => !v)}
                    className={`flex h-5 w-5 items-center justify-center rounded-[5px] transition-colors ${
                      isCustomizeOpen
                        ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                  </button>
                </div>

                {typeof document !== "undefined" &&
                  createPortal(
                    <AnimatePresence>
                      {isCustomizeOpen && (
                        <motion.div
                          ref={customizePanelRef}
                          role="dialog"
                          aria-label="自定义侧边栏"
                          initial={{ opacity: 0, scale: 0.96, x: -4 }}
                          animate={{ opacity: 1, scale: 1, x: 0 }}
                          exit={{ opacity: 0, scale: 0.96, x: -4 }}
                          transition={CRAFT_SNAPPY_SPRING}
                          style={{
                            top: `${customizePos.top}px`,
                            left: `${customizePos.left}px`,
                          }}
                          className="fixed z-50 w-[236px] rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-2.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                        >
                          <div className="mb-2 flex items-center justify-between px-1">
                            <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                              自定义侧边栏
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setSectionOrder([
                                  ...SIDEBAR_SECTION_DEFAULT_ORDER,
                                ]);
                                setHiddenSections([]);
                              }}
                              className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[10.5px] text-[var(--craft-accent)] hover:bg-[var(--craft-accent-soft)]"
                            >
                              <RotateCcw className="h-2.5 w-2.5" />
                              <span>重置</span>
                            </button>
                          </div>

                          <div className="space-y-0.5">
                            {sectionOrder.map((sec, idx) => {
                              const meta = navCatalog[sec];
                              const isOptional =
                                OPTIONAL_CUSTOMIZABLE_SECTIONS.includes(sec);
                              const isHidden = hiddenSections.includes(sec);
                              return (
                                <div
                                  key={sec}
                                  className="flex items-center justify-between rounded-[7px] px-1.5 py-1 text-[12px] hover:bg-[var(--bg-sidebar-hover)]"
                                >
                                  <span
                                    className={`truncate ${
                                      isHidden
                                        ? "text-[var(--text-muted)] line-through opacity-60"
                                        : "text-[var(--text-primary)]"
                                    }`}
                                  >
                                    {meta.label}
                                  </span>
                                  <div className="flex items-center gap-0.5">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      aria-label={`上移 ${meta.label}`}
                                      onClick={() =>
                                        setSectionOrder((prev) =>
                                          moveSidebarSection(prev, sec, -1)
                                        )
                                      }
                                      className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-25"
                                    >
                                      <ArrowUp className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === sectionOrder.length - 1}
                                      aria-label={`下移 ${meta.label}`}
                                      onClick={() =>
                                        setSectionOrder((prev) =>
                                          moveSidebarSection(prev, sec, 1)
                                        )
                                      }
                                      className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-25"
                                    >
                                      <ArrowDown className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={!isOptional}
                                      aria-label={
                                        isHidden
                                          ? `显示 ${meta.label}`
                                          : `隐藏 ${meta.label}`
                                      }
                                      onClick={() =>
                                        toggleSectionVisibility(sec)
                                      }
                                      className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-25"
                                    >
                                      {isHidden ? (
                                        <EyeOff className="h-3 w-3" />
                                      ) : (
                                        <Eye className="h-3 w-3" />
                                      )}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>,
                    document.body
                  )}

                {/* Quick Access Entries */}
                <div className="space-y-0.5">
                  {visibleSections.map((secKey) => {
                    const item = navCatalog[secKey];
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
                            openOrCreateDailyNoteForDate(
                              formatIsoDate(new Date())
                            );
                          } else {
                            selectSidebarItem({
                              kind: "quick",
                              key: item.key,
                            });
                          }
                        }}
                        className={`relative flex h-[30px] w-full items-center gap-2.5 rounded-[8px] px-2.5 text-[13px] transition-colors ${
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
                        <span className="relative z-10 flex-1 truncate text-left">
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

                  {/* Unfiled Root Documents (folderId === null) */}
                  {unsortedDocs.length > 0 && (
                    <div className="mt-4">
                      <div className="mb-1 flex items-center justify-between px-2.5">
                        <span className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                          未归档页面
                        </span>
                        <span className="text-[10.5px] tabular-nums text-[var(--text-muted)] opacity-75">
                          {unsortedDocs.length}
                        </span>
                      </div>
                      <div className="space-y-0.5">
                        {unsortedDocs.map((doc) => {
                          const isDocActive =
                            viewMode === "document" &&
                            isRootAncestorOfActive(doc.id);
                          return (
                            <button
                              key={doc.id}
                              type="button"
                              onClick={(e) => {
                                if (e.metaKey || e.ctrlKey) {
                                  e.preventDefault();
                                  openTab({
                                    viewMode: "document",
                                    docId: doc.id,
                                  });
                                } else {
                                  openDocument(doc.id);
                                }
                              }}
                              onContextMenu={(e) =>
                                handleUnsortedDocContextMenu(e, doc)
                              }
                              className={`flex h-[28px] w-full items-center gap-2 rounded-[7px] px-2.5 text-left text-[12.5px] transition-colors ${
                                isDocActive
                                  ? "bg-[var(--craft-accent-soft)] font-medium text-[var(--craft-accent)]"
                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <span className="shrink-0 text-[13px] leading-none">
                                {doc.icon}
                              </span>
                              <span className="flex-1 truncate">
                                {doc.title}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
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
