import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  Clock,
  Copy,
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderInput,
  Layers,
  RotateCcw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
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
import { useAppStore } from "@/store/useAppStore";
import type { DocumentPage, FolderNode } from "@/types/block";

export function DocumentGridView() {
  const theme = useAppStore((s) => s.theme);
  const documents = useAppStore((s) => s.documents);
  const folders = useAppStore((s) => s.folders);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const openDocument = useAppStore((s) => s.openDocument);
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
  const importMarkdownDocument = useAppStore((s) => s.importMarkdownDocument);
  const showToast = useAppStore((s) => s.showToast);

  const [isEmptyTrashConfirmOpen, setIsEmptyTrashConfirmOpen] = useState(false);
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
  const [importTitle, setImportTitle] = useState("");
  const [importMarkdown, setImportMarkdown] = useState("");
  const [importFolderId, setImportFolderId] = useState<string>("");
  const [isImporting, setIsImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const spaceFolders = useMemo(
    () => folders.filter((f) => f.spaceId === activeSpaceId),
    [activeSpaceId, folders]
  );

  const { headerTitle, headerSubtitle, visibleDocs, isTrashView } =
    useMemo(() => {
      const spaceDocs = documents.filter((d) => d.spaceId === activeSpaceId);
      const rootDocs = spaceDocs.filter((d) => !d.isCardSubpage);

      if (sidebarSelection.kind === "quick") {
        switch (sidebarSelection.key) {
          case "starred":
            return {
              headerTitle: "Starred",
              headerSubtitle: "已加星标重点沉淀的核心文档与嵌套子卡片",
              visibleDocs: spaceDocs.filter((d) => d.starred && !d.trashed),
              isTrashView: false,
            };
          case "daily":
            return {
              headerTitle: "Daily Notes",
              headerSubtitle: "按时间轴组织的每日思考与行动记录",
              visibleDocs: rootDocs.filter(
                (d) => Boolean(d.dailyDate) && !d.trashed
              ),
              isTrashView: false,
            };
          case "trash":
            return {
              headerTitle: "Trash",
              headerSubtitle:
                "已移入废纸篓的页面与子卡片，可随时恢复或彻底删除",
              visibleDocs: spaceDocs.filter((d) => d.trashed),
              isTrashView: true,
            };
          case "all":
          default:
            return {
              headerTitle: "All Documents",
              headerSubtitle:
                "点击任意文档卡片进入沉浸式块级画布（共享元素 Hero 转场）",
              visibleDocs: rootDocs.filter((d) => !d.trashed),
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
        visibleDocs: rootDocs.filter(
          (d) =>
            !d.trashed && d.folderId !== null && childFolderIds.has(d.folderId)
        ),
        isTrashView: false,
      };
    }, [activeSpaceId, documents, folders, sidebarSelection, spaceFolders]);

  const openImportDialog = () => {
    setImportTitle("");
    setImportMarkdown("");
    setImportFolderId(
      sidebarSelection.kind === "folder" ? sidebarSelection.folderId : ""
    );
    setIsImportDialogOpen(true);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      const baseName = file.name.replace(/\.(md|markdown|txt)$/i, "");
      if (!importTitle.trim()) {
        setImportTitle(baseName);
      }
      setImportMarkdown(content);
    } catch (err) {
      console.error("[XT Craft] Failed to read Markdown file:", err);
      showToast("读取本地 Markdown 文件失败");
    } finally {
      e.target.value = "";
    }
  };

  const handleSubmitImport = async () => {
    if (!importMarkdown.trim()) return;
    setIsImporting(true);
    try {
      const createdId = await importMarkdownDocument(
        importTitle,
        importMarkdown,
        importFolderId || null
      );
      if (createdId) {
        setIsImportDialogOpen(false);
        setImportTitle("");
        setImportMarkdown("");
      }
    } finally {
      setIsImporting(false);
    }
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
        <div className="mb-6 flex items-end justify-between gap-4">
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
            <div className="flex items-center gap-2">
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

        {/* Document Card Wall */}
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
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleDocs.map((doc) => (
              <DocumentPreviewCard
                key={doc.id}
                doc={doc}
                theme={theme}
                isTrashView={isTrashView}
                onOpen={() => openDocument(doc.id)}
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
                  className="fixed left-1/2 top-[22%] z-50 w-[390px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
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

      {/* Import Markdown Dialog */}
      <Dialog.Root
        open={isImportDialogOpen}
        onOpenChange={setIsImportDialogOpen}
      >
        <AnimatePresence>
          {isImportDialogOpen && (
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
                  initial={{ opacity: 0, scale: 0.96, y: -10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97, y: -8 }}
                  transition={CRAFT_SNAPPY_SPRING}
                  className="fixed left-1/2 top-[11%] z-50 flex max-h-[82vh] w-[560px] max-w-[94vw] -translate-x-1/2 flex-col overflow-hidden rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                        <FileUp className="h-4 w-4" />
                      </div>
                      <div>
                        <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                          导入 Markdown 文档
                        </Dialog.Title>
                        <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                          选择本地 .md 文件或直接粘贴 Markdown，自动解析为 Craft 块级结构
                        </Dialog.Description>
                      </div>
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭导入弹窗"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>

                  <div className="craft-scroll flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
                    {/* File Picker Trigger */}
                    <div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".md,.markdown,.txt,text/markdown,text/plain"
                        onChange={(e) => void handleFileChange(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex w-full items-center justify-center gap-2 rounded-[11px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-control)] px-4 py-3 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--craft-accent)]/60 hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      >
                        <FileUp className="h-4 w-4 text-[var(--craft-accent)]" />
                        <span>从本地选择 .md / .markdown 文件</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="craft-import-md-title"
                          className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          页面标题（留空则取首个 # 标题）
                        </label>
                        <input
                          id="craft-import-md-title"
                          type="text"
                          value={importTitle}
                          onChange={(e) => setImportTitle(e.target.value)}
                          placeholder="例如：架构设计方案"
                          className="craft-selectable h-[33px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--craft-accent)]"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="craft-import-md-folder"
                          className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          目标文件夹
                        </label>
                        <select
                          id="craft-import-md-folder"
                          value={importFolderId}
                          onChange={(e) => setImportFolderId(e.target.value)}
                          className="h-[33px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                        >
                          <option value="">根目录（未分类）</option>
                          {spaceFolders.map((f: FolderNode) => (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="craft-import-md-content"
                        className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        Markdown 正文内容
                      </label>
                      <textarea
                        id="craft-import-md-content"
                        rows={9}
                        value={importMarkdown}
                        onChange={(e) => setImportMarkdown(e.target.value)}
                        placeholder={`# 标题示例\n\n- [x] 支持待办事项\n- 支持列表、引用、代码块与分割线\n\n> 粘贴任意 Markdown 文本立即转换为 Craft 块级文档`}
                        className="craft-selectable craft-scroll w-full resize-none rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 font-craft-mono text-[12px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--craft-accent)]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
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
                      disabled={!importMarkdown.trim() || isImporting}
                      onClick={() => void handleSubmitImport()}
                      className="h-[31px] rounded-[8px] bg-[var(--craft-accent)] px-4 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[var(--craft-accent-hover)] disabled:opacity-45"
                    >
                      {isImporting ? "导入中…" : "导入并打开"}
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
  onOpen: () => void;
  onToggleStar: () => void;
  onToggleTrash: () => void;
  onPermanentDelete: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}

function DocumentPreviewCard({
  doc,
  theme,
  isTrashView,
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

  return (
    <motion.div
      layoutId={`card-${doc.id}`}
      whileHover={{ y: -3 }}
      transition={CRAFT_SPRING}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className="group relative flex flex-col overflow-hidden rounded-[14px] border border-[var(--border-card)] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] transition-shadow hover:shadow-[var(--shadow-card-hover)]"
    >
      {/* Miniature Craft Sheet Preview */}
      <div
        className="relative h-[156px] w-full overflow-hidden border-b border-[var(--border-subtle)] p-3.5"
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
            {doc.blocks.slice(0, 3).map((blk) => (
              <p
                key={blk.id}
                className="line-clamp-2 text-[9.5px] leading-[1.42]"
              >
                {blk.type === "todo"
                  ? `${blk.content.checked ? "☑ " : "☐ "}${blk.content.text}`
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
