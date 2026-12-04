import { AnimatePresence, motion } from "framer-motion";
import {
  ChevronRight,
  ExternalLink,
  Hash,
  Pin,
  PinOff,
  Search,
  Tags as TagsIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { queryLocalTags } from "@/lib/persistence";
import { useAppStore } from "@/store/useAppStore";
import type { TagOccurrenceDto, TagSummaryDto } from "@/types/block";

export interface TagHierarchyNode {
  name: string;
  fullTag: string;
  totalCount: number;
  directSummary: TagSummaryDto | null;
  children: TagSummaryDto[];
  pinned: boolean;
}

export function getPinnedTagsStorageKey(spaceId: string): string {
  return `xt-craft:pinned-tags:${spaceId}`;
}

export function togglePinnedTagList(prev: string[], tag: string): string[] {
  const clean = tag.trim();
  if (!clean) return prev;
  const exists = prev.some((t) => t.toLowerCase() === clean.toLowerCase());
  return exists
    ? prev.filter((t) => t.toLowerCase() !== clean.toLowerCase())
    : [...prev, clean];
}

export function loadPinnedTagsForSpace(spaceId: string): string[] {
  try {
    if (typeof globalThis.localStorage === "undefined") return [];
    const raw = globalThis.localStorage.getItem(getPinnedTagsStorageKey(spaceId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0
    );
  } catch {
    return [];
  }
}

export function savePinnedTagsForSpace(spaceId: string, tags: string[]): void {
  try {
    if (typeof globalThis.localStorage === "undefined") return;
    globalThis.localStorage.setItem(
      getPinnedTagsStorageKey(spaceId),
      JSON.stringify(tags)
    );
  } catch {
    // Ignore storage quota or restricted environments
  }
}

export function resolveSummaryParentTag(
  summary: Pick<TagSummaryDto, "tag" | "parentTag">
): string | null {
  const explicitParent = summary.parentTag?.trim();
  if (explicitParent) {
    return explicitParent;
  }
  const slashIdx = summary.tag.indexOf("/");
  if (slashIdx > 0) {
    const derived = summary.tag.slice(0, slashIdx).trim();
    return derived || null;
  }
  return null;
}

export function resolveActiveTag(
  summaries: TagSummaryDto[],
  hierarchy: TagHierarchyNode[],
  selectedTag: string | null
): string | null {
  if (selectedTag) {
    const targetLower = selectedTag.toLowerCase();
    const exists = summaries.some(
      (s) =>
        s.tag.toLowerCase() === targetLower ||
        resolveSummaryParentTag(s)?.toLowerCase() === targetLower
    );
    if (exists) return selectedTag;
  }
  return hierarchy[0]?.fullTag ?? null;
}

export function getSelectedTagOccurrences(
  summaries: TagSummaryDto[],
  activeTag: string | null
): Array<{ tag: string; occurrence: TagOccurrenceDto }> {
  if (!activeTag) return [];
  const targetLower = activeTag.toLowerCase();
  const out: Array<{ tag: string; occurrence: TagOccurrenceDto }> = [];
  const seen = new Set<string>();

  for (const summary of summaries) {
    const matchesExact = summary.tag.toLowerCase() === targetLower;
    const matchesChild =
      resolveSummaryParentTag(summary)?.toLowerCase() === targetLower;
    if (!matchesExact && !matchesChild) continue;
    for (const occ of summary.occurrences) {
      const key = `${summary.tag}:${occ.blockId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ tag: summary.tag, occurrence: occ });
    }
  }
  return out.sort(
    (a, b) => b.occurrence.updatedAt - a.occurrence.updatedAt
  );
}

export function buildTagHierarchy(
  summaries: TagSummaryDto[],
  pinnedTags: string[],
  query = ""
): TagHierarchyNode[] {
  const pinnedSet = new Set(pinnedTags.map((t) => t.toLowerCase()));
  const rootMap = new Map<string, TagHierarchyNode>();

  for (const summary of summaries) {
    const slashIdx = summary.tag.indexOf("/");
    const rootName = resolveSummaryParentTag(summary) ?? summary.tag;
    const rootKey = rootName.toLowerCase();

    let node = rootMap.get(rootKey);
    if (!node) {
      node = {
        name: rootName,
        fullTag: rootName,
        totalCount: 0,
        directSummary: null,
        children: [],
        pinned: pinnedSet.has(rootKey),
      };
      rootMap.set(rootKey, node);
    }

    if (slashIdx > 0) {
      node.children.push(summary);
      if (pinnedSet.has(summary.tag.toLowerCase())) {
        node.pinned = true;
      }
    } else {
      node.directSummary = summary;
      node.fullTag = summary.tag;
      node.name = summary.tag;
    }
    node.totalCount += summary.count;
  }

  const trimmedQuery = query.trim().toLowerCase();
  const nodes = Array.from(rootMap.values())
    .map((node) => {
      const sortedChildren = [...node.children].sort(
        (a, b) =>
          (pinnedSet.has(b.tag.toLowerCase()) ? 1 : 0) -
            (pinnedSet.has(a.tag.toLowerCase()) ? 1 : 0) ||
          b.count - a.count ||
          a.tag.localeCompare(b.tag)
      );

      if (!trimmedQuery) {
        return { ...node, children: sortedChildren };
      }

      const rootMatches = node.fullTag.toLowerCase().includes(trimmedQuery);
      const matchingChildren = rootMatches
        ? sortedChildren
        : sortedChildren.filter((c) =>
            c.tag.toLowerCase().includes(trimmedQuery)
          );

      if (!rootMatches && matchingChildren.length === 0) {
        return null;
      }
      return {
        ...node,
        children: matchingChildren,
      };
    })
    .filter((n): n is TagHierarchyNode => n !== null);

  nodes.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.totalCount !== b.totalCount) return b.totalCount - a.totalCount;
    return a.fullTag.localeCompare(b.fullTag);
  });

  return nodes;
}

export function TagsView() {
  const documents = useAppStore((s) => s.documents);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const isHydrated = useAppStore((s) => s.isHydrated);
  const listWorkspaceTags = useAppStore((s) => s.listWorkspaceTags);
  const openSearchResult = useAppStore((s) => s.openSearchResult);

  const [remoteTags, setRemoteTags] = useState<TagSummaryDto[] | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [pinnedTags, setPinnedTags] = useState<string[]>(() =>
    loadPinnedTagsForSpace(activeSpaceId)
  );
  const [expandedParents, setExpandedParents] = useState<
    Record<string, boolean>
  >({});

  useEffect(() => {
    setPinnedTags(loadPinnedTagsForSpace(activeSpaceId));
  }, [activeSpaceId]);

  useEffect(() => {
    let cancelled = false;
    setRemoteTags(null);
    void listWorkspaceTags(activeSpaceId).then((res) => {
      if (!cancelled) {
        setRemoteTags(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, listWorkspaceTags]);

  const localTags = useMemo(
    () => queryLocalTags(documents, activeSpaceId),
    [activeSpaceId, documents]
  );

  // Use localTags once hydrated or when local tags exist; fallback to remoteTags pre-hydration
  const summaries = useMemo(() => {
    if (isHydrated || !remoteTags || localTags.length > 0) return localTags;
    return remoteTags;
  }, [isHydrated, localTags, remoteTags]);

  const hierarchy = useMemo(
    () => buildTagHierarchy(summaries, pinnedTags, searchQuery),
    [pinnedTags, searchQuery, summaries]
  );

  const activeTag = useMemo(
    () => resolveActiveTag(summaries, hierarchy, selectedTag),
    [hierarchy, selectedTag, summaries]
  );

  const selectedOccurrences = useMemo(
    () => getSelectedTagOccurrences(summaries, activeTag),
    [activeTag, summaries]
  );

  const togglePinTag = (tag: string) => {
    setPinnedTags((prev) => {
      const next = togglePinnedTagList(prev, tag);
      savePinnedTagsForSpace(activeSpaceId, next);
      return next;
    });
  };

  return (
    <div className="craft-scroll h-full w-full overflow-y-auto px-8 py-7 select-none">
      <div className="mx-auto max-w-[1060px]">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              Tags
            </h1>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              支持 #tag 与 #parent/child 层级标签索引，点击出现位置直达源块
            </p>
          </div>

          <div className="relative w-[260px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选标签…"
              className="craft-selectable h-[33px] w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8.5 pr-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--craft-accent)]"
            />
          </div>
        </div>

        {summaries.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] py-20 text-center">
            <TagsIcon className="h-8 w-8 text-[var(--text-muted)] opacity-45" />
            <p className="mt-3 text-[14px] font-medium text-[var(--text-secondary)]">
              当前空间暂无 #tag 标签
            </p>
            <p className="mt-1 text-[12px] text-[var(--text-muted)]">
              在任意段落或标题中输入 #项目 或 #工作/设计 即可自动归类索引
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left: Hierarchical Tag List */}
            <div className="rounded-[16px] border border-[var(--border-card)] bg-[var(--bg-elevated)] p-3.5 shadow-[var(--shadow-card)] lg:col-span-5">
              <div className="mb-2 px-2 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                标签目录 ({hierarchy.length})
              </div>
              <div className="craft-scroll max-h-[520px] space-y-1 overflow-y-auto pr-1">
                {hierarchy.map((node) => {
                  const isActive =
                    activeTag?.toLowerCase() === node.fullTag.toLowerCase();
                  const hasChildren = node.children.length > 0;
                  const isExpanded = expandedParents[node.fullTag] ?? true;

                  return (
                    <div key={node.fullTag} className="space-y-0.5">
                      <div
                        className={`group flex h-[34px] items-center gap-1.5 rounded-[9px] px-2 transition-colors ${
                          isActive
                            ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {hasChildren ? (
                          <button
                            type="button"
                            aria-label={isExpanded ? "折叠子标签" : "展开子标签"}
                            onClick={() =>
                              setExpandedParents((prev) => ({
                                ...prev,
                                [node.fullTag]: !isExpanded,
                              }))
                            }
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/10"
                          >
                            <motion.span
                              animate={{ rotate: isExpanded ? 90 : 0 }}
                              transition={CRAFT_SPRING}
                              className="flex items-center justify-center"
                            >
                              <ChevronRight className="h-3 w-3" />
                            </motion.span>
                          </button>
                        ) : (
                          <span className="w-5 shrink-0" />
                        )}

                        <button
                          type="button"
                          onClick={() => setSelectedTag(node.fullTag)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px] font-medium"
                        >
                          <Hash className="h-3.5 w-3.5 shrink-0 opacity-75" />
                          <span className="truncate">{node.name}</span>
                        </button>

                        <button
                          type="button"
                          title={node.pinned ? "取消置顶" : "置顶标签"}
                          aria-label={
                            node.pinned
                              ? `取消置顶 ${node.fullTag}`
                              : `置顶 ${node.fullTag}`
                          }
                          onClick={() => togglePinTag(node.fullTag)}
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] transition-opacity ${
                            node.pinned
                              ? "text-[var(--craft-accent)] opacity-100"
                              : "text-[var(--text-muted)] opacity-0 group-hover:opacity-100 hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {node.pinned ? (
                            <PinOff className="h-3 w-3" />
                          ) : (
                            <Pin className="h-3 w-3" />
                          )}
                        </button>

                        <span className="rounded-full bg-black/[0.045] px-1.5 py-0.5 text-[10.5px] tabular-nums text-[var(--text-muted)] dark:bg-white/[0.08]">
                          {node.totalCount}
                        </span>
                      </div>

                      {hasChildren && isExpanded && (
                        <div className="space-y-0.5 pl-6">
                          {node.children.map((child) => {
                            const childActive =
                              activeTag?.toLowerCase() ===
                              child.tag.toLowerCase();
                            const childLabel = child.tag.slice(
                              child.tag.indexOf("/") + 1
                            );
                            const childPinned = pinnedTags.some(
                              (t) => t.toLowerCase() === child.tag.toLowerCase()
                            );

                            return (
                              <div
                                key={child.tag}
                                className={`group flex h-[30px] items-center gap-1.5 rounded-[8px] px-2 transition-colors ${
                                  childActive
                                    ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => setSelectedTag(child.tag)}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12.5px]"
                                >
                                  <span className="text-[11px] opacity-55">
                                    /
                                  </span>
                                  <span className="truncate">{childLabel}</span>
                                </button>
                                <button
                                  type="button"
                                  title={childPinned ? "取消置顶" : "置顶标签"}
                                  aria-label={
                                    childPinned
                                      ? `取消置顶 ${child.tag}`
                                      : `置顶 ${child.tag}`
                                  }
                                  onClick={() => togglePinTag(child.tag)}
                                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded transition-opacity ${
                                    childPinned
                                      ? "text-[var(--craft-accent)] opacity-100"
                                      : "text-[var(--text-muted)] opacity-0 group-hover:opacity-100"
                                  }`}
                                >
                                  {childPinned ? (
                                    <PinOff className="h-3 w-3" />
                                  ) : (
                                    <Pin className="h-3 w-3" />
                                  )}
                                </button>
                                <span className="rounded-full bg-black/[0.04] px-1.5 py-0.2 text-[10px] tabular-nums text-[var(--text-muted)] dark:bg-white/[0.07]">
                                  {child.count}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: Matching Occurrences */}
            <div className="rounded-[16px] border border-[var(--border-card)] bg-[var(--bg-elevated)] p-5 shadow-[var(--shadow-card)] lg:col-span-7">
              {activeTag ? (
                <>
                  <div className="mb-4 flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--craft-accent-soft)] px-2.5 py-1 text-[13px] font-semibold text-[var(--craft-accent)]">
                        <Hash className="h-3.5 w-3.5" />
                        {activeTag}
                      </span>
                      <span className="text-[12px] text-[var(--text-muted)]">
                        {selectedOccurrences.length} 处提及
                      </span>
                    </div>
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={`tag-occ-${activeTag}`}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={CRAFT_SNAPPY_SPRING}
                      className="craft-scroll max-h-[480px] space-y-2.5 overflow-y-auto pr-1"
                    >
                      {selectedOccurrences.map(({ tag, occurrence }) => (
                        <button
                          key={`${tag}-${occurrence.blockId}`}
                          type="button"
                          onClick={() =>
                            openSearchResult(
                              occurrence.pageId,
                              occurrence.blockId,
                              `#${tag}`
                            )
                          }
                          className="group flex w-full items-start justify-between gap-3 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-3 text-left transition-colors hover:border-[var(--craft-accent)]/40 hover:bg-[var(--bg-control-hover)]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--text-primary)]">
                              <span>{occurrence.pageIcon}</span>
                              <span className="truncate">
                                {occurrence.pageTitle}
                              </span>
                              {tag !== activeTag && (
                                <span className="rounded-full bg-[var(--craft-accent-soft)] px-1.5 py-0.2 text-[10px] font-medium text-[var(--craft-accent)]">
                                  #{tag}
                                </span>
                              )}
                            </div>
                            <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                              {occurrence.snippet || "（页面标题匹配）"}
                            </p>
                          </div>

                          <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-50 transition-opacity group-hover:text-[var(--craft-accent)] group-hover:opacity-100" />
                        </button>
                      ))}
                    </motion.div>
                  </AnimatePresence>
                </>
              ) : (
                <div className="py-16 text-center text-[13px] text-[var(--text-muted)]">
                  选择左侧标签查看出现位置
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
