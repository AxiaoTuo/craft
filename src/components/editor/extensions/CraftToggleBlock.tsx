import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { motion } from "framer-motion";
import { ChevronRight } from "lucide-react";
import { createBlockId } from "@/lib/fractionalRank";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { BLOCK_COLOR_TOKENS } from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type { BlockColorId, BlockDecoration } from "@/types/block";

const TOGGLE_INPUT_REGEX = /^\+\s$/;

function CraftToggleView({
  node,
  updateAttributes,
  editor,
}: ReactNodeViewProps) {
  const theme = useAppStore((s) => s.theme);
  const toggleOpen = node.attrs.toggleOpen !== false;
  const decoration = (node.attrs.decoration ?? "none") as BlockDecoration;
  const colorId = (node.attrs.color ?? "default") as BlockColorId;
  const colorToken = BLOCK_COLOR_TOKENS[colorId] ?? BLOCK_COLOR_TOKENS.default;

  const isBlockCard = decoration === "block";
  const isFocusStripe = decoration === "focus";
  const bodyCount = Math.max(0, node.childCount - 1);

  const resolvedBg = isBlockCard
    ? theme === "dark"
      ? colorToken.bgDark
      : colorToken.bgLight
    : undefined;

  const resolvedColor =
    colorId === "default"
      ? undefined
      : theme === "dark"
      ? colorToken.textDark
      : colorToken.textLight;

  const handleToggle = () => {
    if (!editor.isEditable) {
      // Allow visual inspection expand/collapse? Read-only trashed docs should not mutate persisted blocks.
      return;
    }
    updateAttributes({ toggleOpen: !toggleOpen });
  };

  return (
    <NodeViewWrapper
      as="div"
      data-craft-toggle="true"
      data-type="toggle"
      data-toggle-open={toggleOpen ? "true" : "false"}
      data-craft-decoration={decoration !== "none" ? decoration : undefined}
      data-craft-color={colorId !== "default" ? colorId : undefined}
      style={{
        backgroundColor: resolvedBg,
        color: resolvedColor,
      }}
      className={`craft-toggle-block relative my-1.5 rounded-[10px] pl-7 transition-colors ${
        isBlockCard ? "py-2 pr-3" : "py-1 pr-1"
      } ${isFocusStripe ? "pl-8" : ""}`}
    >
      {isFocusStripe && (
        <span
          aria-hidden="true"
          className="absolute bottom-1.5 left-0 top-1.5 w-[3px] rounded-full"
          style={{ backgroundColor: colorToken.stripe }}
        />
      )}

      {/* Disclosure Chevron Button */}
      <button
        type="button"
        contentEditable={false}
        aria-expanded={toggleOpen}
        aria-label={toggleOpen ? "折叠列表" : "展开列表"}
        onMouseDown={(e) => e.preventDefault()}
        onClick={handleToggle}
        className={`absolute top-[5px] flex h-[22px] w-[22px] items-center justify-center rounded-[6px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] select-none ${
          isFocusStripe ? "left-2" : "left-0.5"
        }`}
      >
        <motion.span
          animate={{ rotate: toggleOpen ? 90 : 0 }}
          transition={CRAFT_SNAPPY_SPRING}
          className="flex items-center justify-center"
        >
          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.3]" />
        </motion.span>
      </button>

      {!toggleOpen && bodyCount > 0 && (
        <span
          contentEditable={false}
          className="pointer-events-none absolute right-2 top-[7px] rounded-full bg-black/[0.045] px-1.5 py-0.5 font-craft-mono text-[10px] text-[var(--text-muted)] select-none dark:bg-white/[0.07]"
        >
          {bodyCount} 项已折叠
        </span>
      )}

      <NodeViewContent className="craft-toggle-content min-w-0" />
    </NodeViewWrapper>
  );
}

export const CraftToggleBlock = Node.create({
  name: "craftToggle",
  priority: 1000,
  group: "block",
  content: "paragraph block*",
  defining: true,

  addAttributes() {
    return {
      toggleOpen: {
        default: true,
        parseHTML: (element) =>
          element.getAttribute("data-toggle-open") !== "false",
        renderHTML: (attributes) => ({
          "data-toggle-open":
            attributes.toggleOpen === false ? "false" : "true",
        }),
      },
      textAlign: {
        default: "left",
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-craft-toggle="true"]' },
      { tag: 'div[data-type="toggle"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-craft-toggle": "true",
        "data-type": "toggle",
      }),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftToggleView);
  },

  addInputRules() {
    return [
      new InputRule({
        find: TOGGLE_INPUT_REGEX,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.parent.type.name !== "paragraph") return;
          if (range.from !== $from.start()) return;

          const parentNode = $from.parent;
          const pos = $from.before(1);
          const offsetAfterTrigger = range.to - $from.start();
          const remaining = parentNode.content.cut(offsetAfterTrigger);
          const headerPara = state.schema.nodes.paragraph?.create(
            {
              textAlign: parentNode.attrs.textAlign ?? "left",
              hierarchy: parentNode.attrs.hierarchy ?? "body",
            },
            remaining
          );
          if (!headerPara) return;

          const toggleNode = this.type.create(
            {
              blockId: parentNode.attrs.blockId ?? createBlockId(),
              rank: parentNode.attrs.rank ?? null,
              toggleOpen: true,
              decoration: parentNode.attrs.decoration ?? "none",
              color: parentNode.attrs.color ?? "default",
              hierarchy: parentNode.attrs.hierarchy ?? "body",
              textAlign: parentNode.attrs.textAlign ?? "left",
            },
            [headerPara]
          );

          state.tr.replaceWith(pos, pos + parentNode.nodeSize, toggleNode);
          const innerPos = Math.min(pos + 2, state.tr.doc.content.size);
          state.tr.setSelection(
            TextSelection.near(state.tr.doc.resolve(innerPos), 1)
          );
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state, view } = editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;

        let toggleDepth = -1;
        for (let d = $from.depth; d >= 1; d -= 1) {
          if ($from.node(d).type.name === "craftToggle") {
            toggleDepth = d;
            break;
          }
        }
        if (toggleDepth < 0) return false;

        const toggleNode = $from.node(toggleDepth);
        const togglePos = $from.before(toggleDepth);
        const toggleAfter = $from.after(toggleDepth);
        const childIndex = $from.index(toggleDepth);
        const isOpen = toggleNode.attrs.toggleOpen !== false;

        // 1. Collapsed toggle: Enter in header inserts a new paragraph AFTER toggle
        if (!isOpen && childIndex === 0) {
          const paraType = state.schema.nodes.paragraph;
          if (!paraType) return false;
          const newPara = paraType.create();
          let tr = state.tr.insert(toggleAfter, newPara);
          tr = tr.setSelection(
            TextSelection.near(tr.doc.resolve(toggleAfter + 1), 1)
          );
          view.dispatch(tr);
          return true;
        }

        // 2. Open toggle: Enter on empty trailing body paragraph exits toggle
        if (
          isOpen &&
          childIndex > 0 &&
          childIndex === toggleNode.childCount - 1 &&
          $from.parent.type.name === "paragraph" &&
          $from.parent.content.size === 0
        ) {
          const paraPos = $from.before(toggleDepth + 1);
          const paraSize = $from.parent.nodeSize;
          const paraType = state.schema.nodes.paragraph;
          if (!paraType) return false;
          let tr = state.tr.delete(paraPos, paraPos + paraSize);
          const mappedAfter = tr.mapping.map(toggleAfter);
          tr = tr.insert(mappedAfter, paraType.create());
          tr = tr.setSelection(
            TextSelection.near(tr.doc.resolve(mappedAfter + 1), 1)
          );
          view.dispatch(tr);
          return true;
        }

        // 3. Open toggle header at end with empty body -> still create nested body paragraph (default ProseMirror)
        // Wait: if cursor is at offset 0 of empty header and body is empty, standard Enter creates body paragraph
        void togglePos;
        return false;
      },

      Backspace: ({ editor }) => {
        const { state, view } = editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parentOffset !== 0) return false;

        let toggleDepth = -1;
        for (let d = $from.depth; d >= 1; d -= 1) {
          if ($from.node(d).type.name === "craftToggle") {
            toggleDepth = d;
            break;
          }
        }
        if (toggleDepth < 0) return false;

        const toggleNode = $from.node(toggleDepth);
        const childIndex = $from.index(toggleDepth);
        if (childIndex !== 0 || toggleNode.childCount !== 1) return false;

        // Unwrap empty-body toggle back into a normal paragraph
        const togglePos = $from.before(toggleDepth);
        const headerPara = toggleNode.firstChild;
        if (!headerPara) return false;
        const paraType = state.schema.nodes.paragraph;
        if (!paraType) return false;

        const unwrapped = paraType.create(
          {
            ...headerPara.attrs,
            blockId: toggleNode.attrs.blockId ?? createBlockId(),
            rank: toggleNode.attrs.rank ?? null,
            decoration: toggleNode.attrs.decoration ?? "none",
            color: toggleNode.attrs.color ?? "default",
          },
          headerPara.content
        );

        let tr = state.tr.replaceWith(
          togglePos,
          togglePos + toggleNode.nodeSize,
          unwrapped
        );
        tr = tr.setSelection(
          TextSelection.near(tr.doc.resolve(togglePos + 1), 1)
        );
        view.dispatch(tr);
        return true;
      },
    };
  },
});
