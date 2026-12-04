import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpRight,
  BrainCircuit,
  Compass,
  CornerDownLeft,
  Database,
  FilePlus2,
  FileText,
  Folder,
  Layers,
  Search,
  Sparkles,
  TextSearch,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatIsoDate,
  openOrCreateDailyNoteForDate,
} from "@/components/canvas/CalendarView";
import { runLocalHybridSearch } from "@/lib/localVector";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { invokeSemanticSearchBlocks, isTauriRuntime } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type {
  BlockType,
  FolderNode,
  SearchMatchSource,
  SearchMode,
  SemanticSearchHitItem,
  SemanticSearchResult,
  SidebarSection,
} from "@/types/block";

export type QuickOpenMode = "quick-open" | "search";

export interface QuickJumpViewItem {
  kind: "view";
  id: string;
  section: SidebarSection;
  label: string;
  subtitle: string;
  icon: string;
  keywords: string[];
}

export interface QuickJumpFolderItem {
  kind: "folder";
  id: string;
  folderId: string;
  spaceId: string;
  label: string;
  subtitle: string;
  icon: string;
}

export type QuickOpenActionItem =
  | QuickJumpViewItem
  | QuickJumpFolderItem
  | { kind: "hit"; id: string; hit: SemanticSearchHitItem }
  | { kind: "create"; id: string; title: string; label: string };

export const QUICK_JUMP_VIEWS: readonly QuickJumpViewItem[] = [
  {
    kind: "view",
    id: "view-all",
    section: "all",
    label: "All Docs",
    subtitle: "查看当前空间全部文档卡片墙",
    icon: "🗂️",
    keywords: ["all", "docs", "documents", "全部文档", "卡片墙"],
  },
  {
    kind: "view",
    id: "view-unsorted",
    section: "unsorted",
    label: "Unsorted",
    subtitle: "查看未归档到文件夹的根目录页面",
    icon: "📥",
    keywords: ["unsorted", "inbox", "未分类", "未归档"],
  },
  {
    kind: "view",
    id: "view-daily",
    section: "daily",
    label: "Daily Note (Today)",
    subtitle: "打开或创建今日每日随记 (⌥⌘N)",
    icon: "📅",
    keywords: ["daily", "today", "note", "今日", "日记", "随记"],
  },
  {
    kind: "view",
    id: "view-calendar",
    section: "calendar",
    label: "Calendar",
    subtitle: "打开月历视图与日程任务时间轴 (⌥⌘2)",
    icon: "🗓️",
    keywords: ["calendar", "date", "schedule", "日历", "日程"],
  },
  {
    kind: "view",
    id: "view-tasks",
    section: "tasks",
    label: "Tasks",
    subtitle: "全局待办任务聚合视图 (⌥⌘3)",
    icon: "✅",
    keywords: ["tasks", "todo", "inbox", "logbook", "任务", "待办"],
  },
  {
    kind: "view",
    id: "view-tags",
    section: "tags",
    label: "Tags",
    subtitle: "浏览 #tag 与 #parent/child 层级标签索引 (⌥⌘4)",
    icon: "🏷️",
    keywords: ["tags", "hash", "标签"],
  },
  {
    kind: "view",
    id: "view-templates",
    section: "templates",
    label: "Templates",
    subtitle: "打开本地模板库或管理模板 (⌥⌘5)",
    icon: "📐",
    keywords: ["templates", "模板"],
  },
];

export function filterQuickJumpTargets(
  query: string,
  folders: FolderNode[],
  activeSpaceId: string,
  scopeCurrentSpace = false
): Array<QuickJumpViewItem | QuickJumpFolderItem> {
  const clean = query.trim().toLowerCase();
  const visibleFolders = scopeCurrentSpace
    ? folders.filter((f) => f.spaceId === activeSpaceId)
    : folders;

  const matchingViews = QUICK_JUMP_VIEWS.filter((v) => {
    if (!clean) return true;
    return (
      v.label.toLowerCase().includes(clean) ||
      v.subtitle.toLowerCase().includes(clean) ||
      v.keywords.some((kw) => kw.includes(clean))
    );
  });

  const matchingFolders: QuickJumpFolderItem[] = visibleFolders
    .filter((f) => !clean || f.name.toLowerCase().includes(clean))
    .slice(0, clean ? 6 : 3)
    .map((f) => ({
      kind: "folder",
      id: `folder-${f.id}`,
      folderId: f.id,
      spaceId: f.spaceId,
      label: f.name,
      subtitle: "跳转到文件夹文档集合",
      icon: "📁",
    }));

  if (!clean) {
    return [...matchingViews, ...matchingFolders];
  }
  return [...matchingViews.slice(0, 4), ...matchingFolders];
}

export function buildQuickOpenCreateLabel(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  return `新建文档「${trimmed}」`;
}

export function navigateQuickJumpView(
  section: SidebarSection,
  openInNewTab = false
): void {
  if (section === "daily") {
    openOrCreateDailyNoteForDate(formatIsoDate(new Date()));
    return;
  }
  const state = useAppStore.getState();
  if (openInNewTab) {
    state.openTab({
      viewMode: "grid",
      docId: null,
      sidebarSection: section,
    });
  } else {
    state.setActiveSidebarSection(section);
  }
}

const HIT_BADGE_META: Record<
  BlockType,
  { label: string; badgeClass: string }
> = {
  page: {
    label: "页面",
    badgeClass:
      "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)] border-[var(--craft-accent-border)]",
  },
  card: {
    label: "子卡片",
    badgeClass:
      "bg-amber-500/12 text-amber-600 border-amber-500/25 dark:text-amber-300",
  },
  heading: {
    label: "标题块",
    badgeClass:
      "bg-sky-500/12 text-sky-600 border-sky-500/25 dark:text-sky-300",
  },
  callout: {
    label: "提示框",
    badgeClass:
      "bg-violet-500/12 text-violet-600 border-violet-500/25 dark:text-violet-300",
  },
  todo: {
    label: "待办项",
    badgeClass:
      "bg-emerald-500/12 text-emerald-600 border-emerald-500/25 dark:text-emerald-300",
  },
  code: {
    label: "代码块",
    badgeClass:
      "bg-slate-500/12 text-slate-600 border-slate-500/25 dark:text-slate-300",
  },
  quote: {
    label: "引用块",
    badgeClass:
      "bg-rose-500/12 text-rose-600 border-rose-500/25 dark:text-rose-300",
  },
  text: {
    label: "正文块",
    badgeClass:
      "bg-black/[0.045] text-[var(--text-secondary)] border-[var(--border-subtle)] dark:bg-white/[0.07]",
  },
  bullet: {
    label: "列表项",
    badgeClass:
      "bg-black/[0.045] text-[var(--text-secondary)] border-[var(--border-subtle)] dark:bg-white/[0.07]",
  },
  numbered: {
    label: "编号项",
    badgeClass:
      "bg-black/[0.045] text-[var(--text-secondary)] border-[var(--border-subtle)] dark:bg-white/[0.07]",
  },
  image: {
    label: "图片块",
    badgeClass:
      "bg-pink-500/12 text-pink-600 border-pink-500/25 dark:text-pink-300",
  },
  divider: {
    label: "分割线",
    badgeClass:
      "bg-black/[0.04] text-[var(--text-muted)] border-[var(--border-subtle)]",
  },
  toggle: {
    label: "折叠列表",
    badgeClass:
      "bg-indigo-500/12 text-indigo-600 border-indigo-500/25 dark:text-indigo-300",
  },
  table: {
    label: "表格",
    badgeClass:
      "bg-cyan-500/12 text-cyan-600 border-cyan-500/25 dark:text-cyan-300",
  },
  equation: {
    label: "公式块",
    badgeClass:
      "bg-purple-500/12 text-purple-600 border-purple-500/25 dark:text-purple-300",
  },
  mermaid: {
    label: "流程图",
    badgeClass:
      "bg-teal-500/12 text-teal-600 border-teal-500/25 dark:text-teal-300",
  },
  file: {
    label: "文件附件",
    badgeClass:
      "bg-orange-500/12 text-orange-600 border-orange-500/25 dark:text-orange-300",
  },
  pagebreak: {
    label: "分页符",
    badgeClass:
      "bg-black/[0.04] text-[var(--text-muted)] border-[var(--border-subtle)]",
  },
};

const SEARCH_MODES: ReadonlyArray<{
  id: SearchMode;
  label: string;
  placeholder: string;
}> = [
  {
    id: "hybrid",
    label: "混合语义",
    placeholder:
      "混合语义检索（FTS5 + 256d 向量）：输入关键词或自然语言意图（如：毛玻璃质感、Agent 同步）…",
  },
  {
    id: "fts",
    label: "精准全文",
    placeholder:
      "SQLite FTS5 精准全文检索：输入页面标题、嵌套卡片或段落关键词…",
  },
  {
    id: "semantic",
    label: "语义向量",
    placeholder:
      "本地 256d 语义向量召回：输入中英文概念描述，发现语义相近的知识块…",
  },
];

const MATCH_SOURCE_META: Record<
  SearchMatchSource,
  { label: string; badgeClass: string; showPercent: boolean }
> = {
  hybrid: {
    label: "混合召回",
    badgeClass:
      "border-violet-500/25 bg-violet-500/10 text-violet-600 dark:border-violet-400/25 dark:bg-violet-400/15 dark:text-violet-300",
    showPercent: true,
  },
  semantic: {
    label: "语义匹配",
    badgeClass:
      "border-sky-500/25 bg-sky-500/10 text-sky-600 dark:border-sky-400/25 dark:bg-sky-400/15 dark:text-sky-300",
    showPercent: true,
  },
  fts: {
    label: "全文命中",
    badgeClass:
      "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:border-emerald-400/25 dark:bg-emerald-400/15 dark:text-emerald-300",
    showPercent: false,
  },
};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatScorePercent(score: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(score) ? score : 0));
  return `${Math.round(clamped * 100)}%`;
}

function HighlightedText({
  text,
  query,
  className,
}: {
  text: string;
  query: string;
  className?: string;
}) {
  const tokens = useMemo(
    () =>
      query
        .trim()
        .split(/\s+/)
        .filter((t) => t.length > 0)
        .sort((a, b) => b.length - a.length),
    [query]
  );

  if (!text) return null;
  if (tokens.length === 0) {
    return <span className={className}>{text}</span>;
  }

  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const parts = text.split(pattern);

  return (
    <span className={className}>
      {parts.map((part, idx) => {
        const isMatch = tokens.some(
          (tk) => tk.toLowerCase() === part.toLowerCase()
        );
        return isMatch ? (
          <mark
            key={idx}
            className="rounded-[4px] bg-amber-300/75 px-1 py-0.5 font-semibold text-[#1F2225] underline decoration-amber-500/70 decoration-1 underline-offset-2 dark:bg-amber-400/30 dark:text-amber-100 dark:decoration-amber-300/70"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        );
      })}
    </span>
  );
}

export function QuickSearchModal() {
  const isOpen = useAppStore((s) => s.isQuickSearchOpen);
  const setOpen = useAppStore((s) => s.setQuickSearchOpen);
  const documents = useAppStore((s) => s.documents);
  const spaces = useAppStore((s) => s.spaces);
  const folders = useAppStore((s) => s.folders);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const openSearchResult = useAppStore((s) => s.openSearchResult);
  const openTab = useAppStore((s) => s.openTab);
  const selectSidebarItem = useAppStore((s) => s.selectSidebarItem);
  const switchSpace = useAppStore((s) => s.switchSpace);
  const createNewDocument = useAppStore((s) => s.createNewDocument);
  const updateDocumentMeta = useAppStore((s) => s.updateDocumentMeta);
  const showToast = useAppStore((s) => s.showToast);

  const [panelMode, setPanelMode] = useState<QuickOpenMode>("search");
  const [query, setQuery] = useState("");
  const [searchMode, setSearchMode] = useState<SearchMode>("hybrid");
  const [scopeCurrentSpace, setScopeCurrentSpace] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchResult, setSearchResult] = useState<SemanticSearchResult>({
    hits: [],
    elapsedMs: 0,
    totalIndexed: 0,
    indexedVectors: 0,
    mode: "hybrid",
  });

  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeSpace = spaces.find((s) => s.id === activeSpaceId);
  const activeModeMeta =
    SEARCH_MODES.find((m) => m.id === searchMode) ?? SEARCH_MODES[0];

  useEffect(() => {
    const onOpenQuickSearch = (e: Event) => {
      const detail = (e as CustomEvent<{ mode?: QuickOpenMode }>).detail;
      if (detail?.mode === "quick-open" || detail?.mode === "search") {
        setPanelMode(detail.mode);
      }
      setOpen(true);
    };
    window.addEventListener("xtcraft:open-quick-search", onOpenQuickSearch);
    return () =>
      window.removeEventListener(
        "xtcraft:open-quick-search",
        onOpenQuickSearch
      );
  }, [setOpen]);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [isOpen]);

  // Query SQLite Hybrid FTS5 + Vector RAG engine via Tauri IPC (with instant localVector fallback outside Tauri)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const spaceFilter = scopeCurrentSpace ? activeSpaceId : null;

    const timer = window.setTimeout(
      async () => {
        if (isTauriRuntime()) {
          try {
            const res = await invokeSemanticSearchBlocks({
              query,
              spaceId: spaceFilter,
              limit: 28,
              mode: searchMode,
            });
            if (!cancelled && res) {
              setSearchResult(res);
              setActiveIndex(0);
              return;
            }
          } catch (err) {
            console.error("[XT Craft Hybrid RAG] Search error:", err);
          }
        }

        if (!cancelled) {
          const fallback = runLocalHybridSearch({
            query,
            spaceId: spaceFilter,
            mode: searchMode,
            limit: 28,
            documents,
            spaces,
            folders,
          });
          setSearchResult(fallback);
          setActiveIndex(0);
        }
      },
      query.trim().length === 0 ? 0 : 45
    );

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    activeSpaceId,
    documents,
    folders,
    isOpen,
    query,
    scopeCurrentSpace,
    searchMode,
    spaces,
  ]);

  const hits = searchResult.hits;
  const trimmedQuery = query.trim();
  const hasQuery = trimmedQuery.length > 0;

  const quickJumpTargets = useMemo(() => {
    if (panelMode !== "quick-open" && !hasQuery) {
      return [];
    }
    return filterQuickJumpTargets(
      query,
      folders,
      activeSpaceId,
      scopeCurrentSpace
    );
  }, [activeSpaceId, folders, hasQuery, panelMode, query, scopeCurrentSpace]);

  const unifiedItems = useMemo<QuickOpenActionItem[]>(() => {
    const items: QuickOpenActionItem[] = [];

    if (panelMode === "quick-open") {
      for (const hit of hits) {
        items.push({
          kind: "hit",
          id: `hit-${hit.blockId}-${items.length}`,
          hit,
        });
      }
      for (const target of quickJumpTargets) {
        items.push(target);
      }
    } else {
      for (const target of quickJumpTargets) {
        items.push(target);
      }
      for (const hit of hits) {
        items.push({
          kind: "hit",
          id: `hit-${hit.blockId}-${items.length}`,
          hit,
        });
      }
    }

    const createLabel = buildQuickOpenCreateLabel(query);
    if (createLabel) {
      items.push({
        kind: "create",
        id: "create-query-doc",
        title: trimmedQuery,
        label: createLabel,
      });
    }

    return items;
  }, [hits, panelMode, query, quickJumpTargets, trimmedQuery]);

  useEffect(() => {
    if (activeIndex >= unifiedItems.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, unifiedItems.length]);

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const executeItem = (
    item: QuickOpenActionItem,
    openInNewTab = false
  ): void => {
    if (item.kind === "hit") {
      if (openInNewTab) {
        openTab({ viewMode: "document", docId: item.hit.pageId });
        setOpen(false);
      } else {
        openSearchResult(item.hit.pageId, item.hit.blockId, query);
      }
      return;
    }

    if (item.kind === "view") {
      setOpen(false);
      navigateQuickJumpView(item.section, openInNewTab);
      return;
    }

    if (item.kind === "folder") {
      setOpen(false);
      if (item.spaceId !== activeSpaceId) {
        switchSpace(item.spaceId);
      }
      if (openInNewTab) {
        openTab({
          viewMode: "grid",
          docId: null,
          sidebarSection: "all",
          folderId: item.folderId,
          spaceId: item.spaceId,
        });
      } else {
        selectSidebarItem({ kind: "folder", folderId: item.folderId });
      }
      return;
    }

    if (item.kind === "create") {
      createNewDocument();
      const createdId = useAppStore.getState().activeDocumentId;
      if (createdId) {
        updateDocumentMeta(createdId, { title: item.title });
      }
      setOpen(false);
      showToast(`已创建新文档「${item.title}」`);
    }
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={setOpen}>
      <AnimatePresence>
        {isOpen && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0, pointerEvents: "auto" }}
                animate={{ opacity: 1, pointerEvents: "auto" }}
                exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                className="fixed inset-0 z-50 bg-black/28 backdrop-blur-[3px] dark:bg-black/55"
              />
            </Dialog.Overlay>

            <Dialog.Content asChild>
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: -12, pointerEvents: "auto" }}
                animate={{ opacity: 1, scale: 1, y: 0, pointerEvents: "auto" }}
                exit={{ opacity: 0, scale: 0.97, y: -8, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActiveIndex((prev) =>
                      unifiedItems.length === 0
                        ? 0
                        : (prev + 1) % unifiedItems.length
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActiveIndex((prev) =>
                      unifiedItems.length === 0
                        ? 0
                        : (prev - 1 + unifiedItems.length) %
                          unifiedItems.length
                    );
                  } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    const target = unifiedItems[activeIndex];
                    if (target) {
                      e.preventDefault();
                      executeItem(target, e.metaKey || e.ctrlKey);
                    }
                  }
                }}
                className="fixed left-1/2 top-[13%] z-50 w-[640px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                <Dialog.Title className="sr-only">
                  快速打开与全局混合语义检索面板
                </Dialog.Title>
                <Dialog.Description className="sr-only">
                  快速跳转页面、文件夹或工作区视图，并支持 SQLite FTS5 与本地 256d 向量混合检索及一键新建文档
                </Dialog.Description>

                {/* Top Search Input Row */}
                <div className="flex h-[54px] items-center gap-3 border-b border-[var(--border-subtle)] px-4">
                  {panelMode === "quick-open" ? (
                    <Compass
                      aria-hidden="true"
                      className="h-4.5 w-4.5 shrink-0 text-[var(--craft-accent)]"
                    />
                  ) : (
                    <Search
                      aria-hidden="true"
                      className="h-4.5 w-4.5 shrink-0 text-[var(--craft-accent)]"
                    />
                  )}
                  <label htmlFor="craft-cmdk-search-input" className="sr-only">
                    搜索页面标题、卡片、视图或输入新文档名称
                  </label>
                  <input
                    id="craft-cmdk-search-input"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      panelMode === "quick-open"
                        ? "Quick Open (⌘O)：输入文档名、视图 (Calendar/Tasks/Tags) 或直接新建…"
                        : activeModeMeta?.placeholder
                    }
                    className="craft-selectable h-full flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />

                  {/* Quick Open vs Hybrid Search Mode Switch */}
                  <div className="inline-flex shrink-0 items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => setPanelMode("quick-open")}
                      className={`rounded-[5px] px-2 py-0.5 font-medium transition-colors ${
                        panelMode === "quick-open"
                          ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-2xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      ⌘O 跳转
                    </button>
                    <button
                      type="button"
                      onClick={() => setPanelMode("search")}
                      className={`rounded-[5px] px-2 py-0.5 font-medium transition-colors ${
                        panelMode === "search"
                          ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-2xs"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      ⌘K 检索
                    </button>
                  </div>

                  {/* Scope Filter Toggle */}
                  <button
                    type="button"
                    aria-pressed={scopeCurrentSpace}
                    onClick={() => setScopeCurrentSpace((v) => !v)}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      scopeCurrentSpace
                        ? "border-[var(--craft-accent-border)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {scopeCurrentSpace
                      ? `仅 ${activeSpace?.name ?? "当前空间"}`
                      : "全部空间"}
                  </button>

                  <kbd className="craft-shortcut-hint rounded-[5px] border border-[var(--border-subtle)] px-1.5 py-0.5 font-craft-mono text-[10.5px] text-[var(--text-muted)]">
                    ESC
                  </kbd>
                </div>

                {/* macOS Frosted Search Mode Segmented Bar & Telemetry */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-black/[0.015] px-4 py-2 text-[11px] text-[var(--text-muted)] dark:bg-white/[0.02]">
                  <div
                    role="tablist"
                    aria-label="检索模式切换"
                    className="inline-flex items-center gap-0.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)]/90 p-0.5 backdrop-blur-md"
                  >
                    {SEARCH_MODES.map((modeOpt) => {
                      const active = searchMode === modeOpt.id;
                      const ModeIcon =
                        modeOpt.id === "hybrid"
                          ? Sparkles
                          : modeOpt.id === "semantic"
                            ? BrainCircuit
                            : TextSearch;

                      return (
                        <button
                          key={modeOpt.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setSearchMode(modeOpt.id)}
                          className={`relative inline-flex items-center gap-1.5 rounded-[7px] px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            active
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                          }`}
                        >
                          {active && (
                            <motion.div
                              layoutId="quick-search-mode-pill"
                              transition={CRAFT_SPRING}
                              className="absolute inset-0 rounded-[7px] border border-black/[0.05] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)] dark:border-white/[0.08]"
                            />
                          )}
                          <ModeIcon
                            aria-hidden="true"
                            className={`relative z-10 h-3 w-3 ${
                              active
                                ? "text-[var(--craft-accent)]"
                                : "opacity-75"
                            }`}
                          />
                          <span className="relative z-10">{modeOpt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2.5">
                    <span className="flex items-center gap-1.5 font-medium">
                      {hasQuery ? (
                        <span>
                          {searchMode === "hybrid"
                            ? "RRF 混合结果"
                            : searchMode === "semantic"
                              ? "语义召回结果"
                              : "全文匹配结果"}{" "}
                          ({hits.length})
                        </span>
                      ) : (
                        <>
                          <FileText aria-hidden="true" className="h-3 w-3" />
                          <span>
                            {panelMode === "quick-open"
                              ? "最近编辑文档 & 快捷视图"
                              : "最近编辑的页面与子卡片"}
                          </span>
                        </>
                      )}
                    </span>
                    <span className="font-craft-mono text-[10.5px] opacity-85">
                      {searchResult.elapsedMs.toFixed(2)} ms
                    </span>
                  </div>
                </div>

                {/* Results List */}
                <div
                  role="listbox"
                  aria-label="混合语义搜索结果"
                  className="craft-scroll max-h-[388px] overflow-y-auto p-2"
                >
                  {unifiedItems.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-12 text-center">
                      <Layers
                        aria-hidden="true"
                        className="h-7 w-7 text-[var(--text-muted)] opacity-45"
                      />
                      <div className="mt-2.5 text-[13.5px] font-medium text-[var(--text-secondary)]">
                        未找到与「{query}」匹配的页面或内容块
                      </div>
                      <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                        {searchMode === "fts"
                          ? "精准全文要求完整字词命中，可切换至「混合语义」或「语义向量」进行模糊语义召回"
                          : "尝试输入更简短的中英文核心词，或切换至「全部空间」扩大检索范围"}
                      </p>
                    </div>
                  ) : (
                    unifiedItems.map((item, idx) => {
                      const selected = idx === activeIndex;

                      if (item.kind === "view" || item.kind === "folder") {
                        return (
                          <button
                            key={item.id}
                            ref={(el) => {
                              itemRefs.current[idx] = el;
                            }}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={(e) =>
                              executeItem(item, e.metaKey || e.ctrlKey)
                            }
                            className={`group flex w-full items-center gap-3 rounded-[11px] px-3 py-2 text-left transition-colors ${
                              selected
                                ? "bg-[var(--craft-accent-soft)]"
                                : "hover:bg-[var(--bg-sidebar-hover)]"
                            }`}
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[15px] shadow-2xs">
                              {item.kind === "folder" ? (
                                <Folder className="h-4 w-4 text-[var(--craft-accent)]" />
                              ) : (
                                item.icon
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                  {item.label}
                                </span>
                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 py-0.2 text-[10px] text-[var(--text-muted)]">
                                  {item.kind === "folder" ? "文件夹" : "工作区视图"}
                                </span>
                              </div>
                              <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                {item.subtitle}
                              </div>
                            </div>
                            <ArrowUpRight
                              aria-hidden="true"
                              className={`h-4 w-4 shrink-0 ${
                                selected
                                  ? "text-[var(--craft-accent)]"
                                  : "text-[var(--text-muted)] opacity-45"
                              }`}
                            />
                          </button>
                        );
                      }

                      if (item.kind === "create") {
                        return (
                          <button
                            key={item.id}
                            ref={(el) => {
                              itemRefs.current[idx] = el;
                            }}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => executeItem(item, false)}
                            className={`mt-1 flex w-full items-center gap-3 rounded-[11px] border border-dashed px-3 py-2.5 text-left transition-colors ${
                              selected
                                ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)]"
                                : "border-[var(--border-subtle)] hover:bg-[var(--bg-sidebar-hover)]"
                            }`}
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                              <FilePlus2 className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-semibold text-[var(--craft-accent)]">
                                {item.label}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                立即在当前空间创建空白文档并进入编辑
                              </div>
                            </div>
                            <CornerDownLeft className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
                          </button>
                        );
                      }

                      const hit = item.hit;
                      const badge =
                        HIT_BADGE_META[hit.blockType] ?? HIT_BADGE_META.text;
                      const sourceMeta =
                        MATCH_SOURCE_META[hit.matchSource] ??
                        MATCH_SOURCE_META.fts;

                      return (
                        <button
                          key={item.id}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={(e) =>
                            executeItem(item, e.metaKey || e.ctrlKey)
                          }
                          className={`group flex w-full items-start gap-3 rounded-[11px] px-3 py-2.5 text-left transition-colors ${
                            selected
                              ? "bg-[var(--craft-accent-soft)]"
                              : "hover:bg-[var(--bg-sidebar-hover)]"
                          }`}
                        >
                          <span className="mt-0.5 flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[16px] shadow-2xs">
                            {hit.pageIcon}
                          </span>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <HighlightedText
                                text={hit.title}
                                query={query}
                                className="max-w-full truncate text-[13.5px] font-semibold text-[var(--text-primary)]"
                              />
                              <span
                                className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none ${badge.badgeClass}`}
                              >
                                {badge.label}
                              </span>
                              {hasQuery && (
                                <span
                                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none ${sourceMeta.badgeClass}`}
                                >
                                  <span>{sourceMeta.label}</span>
                                  {sourceMeta.showPercent && (
                                    <span className="font-craft-mono text-[9.5px] opacity-90">
                                      {formatScorePercent(hit.score)}
                                    </span>
                                  )}
                                </span>
                              )}
                            </div>

                            {hit.breadcrumb.length > 0 && (
                              <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                                {hit.breadcrumb.join(" › ")}
                              </div>
                            )}

                            {hit.snippet && (
                              <div className="mt-1 line-clamp-2 text-[12px] leading-[1.48] text-[var(--text-secondary)]">
                                <HighlightedText
                                  text={hit.snippet}
                                  query={query}
                                />
                              </div>
                            )}
                          </div>

                          <ArrowUpRight
                            aria-hidden="true"
                            className={`mt-1.5 h-4 w-4 shrink-0 transition-transform ${
                              selected
                                ? "translate-x-0.5 -translate-y-0.5 text-[var(--craft-accent)]"
                                : "text-[var(--text-muted)] opacity-45"
                            }`}
                          />
                        </button>
                      );
                    })
                  )}
                </div>

                {/* Footer Telemetry & Key Hints */}
                <div className="flex h-[36px] items-center justify-between border-t border-[var(--border-subtle)] px-4 text-[11px] text-[var(--text-muted)]">
                  <span className="flex items-center gap-1.5 truncate">
                    <Database
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 text-emerald-500"
                    />
                    <span className="truncate">
                      SQLite FTS5 + 256d · {searchResult.totalIndexed} 块 ·{" "}
                      {searchResult.indexedVectors} 向量
                    </span>
                  </span>
                  <span className="craft-shortcut-hint flex shrink-0 items-center gap-2">
                    <span>↑↓ 选择</span>
                    <span>·</span>
                    <span>⌘↵ 新标签页</span>
                    <span>·</span>
                    <span className="flex items-center gap-1 font-medium text-[var(--text-secondary)]">
                      <CornerDownLeft aria-hidden="true" className="h-3 w-3" />
                      打开
                    </span>
                  </span>
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
