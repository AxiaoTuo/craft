import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { FilePlus2, Folder, LayoutTemplate, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { filterTemplatesForSpace } from "@/components/canvas/TemplatesView";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";
import type { FolderNode, SidebarSelection } from "@/types/block";

export function resolveInitialTemplateTargetFolderId(
  sidebarSelection: SidebarSelection,
  folders: FolderNode[],
  activeSpaceId: string
): string {
  if (sidebarSelection.kind !== "folder") return "";
  const belongsToSpace = folders.some(
    (f) => f.id === sidebarSelection.folderId && f.spaceId === activeSpaceId
  );
  return belongsToSpace ? sidebarSelection.folderId : "";
}

export function resolveSubmittedTemplateFolderId(
  targetFolderId: string
): string | null {
  return targetFolderId.trim() ? targetFolderId : null;
}

export function TemplatePickerModal() {
  const templates = useAppStore((s) => s.templates);
  const folders = useAppStore((s) => s.folders);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const loadTemplates = useAppStore((s) => s.loadTemplates);
  const createPageFromTemplate = useAppStore((s) => s.createPageFromTemplate);

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [customTitle, setCustomTitle] = useState("");
  const [targetFolderId, setTargetFolderId] = useState<string>("");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>("");

  useEffect(() => {
    const onOpenModal = (e: Event) => {
      const detail = (e as CustomEvent<{ modal?: string }>).detail;
      if (detail?.modal === "template-picker") {
        const st = useAppStore.getState();
        setQuery("");
        setCategory("All");
        setCustomTitle("");
        setSelectedTemplateId("");
        setTargetFolderId(
          resolveInitialTemplateTargetFolderId(
            st.sidebarSelection,
            st.folders,
            st.activeSpaceId
          )
        );
        setIsOpen(true);
      }
    };
    window.addEventListener("xtcraft:open-modal", onOpenModal);
    return () => window.removeEventListener("xtcraft:open-modal", onOpenModal);
  }, []);

  useEffect(() => {
    if (isOpen) {
      void loadTemplates(activeSpaceId);
    }
  }, [activeSpaceId, isOpen, loadTemplates]);

  const spaceFolders = useMemo(
    () => folders.filter((f) => f.spaceId === activeSpaceId),
    [activeSpaceId, folders]
  );

  const spaceTemplates = useMemo(
    () =>
      templates.filter(
        (tpl) => tpl.spaceId === null || tpl.spaceId === activeSpaceId
      ),
    [activeSpaceId, templates]
  );

  const categories = useMemo(() => {
    const set = new Set<string>(["All"]);
    for (const tpl of spaceTemplates) {
      if (tpl.category.trim()) set.add(tpl.category.trim());
    }
    return Array.from(set);
  }, [spaceTemplates]);

  const filtered = useMemo(
    () => filterTemplatesForSpace(templates, activeSpaceId, category, query),
    [activeSpaceId, category, query, templates]
  );

  const activeTemplate = useMemo(
    () =>
      filtered.find((t) => t.id === selectedTemplateId) ?? filtered[0] ?? null,
    [filtered, selectedTemplateId]
  );

  const handleCreate = async (tplId: string) => {
    setIsOpen(false);
    await createPageFromTemplate(tplId, {
      title: customTitle.trim() || undefined,
      folderId: resolveSubmittedTemplateFolderId(targetFolderId),
    });
  };

  const handleSubmitKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && activeTemplate) {
      e.preventDefault();
      void handleCreate(activeTemplate.id);
    }
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={setIsOpen}>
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
                initial={{ opacity: 0, scale: 0.96, y: -10, pointerEvents: "auto" }}
                animate={{ opacity: 1, scale: 1, y: 0, pointerEvents: "auto" }}
                exit={{ opacity: 0, scale: 0.97, y: -8, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                className="pointer-events-auto fixed left-1/2 top-[11%] z-50 flex max-h-[80vh] w-[640px] max-w-[94vw] -translate-x-1/2 flex-col overflow-hidden rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                      <LayoutTemplate className="h-4 w-4" />
                    </div>
                    <div>
                      <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                        从模板新建文档 (⌥⇧⌘N)
                      </Dialog.Title>
                      <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                        选择一个结构化模板，或自定义新页面标题立即生成
                      </Dialog.Description>
                    </div>
                  </div>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="关闭模板选择器"
                      className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </Dialog.Close>
                </div>

                {/* Search + Title Override + Folder Selector */}
                <div className="grid grid-cols-1 gap-2.5 border-b border-[var(--border-subtle)] bg-black/[0.015] px-5 py-3 sm:grid-cols-3 dark:bg-white/[0.02]">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      type="text"
                      autoFocus
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onKeyDown={handleSubmitKeyDown}
                      placeholder="搜索模板名称或分类…"
                      className="craft-selectable h-[33px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8.5 pr-3 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                    />
                  </div>
                  <input
                    type="text"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    onKeyDown={handleSubmitKeyDown}
                    placeholder="新文档标题（可选）"
                    className="craft-selectable h-[33px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                  />
                  <div className="relative flex items-center">
                    <Folder className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <select
                      aria-label="目标文件夹"
                      value={targetFolderId}
                      onChange={(e) => setTargetFolderId(e.target.value)}
                      className="h-[33px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8 pr-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                    >
                      <option value="">根目录（未分类）</option>
                      {spaceFolders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Category Chips */}
                <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] px-5 py-2">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                        category === cat
                          ? "bg-[var(--craft-accent)] text-white"
                          : "bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                      }`}
                    >
                      {cat === "All" ? "全部" : cat}
                    </button>
                  ))}
                </div>

                {/* Templates List */}
                <div className="craft-scroll max-h-[340px] flex-1 overflow-y-auto p-4">
                  {filtered.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] py-12 text-center">
                      <LayoutTemplate className="h-7 w-7 text-[var(--text-muted)] opacity-45" />
                      <p className="mt-2.5 text-[13px] font-medium text-[var(--text-secondary)]">
                        未找到匹配的模板
                      </p>
                      <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                        尝试清除搜索关键词或切换为「全部」分类
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {filtered.map((tpl) => {
                        const selected = activeTemplate?.id === tpl.id;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => setSelectedTemplateId(tpl.id)}
                            onDoubleClick={() => void handleCreate(tpl.id)}
                            className={`flex items-start gap-2.5 rounded-[11px] border p-3 text-left transition-colors ${
                              selected
                                ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-control-hover)]"
                            }`}
                          >
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[16px]">
                              {tpl.icon}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                  {tpl.name}
                                </span>
                                <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                                  {tpl.category}
                                </span>
                              </div>
                              <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                                {tpl.description}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-5 py-3">
                  <span className="text-[11.5px] text-[var(--text-muted)]">
                    双击模板卡片可直接创建
                  </span>
                  <div className="flex items-center gap-2">
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="h-[31px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3.5 text-[12px] text-[var(--text-secondary)]"
                      >
                        取消
                      </button>
                    </Dialog.Close>
                    <button
                      type="button"
                      disabled={!activeTemplate}
                      onClick={() =>
                        activeTemplate && void handleCreate(activeTemplate.id)
                      }
                      className="flex h-[31px] items-center gap-1.5 rounded-[8px] bg-[var(--craft-accent)] px-4 text-[12px] font-medium text-white shadow-xs hover:bg-[var(--craft-accent-hover)] disabled:opacity-45"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      <span>立即创建</span>
                    </button>
                  </div>
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
