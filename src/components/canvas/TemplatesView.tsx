import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookmarkPlus,
  CalendarCheck2,
  Eye,
  FilePlus2,
  LayoutTemplate,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  isDocumentOrAncestorTrashed,
  useAppStore,
} from "@/store/useAppStore";
import type { DocumentPage, TemplateDto } from "@/types/block";

export function filterTemplates(
  templates: TemplateDto[],
  category: string,
  query: string
): TemplateDto[] {
  const cleanCat = category.trim();
  const cleanQuery = query.trim().toLowerCase();

  return templates.filter((tpl) => {
    if (cleanCat && cleanCat !== "All" && tpl.category !== cleanCat) {
      return false;
    }
    if (!cleanQuery) return true;
    return (
      tpl.name.toLowerCase().includes(cleanQuery) ||
      tpl.description.toLowerCase().includes(cleanQuery) ||
      tpl.category.toLowerCase().includes(cleanQuery) ||
      tpl.contentMarkdown.toLowerCase().includes(cleanQuery)
    );
  });
}

export function filterTemplatesForSpace(
  templates: TemplateDto[],
  spaceId: string,
  category: string,
  query: string
): TemplateDto[] {
  const scoped = templates.filter(
    (tpl) => tpl.spaceId === null || tpl.spaceId === spaceId
  );
  return filterTemplates(scoped, category, query);
}

export function canSaveDocumentAsTemplate(
  doc: DocumentPage | null | undefined,
  documents: DocumentPage[]
): { allowed: boolean; reason?: string } {
  if (!doc) {
    return { allowed: false, reason: "请先打开或选择一篇有效文档" };
  }
  if (doc.trashed || isDocumentOrAncestorTrashed(documents, doc.id)) {
    return { allowed: false, reason: "废纸篓中的文档不可保存为模板" };
  }
  if (Boolean(doc.dailyDate) || doc.id.startsWith("doc-daily-")) {
    return { allowed: false, reason: "Daily Note 不可直接保存为模板" };
  }
  return { allowed: true };
}

export function resolveTemplateSourceDocument(options: {
  activeDocumentId: string | null;
  documents: DocumentPage[];
  history: Array<{ spaceId?: string; viewMode: string; activeDocumentId: string | null }>;
  historyIndex: number;
  activeSpaceId: string;
}): {
  selectedDoc: DocumentPage | null;
  rejectedReason?: string;
} {
  const { activeDocumentId, documents, history, historyIndex, activeSpaceId } =
    options;
  const eligibleDocs = documents.filter(
    (d) =>
      d.spaceId === activeSpaceId &&
      canSaveDocumentAsTemplate(d, documents).allowed
  );

  const directDoc = activeDocumentId
    ? documents.find(
        (d) => d.id === activeDocumentId && d.spaceId === activeSpaceId
      ) ?? null
    : null;
  if (directDoc) {
    const check = canSaveDocumentAsTemplate(directDoc, documents);
    if (check.allowed) {
      return { selectedDoc: directDoc };
    }
    return {
      selectedDoc: eligibleDocs[0] ?? null,
      rejectedReason: check.reason,
    };
  }

  // Navigating to Templates clears activeDocumentId; recover the most recent document from history
  const endIdx = Math.min(historyIndex, history.length - 1);
  for (let i = endIdx; i >= 0; i -= 1) {
    const snap = history[i];
    if (!snap || snap.viewMode !== "document" || !snap.activeDocumentId) {
      continue;
    }
    const candidate = documents.find(
      (d) => d.id === snap.activeDocumentId && d.spaceId === activeSpaceId
    );
    if (!candidate) continue;
    const check = canSaveDocumentAsTemplate(candidate, documents);
    if (check.allowed) {
      return { selectedDoc: candidate };
    }
    return {
      selectedDoc: eligibleDocs[0] ?? null,
      rejectedReason: check.reason,
    };
  }

  return { selectedDoc: eligibleDocs[0] ?? null };
}

export function normalizeMarkdownForTemplate(
  markdown: string,
  docTitle: string
): string {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return `# {{title}}\n\n`;
  }
  const lines = normalized.split("\n");
  const firstLine = lines[0]?.trim() ?? "";
  if (firstLine.startsWith("# ")) {
    const headingText = firstLine.slice(2).trim();
    if (
      !docTitle.trim() ||
      headingText.toLowerCase() === docTitle.trim().toLowerCase()
    ) {
      lines[0] = "# {{title}}";
      return lines.join("\n");
    }
  }
  return `# {{title}}\n\n${normalized}`;
}

export function TemplatesView() {
  const documents = useAppStore((s) => s.documents);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const history = useAppStore((s) => s.history);
  const historyIndex = useAppStore((s) => s.historyIndex);
  const templates = useAppStore((s) => s.templates);
  const appSettings = useAppStore((s) => s.appSettings);
  const loadTemplates = useAppStore((s) => s.loadTemplates);
  const createTemplate = useAppStore((s) => s.createTemplate);
  const deleteTemplate = useAppStore((s) => s.deleteTemplate);
  const createPageFromTemplate = useAppStore((s) => s.createPageFromTemplate);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const showToast = useAppStore((s) => s.showToast);

  const [selectedCategory, setSelectedCategory] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [previewTemplate, setPreviewTemplate] = useState<TemplateDto | null>(
    null
  );
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [saveSourceDocId, setSaveSourceDocId] = useState<string>("");
  const [saveName, setSaveName] = useState("");
  const [saveCategory, setSaveCategory] = useState("Custom");
  const [saveDescription, setSaveDescription] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    void loadTemplates(activeSpaceId);
  }, [activeSpaceId, loadTemplates]);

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

  const visibleTemplates = useMemo(
    () =>
      filterTemplatesForSpace(
        templates,
        activeSpaceId,
        selectedCategory,
        searchQuery
      ),
    [activeSpaceId, searchQuery, selectedCategory, templates]
  );

  const eligibleDocsForSave = useMemo(
    () =>
      documents.filter(
        (d) =>
          d.spaceId === activeSpaceId &&
          canSaveDocumentAsTemplate(d, documents).allowed
      ),
    [activeSpaceId, documents]
  );

  const openSaveDialog = () => {
    const resolved = resolveTemplateSourceDocument({
      activeDocumentId,
      documents,
      history,
      historyIndex,
      activeSpaceId,
    });
    if (!resolved.selectedDoc) {
      showToast(
        resolved.rejectedReason ?? "当前空间没有可保存为模板的普通文档"
      );
      return;
    }
    if (resolved.rejectedReason) {
      showToast(
        `${resolved.rejectedReason}，已为您选择「${resolved.selectedDoc.title}」`
      );
    }
    setSaveSourceDocId(resolved.selectedDoc.id);
    setSaveName(resolved.selectedDoc.title);
    setSaveDescription(resolved.selectedDoc.subtitle || "自定义页面模板");
    setSaveCategory("Custom");
    setIsSaveDialogOpen(true);
  };

  const handleDeleteTemplate = async (tplId: string) => {
    const deleted = await deleteTemplate(tplId);
    if (deleted && appSettings.dailyNoteTemplateId === tplId) {
      await updateAppSettings({ dailyNoteTemplateId: null });
    }
  };

  const handleSaveTemplateSubmit = async () => {
    const targetDoc =
      documents.find((d) => d.id === saveSourceDocId) ?? null;
    const guard = canSaveDocumentAsTemplate(targetDoc, documents);
    if (!guard.allowed || !targetDoc) {
      showToast(guard.reason ?? "无法保存为模板");
      return;
    }
    if (!saveName.trim()) {
      showToast("请输入模板名称");
      return;
    }

    setIsSaving(true);
    try {
      const md = await exportDocumentMarkdown(targetDoc.id);
      if (!md) {
        showToast("读取文档内容失败");
        return;
      }
      const normalizedMd = normalizeMarkdownForTemplate(md, targetDoc.title);
      const created = await createTemplate({
        spaceId: activeSpaceId,
        name: saveName.trim(),
        category: saveCategory.trim() || "Custom",
        icon: targetDoc.icon || "📄",
        description: saveDescription.trim(),
        contentMarkdown: normalizedMd,
      });
      if (created) {
        setIsSaveDialogOpen(false);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleDailyNoteTemplate = async (tpl: TemplateDto) => {
    const isAlreadyDefault = appSettings.dailyNoteTemplateId === tpl.id;
    await updateAppSettings({
      dailyNoteTemplateId: isAlreadyDefault ? null : tpl.id,
    });
    showToast(
      isAlreadyDefault
        ? "已取消 Daily Note 默认模板"
        : `已将「${tpl.name}」设为 Daily Note 默认模板`
    );
  };

  return (
    <div className="craft-scroll h-full w-full overflow-y-auto px-8 py-7 select-none">
      <div className="mx-auto max-w-[1080px]">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              Templates
            </h1>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              使用内置或自定义模板快速创建页面，支持变量 {"{{date}}"} /{" "}
              {"{{weekday}}"} / {"{{title}}"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-[220px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索模板…"
                className="craft-selectable h-[32px] w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8.5 pr-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--craft-accent)]"
              />
            </div>

            <motion.button
              type="button"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              transition={CRAFT_SPRING}
              onClick={openSaveDialog}
              className="flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:bg-[var(--bg-control-hover)]"
            >
              <BookmarkPlus className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
              <span>将当前文档存为模板</span>
            </motion.button>
          </div>
        </div>

        {/* Category Filter Bar */}
        <div className="mb-5 flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`relative rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                  active
                    ? "bg-[var(--craft-accent)] text-white shadow-xs"
                    : "border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {cat === "All" ? "全部模板" : cat}
              </button>
            );
          })}
        </div>

        {/* Template Grid */}
        {visibleTemplates.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] py-20 text-center">
            <LayoutTemplate className="h-8 w-8 text-[var(--text-muted)] opacity-45" />
            <p className="mt-3 text-[14px] font-medium text-[var(--text-secondary)]">
              未找到匹配的模板
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visibleTemplates.map((tpl) => {
              const isDailyDefault =
                appSettings.dailyNoteTemplateId === tpl.id;
              return (
                <motion.div
                  key={tpl.id}
                  whileHover={{ y: -2 }}
                  transition={CRAFT_SPRING}
                  className="flex flex-col justify-between rounded-[15px] border border-[var(--border-card)] bg-[var(--bg-elevated)] p-4 shadow-[var(--shadow-card)] transition-shadow hover:shadow-[var(--shadow-card-hover)]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-9 w-9 items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[18px]">
                          {tpl.icon}
                        </span>
                        <div>
                          <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
                            {tpl.name}
                          </h2>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.2 text-[10px] font-medium text-[var(--text-muted)]">
                              {tpl.category}
                            </span>
                            {tpl.isBuiltin ? (
                              <span className="text-[10px] text-[var(--text-muted)]">
                                内置
                              </span>
                            ) : (
                              <span className="text-[10px] text-[var(--craft-accent)]">
                                自定义
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {!tpl.isBuiltin && (
                        <button
                          type="button"
                          title="删除自定义模板"
                          aria-label={`删除模板 ${tpl.name}`}
                          onClick={() => void handleDeleteTemplate(tpl.id)}
                          className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <p className="mt-3 line-clamp-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {tpl.description || "结构化 Markdown 模板"}
                    </p>

                    {isDailyDefault && (
                      <div className="mt-2.5 inline-flex items-center gap-1 rounded-full border border-[var(--craft-accent)]/30 bg-[var(--craft-accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--craft-accent)]">
                        <Sparkles className="h-3 w-3" />
                        <span>当前 Daily Note 默认模板</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setPreviewTemplate(tpl)}
                        className="flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Eye className="h-3 w-3" />
                        <span>预览</span>
                      </button>

                      <button
                        type="button"
                        title="设为 Daily Note 默认模板"
                        onClick={() => void handleToggleDailyNoteTemplate(tpl)}
                        className={`flex h-[28px] items-center gap-1 rounded-[7px] border px-2 text-[11.5px] transition-colors ${
                          isDailyDefault
                            ? "border-[var(--craft-accent)]/40 bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <CalendarCheck2 className="h-3 w-3" />
                        <span>{isDailyDefault ? "已设为日历" : "设为日历"}</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => void createPageFromTemplate(tpl.id)}
                      className="flex h-[28px] items-center gap-1 rounded-[7px] bg-[var(--craft-accent)] px-2.5 text-[11.5px] font-medium text-white shadow-2xs transition-colors hover:bg-[var(--craft-accent-hover)]"
                    >
                      <FilePlus2 className="h-3 w-3" />
                      <span>使用模板</span>
                    </button>
                  </div>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      {/* Preview Markdown Dialog */}
      <Dialog.Root
        open={Boolean(previewTemplate)}
        onOpenChange={(open) => {
          if (!open) setPreviewTemplate(null);
        }}
      >
        <AnimatePresence>
          {previewTemplate && (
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
                  className="pointer-events-auto fixed left-1/2 top-[12%] z-50 flex max-h-[78vh] w-[560px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                    <div className="flex items-center gap-2.5">
                      <span className="text-[20px]">
                        {previewTemplate.icon}
                      </span>
                      <div>
                        <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                          {previewTemplate.name}
                        </Dialog.Title>
                        <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                          {previewTemplate.description}
                        </Dialog.Description>
                      </div>
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭模板预览"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>

                  <pre className="craft-scroll craft-selectable flex-1 overflow-y-auto whitespace-pre-wrap bg-[var(--bg-elevated)]/60 p-5 font-craft-mono text-[12px] leading-relaxed text-[var(--text-primary)]">
                    {previewTemplate.contentMarkdown}
                  </pre>

                  <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="h-[30px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12px] text-[var(--text-secondary)]"
                      >
                        关闭
                      </button>
                    </Dialog.Close>
                    <button
                      type="button"
                      onClick={() => {
                        const tplId = previewTemplate.id;
                        setPreviewTemplate(null);
                        void createPageFromTemplate(tplId);
                      }}
                      className="h-[30px] rounded-[8px] bg-[var(--craft-accent)] px-3.5 text-[12px] font-medium text-white"
                    >
                      立即使用此模板
                    </button>
                  </div>
                </motion.div>
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>

      {/* Save Current Page as Template Dialog */}
      <Dialog.Root open={isSaveDialogOpen} onOpenChange={setIsSaveDialogOpen}>
        <AnimatePresence>
          {isSaveDialogOpen && (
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
                  className="pointer-events-auto fixed left-1/2 top-[15%] z-50 w-[440px] max-w-[92vw] -translate-x-1/2 overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                    <div>
                      <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                        将文档保存为模板
                      </Dialog.Title>
                      <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                        保留完整块级结构，首行标题将自动参数化为 {"{{title}}"}
                      </Dialog.Description>
                    </div>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭保存模板弹窗"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>

                  <div className="space-y-3.5 px-5 py-4">
                    <div>
                      <label
                        htmlFor="tpl-source-doc"
                        className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        来源文档（Daily Note 与废纸篓文档已自动屏蔽）
                      </label>
                      <select
                        id="tpl-source-doc"
                        value={saveSourceDocId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setSaveSourceDocId(nextId);
                          const chosen = documents.find(
                            (d) => d.id === nextId
                          );
                          if (chosen) {
                            setSaveName(chosen.title);
                            setSaveDescription(chosen.subtitle || "");
                          }
                        }}
                        className="h-[34px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                      >
                        {eligibleDocsForSave.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.icon} {d.title}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="tpl-save-name"
                          className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          模板名称
                        </label>
                        <input
                          id="tpl-save-name"
                          type="text"
                          value={saveName}
                          onChange={(e) => setSaveName(e.target.value)}
                          className="craft-selectable h-[34px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="tpl-save-cat"
                          className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                        >
                          分类标签
                        </label>
                        <input
                          id="tpl-save-cat"
                          type="text"
                          value={saveCategory}
                          onChange={(e) => setSaveCategory(e.target.value)}
                          className="craft-selectable h-[34px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="tpl-save-desc"
                        className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]"
                      >
                        模板说明
                      </label>
                      <input
                        id="tpl-save-desc"
                        type="text"
                        value={saveDescription}
                        onChange={(e) => setSaveDescription(e.target.value)}
                        placeholder="适用场景与结构简介…"
                        className="craft-selectable h-[34px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="h-[30px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12px] text-[var(--text-secondary)]"
                      >
                        取消
                      </button>
                    </Dialog.Close>
                    <button
                      type="button"
                      disabled={isSaving || !saveName.trim()}
                      onClick={() => void handleSaveTemplateSubmit()}
                      className="h-[30px] rounded-[8px] bg-[var(--craft-accent)] px-3.5 text-[12px] font-medium text-white disabled:opacity-45"
                    >
                      {isSaving ? "保存中…" : "保存模板"}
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
