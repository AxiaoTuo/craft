import { useVaultBootstrap, VaultSearch, VaultSidebar, VaultSurface, VaultTopBar } from "@/components/vault/VaultSurface";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, LayoutGroup, motion } from "framer-motion";
import { FileArchive, FileUp, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarView } from "@/components/canvas/CalendarView";
import { DocumentGridView } from "@/components/canvas/DocumentGridView";
import { DocumentPageView } from "@/components/canvas/DocumentPageView";
import { TagsView } from "@/components/canvas/TagsView";
import { TasksView } from "@/components/canvas/TasksView";
import { TemplatesView } from "@/components/canvas/TemplatesView";
import { CraftContextMenuHost } from "@/components/ui/CraftContextMenu";
import { SettingsModal } from "@/components/ui/SettingsModal";
import { ShortcutsModal } from "@/components/ui/ShortcutsModal";
import { TemplatePickerModal } from "@/components/ui/TemplatePickerModal";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";
import type { FolderNode } from "@/types/block";
import { AgentMcpModal } from "./AgentMcpModal";
import { Inspector } from "./Inspector";
import { QuickSearchModal } from "./QuickSearchModal";
import { Sidebar } from "./Sidebar";
import { TabBar } from "./TabBar";
import { TopBar } from "./TopBar";

export function AppShell() {
  useVaultBootstrap();
  const vaultTab = useAppStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.vault);
  const viewMode = useAppStore((s) => s.viewMode);
  const activeSidebarSection = useAppStore((s) => s.activeSidebarSection);
  const focusMode = useAppStore((s) => s.focusMode);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const folders = useAppStore((s) => s.folders);
  const exportDocumentTextBundle = useAppStore(
    (s) => s.exportDocumentTextBundle
  );
  const importMarkdownDocument = useAppStore((s) => s.importMarkdownDocument);
  const showToast = useAppStore((s) => s.showToast);

  const [isTextBundleOpen, setIsTextBundleOpen] = useState(false);
  const [textBundleDir, setTextBundleDir] = useState("~/Desktop");
  const [isExportingBundle, setIsExportingBundle] = useState(false);

  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
  const [importTitle, setImportTitle] = useState("");
  const [importMarkdown, setImportMarkdown] = useState("");
  const [importFolderId, setImportFolderId] = useState<string>("");
  const [isImporting, setIsImporting] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const spaceFolders = useMemo(
    () => folders.filter((f) => f.spaceId === activeSpaceId),
    [activeSpaceId, folders]
  );

  useEffect(() => {
    const onOpenModal = (e: Event) => {
      const detail = (e as CustomEvent<{ modal?: string }>).detail;
      if (detail?.modal === "export-textbundle") {
        if (!useAppStore.getState().activeDocumentId) {
          useAppStore.getState().showToast("请先打开要导出为 TextBundle 的文档");
          return;
        }
        setIsTextBundleOpen(true);
        return;
      }
      if (detail?.modal === "import-markdown") {
        const sel = useAppStore.getState().sidebarSelection;
        setImportTitle("");
        setImportMarkdown("");
        setImportFolderId(sel.kind === "folder" ? sel.folderId : "");
        setIsImportDialogOpen(true);
      }
    };
    window.addEventListener("xtcraft:open-modal", onOpenModal);
    return () => window.removeEventListener("xtcraft:open-modal", onOpenModal);
  }, []);

  const handleImportFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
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

  const handleConfirmTextBundle = async () => {
    const docId = activeDocumentId;
    const targetDir = textBundleDir.trim();
    if (!docId || !targetDir) return;
    setIsExportingBundle(true);
    try {
      const outPath = await exportDocumentTextBundle(docId, targetDir);
      if (outPath) {
        setIsTextBundleOpen(false);
        showToast(`已导出 TextBundle：${outPath}`);
      }
    } finally {
      setIsExportingBundle(false);
    }
  };

  const renderGridSubView = () => {
    switch (activeSidebarSection) {
      case "calendar":
        return (
          <motion.div
            key="canvas-calendar-view"
            initial={{ opacity: 0, pointerEvents: "auto" }}
            animate={{ opacity: 1, pointerEvents: "auto" }}
            exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
            transition={CRAFT_SPRING}
            className="h-full w-full"
          >
            <CalendarView />
          </motion.div>
        );
      case "tasks":
        return (
          <motion.div
            key="canvas-tasks-view"
            initial={{ opacity: 0, pointerEvents: "auto" }}
            animate={{ opacity: 1, pointerEvents: "auto" }}
            exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
            transition={CRAFT_SPRING}
            className="h-full w-full"
          >
            <TasksView />
          </motion.div>
        );
      case "tags":
        return (
          <motion.div
            key="canvas-tags-view"
            initial={{ opacity: 0, pointerEvents: "auto" }}
            animate={{ opacity: 1, pointerEvents: "auto" }}
            exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
            transition={CRAFT_SPRING}
            className="h-full w-full"
          >
            <TagsView />
          </motion.div>
        );
      case "templates":
        return (
          <motion.div
            key="canvas-templates-view"
            initial={{ opacity: 0, pointerEvents: "auto" }}
            animate={{ opacity: 1, pointerEvents: "auto" }}
            exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
            transition={CRAFT_SPRING}
            className="h-full w-full"
          >
            <TemplatesView />
          </motion.div>
        );
      default:
        return (
          <motion.div
            key="canvas-grid-view"
            initial={{ opacity: 0, pointerEvents: "auto" }}
            animate={{ opacity: 1, pointerEvents: "auto" }}
            exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
            transition={CRAFT_SPRING}
            className="h-full w-full"
          >
            <DocumentGridView />
          </motion.div>
        );
    }
  };

  return (
    <div
      onContextMenu={(e) => {
        if (!e.defaultPrevented) {
          e.preventDefault();
        }
      }}
      className="flex h-screen w-screen overflow-hidden bg-transparent text-[var(--text-primary)] select-none"
    >
      {vaultTab ? <VaultSidebar tab={vaultTab} /> : <Sidebar />}

      <main className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas-grid)] transition-colors duration-200">
        {vaultTab ? <VaultTopBar tab={vaultTab} /> : <TopBar />}
        <TabBar />

        <LayoutGroup id="craft-hero-canvas">
          <div className="relative flex-1 overflow-hidden">
            {vaultTab ? <VaultSurface tab={vaultTab} /> : viewMode === "document" ? (
              <motion.div
                key="canvas-document-view"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={CRAFT_SPRING}
                className="h-full w-full"
              >
                <DocumentPageView />
              </motion.div>
            ) : (
              renderGridSubView()
            )}
          </div>
        </LayoutGroup>
      </main>

      <AnimatePresence initial={false}>
        {!vaultTab && !focusMode && (
          <motion.div
            key="craft-inspector-focus-gate"
            initial={{ opacity: 0, pointerEvents: "auto" }}
            animate={{ opacity: 1, pointerEvents: "auto" }}
            exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
            transition={CRAFT_SPRING}
            className="flex h-full shrink-0"
          >
            <Inspector />
          </motion.div>
        )}
      </AnimatePresence>

      {vaultTab ? <VaultSearch vaultId={vaultTab.vaultId} /> : <QuickSearchModal />}
      <AgentMcpModal />
      <TemplatePickerModal />
      <CraftContextMenuHost />
      <SettingsModal />
      <ShortcutsModal />

      {/* TextBundle Export Directory Radix Dialog */}
      <Dialog.Root open={isTextBundleOpen} onOpenChange={setIsTextBundleOpen}>
        <AnimatePresence>
          {isTextBundleOpen && (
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
                  initial={{ opacity: 0, scale: 0.96, y: -8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97, y: -6 }}
                  transition={CRAFT_SNAPPY_SPRING}
                  className="fixed left-1/2 top-[18%] z-50 w-[430px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                        <FileArchive className="h-4 w-4" />
                      </div>
                      <div>
                        <Dialog.Title className="text-[14px] font-semibold text-[var(--text-primary)]">
                          导出 TextBundle (.textbundle)
                        </Dialog.Title>
                        <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                          打包 text.md、info.json 与本地 assets/ 附件资源
                        </Dialog.Description>
                      </div>
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭 TextBundle 导出弹窗"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleConfirmTextBundle();
                    }}
                    className="space-y-3.5 px-5 py-4"
                  >
                    <div>
                      <label
                        htmlFor="craft-textbundle-dir"
                        className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        目标输出目录路径
                      </label>
                      <input
                        id="craft-textbundle-dir"
                        type="text"
                        autoFocus
                        value={textBundleDir}
                        onChange={(e) => setTextBundleDir(e.target.value)}
                        placeholder="/Users/yourname/Desktop"
                        className="craft-selectable h-[34px] w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 font-craft-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <Dialog.Close asChild>
                        <button
                          type="button"
                          className="h-[30px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12px] text-[var(--text-secondary)]"
                        >
                          取消
                        </button>
                      </Dialog.Close>
                      <button
                        type="submit"
                        disabled={!textBundleDir.trim() || isExportingBundle}
                        className="h-[30px] rounded-[8px] bg-[var(--craft-accent)] px-3.5 text-[12px] font-medium text-white disabled:opacity-45"
                      >
                        {isExportingBundle ? "导出中…" : "确认导出"}
                      </button>
                    </div>
                  </form>
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>

      {/* Global Import Markdown Dialog (accessible from any view or native menu) */}
      <Dialog.Root
        open={isImportDialogOpen}
        onOpenChange={setIsImportDialogOpen}
      >
        <AnimatePresence>
          {isImportDialogOpen && (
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
                    <div>
                      <input
                        ref={importFileInputRef}
                        type="file"
                        accept=".md,.markdown,.txt,text/markdown,text/plain"
                        onChange={(e) => void handleImportFileChange(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => importFileInputRef.current?.click()}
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
