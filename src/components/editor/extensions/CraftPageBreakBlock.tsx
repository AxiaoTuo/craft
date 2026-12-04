import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { SeparatorHorizontal } from "lucide-react";

const PAGE_BREAK_INPUT_REGEX = /^===$/;

function CraftPageBreakView({ selected }: ReactNodeViewProps) {
  return (
    <NodeViewWrapper
      data-craft-pagebreak="true"
      data-type="pagebreak"
      className={`craft-pagebreak-block my-5 flex items-center gap-3 select-none ${
        selected ? "ring-2 ring-[var(--craft-accent)]/35 rounded-[8px]" : ""
      }`}
    >
      <div className="h-[1px] flex-1 border-t border-dashed border-[var(--border-strong)]" />
      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-0.5 font-craft-mono text-[10px] font-medium text-[var(--text-muted)]">
        <SeparatorHorizontal aria-hidden="true" className="h-3 w-3" />
        <span>分页符 · Page Break</span>
      </span>
      <div className="h-[1px] flex-1 border-t border-dashed border-[var(--border-strong)]" />
    </NodeViewWrapper>
  );
}

export const CraftPageBreakBlock = Node.create({
  name: "craftPageBreak",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  parseHTML() {
    return [
      { tag: 'div[data-craft-pagebreak="true"]' },
      { tag: 'div[data-type="pagebreak"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-craft-pagebreak": "true",
        "data-type": "pagebreak",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftPageBreakView);
  },

  addInputRules() {
    return [
      new InputRule({
        find: PAGE_BREAK_INPUT_REGEX,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== "paragraph") return;
          if ($from.parent.textContent !== "===") return;
          const pos = $from.before(1);
          const pbNode = this.type.create();
          const paraNode = state.schema.nodes.paragraph?.create();
          if (!paraNode) return;
          state.tr.replaceWith(pos, pos + $from.parent.nodeSize, [
            pbNode,
            paraNode,
          ]);
          const nextPos = Math.min(
            pos + pbNode.nodeSize + 1,
            state.tr.doc.content.size
          );
          state.tr.setSelection(
            TextSelection.near(state.tr.doc.resolve(nextPos), 1)
          );
        },
      }),
    ];
  },
});
