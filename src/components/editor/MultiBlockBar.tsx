import type { Editor } from "@tiptap/core";
import { AnimatePresence, motion } from "framer-motion";
import {
  CheckSquare,
  Copy,
  Layers,
  Palette,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import {
  applyBulkStyleToBlocks,
  applyBulkTodoStateToBlocks,
  deleteBlocksByIds,
  extractBlocksSnapshotByIds,
  groupBlocksIntoCardInEditor,
} from "@/lib/editorBridge";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { serializeDocumentToMarkdown } from "@/lib/persistence";
import { BLOCK_COLOR_TOKENS } from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type { BlockColorId, BlockDecoration } from "@/types/block";

interface MultiBlockBarProps {
  docId: string;
  editor: Editor | null;
  canEdit: boolean;
  selectedIds: string[];
  blockSelectedMode?: boolean;
  onClear: () => void;
  onAnnounce: (msg: string) => void;
}

export function MultiBlockBar({
  docId,
  editor,
  canEdit,
  selectedIds,
  blockSelectedMode = false,
  onClear,
  onAnnounce,
}: MultiBlockBarProps) {
  const [showStylePanel, setShowStylePanel] = useState(false);

  if (typeof document === "undefined") return null;

  const visible =
    canEdit &&
    Boolean(editor) &&
    (selectedIds.length >= 2 || (selectedIds.length === 1 && !blockSelectedMode));

  const handleGroupIntoCard = () => {
    if (!editor || !canEdit || selectedIds.length === 0) return;
    const res = groupBlocksIntoCardInEditor(editor, docId, selectedIds);
    if (!res) return;
    const store = useAppStore.getState();
    store.ensureCardSubpage(docId, res.cardInfo);
    store.syncDocumentBlocks(res.cardInfo.cardId, res.childBlocks);
    onClear();
    onAnnounce(`已将 ${selectedIds.length} 个块组合为子页面卡片`);
  };

  const handleCopyMarkdown = async () => {
    if (!editor || selectedIds.length === 0) return;
    const doc = useAppStore.getState().documents.find((d) => d.id === docId);
    if (!doc) return;
    const blocks = extractBlocksSnapshotByIds(
      editor.state.doc,
      docId,
      selectedIds
    );
    const md = serializeDocumentToMarkdown({ ...doc, blocks });
    try {
      await navigator.clipboard.writeText(md);
      onAnnounce(`已复制 ${blocks.length} 个块的 Markdown`);
    } catch {
      onAnnounce("复制失败");
    }
  };

  const handleBulkDecoration = (decoration: BlockDecoration) => {
    if (!editor || !canEdit) return;
    const count = applyBulkStyleToBlocks(editor, selectedIds, { decoration });
    onAnnounce(`已更新 ${count} 个块的装饰样式`);
  };

  const handleBulkColor = (color: BlockColorId) => {
    if (!editor || !canEdit) return;
    const count = applyBulkStyleToBlocks(editor, selectedIds, { color });
    onAnnounce(`已更新 ${count} 个块的颜色`);
  };

  const handleBulkTodoDone = () => {
    if (!editor || !canEdit) return;
    const count = applyBulkTodoStateToBlocks(editor, selectedIds, "done");
    onAnnounce(
      count > 0 ? `已将 ${count} 个待办标记为完成` : "所选块中没有待办任务"
    );
  };

  const handleBulkTodoCancelled = () => {
    if (!editor || !canEdit) return;
    const count = applyBulkTodoStateToBlocks(editor, selectedIds, "cancelled");
    onAnnounce(
      count > 0 ? `已将 ${count} 个待办标记为取消` : "所选块中没有待办任务"
    );
  };

  const handleBulkDelete = () => {
    if (!editor || !canEdit) return;
    const count = deleteBlocksByIds(editor, selectedIds);
    onClear();
    onAnnounce(`已删除 ${count} 个内容块`);
  };

  return createPortal(
    <AnimatePresence>
      {visible && (
        <motion.div
          key="craft-multi-block-bar"
          role="toolbar"
          aria-label="多块批量操作工具栏"
          initial={{ opacity: 0, y: 18, scale: 0.96, pointerEvents: "auto" }}
          animate={{ opacity: 1, y: 0, scale: 1, pointerEvents: "auto" }}
          exit={{
            opacity: 0,
            y: 16,
            scale: 0.96,
            pointerEvents: "none",
          }}
          transition={CRAFT_SNAPPY_SPRING}
          className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2 select-none"
        >
          {showStylePanel && (
            <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-popover)] px-3 py-2 shadow-[var(--shadow-popover)] backdrop-blur-2xl">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "none", label: "无装饰" },
                    { id: "focus", label: "聚焦竖线" },
                    { id: "block", label: "底色卡片" },
                  ] as Array<{ id: BlockDecoration; label: string }>
                ).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => handleBulkDecoration(d.id)}
                    className="rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                  >
                    {d.label}
                  </button>
                ))}
              </div>

              <span className="h-4 w-[1px] bg-[var(--border-subtle)]" />

              <div className="flex items-center gap-1.5">
                {(Object.keys(BLOCK_COLOR_TOKENS) as BlockColorId[]).map(
                  (cid) => {
                    const tk = BLOCK_COLOR_TOKENS[cid];
                    return (
                      <button
                        key={cid}
                        type="button"
                        aria-label={`批量颜色 ${tk.label}`}
                        title={tk.label}
                        onClick={() => handleBulkColor(cid)}
                        style={{ backgroundColor: tk.dot }}
                        className="h-4.5 w-4.5 rounded-full border border-black/15 transition-transform hover:scale-110 dark:border-white/20"
                      />
                    );
                  }
                )}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1 rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] px-2.5 py-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl">
            <span className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--craft-accent-soft)] px-2.5 py-1 text-[12px] font-semibold text-[var(--craft-accent)]">
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
              <span>已选 {selectedIds.length} 块</span>
            </span>

            <span className="mx-1 h-4 w-[1px] bg-[var(--border-subtle)]" />

            <button
              type="button"
              onClick={handleGroupIntoCard}
              title="组合为子页面卡片 (⌘G)"
              className="flex items-center gap-1 rounded-[8px] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-control-hover)]"
            >
              <Layers aria-hidden="true" className="h-3.5 w-3.5 text-amber-500" />
              <span>组合卡片</span>
              <kbd className="font-craft-mono text-[10px] text-[var(--text-muted)]">
                ⌘G
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => setShowStylePanel((v) => !v)}
              title="批量装饰与配色"
              className={`flex items-center gap-1 rounded-[8px] px-2.5 py-1 text-[12px] font-medium transition-colors ${
                showStylePanel
                  ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Palette aria-hidden="true" className="h-3.5 w-3.5" />
              <span>样式</span>
            </button>

            <button
              type="button"
              onClick={handleBulkTodoDone}
              title="批量完成待办"
              className="flex items-center gap-1 rounded-[8px] px-2 py-1 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-emerald-600"
            >
              <CheckSquare aria-hidden="true" className="h-3.5 w-3.5" />
              <span>完成</span>
            </button>

            <button
              type="button"
              onClick={handleBulkTodoCancelled}
              title="批量取消待办"
              className="flex items-center gap-1 rounded-[8px] px-2 py-1 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)]"
            >
              <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
              <span>取消</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyMarkdown()}
              title="复制所选块为 Markdown"
              className="flex items-center gap-1 rounded-[8px] px-2 py-1 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              <Copy aria-hidden="true" className="h-3.5 w-3.5" />
              <span>复制 MD</span>
            </button>

            <button
              type="button"
              onClick={handleBulkDelete}
              title="批量删除所选块"
              className="flex items-center gap-1 rounded-[8px] px-2 py-1 text-[12px] font-medium text-rose-500 transition-colors hover:bg-rose-500/12"
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>删除</span>
            </button>

            <span className="mx-0.5 h-4 w-[1px] bg-[var(--border-subtle)]" />

            <button
              type="button"
              aria-label="取消多选"
              title="取消多选 (Esc)"
              onClick={onClear}
              className="flex h-7 w-7 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
