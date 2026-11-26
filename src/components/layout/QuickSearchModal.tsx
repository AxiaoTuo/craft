import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpRight,
  BrainCircuit,
  CornerDownLeft,
  Database,
  FileText,
  Layers,
  Search,
  Sparkles,
  TextSearch,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { runLocalHybridSearch } from "@/lib/localVector";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { invokeSemanticSearchBlocks, isTauriRuntime } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type {
  BlockType,
  SearchMatchSource,
  SearchMode,
  SemanticSearchResult,
} from "@/types/block";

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

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const hits = searchResult.hits;
  const hasQuery = query.trim().length > 0;

  return (
    <Dialog.Root open={isOpen} onOpenChange={setOpen}>
      <AnimatePresence>
        {isOpen && (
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
                initial={{ opacity: 0, scale: 0.96, y: -12 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: -8 }}
                transition={CRAFT_SNAPPY_SPRING}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setActiveIndex((prev) =>
                      hits.length === 0 ? 0 : (prev + 1) % hits.length
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setActiveIndex((prev) =>
                      hits.length === 0
                        ? 0
                        : (prev - 1 + hits.length) % hits.length
                    );
                  } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    const target = hits[activeIndex];
                    if (target) {
                      e.preventDefault();
                      openSearchResult(target.pageId, target.blockId, query);
                    }
                  }
                }}
                className="fixed left-1/2 top-[13%] z-50 w-[628px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                <Dialog.Title className="sr-only">
                  全局混合语义检索与快速跳转面板
                </Dialog.Title>
                <Dialog.Description className="sr-only">
                  基于 SQLite FTS5 与本地 256d 向量引擎毫秒级混合检索所有页面、嵌套子卡片与段落块内容，按回车直达目标位置
                </Dialog.Description>

                {/* Top Search Input Row */}
                <div className="flex h-[54px] items-center gap-3 border-b border-[var(--border-subtle)] px-4">
                  <Search
                    aria-hidden="true"
                    className="h-4.5 w-4.5 shrink-0 text-[var(--craft-accent)]"
                  />
                  <label htmlFor="craft-cmdk-search-input" className="sr-only">
                    搜索页面标题、卡片或块文本内容
                  </label>
                  <input
                    id="craft-cmdk-search-input"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={activeModeMeta?.placeholder}
                    className="craft-selectable h-full flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />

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

                  <kbd className="rounded-[5px] border border-[var(--border-subtle)] px-1.5 py-0.5 font-craft-mono text-[10.5px] text-[var(--text-muted)]">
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
                          <span>最近编辑的页面与子卡片</span>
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
                  className="craft-scroll max-h-[372px] overflow-y-auto p-2"
                >
                  {hits.length === 0 ? (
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
                    hits.map((hit, idx) => {
                      const selected = idx === activeIndex;
                      const badge =
                        HIT_BADGE_META[hit.blockType] ?? HIT_BADGE_META.text;
                      const sourceMeta =
                        MATCH_SOURCE_META[hit.matchSource] ??
                        MATCH_SOURCE_META.fts;

                      return (
                        <button
                          key={`${hit.blockId}-${idx}`}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() =>
                            openSearchResult(hit.pageId, hit.blockId, query)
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
                      SQLite FTS5 + 256d 向量引擎 · 已索引{" "}
                      {searchResult.totalIndexed} 块 ·{" "}
                      {searchResult.indexedVectors} 向量
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span>↑↓ 选择</span>
                    <span>·</span>
                    <span className="flex items-center gap-1 font-medium text-[var(--text-secondary)]">
                      <CornerDownLeft aria-hidden="true" className="h-3 w-3" />
                      直达页面或段落块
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
