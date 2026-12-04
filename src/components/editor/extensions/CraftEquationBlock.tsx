import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { AlertCircle, Check, Edit3, Sigma, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { renderTexToMathML } from "./texRenderer";

function CraftEquationView({
  node,
  updateAttributes,
  deleteNode,
  editor,
  selected,
}: ReactNodeViewProps) {
  const isEditable = editor.isEditable;
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const [isEditing, setIsEditing] = useState(latex.trim().length === 0);
  const [draft, setDraft] = useState(latex);

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  const rendered = useMemo(
    () => renderTexToMathML(isEditing ? draft : latex, true),
    [draft, isEditing, latex]
  );

  const commit = () => {
    if (!isEditable) return;
    updateAttributes({ latex: draft });
    if (draft.trim().length > 0) {
      setIsEditing(false);
    }
  };

  return (
    <NodeViewWrapper
      data-craft-equation-block="true"
      data-type="equation"
      className="craft-equation-block my-3.5 select-none"
    >
      <div
        className={`craft-equation-interactive overflow-hidden rounded-[12px] border bg-[var(--bg-elevated)] transition-shadow ${
          selected
            ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/20"
            : "border-[var(--border-card)]"
        }`}
      >
        {/* Header Bar */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-black/[0.02] px-3 py-1.5 text-[11px] dark:bg-white/[0.03]">
          <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
            <Sigma aria-hidden="true" className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
            <span className="font-medium">TeX 公式块</span>
          </div>

          {isEditable && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  if (isEditing) {
                    commit();
                  } else {
                    setDraft(latex);
                    setIsEditing(true);
                  }
                }}
                className="flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
              >
                {isEditing ? (
                  <>
                    <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
                    <span>完成</span>
                  </>
                ) : (
                  <>
                    <Edit3 aria-hidden="true" className="h-3 w-3" />
                    <span>编辑</span>
                  </>
                )}
              </button>
              <button
                type="button"
                aria-label="删除公式块"
                onClick={() => deleteNode()}
                className="rounded-[6px] p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
              >
                <Trash2 aria-hidden="true" className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        {/* Math Preview */}
        <div
          onClick={() => {
            if (isEditable && !isEditing) {
              setDraft(latex);
              setIsEditing(true);
            }
          }}
          className="flex min-h-[58px] items-center justify-center px-5 py-4"
        >
          {rendered.ok ? (
            (isEditing ? draft : latex).trim().length > 0 ? (
              <div
                className="craft-mathml-display overflow-x-auto text-[18px] text-[var(--text-primary)]"
                dangerouslySetInnerHTML={{ __html: rendered.mathml }}
              />
            ) : (
              <span className="text-[12.5px] text-[var(--text-muted)]">
                输入 LaTeX 公式（例如 \frac&#123;-b \pm \sqrt&#123;b^2 - 4ac&#125;&#125;&#123;2a&#125;）
              </span>
            )
          ) : (
            <div className="flex items-center gap-2 rounded-[8px] border border-rose-500/30 bg-rose-500/[0.08] px-3 py-1.5 text-[12px] text-rose-600 dark:text-rose-300">
              <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span>{rendered.error}</span>
            </div>
          )}
        </div>

        {/* Source Input */}
        {isEditable && isEditing && (
          <div className="border-t border-[var(--border-subtle)] bg-black/[0.015] p-2.5 dark:bg-white/[0.02]">
            <textarea
              autoFocus
              rows={2}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                updateAttributes({ latex: e.target.value });
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  commit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  commit();
                }
              }}
              placeholder="\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}"
              className="craft-selectable w-full resize-y rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 font-craft-mono text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--craft-accent)]"
            />
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const CraftEquationBlock = Node.create({
  name: "craftEquation",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      latex: { default: "" },
      textAlign: { default: "center" },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-craft-equation-block="true"]' },
      { tag: 'div[data-type="equation"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-craft-equation-block": "true",
        "data-type": "equation",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftEquationView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        return (
          target instanceof HTMLElement &&
          Boolean(
            target.closest("textarea") ||
              target.closest("input") ||
              target.closest("button")
          )
        );
      },
    });
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\s$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== "paragraph") return;
          const pos = $from.before(1);
          const eqNode = this.type.create({
            latex: "",
            textAlign: "center",
          });
          state.tr.replaceWith(pos, pos + $from.parent.nodeSize, eqNode);
          if (state.tr.doc.nodeAt(pos)) {
            state.tr.setSelection(NodeSelection.create(state.tr.doc, pos));
          }
        },
      }),
    ];
  },
});

/* ============================================================================
   Inline TeX Equation (`$$...$$` or `Cmd+Shift+E`)
   ============================================================================ */

function CraftInlineEquationView({
  node,
  updateAttributes,
  editor,
  selected,
}: ReactNodeViewProps) {
  const isEditable = editor.isEditable;
  const latex = typeof node.attrs.latex === "string" ? node.attrs.latex : "";
  const [editing, setEditing] = useState(latex.trim().length === 0);
  const [draft, setDraft] = useState(latex);

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  const rendered = useMemo(
    () => renderTexToMathML(editing ? draft : latex, false),
    [draft, editing, latex]
  );

  return (
    <NodeViewWrapper
      as="span"
      data-craft-inline-equation="true"
      className={`craft-inline-equation inline-flex items-center align-baseline ${
        selected ? "ring-1 ring-[var(--craft-accent)] rounded-[5px]" : ""
      }`}
    >
      {editing && isEditable ? (
        <input
          autoFocus
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            updateAttributes({ latex: draft });
            setEditing(false);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault();
              updateAttributes({ latex: draft });
              setEditing(false);
              editor.commands.focus();
            }
          }}
          placeholder="E = mc^2"
          className="craft-selectable mx-0.5 inline-block w-[140px] rounded-[5px] border border-[var(--craft-accent)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-craft-mono text-[12px] text-[var(--text-primary)] outline-none"
        />
      ) : (
        <span
          role="button"
          tabIndex={0}
          onClick={() => {
            if (isEditable) {
              setDraft(latex);
              setEditing(true);
            }
          }}
          onKeyDown={(e) => {
            if (isEditable && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              setDraft(latex);
              setEditing(true);
            }
          }}
          title={latex || "行内公式"}
          className="mx-0.5 inline-flex items-center rounded-[5px] bg-black/[0.04] px-1.5 py-0.5 text-[0.95em] hover:bg-[var(--craft-accent-soft)] dark:bg-white/[0.07]"
        >
          {rendered.ok ? (
            latex.trim().length > 0 ? (
              <span dangerouslySetInnerHTML={{ __html: rendered.mathml }} />
            ) : (
              <span className="font-craft-mono text-[11px] text-[var(--text-muted)]">
                $TeX$
              </span>
            )
          ) : (
            <span className="font-craft-mono text-[11px] text-rose-500">
              {latex}
            </span>
          )}
        </span>
      )}
    </NodeViewWrapper>
  );
}

export const CraftInlineEquation = Node.create({
  name: "inlineEquation",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-craft-inline-equation="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, { "data-craft-inline-equation": "true" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftInlineEquationView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        return (
          target instanceof HTMLElement && Boolean(target.closest("input"))
        );
      },
    });
  },

  addInputRules() {
    return [
      new InputRule({
        find: /\$\$([^$\n]+)\$\$$/,
        handler: ({ state, range, match }) => {
          const latex = (match[1] ?? "").trim();
          if (!latex) return;
          const node = this.type.create({ latex });
          state.tr.replaceWith(range.from, range.to, node);
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-e": () => {
        if (!this.editor.isEditable) return false;
        const { state } = this.editor;
        const { from, to, empty } = state.selection;
        const selectedLatex = empty ? "" : state.doc.textBetween(from, to, " ");
        return this.editor
          .chain()
          .focus()
          .insertContentAt({ from, to }, { type: "inlineEquation", attrs: { latex: selectedLatex } })
          .run();
      },
    };
  },
});
