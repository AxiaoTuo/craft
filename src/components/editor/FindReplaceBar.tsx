import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronUp, Replace, X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { FindReplaceState } from "@/hooks/useEditorUIState";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";

export interface FindMatchRange {
  from: number;
  to: number;
}

export interface FindPluginMeta {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
}

export const CRAFT_FIND_PLUGIN_KEY = new PluginKey<FindPluginMeta>(
  "craftFindHighlight"
);

export function collectFindMatches(
  doc: PMNode,
  query: string,
  caseSensitive: boolean
): FindMatchRange[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: FindMatchRange[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let haystack = "";
    const foldedStarts: number[] = [];
    const foldedEnds: number[] = [];

    const pushSegment = (
      rawUnit: string,
      docStart: number,
      docEnd: number
    ) => {
      const folded = caseSensitive ? rawUnit : rawUnit.toLowerCase();
      for (let k = 0; k < folded.length; k += 1) {
        haystack += folded[k];
        foldedStarts.push(docStart);
        foldedEnds.push(docEnd);
      }
    };

    node.forEach((child, offset) => {
      const childPos = pos + 1 + offset;
      if (child.isText && child.text) {
        let i = 0;
        while (i < child.text.length) {
          const cp = child.text.codePointAt(i) ?? 0;
          const unitLen = cp > 0xffff ? 2 : 1;
          const rawUnit = child.text.slice(i, i + unitLen);
          pushSegment(rawUnit, childPos + i, childPos + i + unitLen);
          i += unitLen;
        }
      } else if (child.isInline) {
        pushSegment("\ufffc", childPos, childPos + 1);
      }
    });

    let searchFrom = 0;
    while (searchFrom <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, searchFrom);
      if (idx === -1) break;
      const endIdx = idx + needle.length - 1;
      const splitsLeadingChar =
        idx > 0 && foldedStarts[idx] === foldedStarts[idx - 1];
      const splitsTrailingChar =
        endIdx + 1 < foldedEnds.length &&
        foldedEnds[endIdx] === foldedEnds[endIdx + 1];
      if (!splitsLeadingChar && !splitsTrailingChar) {
        const from = foldedStarts[idx];
        const to = foldedEnds[endIdx];
        if (from !== undefined && to !== undefined) {
          matches.push({ from, to });
        }
        searchFrom = idx + Math.max(1, needle.length);
      } else {
        searchFrom = idx + 1;
      }
    }

    return false;
  });

  return matches;
}

export const CraftFindHighlightPlugin = Extension.create({
  name: "craftFindHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<FindPluginMeta>({
        key: CRAFT_FIND_PLUGIN_KEY,
        state: {
          init() {
            return { query: "", caseSensitive: false, activeIndex: 0 };
          },
          apply(tr, prev) {
            const meta = tr.getMeta(CRAFT_FIND_PLUGIN_KEY) as
              | Partial<FindPluginMeta>
              | undefined;
            if (!meta) return prev;
            return {
              query: meta.query ?? prev.query,
              caseSensitive: meta.caseSensitive ?? prev.caseSensitive,
              activeIndex: meta.activeIndex ?? prev.activeIndex,
            };
          },
        },
        props: {
          decorations(state) {
            const pluginState = CRAFT_FIND_PLUGIN_KEY.getState(state);
            if (!pluginState?.query) return DecorationSet.empty;

            const matches = collectFindMatches(
              state.doc,
              pluginState.query,
              pluginState.caseSensitive
            );
            if (matches.length === 0) return DecorationSet.empty;

            const clampedActive =
              ((pluginState.activeIndex % matches.length) + matches.length) %
              matches.length;

            const decorations = matches.map((m, idx) =>
              Decoration.inline(m.from, m.to, {
                class:
                  idx === clampedActive
                    ? "craft-find-match craft-find-match-active"
                    : "craft-find-match",
              })
            );
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});

interface FindReplaceBarProps {
  editor: Editor | null;
  canEdit: boolean;
  findState: FindReplaceState;
  setFindState: React.Dispatch<React.SetStateAction<FindReplaceState>>;
  onClose: () => void;
}

export function FindReplaceBar({
  editor,
  canEdit,
  findState,
  setFindState,
  onClose,
}: FindReplaceBarProps) {
  const findInputRef = useRef<HTMLInputElement | null>(null);

  const matches = useMemo(() => {
    if (!editor || editor.isDestroyed || !findState.open || !findState.query) {
      return [];
    }
    return collectFindMatches(
      editor.state.doc,
      findState.query,
      findState.caseSensitive
    );
  }, [editor, findState.open, findState.query, findState.caseSensitive, editor?.state.doc]);

  const activeIdx =
    matches.length > 0
      ? ((findState.activeIndex % matches.length) + matches.length) %
        matches.length
      : 0;

  useEffect(() => {
    if (findState.open) {
      window.setTimeout(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      }, 20);
    }
  }, [findState.open]);

  // Push highlight state into ProseMirror Decoration plugin
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const meta: FindPluginMeta = findState.open
      ? {
          query: findState.query,
          caseSensitive: findState.caseSensitive,
          activeIndex: activeIdx,
        }
      : { query: "", caseSensitive: false, activeIndex: 0 };

    editor.view.dispatch(
      editor.state.tr.setMeta(CRAFT_FIND_PLUGIN_KEY, meta)
    );
  }, [
    activeIdx,
    editor,
    findState.caseSensitive,
    findState.open,
    findState.query,
  ]);

  const scrollMatchIntoView = (idx: number) => {
    if (!editor || editor.isDestroyed || matches.length === 0) return;
    const match = matches[idx];
    if (!match) return;
    try {
      const domPos = editor.view.domAtPos(match.from);
      const targetEl =
        domPos.node instanceof HTMLElement
          ? domPos.node
          : domPos.node.parentElement;
      targetEl?.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      // Ignore DOM scroll edge cases
    }
  };

  const handleStep = (delta: 1 | -1) => {
    if (matches.length === 0) return;
    const nextIdx = (activeIdx + delta + matches.length) % matches.length;
    setFindState((prev) => ({ ...prev, activeIndex: nextIdx }));
    scrollMatchIntoView(nextIdx);
  };

  const handleReplaceCurrent = () => {
    if (!canEdit || !editor || editor.isDestroyed || matches.length === 0) {
      return;
    }
    const target = matches[activeIdx];
    if (!target) return;
    let tr = editor.state.tr;
    if (findState.replaceText.length === 0) {
      tr = tr.delete(target.from, target.to);
    } else {
      tr = tr.insertText(findState.replaceText, target.from, target.to);
    }
    editor.view.dispatch(tr);
  };

  const handleReplaceAll = () => {
    if (!canEdit || !editor || editor.isDestroyed || matches.length === 0) {
      return;
    }
    let tr = editor.state.tr;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const m = matches[i];
      if (!m) continue;
      if (findState.replaceText.length === 0) {
        tr = tr.delete(m.from, m.to);
      } else {
        tr = tr.insertText(findState.replaceText, m.from, m.to);
      }
    }
    editor.view.dispatch(tr);
    setFindState((prev) => ({ ...prev, activeIndex: 0 }));
  };

  const handleClose = () => {
    onClose();
    editor?.commands.focus();
  };

  return (
    <AnimatePresence>
      {findState.open && (
        <motion.div
          key="craft-find-replace-bar"
          role="dialog"
          aria-label="文档内查找与替换"
          initial={{ opacity: 0, y: -8, scale: 0.97, pointerEvents: "auto" }}
          animate={{ opacity: 1, y: 0, scale: 1, pointerEvents: "auto" }}
          exit={{
            opacity: 0,
            y: -8,
            scale: 0.97,
            pointerEvents: "none",
          }}
          transition={CRAFT_SNAPPY_SPRING}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              handleClose();
            }
          }}
          className="sticky top-2 z-40 mx-auto mb-3 flex w-full max-w-[480px] flex-col gap-2 rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-2.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
        >
          <div className="flex items-center gap-1.5">
            <input
              ref={findInputRef}
              type="text"
              aria-label="查找文本"
              value={findState.query}
              onChange={(e) =>
                setFindState((prev) => ({
                  ...prev,
                  query: e.target.value,
                  activeIndex: 0,
                }))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleStep(e.shiftKey ? -1 : 1);
                }
              }}
              placeholder="查找文档内容… (Find)"
              className="craft-selectable h-[30px] min-w-0 flex-1 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
            />

            <span className="min-w-[44px] text-center font-craft-mono text-[11px] text-[var(--text-muted)]">
              {matches.length > 0 ? `${activeIdx + 1} / ${matches.length}` : "0 / 0"}
            </span>

            <button
              type="button"
              aria-label="区分大小写"
              aria-pressed={findState.caseSensitive}
              title="区分大小写 (Aa)"
              onClick={() =>
                setFindState((prev) => ({
                  ...prev,
                  caseSensitive: !prev.caseSensitive,
                  activeIndex: 0,
                }))
              }
              className={`h-[28px] rounded-[7px] px-2 font-craft-mono text-[11px] font-semibold transition-colors ${
                findState.caseSensitive
                  ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                  : "text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
              }`}
            >
              Aa
            </button>

            <button
              type="button"
              aria-label="上一个匹配"
              disabled={matches.length === 0}
              onClick={() => handleStep(-1)}
              className="flex h-[28px] w-[28px] items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-35"
            >
              <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              aria-label="下一个匹配"
              disabled={matches.length === 0}
              onClick={() => handleStep(1)}
              className="flex h-[28px] w-[28px] items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-35"
            >
              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
            </button>

            {canEdit && (
              <button
                type="button"
                aria-label="展开替换栏"
                aria-pressed={findState.showReplace}
                title="替换"
                onClick={() =>
                  setFindState((prev) => ({
                    ...prev,
                    showReplace: !prev.showReplace,
                  }))
                }
                className={`flex h-[28px] w-[28px] items-center justify-center rounded-[7px] transition-colors ${
                  findState.showReplace
                    ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                }`}
              >
                <Replace aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              aria-label="关闭查找栏"
              onClick={handleClose}
              className="flex h-[28px] w-[28px] items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          {canEdit && findState.showReplace && (
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                aria-label="替换为文本"
                value={findState.replaceText}
                onChange={(e) =>
                  setFindState((prev) => ({
                    ...prev,
                    replaceText: e.target.value,
                  }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleReplaceCurrent();
                  }
                }}
                placeholder="替换为… (Replace)"
                className="craft-selectable h-[30px] min-w-0 flex-1 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
              />
              <button
                type="button"
                disabled={matches.length === 0}
                onClick={handleReplaceCurrent}
                className="h-[28px] rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-40"
              >
                替换
              </button>
              <button
                type="button"
                disabled={matches.length === 0}
                onClick={handleReplaceAll}
                className="h-[28px] rounded-[7px] bg-[var(--craft-accent)] px-2.5 text-[11.5px] font-medium text-white hover:bg-[var(--craft-accent-hover)] disabled:opacity-40"
              >
                全部替换
              </button>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
