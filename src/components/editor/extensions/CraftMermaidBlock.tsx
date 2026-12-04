import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Eye,
  GitBranch,
  Columns2,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useAppStore } from "@/store/useAppStore";
import { renderMermaidToSvg } from "./mermaidRenderer";

const DEFAULT_MERMAID_FLOW = `flowchart TD
  A[需求输入] --> B{本地解析}
  B -->|有效| C[渲染 SVG 图表]
  B -->|语法错误| D[诊断提示]`;

const MERMAID_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: "流程图",
    code: DEFAULT_MERMAID_FLOW,
  },
  {
    label: "时序图",
    code: `sequenceDiagram
  participant U as 用户
  participant E as Craft 编辑器
  U->>E: 输入 /mermaid
  E-->>U: 实时离线渲染 SVG`,
  },
  {
    label: "思维导图",
    code: `mindmap
  root((XT Craft))
    本地优先
      SQLite FTS5
      256维本地向量
    原生手感
      Vibrancy 毛玻璃
      弹簧微动效`,
  },
];

type MermaidViewMode = "split" | "preview" | "code";

function CraftMermaidView({
  node,
  updateAttributes,
  deleteNode,
  editor,
  selected,
}: ReactNodeViewProps) {
  const theme = useAppStore((s) => s.theme);
  const isEditable = editor.isEditable;
  const code =
    typeof node.attrs.code === "string"
      ? node.attrs.code
      : DEFAULT_MERMAID_FLOW;

  const [mode, setMode] = useState<MermaidViewMode>("split");
  const [copied, setCopied] = useState(false);

  const rendered = useMemo(
    () => renderMermaidToSvg(code, theme),
    [code, theme]
  );

  const handleCopySvg = async () => {
    if (!rendered.ok || !rendered.svg) return;
    try {
      await navigator.clipboard.writeText(rendered.svg);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <NodeViewWrapper
      data-craft-mermaid-block="true"
      data-type="mermaid"
      className="craft-mermaid-block my-4 select-none"
    >
      <div
        className={`craft-mermaid-interactive overflow-hidden rounded-[12px] border bg-[var(--bg-elevated)] transition-shadow ${
          selected
            ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/20"
            : "border-[var(--border-card)]"
        }`}
      >
        {/* Top Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-black/[0.02] px-3 py-1.5 text-[11px] dark:bg-white/[0.03]">
          <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
            <GitBranch aria-hidden="true" className="h-3.5 w-3.5 text-emerald-500" />
            <span className="font-medium">Mermaid 图表</span>
            {rendered.diagramType && (
              <span className="rounded bg-black/[0.05] px-1.5 py-0.5 font-craft-mono text-[10px] text-[var(--text-muted)] dark:bg-white/[0.07]">
                {rendered.diagramType}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            {isEditable &&
              MERMAID_SNIPPETS.map((snip) => (
                <button
                  key={snip.label}
                  type="button"
                  onClick={() => updateAttributes({ code: snip.code })}
                  className="hidden rounded-[5px] px-1.5 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] sm:inline-block"
                >
                  {snip.label}
                </button>
              ))}

            <div className="flex items-center rounded-[7px] border border-[var(--border-subtle)] bg-black/[0.03] p-0.5 dark:bg-white/[0.04]">
              {(
                [
                  { id: "code", label: "代码", icon: Code2 },
                  { id: "split", label: "分栏", icon: Columns2 },
                  { id: "preview", label: "预览", icon: Eye },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMode(tab.id)}
                    className={`flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[10.5px] transition-colors ${
                      active
                        ? "bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] shadow-2xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Icon aria-hidden="true" className="h-3 w-3" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {rendered.ok && (
              <button
                type="button"
                title="复制 SVG 源码"
                onClick={() => void handleCopySvg()}
                className="flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              >
                {copied ? (
                  <Check aria-hidden="true" className="h-3 w-3 text-emerald-500" />
                ) : (
                  <Copy aria-hidden="true" className="h-3 w-3" />
                )}
              </button>
            )}

            {isEditable && (
              <button
                type="button"
                aria-label="删除 Mermaid 图表"
                onClick={() => deleteNode()}
                className="rounded-[6px] p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
              >
                <Trash2 aria-hidden="true" className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div
          className={`grid ${
            mode === "split" ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1"
          }`}
        >
          {(mode === "code" || mode === "split") && (
            <div className="border-b border-[var(--border-subtle)] bg-black/[0.015] p-3 md:border-b-0 md:border-r dark:bg-white/[0.02]">
              <textarea
                rows={7}
                readOnly={!isEditable}
                value={code}
                onChange={(e) => {
                  if (!isEditable) return;
                  updateAttributes({ code: e.target.value });
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    setMode("preview");
                    editor.commands.focus();
                  }
                }}
                placeholder="flowchart TD&#10;  A[开始] --> B[结束]"
                className="craft-selectable h-full min-h-[150px] w-full resize-y bg-transparent font-craft-mono text-[12px] leading-[1.6] text-[var(--text-primary)] outline-none"
              />
            </div>
          )}

          {(mode === "preview" || mode === "split") && (
            <div className="craft-scroll flex min-h-[170px] items-center justify-center overflow-auto p-4">
              {rendered.ok ? (
                <div
                  className="craft-mermaid-svg max-w-full"
                  dangerouslySetInnerHTML={{ __html: rendered.svg }}
                />
              ) : (
                <div className="flex max-w-[360px] items-start gap-2 rounded-[9px] border border-rose-500/30 bg-rose-500/[0.08] px-3 py-2 text-[12px] text-rose-600 dark:text-rose-300">
                  <AlertCircle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{rendered.error}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </NodeViewWrapper>
  );
}

export const CraftMermaidBlock = Node.create({
  name: "craftMermaid",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      code: { default: DEFAULT_MERMAID_FLOW },
      textAlign: { default: "center" },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-craft-mermaid-block="true"]' },
      { tag: 'div[data-type="mermaid"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-craft-mermaid-block": "true",
        "data-type": "mermaid",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftMermaidView, {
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
});
