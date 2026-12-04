import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Image,
  Keyboard,
  Layers,
  Link2,
  Maximize2,
  Moon,
  PanelRight,
  RotateCcw,
  Settings,
  Sparkles,
  Star,
  Sun,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { CraftBlockEditor } from "@/components/editor/CraftBlockEditor";
import { SettingsModal } from "@/components/ui/SettingsModal";
import { ShortcutsModal } from "@/components/ui/ShortcutsModal";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { FONT_FAMILY_OPTIONS, resolveBackdropStyle } from "@/lib/stylePresets";
import {
  isDocumentOrAncestorTrashed,
  useAppStore,
} from "@/store/useAppStore";
import type {
  AppSettingsDto,
  BacklinkDto,
  BlockSpacingStyle,
  DocumentPage,
} from "@/types/block";

const PAGE_HERO_ICONS = [
  "🏛️",
  "✨",
  "🗂️",
  "📝",
  "🎨",
  "📅",
  "📖",
  "🤖",
  "⚡",
  "🧭",
  "🚀",
  "🌿",
];

/**
 * Resolves `[rootPage, ...intermediateCards, activeDoc]` so parent pages remain
 * mounted (inert & scroll-preserved) underneath nested Card subpages, enabling
 * 1:1 Framer Motion `layoutId="card-${block.id}"` expand AND shrink-back Hero transitions.
 */
function buildAncestorPageStack(
  activeDoc: DocumentPage | undefined,
  documents: DocumentPage[]
): DocumentPage[] {
  if (!activeDoc) return [];
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const chain: DocumentPage[] = [];
  const visited = new Set<string>();

  let cursor: DocumentPage | undefined = activeDoc;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.push(cursor);
    cursor = cursor.parentId ? docMap.get(cursor.parentId) : undefined;
  }

  return chain.reverse();
}

export function resolveRestoreTargetId(
  documents: DocumentPage[],
  docId: string
): string {
  const docMap = new Map(documents.map((d) => [d.id, d]));
  const visited = new Set<string>();
  let cursor = docMap.get(docId);
  let highestTrashedId = docId;

  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.trashed) {
      highestTrashedId = cursor.id;
    }
    cursor = cursor.parentId ? docMap.get(cursor.parentId) : undefined;
  }

  return highestTrashedId;
}

export function sortBacklinks(
  backlinks: BacklinkDto[],
  mode: "recent" | "title"
): BacklinkDto[] {
  const copy = [...backlinks];
  if (mode === "title") {
    return copy.sort((a, b) => {
      const cmp = a.sourcePageTitle.localeCompare(b.sourcePageTitle, "zh-Hans");
      if (cmp !== 0) return cmp;
      return b.createdAt - a.createdAt;
    });
  }
  return copy.sort((a, b) => b.createdAt - a.createdAt);
}

export function resolveEffectiveBlockSpacing(
  doc: DocumentPage,
  appSettings: AppSettingsDto
): BlockSpacingStyle {
  return doc.pageStyle.blockSpacing ?? appSettings.blockSpacing ?? "classic";
}

export function DocumentPageView() {
  const documents = useAppStore((s) => s.documents);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);

  const activeDoc: DocumentPage | undefined =
    documents.find((d) => d.id === activeDocumentId) ??
    documents.find(
      (d) => d.spaceId === activeSpaceId && !d.isCardSubpage && !d.trashed
    ) ??
    documents[0];

  const pageStack = useMemo(
    () => buildAncestorPageStack(activeDoc, documents),
    [activeDoc, documents]
  );

  if (!activeDoc || pageStack.length === 0) {
    return (
      <>
        <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
          未选择文档
        </div>
        <SettingsModal />
        <ShortcutsModal />
      </>
    );
  }

  const rootLayer = pageStack[0]!;
  const nestedSubpageLayers = pageStack.slice(1);

  return (
    <div className="relative h-full w-full overflow-hidden">
      {/* Root Document Layer (always mounted at base of stack to preserve scroll & Card NodeViews) */}
      <PageSurfaceLayer
        key={rootLayer.id}
        doc={rootLayer}
        parentDoc={null}
        depth={0}
        isActiveLayer={nestedSubpageLayers.length === 0}
      />

      {/* Nested Card Subpage Layers (Hero-expanded via `layoutId="card-${doc.id}"`) */}
      <AnimatePresence initial={false}>
        {nestedSubpageLayers.map((subDoc, idx) => {
          const depth = idx + 1;
          const parentDoc = pageStack[depth - 1] ?? null;
          const isTopMost = depth === pageStack.length - 1;
          return (
            <PageSurfaceLayer
              key={subDoc.id}
              doc={subDoc}
              parentDoc={parentDoc}
              depth={depth}
              isActiveLayer={isTopMost}
            />
          );
        })}
      </AnimatePresence>

      <SettingsModal />
      <ShortcutsModal />
    </div>
  );
}

interface PageSurfaceLayerProps {
  doc: DocumentPage;
  parentDoc: DocumentPage | null;
  depth: number;
  isActiveLayer: boolean;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function PageSurfaceLayer({
  doc,
  parentDoc,
  depth,
  isActiveLayer,
}: PageSurfaceLayerProps) {
  const theme = useAppStore((s) => s.theme);
  const documents = useAppStore((s) => s.documents);
  const appSettings = useAppStore((s) => s.appSettings);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const isInspectorOpen = useAppStore((s) => s.isInspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const updateDocumentMeta = useAppStore((s) => s.updateDocumentMeta);
  const updatePageStyle = useAppStore((s) => s.updatePageStyle);
  const toggleDocumentStar = useAppStore((s) => s.toggleDocumentStar);
  const toggleDocumentTrash = useAppStore((s) => s.toggleDocumentTrash);
  const duplicateDocument = useAppStore((s) => s.duplicateDocument);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const getBacklinks = useAppStore((s) => s.getBacklinks);
  const saveStatus = useAppStore((s) => s.saveStatus);
  const openSearchResult = useAppStore((s) => s.openSearchResult);
  const navigateToParentDocument = useAppStore(
    (s) => s.navigateToParentDocument
  );

  const isTrashed = useMemo(
    () => isDocumentOrAncestorTrashed(documents, doc.id),
    [doc.id, documents]
  );
  const restoreTargetId = useMemo(
    () => resolveRestoreTargetId(documents, doc.id),
    [doc.id, documents]
  );
  const effectiveBlockSpacing = resolveEffectiveBlockSpacing(doc, appSettings);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [backlinks, setBacklinks] = useState<BacklinkDto[]>([]);
  const [isBacklinksLoading, setIsBacklinksLoading] = useState(false);
  const [backlinksExpanded, setBacklinksExpanded] = useState(true);
  const [backlinkSortMode, setBacklinkSortMode] = useState<"recent" | "title">(
    "recent"
  );

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (saveStatus === "saving" || saveStatus === "hydrating") return;
    let cancelled = false;
    setIsBacklinksLoading(true);
    void getBacklinks(doc.id)
      .then((items) => {
        if (!cancelled) {
          setBacklinks(items);
          setIsBacklinksLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBacklinks([]);
          setIsBacklinksLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [doc.id, documents, getBacklinks, saveStatus]);

  const sortedBacklinks = useMemo(
    () => sortBacklinks(backlinks, backlinkSortMode),
    [backlinkSortMode, backlinks]
  );

  const handleCopyMarkdown = useCallback(async () => {
    const markdown = await exportDocumentMarkdown(doc.id);
    if (markdown === null) {
      showToast("导出 Markdown 失败");
      return;
    }
    const ok = await copyTextToClipboard(markdown);
    showToast(ok ? "已复制页面 Markdown 到剪贴板" : "复制到剪贴板失败");
  }, [doc.id, exportDocumentMarkdown, showToast]);

  const handleRestoreDocument = useCallback(() => {
    toggleDocumentTrash(restoreTargetId);
    showToast("已从废纸篓恢复文档");
  }, [restoreTargetId, showToast, toggleDocumentTrash]);

  const handlePageContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!isActiveLayer) return;

      const items: CraftContextMenuItem[] = [
        {
          type: "label",
          id: "page-ctx-label",
          label: isTrashed
            ? "废纸篓只读操作"
            : doc.isCardSubpage
              ? "子页面卡片操作"
              : "页面操作",
        },
        {
          type: "item",
          id: "page-ctx-copy-md",
          label: "复制页面为 Markdown",
          icon: FileCode2,
          onSelect: () => {
            void handleCopyMarkdown();
          },
        },
        ...(isTrashed
          ? []
          : ([
              { type: "separator", id: "page-ctx-sep-1" },
              {
                type: "item",
                id: "page-ctx-cover",
                label: "显示封面横幅",
                icon: Image,
                checked: doc.pageStyle.showCoverBand,
                onSelect: () => {
                  updatePageStyle(doc.id, {
                    showCoverBand: !doc.pageStyle.showCoverBand,
                  });
                },
              },
              {
                type: "item",
                id: "page-ctx-wide",
                label: "宽屏页面宽度",
                icon: Maximize2,
                checked: doc.pageStyle.pageWidth === "wide",
                onSelect: () => {
                  updatePageStyle(doc.id, {
                    pageWidth:
                      doc.pageStyle.pageWidth === "wide" ? "standard" : "wide",
                  });
                },
              },
            ] satisfies CraftContextMenuItem[])),
        {
          type: "item",
          id: "page-ctx-inspector",
          label: "样式检查器",
          icon: PanelRight,
          shortcut: "⌘⌥I",
          checked: isInspectorOpen,
          onSelect: () => {
            toggleInspector();
          },
        },
        { type: "separator", id: "page-ctx-sep-2" },
        ...(isTrashed
          ? []
          : ([
              {
                type: "item",
                id: "page-ctx-star",
                label: doc.starred ? "取消星标" : "设为星标",
                icon: Star,
                checked: doc.starred,
                onSelect: () => {
                  toggleDocumentStar(doc.id);
                  showToast(doc.starred ? "已取消星标" : "已设为星标文档");
                },
              },
              {
                type: "item",
                id: "page-ctx-duplicate",
                label: "复制页面副本",
                icon: Copy,
                onSelect: () => {
                  duplicateDocument(doc.id);
                  showToast("已创建页面副本");
                },
              },
            ] satisfies CraftContextMenuItem[])),
        {
          type: "item",
          id: "page-ctx-trash",
          label: isTrashed ? "从废纸篓恢复" : "移入废纸篓",
          icon: isTrashed ? RotateCcw : Trash2,
          destructive: !isTrashed,
          onSelect: () => {
            if (isTrashed) {
              handleRestoreDocument();
            } else {
              toggleDocumentTrash(doc.id);
              showToast("已移入废纸篓");
            }
          },
        },
        { type: "separator", id: "page-ctx-sep-3" },
        {
          type: "item",
          id: "page-ctx-settings",
          label: "偏好设置…",
          icon: Settings,
          shortcut: "⌘,",
          onSelect: () => {
            window.dispatchEvent(
              new CustomEvent("xtcraft:open-modal", {
                detail: { modal: "settings" },
              })
            );
          },
        },
        {
          type: "item",
          id: "page-ctx-shortcuts",
          label: "快捷键速查…",
          icon: Keyboard,
          shortcut: "⌥⌘,",
          onSelect: () => {
            window.dispatchEvent(
              new CustomEvent("xtcraft:open-modal", {
                detail: { modal: "shortcuts" },
              })
            );
          },
        },
        {
          type: "item",
          id: "page-ctx-theme",
          label: theme === "dark" ? "切换浅色外观" : "切换深色外观",
          icon: theme === "dark" ? Sun : Moon,
          shortcut: "⌘⇧L",
          onSelect: () => {
            toggleTheme();
          },
        },
      ];

      openCraftContextMenu(event, items);
    },
    [
      doc.id,
      doc.isCardSubpage,
      doc.pageStyle.pageWidth,
      doc.pageStyle.showCoverBand,
      doc.starred,
      duplicateDocument,
      handleCopyMarkdown,
      handleRestoreDocument,
      isActiveLayer,
      isInspectorOpen,
      isTrashed,
      showToast,
      theme,
      toggleDocumentStar,
      toggleDocumentTrash,
      toggleInspector,
      toggleTheme,
      updatePageStyle,
    ]
  );

  const palette = resolveBackdropStyle(doc.pageStyle.backdrop, theme);
  const fontMeta = FONT_FAMILY_OPTIONS.find(
    (f) => f.id === doc.pageStyle.fontFamily
  );
  const targetMaxWidth = doc.pageStyle.pageWidth === "wide" ? 960 : 720;
  const isNestedSubpage = depth > 0;

  return (
    <motion.div
      ref={scrollContainerRef}
      initial={isNestedSubpage ? { opacity: 0 } : false}
      animate={{
        opacity: isActiveLayer ? 1 : 0.36,
        scale: isActiveLayer ? 1 : 0.985,
      }}
      exit={isNestedSubpage ? { opacity: 0 } : undefined}
      transition={CRAFT_SPRING}
      {...(!isActiveLayer
        ? ({ inert: "" } as unknown as Record<string, string>)
        : {})}
      aria-hidden={!isActiveLayer || undefined}
      onContextMenu={handlePageContextMenu}
      onClick={(e) => {
        // Clicking the dimmed desk area around a nested Card subpage smoothly shrinks back to parent
        if (
          isNestedSubpage &&
          isActiveLayer &&
          e.target === e.currentTarget
        ) {
          navigateToParentDocument();
        }
      }}
      style={{
        background: palette.desk,
        zIndex: 10 + depth * 10,
      }}
      className={`craft-scroll craft-print-scroll absolute inset-0 h-full w-full overflow-y-auto px-6 py-7 transition-colors duration-300 ${
        !isActiveLayer ? "pointer-events-none overflow-hidden" : ""
      }`}
    >
      {/* Craft Subpage Return Pill Bar (visible when viewing a nested Card subpage) */}
      {isNestedSubpage && parentDoc && (
        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={CRAFT_SPRING}
          style={{ maxWidth: targetMaxWidth }}
          className="craft-no-print mx-auto mb-3 flex items-center justify-between gap-3 select-none"
        >
          <button
            type="button"
            onClick={navigateToParentDocument}
            className="group inline-flex h-[30px] items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-popover)] px-3 text-[12px] font-medium text-[var(--text-secondary)] shadow-2xs backdrop-blur-xl transition-colors hover:border-[var(--craft-accent-border)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft
              aria-hidden="true"
              className="h-3.5 w-3.5 transition-transform group-hover:-translate-x-0.5"
            />
            <span>返回上级：</span>
            <span className="text-[12.5px]">{parentDoc.icon}</span>
            <span className="max-w-[240px] truncate font-semibold text-[var(--text-primary)]">
              {parentDoc.title}
            </span>
            {appSettings.showShortcutHints && (
              <kbd className="craft-shortcut-hint ml-1 rounded-[5px] bg-black/[0.05] px-1.5 py-0.5 font-craft-mono text-[10px] text-[var(--text-muted)] dark:bg-white/[0.08]">
                ⌘[
              </kbd>
            )}
          </button>

          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] backdrop-blur-xl">
            <Layers aria-hidden="true" className="h-3 w-3 text-amber-500" />
            <span>嵌套卡片子页面 · L{depth}</span>
          </span>
        </motion.div>
      )}

      <motion.article
        layoutId={`card-${doc.id}`}
        animate={{ maxWidth: targetMaxWidth }}
        transition={CRAFT_SPRING}
        data-block-spacing={effectiveBlockSpacing}
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: palette.sheet,
          color: palette.text,
        }}
        className={`craft-print-sheet mx-auto min-h-[calc(100%-24px)] overflow-hidden rounded-[18px] border border-[var(--border-card)] shadow-[var(--shadow-page-sheet)] ${fontMeta?.cssClass ?? "font-craft-sans"}`}
      >
        {/* Read-Only Trash Banner */}
        {isTrashed && (
          <div
            role="status"
            className="craft-no-print flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/20 bg-rose-500/[0.08] px-6 py-2.5 text-[12px] text-rose-700 select-none dark:border-rose-400/20 dark:bg-rose-400/[0.11] dark:text-rose-200"
          >
            <div className="flex items-center gap-2 font-medium">
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>
                {restoreTargetId === doc.id
                  ? "该文档位于废纸篓中（只读预览）"
                  : "所属父页面已移入废纸篓（当前子页面只读预览）"}
              </span>
            </div>
            <button
              type="button"
              onClick={handleRestoreDocument}
              className="inline-flex items-center gap-1.5 rounded-[7px] bg-rose-600 px-3 py-1 text-[11.5px] font-medium text-white shadow-xs transition-colors hover:bg-rose-700 dark:bg-rose-500 dark:hover:bg-rose-400"
            >
              <RotateCcw aria-hidden="true" className="h-3 w-3" />
              <span>立即恢复</span>
            </button>
          </div>
        )}

        {/* Optional Craft Cover Gradient Band */}
        {doc.pageStyle.showCoverBand && (
          <motion.div
            initial={false}
            animate={{ height: 108, opacity: 1 }}
            transition={CRAFT_SPRING}
            style={{ background: palette.cover }}
            className="relative w-full border-b border-black/[0.04] select-none dark:border-white/[0.06]"
          >
            <div className="craft-no-print absolute bottom-3 right-4 flex items-center gap-1.5 rounded-full bg-white/65 px-2.5 py-1 font-craft-sans text-[10.5px] font-medium text-black/70 backdrop-blur-md dark:bg-black/45 dark:text-white/75">
              <Sparkles aria-hidden="true" className="h-3 w-3" />
              <span>
                {doc.isCardSubpage ? "Craft Card Subpage" : "Craft Page Surface"}
              </span>
            </div>
          </motion.div>
        )}

        {/* Document Hero Header (Editable Icon, Title & Subtitle) */}
        <header className="px-11 pt-9 pb-5 sm:px-14">
          <div className="border-b border-black/[0.06] pb-6 dark:border-white/[0.08]">
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild disabled={isTrashed}>
                <button
                  type="button"
                  disabled={isTrashed}
                  aria-label="更换页面图标"
                  title={isTrashed ? "废纸篓文档不可更改图标" : "点击更换图标"}
                  className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-[12px] border border-black/[0.06] bg-black/[0.025] text-[24px] transition-transform hover:scale-105 hover:bg-black/[0.045] disabled:pointer-events-none disabled:opacity-65 dark:border-white/[0.08] dark:bg-white/[0.04] dark:hover:bg-white/[0.08]"
                >
                  {doc.icon}
                </button>
              </DropdownMenu.Trigger>

              {!isTrashed && (
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    align="start"
                    sideOffset={6}
                    className="z-50 grid grid-cols-6 gap-1 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-2 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                  >
                    {PAGE_HERO_ICONS.map((emoji) => (
                      <DropdownMenu.Item
                        key={emoji}
                        onSelect={() =>
                          updateDocumentMeta(doc.id, { icon: emoji })
                        }
                        className="flex h-8 w-8 items-center justify-center rounded-[8px] text-[18px] outline-none data-[highlighted]:bg-[var(--craft-accent-soft)]"
                      >
                        {emoji}
                      </DropdownMenu.Item>
                    ))}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              )}
            </DropdownMenu.Root>

            {/* Editable Page / Card Hero Title */}
            <div>
              <label htmlFor={`doc-title-${doc.id}`} className="sr-only">
                页面主标题
              </label>
              <input
                id={`doc-title-${doc.id}`}
                type="text"
                readOnly={isTrashed}
                disabled={isTrashed}
                value={doc.title}
                onChange={(e) => {
                  if (!isTrashed) {
                    updateDocumentMeta(doc.id, { title: e.target.value });
                  }
                }}
                placeholder={doc.isCardSubpage ? "未命名子卡片" : "无标题文档"}
                className="craft-selectable w-full bg-transparent text-[28px] font-bold leading-[1.2] tracking-[-0.024em] placeholder:opacity-35 disabled:cursor-default"
              />
            </div>

            {doc.pageStyle.showSubtitleMeta && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[13.5px] opacity-68">
                <label htmlFor={`doc-subtitle-${doc.id}`} className="sr-only">
                  页面副标题
                </label>
                <input
                  id={`doc-subtitle-${doc.id}`}
                  type="text"
                  readOnly={isTrashed}
                  disabled={isTrashed}
                  value={doc.subtitle}
                  onChange={(e) => {
                    if (!isTrashed) {
                      updateDocumentMeta(doc.id, { subtitle: e.target.value });
                    }
                  }}
                  placeholder={isTrashed ? "" : "添加页面副标题或摘要说明…"}
                  className="craft-selectable min-w-[220px] flex-1 bg-transparent placeholder:opacity-45 disabled:cursor-default"
                />
                <span className="select-none">·</span>
                <span className="font-craft-sans text-[12px] select-none">
                  {doc.updatedAt}
                </span>
              </div>
            )}
          </div>
        </header>

        {/* TipTap Block-Level Editor */}
        <CraftBlockEditor
          key={doc.id}
          doc={doc}
          scrollContainerRef={scrollContainerRef}
          isActiveLayer={isActiveLayer}
        />

        {/* Collapsible @Links To This Page Backlinks Footer */}
        <section
          aria-label="页面反向链接"
          className="craft-no-print mx-11 mb-5 rounded-[12px] border border-black/[0.06] bg-black/[0.018] px-4 py-3 font-craft-sans select-none sm:mx-14 dark:border-white/[0.08] dark:bg-white/[0.025]"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={backlinksExpanded}
              onClick={() => setBacklinksExpanded((prev) => !prev)}
              className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)] hover:text-[var(--craft-accent)]"
            >
              {backlinksExpanded ? (
                <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <Link2
                aria-hidden="true"
                className="h-3.5 w-3.5 text-[var(--craft-accent)]"
              />
              <span>@Links To This Page</span>
              <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.5 font-craft-mono text-[10.5px] font-medium text-[var(--text-secondary)]">
                {sortedBacklinks.length}
              </span>
            </button>

            {sortedBacklinks.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  setBacklinkSortMode((m) =>
                    m === "recent" ? "title" : "recent"
                  )
                }
                className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
              >
                <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                <span>
                  {backlinkSortMode === "recent" ? "最近引用" : "按页面名"}
                </span>
              </button>
            )}
          </div>

          {backlinksExpanded && (
            <div className="mt-2.5">
              {isBacklinksLoading && sortedBacklinks.length === 0 ? (
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  正在检索引用关系…
                </p>
              ) : sortedBacklinks.length === 0 ? (
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  暂无其他文档通过 <code>[[</code> 或 <code>@</code> 引用此页面
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {sortedBacklinks.map((bl) => (
                    <button
                      key={bl.id}
                      type="button"
                      onClick={() =>
                        openSearchResult(
                          bl.sourcePageId,
                          bl.sourceBlockId,
                          bl.label || ""
                        )
                      }
                      className="flex flex-col items-start rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-left transition-colors hover:border-[var(--craft-accent-border)] hover:bg-[var(--craft-accent-soft)]"
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                          <span className="shrink-0">{bl.sourcePageIcon}</span>
                          <span className="truncate">{bl.sourcePageTitle}</span>
                        </span>
                        <span className="shrink-0 rounded bg-[var(--bg-control)] px-1.5 py-0.5 font-craft-mono text-[9.5px] text-[var(--text-muted)]">
                          {bl.linkType}
                        </span>
                      </div>
                      {bl.snippet && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {bl.snippet}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Subtle Craft Bottom Shortcut Footer */}
        <footer className="craft-no-print mx-11 mb-8 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-dashed border-black/[0.07] px-4 py-2 font-craft-sans text-[11.5px] opacity-65 select-none sm:mx-14 dark:border-white/[0.09]">
          {appSettings.showShortcutHints ? (
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent("xtcraft:open-modal", {
                    detail: { modal: "shortcuts" },
                  })
                )
              }
              className="craft-shortcut-hint text-left hover:text-[var(--craft-accent)]"
            >
              快捷键：<kbd className="font-craft-mono">/</kbd> 插入块或卡片 ·{" "}
              <kbd className="font-craft-mono">⌘⇧G</kbd> 块转卡片 ·{" "}
              <kbd className="font-craft-mono">⌘K</kbd> 全文检索 ·{" "}
              <kbd className="font-craft-mono">⌥⌘,</kbd> 全部快捷键
            </button>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">
              本地存储已启用
            </span>
          )}
          <span className="font-craft-mono text-[10.5px]">
            {doc.blocks.length} blocks · SQLite Local
          </span>
        </footer>
      </motion.article>

      {/* Subtle macOS Frosted Feedback Toast Pill */}
      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {isActiveLayer && toastMessage && (
              <motion.output
                key="craft-page-toast"
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: 12, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.96, pointerEvents: "none" }}
                transition={CRAFT_SNAPPY_SPRING}
                className="craft-no-print pointer-events-none fixed bottom-6 left-1/2 z-[110] flex -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-popover)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                <Check
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 stroke-[2.5] text-[var(--craft-accent)]"
                />
                <p className="m-0">{toastMessage}</p>
              </motion.output>
            )}
          </AnimatePresence>,
          document.body
        )}
    </motion.div>
  );
}
