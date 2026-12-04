import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowUpDown,
  Clock,
  Columns3,
  Copy,
  Download,
  EyeOff,
  FileCode2,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderInput,
  Globe,
  Layers,
  LayoutGrid,
  LayoutTemplate,
  List,
  RotateCcw,
  Star,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  copyTextToClipboard,
  downloadMarkdownFile,
} from "@/lib/persistence";
import {
  FONT_FAMILY_OPTIONS,
  resolveBackdropStyle,
} from "@/lib/stylePresets";
import {
  selectUnsortedRootDocuments,
  useAppStore,
} from "@/store/useAppStore";
import type { DocumentPage } from "@/types/block";

export type GridLayoutMode = "grid" | "list" | "waterfall";
export type GridSortMode = "updated" | "title" | "blocks";

export function filterAndSortGridDocuments(
  docs: DocumentPage[],
  options: {
    hideDailyNotes: boolean;
    sortBy: GridSortMode;
  }
): DocumentPage[] {
  const filtered = options.hideDailyNotes
    ? docs.filter((d) => !d.dailyDate && !d.id.startsWith("doc-daily-"))
    : [...docs];

  filtered.sort((a, b) => {
    if (options.sortBy === "title") {
      return a.title.localeCompare(b.title, "zh-CN");
    }
    if (options.sortBy === "blocks") {
      if (b.blocks.length !== a.blocks.length) {
        return b.blocks.length - a.blocks.length;
      }
      return (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
    }
    // "updated"
    const timeDiff = (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;
  });

  return filtered;
}

export function DocumentGridView() {
  const theme = useAppStore((s) => s.theme);
  const documents = useAppStore((s) => s.documents);
  const folders = useAppStore((s) => s.folders);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const openDocument = useAppStore((s) => s.openDocument);
  const openTab = useAppStore((s) => s.openTab);
  const createNewDocument = useAppStore((s) => s.createNewDocument);
  const toggleDocumentStar = useAppStore((s) => s.toggleDocumentStar);
  const toggleDocumentTrash = useAppStore((s) => s.toggleDocumentTrash);
  const duplicateDocument = useAppStore((s) => s.duplicateDocument);
  const moveDocumentToFolder = useAppStore((s) => s.moveDocumentToFolder);
  const permanentlyDeleteDocument = useAppStore(
    (s) => s.permanentlyDeleteDocument
  );
  const emptyTrash = useAppStore((s) => s.emptyTrash);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const exportDocumentHtml = useAppStore((s) => s.exportDocumentHtml);
  const showToast = useAppStore((s) => s.showToast);

  const [layoutMode, setLayoutMode] = useState<GridLayoutMode>("grid");
  const [sortBy, setSortBy] = useState<GridSortMode>("updated");
  const [hideDailyNotes, setHideDailyNotes] = useState(false);

  const [isEmptyTrashConfirmOpen, setIsEmptyTrashConfirmOpen] = useState(false);

  const spaceFolders = useMemo(
    () => folders.filter((f) => f.spaceId === activeSpaceId),
    [activeSpaceId, folders]
  );

  const isAllDocsSection =
    sidebarSelection.kind === "quick" && sidebarSelection.key === "all";

  const { headerTitle, headerSubtitle, rawVisibleDocs, isTrashView } =
    useMemo(() => {
      const spaceDocs = documents.filter((d) => d.spaceId === activeSpaceId);
      const rootDocs = spaceDocs.filter((d) => !d.isCardSubpage);

      if (sidebarSelection.kind === "quick") {
        switch (sidebarSelection.key) {
          case "unsorted":
            return {
              headerTitle: "Unsorted",
              headerSubtitle: "尚未归入任何文件夹的根目录文档",
              rawVisibleDocs: selectUnsortedRootDocuments(
                documents,
                activeSpaceId
              ),
              isTrashView: false,
            };
          case "starred":
            return {
              headerTitle: "Starred",
              headerSubtitle: "已加星标重点沉淀的核心文档与嵌套子卡片",
              rawVisibleDocs: spaceDocs.filter((d) => d.starred && !d.trashed),
              isTrashView: false,
            };
          case "daily":
            return {
              headerTitle: "Daily Notes",
              headerSubtitle: "按时间轴组织的每日思考与行动记录",
              rawVisibleDocs: rootDocs.filter(
                (d) => Boolean(d.dailyDate) && !d.trashed
              ),
              isTrashView: false,
            };
          case "trash":
            return {
              headerTitle: "Trash",
              headerSubtitle:
                "已移入废纸篓的页面与子卡片，可随时恢复或彻底删除",
              rawVisibleDocs: spaceDocs.filter((d) => d.trashed),
              isTrashView: true,
            };
          case "all":
          default:
            return {
              headerTitle: "All Documents",
              headerSubtitle:
                "点击任意文档卡片进入沉浸式块级画布（共享元素 Hero 转场）",
              rawVisibleDocs: rootDocs.filter((d) => !d.trashed),
              isTrashView: false,
            };
        }
      }

      const targetFolder = folders.find(
        (f) => f.id === sidebarSelection.folderId
      );
      const childFolderIds = new Set<string>([sidebarSelection.folderId]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const f of spaceFolders) {
          if (
            f.parentId &&
            childFolderIds.has(f.parentId) &&
            !childFolderIds.has(f.id)
          ) {
            childFolderIds.add(f.id);
            grew = true;
          }
        }
      }

      return {
        headerTitle: targetFolder?.name ?? "文件夹",
        headerSubtitle: "该目录下的全部结构化页面与知识卡片",
        rawVisibleDocs: rootDocs.filter(
          (d) =>
            !d.trashed && d.folderId !== null && childFolderIds.has(d.folderId)
        ),
        isTrashView: false,
      };
    }, [activeSpaceId, documents, folders, sidebarSelection, spaceFolders]);

  const visibleDocs = useMemo(
    () =>
      filterAndSortGridDocuments(rawVisibleDocs, {
        hideDailyNotes: isAllDocsSection && hideDailyNotes,
        sortBy,
      }),
    [hideDailyNotes, isAllDocsSection, rawVisibleDocs, sortBy]
  );

  const openImportDialog = () => {
    window.dispatchEvent(
      new CustomEvent("xtcraft:open-modal", {
        detail: { modal: "import-markdown" },
      })
    );
  };

  const handleCardContextMenu = (e: React.MouseEvent, doc: DocumentPage) => {
    const copyMarkdownAction = () => {
      void (async () => {
        const md = await exportDocumentMarkdown(doc.id);
        if (!md) return;
        const ok = await copyTextToClipboard(md);
        showToast(ok ? "已复制 Markdown 到剪贴板" : "Markdown 复制失败");
      })();
    };

    const downloadMarkdownAction = () => {
      void (async () => {
        const md = await exportDocumentMarkdown(doc.id);
        if (!md) return;
        downloadMarkdownFile(doc.title, md);
        showToast(`已下载 ${doc.title}.md`);
      })();
    };

    const downloadHtmlAction = () => {
      void (async () => {
        const payload = await exportDocumentHtml(doc.id);
        if (!payload) return;
        const blob = new Blob([payload.content], {
          type: payload.mimeType || "text/html;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = payload.filename;
        document.body.append(link);
        link.click();
        link.remove();
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`已导出 ${payload.filename}`);
      })();
    };

    if (isTrashView) {
      const trashItems: CraftContextMenuItem[] = [
        {
          type: "item",
          id: `preview-${doc.id}`,
          label: "打开预览",
          icon: FileText,
          onSelect: () => openDocument(doc.id),
        },
        {
          type: "item",
          id: `restore-${doc.id}`,
          label: "恢复文档",
          icon: RotateCcw,
          onSelect: () => {
            toggleDocumentTrash(doc.id);
            showToast(`已恢复「${doc.title}」`);
          },
        },
        {
          type: "item",
          id: `export-trash-${doc.id}`,
          label: "导出 Markdown（复制）",
          icon: FileCode2,
          onSelect: copyMarkdownAction,
        },
        { type: "separator", id: `sep-trash-${doc.id}` },
        {
          type: "item",
          id: `perm-delete-${doc.id}`,
          label: "彻底删除",
          icon: Trash2,
          destructive: true,
          onSelect: () => {
            void permanentlyDeleteDocument(doc.id);
          },
        },
      ];
      openCraftContextMenu(e, trashItems);
      return;
    }

    const folderItems: CraftContextMenuItem[] = !doc.isCardSubpage
      ? [
          { type: "separator", id: `sep-move-${doc.id}` },
          { type: "label", id: `lbl-move-${doc.id}`, label: "移动到文件夹" },
          {
            type: "item",
            id: `move-root-${doc.id}`,
            label: "根目录（未分类）",
            icon: FolderInput,
            checked: doc.folderId === null,
            onSelect: () => {
              void moveDocumentToFolder(doc.id, null);
            },
          },
          ...spaceFolders.map((folder): CraftContextMenuItem => ({
            type: "item",
            id: `move-${doc.id}-${folder.id}`,
            label: folder.name,
            icon: Folder,
            checked: doc.folderId === folder.id,
            onSelect: () => {
              void moveDocumentToFolder(doc.id, folder.id);
            },
          })),
        ]
      : [];

    const items: CraftContextMenuItem[] = [
      {
        type: "item",
        id: `open-${doc.id}`,
        label: "打开",
        icon: FileText,
        onSelect: () => openDocument(doc.id),
      },
      {
        type: "item",
        id: `open-tab-${doc.id}`,
        label: "在新标签页中打开",
        icon: Copy,
        onSelect: () => openTab({ viewMode: "document", docId: doc.id }),
      },
      {
        type: "item",
        id: `star-${doc.id}`,
        label: doc.starred ? "取消星标" : "设为星标",
        icon: Star,
        checked: doc.starred,
        onSelect: () => toggleDocumentStar(doc.id),
      },
      {
        type: "item",
        id: `duplicate-${doc.id}`,
        label: "复制副本",
        icon: Copy,
        onSelect: () => duplicateDocument(doc.id),
      },
      {
        type: "item",
        id: `export-copy-${doc.id}`,
        label: "导出 Markdown",
        icon: FileCode2,
        onSelect: copyMarkdownAction,
      },
      {
        type: "item",
        id: `export-download-${doc.id}`,
        label: "下载 .md 文件",
        icon: Download,
        onSelect: downloadMarkdownAction,
      },
      {
        type: "item",
        id: `export-html-${doc.id}`,
        label: "导出 HTML (.html)",
        icon: Globe,
        onSelect: downloadHtmlAction,
      },
      ...folderItems,
      { type: "separator", id: `sep-end-${doc.id}` },
      {
        type: "item",
        id: `trash-${doc.id}`,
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

  return (
    <div className="craft-scroll h-full w-full overflow-y-auto px-8 py-7 select-none">
      <div className="mx-auto max-w-[1060px]">
        {/* Section Header */}
        <div className="relative z-10 mb-4 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              {headerTitle}
            </h1>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              {headerSubtitle} · 共 {visibleDocs.length} 篇
            </p>
          </div>

          {isTrashView ? (
            visibleDocs.length > 0 && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                transition={CRAFT_SPRING}
                onClick={() => setIsEmptyTrashConfirmOpen(true)}
                className="flex h-[32px] items-center gap-1.5 rounded-[9px] border border-rose-500/30 bg-rose-500/10 px-3.5 text-[12.5px] font-medium text-rose-600 shadow-2xs transition-colors hover:bg-rose-500/18 dark:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5 stroke-[2]" />
                <span>清空废纸篓</span>
              </motion.button>
            )
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                transition={CRAFT_SPRING}
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("xtcraft:open-modal", {
                      detail: { modal: "template-picker" },
                    })
                  )
                }
                className="flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              >
                <LayoutTemplate className="h-3.5 w-3.5 stroke-[2]" />
                <span>从模板新建</span>
              </motion.button>

              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                transition={CRAFT_SPRING}
                onClick={openImportDialog}
                className="flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              >
                <FileUp className="h-3.5 w-3.5 stroke-[2]" />
                <span>导入 Markdown</span>
              </motion.button>

              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                transition={CRAFT_SPRING}
                onClick={createNewDocument}
                className="flex h-[32px] items-center gap-1.5 rounded-[9px] bg-[var(--craft-accent)] px-3.5 text-[12.5px] font-medium text-white shadow-xs hover:bg-[var(--craft-accent-hover)]"
              >
                <FilePlus2 className="h-3.5 w-3.5 stroke-[2]" />
                <span>新建页面</span>
              </motion.button>
            </div>
          )}
        </div>

        {/* All Docs / Collection View Controls: Layout Switcher + Sort + Hide Daily Notes */}
        {!isTrashView && (
          <div className="relative z-10 mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
            <div className="flex items-center gap-2">
              <div
                role="group"
                aria-label="切换卡片墙布局"
                className="inline-flex items-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5"
              >
                {(
                  [
                    { id: "grid", label: "网格", icon: LayoutGrid },
                    { id: "list", label: "列表", icon: List },
                    { id: "waterfall", label: "瀑布流", icon: Columns3 },
                  ] as const
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = layoutMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLayoutMode(opt.id)}
                      className={`relative flex h-[26px] items-center gap-1 rounded-[7px] px-2.5 text-[11.5px] font-medium transition-colors ${
                        active
                          ? "text-[var(--text-primary)]"
                          : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                      }`}
                    >
                      {active && (
                        <motion.div
                          layoutId="grid-layout-mode-pill"
                          transition={CRAFT_SNAPPY_SPRING}
                          className="absolute inset-0 rounded-[7px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                        />
                      )}
                      <Icon className="relative z-10 h-3 w-3" />
                      <span className="relative z-10">{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {isAllDocsSection && (
                <button
                  type="button"
                  aria-pressed={hideDailyNotes}
                  onClick={() => setHideDailyNotes((v) => !v)}
                  className={`flex h-[30px] items-center gap-1.5 rounded-[8px] border px-2.5 text-[11.5px] font-medium transition-colors ${
                    hideDailyNotes
                      ? "border-[var(--craft-accent-border)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                  }`}
                >
                  <EyeOff className="h-3 w-3" />
                  <span>隐藏 Daily Notes</span>
                </button>
              )}
            </div>

            <label className="flex items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)]">
              <ArrowUpDown className="h-3 w-3 text-[var(--text-muted)]" />
              <span>排序</span>
              <select
                aria-label="文档排序方式"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as GridSortMode)}
                className="bg-transparent font-medium text-[var(--text-primary)] outline-none"
              >
                <option value="updated">最近更新</option>
                <option value="title">标题 A–Z</option>
                <option value="blocks">内容块数量</option>
              </select>
            </label>
          </div>
        )}

        {/* Document Card Wall / List / Waterfall */}
        {visibleDocs.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] py-20 text-center">
            <Layers className="h-8 w-8 text-[var(--text-muted)] opacity-50" />
            <p className="mt-3 text-[14px] font-medium text-[var(--text-secondary)]">
              {isTrashView ? "废纸篓当前为空" : "当前视图暂无文档"}
            </p>
            {!isTrashView && (
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={createNewDocument}
                  className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12.5px] text-[var(--craft-accent)] hover:bg-[var(--bg-control-hover)]"
                >
                  + 创建第一篇文档
                </button>
                <button
                  type="button"
                  onClick={openImportDialog}
                  className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  导入 Markdown
                </button>
              </div>
            )}
          </div>
        ) : layoutMode === "list" && !isTrashView ? (
          <div className="relative z-0 space-y-1.5">
            {visibleDocs.map((doc) => (
              <div
                key={doc.id}
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    openTab({ viewMode: "document", docId: doc.id });
                  } else {
                    openDocument(doc.id);
                  }
                }}
                onContextMenu={(e) => handleCardContextMenu(e, doc)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (e.metaKey || e.ctrlKey) {
                      openTab({ viewMode: "document", docId: doc.id });
                    } else {
                      openDocument(doc.id);
                    }
                  }
                }}
                className="group flex items-center justify-between gap-4 rounded-[11px] border border-[var(--border-card)] bg-[var(--bg-elevated)] px-4 py-2.5 shadow-2xs transition-colors hover:border-[var(--craft-accent)]/40 hover:bg-[var(--bg-control)]"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[15px]">
                    {doc.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {doc.title}
                      </span>
                      {doc.starred && (
                        <Star
                          className="h-3 w-3 shrink-0 text-amber-500"
                          fill="currentColor"
                        />
                      )}
                    </div>
                    <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                      {doc.subtitle || "无副标题"}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3 text-[11.5px] text-[var(--text-muted)]">
                  <span>{doc.updatedAt}</span>
                  <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.5 text-[10.5px]">
                    {doc.blocks.length} blocks
                  </span>
                  <button
                    type="button"
                    aria-label={
                      doc.starred
                        ? `取消星标 ${doc.title}`
                        : `设为星标 ${doc.title}`
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleDocumentStar(doc.id);
                    }}
                    className="flex h-6 w-6 items-center justify-center rounded-[6px] text-amber-500 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-control-hover)]"
                  >
                    <Star
                      className="h-3.5 w-3.5"
                      fill={doc.starred ? "currentColor" : "none"}
                    />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div
            className={
              layoutMode === "waterfall" && !isTrashView
                ? "relative z-0 columns-1 gap-5 space-y-5 sm:columns-2 lg:columns-3"
                : "relative z-0 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
            }
          >
            {visibleDocs.map((doc) => (
              <DocumentPreviewCard
                key={doc.id}
                doc={doc}
                theme={theme}
                isTrashView={isTrashView}
                waterfall={layoutMode === "waterfall" && !isTrashView}
                onOpen={(e) => {
                  if (e && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    openTab({ viewMode: "document", docId: doc.id });
                  } else {
                    openDocument(doc.id);
                  }
                }}
                onToggleStar={() => toggleDocumentStar(doc.id)}
                onToggleTrash={() => {
                  toggleDocumentTrash(doc.id);
                  showToast(
                    doc.trashed
                      ? `已恢复「${doc.title}」`
                      : `已将「${doc.title}」移入废纸篓`
                  );
                }}
                onPermanentDelete={() => {
                  void permanentlyDeleteDocument(doc.id);
                }}
                onContextMenu={(e) => handleCardContextMenu(e, doc)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Empty Trash Confirmation Dialog */}
      <Dialog.Root
        open={isEmptyTrashConfirmOpen}
        onOpenChange={setIsEmptyTrashConfirmOpen}
      >
        <AnimatePresence>
          {isEmptyTrashConfirmOpen && (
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
                  initial={{ opacity: 0, scale: 0.96, y: -8, pointerEvents: "auto" }}
                  animate={{ opacity: 1, scale: 1, y: 0, pointerEvents: "auto" }}
                  exit={{ opacity: 0, scale: 0.97, y: -6, pointerEvents: "none", transition: { duration: 0.08 } }}
                  transition={CRAFT_SNAPPY_SPRING}
                  className="pointer-events-auto fixed left-1/2 top-[22%] z-50 w-[390px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-rose-500/12 text-rose-500">
                      <AlertTriangle className="h-4.5 w-4.5" />
                    </div>
                    <div>
                      <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                        确认清空废纸篓？
                      </Dialog.Title>
                      <Dialog.Description className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                        将永久删除当前空间废纸篓内的 {visibleDocs.length}{" "}
                        篇文档及其子块，此操作不可撤销。
                      </Dialog.Description>
                    </div>
                  </div>

                  <div className="mt-5 flex items-center justify-end gap-2">
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="h-[31px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      >
                        取消
                      </button>
                    </Dialog.Close>
                    <button
                      type="button"
                      onClick={() => {
                        setIsEmptyTrashConfirmOpen(false);
                        void emptyTrash();
                      }}
                      className="h-[31px] rounded-[8px] bg-rose-500 px-3.5 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-rose-600"
                    >
                      确认清空
                    </button>
                  </div>
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>
    </div>
  );
}

interface DocumentPreviewCardProps {
  doc: DocumentPage;
  theme: "light" | "dark";
  isTrashView: boolean;
  waterfall?: boolean;
  onOpen: (e?: React.MouseEvent | React.KeyboardEvent) => void;
  onToggleStar: () => void;
  onToggleTrash: () => void;
  onPermanentDelete: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

function DocumentPreviewCard({
  doc,
  theme,
  isTrashView,
  waterfall = false,
  onOpen,
  onToggleStar,
  onToggleTrash,
  onPermanentDelete,
  onContextMenu,
}: DocumentPreviewCardProps) {
  const palette = resolveBackdropStyle(doc.pageStyle.backdrop, theme);
  const fontMeta = FONT_FAMILY_OPTIONS.find(
    (f) => f.id === doc.pageStyle.fontFamily
  );
  const previewBlocks = doc.blocks.slice(0, waterfall ? 6 : 3);

  return (
    <motion.div
      layoutId={`grid-card-${doc.id}`}
      layout="position"
      whileHover={{ y: -3 }}
      transition={CRAFT_SPRING}
      onClick={(e) => onOpen(e)}
      onContextMenu={onContextMenu}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(e);
        }
      }}
      className={`group relative flex flex-col overflow-hidden rounded-[14px] border border-[var(--border-card)] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] transition-shadow hover:shadow-[var(--shadow-card-hover)] ${
        waterfall ? "mb-5 break-inside-avoid" : ""
      }`}
    >
      {/* Miniature Craft Sheet Preview */}
      <div
        className={`relative w-full overflow-hidden border-b border-[var(--border-subtle)] p-3.5 ${
          waterfall ? "min-h-[128px]" : "h-[156px]"
        }`}
        style={{ background: palette.desk }}
      >
        <div
          className={`h-full w-full overflow-hidden rounded-[9px] border border-black/[0.05] p-3 shadow-xs dark:border-white/[0.07] ${fontMeta?.cssClass ?? "font-craft-sans"}`}
          style={{
            backgroundColor: palette.sheet,
            color: palette.text,
          }}
        >
          {doc.pageStyle.showCoverBand && (
            <div
              className="-mx-3 -mt-3 mb-2.5 h-6"
              style={{ background: palette.cover }}
            />
          )}

          <div className="flex items-center gap-1.5">
            <span className="text-[12px] leading-none">{doc.icon}</span>
            <div className="truncate text-[11.5px] font-bold leading-snug">
              {doc.title}
            </div>
          </div>

          <div className="mt-2 space-y-1.5 opacity-75">
            {previewBlocks.map((blk) => (
              <p
                key={blk.id}
                className="line-clamp-2 text-[9.5px] leading-[1.42]"
              >
                {blk.type === "todo"
                  ? `${
                      blk.style.todoState === "done" || blk.content.checked
                        ? "☑ "
                        : blk.style.todoState === "cancelled"
                        ? "☒ "
                        : "☐ "
                    }${blk.content.text}`
                  : blk.type === "card"
                  ? `🗂️ ${blk.content.title ?? blk.content.text}`
                  : blk.content.text}
              </p>
            ))}
          </div>
        </div>

        {/* Quick Hover Actions (Star / Trash / Restore / Permanent Delete) */}
        <div
          className={`absolute right-2.5 top-2.5 flex items-center gap-1.5 transition-opacity ${
            isTrashView
              ? "opacity-95 group-hover:opacity-100"
              : "opacity-0 group-hover:opacity-100"
          }`}
        >
          {isTrashView ? (
            <>
              <button
                type="button"
                aria-label={`恢复 ${doc.title}`}
                title="恢复文档"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTrash();
                }}
                className="flex h-6 items-center gap-1 rounded-[7px] border border-emerald-500/35 bg-white/92 px-2 text-[11px] font-medium text-emerald-700 shadow-sm backdrop-blur-md transition-colors hover:bg-emerald-50 dark:border-emerald-400/35 dark:bg-zinc-900/92 dark:text-emerald-300 dark:hover:bg-emerald-950/90"
              >
                <RotateCcw aria-hidden="true" className="h-3 w-3" />
                <span>恢复</span>
              </button>
              <button
                type="button"
                aria-label={`彻底删除 ${doc.title}`}
                title="彻底删除"
                onClick={(e) => {
                  e.stopPropagation();
                  onPermanentDelete();
                }}
                className="flex h-6 items-center gap-1 rounded-[7px] border border-rose-500/35 bg-white/92 px-2 text-[11px] font-medium text-rose-600 shadow-sm backdrop-blur-md transition-colors hover:bg-rose-50 dark:border-rose-400/35 dark:bg-zinc-900/92 dark:text-rose-300 dark:hover:bg-rose-950/90"
              >
                <Trash2 aria-hidden="true" className="h-3 w-3" />
                <span>彻底删除</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                aria-label={
                  doc.starred ? `取消星标 ${doc.title}` : `设为星标 ${doc.title}`
                }
                title={doc.starred ? "取消星标" : "设为星标"}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleStar();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] text-amber-500 shadow-xs backdrop-blur-md"
              >
                <Star
                  aria-hidden="true"
                  className="h-3.5 w-3.5"
                  fill={doc.starred ? "currentColor" : "none"}
                />
              </button>
              <button
                type="button"
                aria-label={`移入废纸篓 ${doc.title}`}
                title="移入废纸篓"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTrash();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] text-[var(--text-secondary)] shadow-xs backdrop-blur-md hover:text-rose-500"
              >
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Card Metadata Footer */}
      <div className="flex flex-1 flex-col justify-between p-3.5">
        <div>
          <div className="flex items-start justify-between gap-2">
            <h2 className="line-clamp-1 text-[13.5px] font-semibold text-[var(--text-primary)]">
              {doc.title}
            </h2>
            {doc.starred && !isTrashView && (
              <Star
                aria-hidden="true"
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500"
                fill="currentColor"
              />
            )}
          </div>
          <p className="mt-1 line-clamp-1 text-[12px] text-[var(--text-muted)]">
            {doc.subtitle}
          </p>
        </div>

        <div className="mt-3 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span className="flex items-center gap-1">
            <Clock aria-hidden="true" className="h-3 w-3 opacity-70" />
            {doc.updatedAt}
          </span>
          <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.5 text-[10.5px] font-medium">
            {doc.isCardSubpage
              ? `Card · ${doc.blocks.length}`
              : `${doc.blocks.length} blocks`}
          </span>
        </div>
      </div>
    </motion.div>
  );
}
