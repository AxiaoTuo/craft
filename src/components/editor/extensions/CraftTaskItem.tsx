import { wrappingInputRule } from "@tiptap/core";
import TaskItem from "@tiptap/extension-task-item";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { AnimatePresence, motion } from "framer-motion";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { BLOCK_COLOR_TOKENS } from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type { BlockColorId, BlockDecoration } from "@/types/block";

/**
 * Matches `[] `, `[ ] `, `[x] `, `[X] `, `- [] `, `- [ ] `, `- [x] ` at start of a block.
 */
const CRAFT_TASK_INPUT_REGEX = /^\s*(?:[-+*]\s+)?\[([ xX]?)\]\s$/;

const BULLET_TO_TASK_PLUGIN_KEY = new PluginKey("craftBulletToTaskShortcut");

function CraftTaskItemView({ node, updateAttributes }: ReactNodeViewProps) {
  const theme = useAppStore((s) => s.theme);
  const checked = Boolean(node.attrs.checked);
  const decoration = (node.attrs.decoration ?? "none") as BlockDecoration;
  const colorId = (node.attrs.color ?? "default") as BlockColorId;
  const colorToken = BLOCK_COLOR_TOKENS[colorId] ?? BLOCK_COLOR_TOKENS.default;

  const isBlockCard = decoration === "block";
  const isFocusStripe = decoration === "focus";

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

  const accentHex =
    colorId !== "default" ? colorToken.dot : "var(--craft-accent)";

  return (
    <NodeViewWrapper
      as="div"
      data-checked={checked ? "true" : "false"}
      data-craft-decoration={decoration !== "none" ? decoration : undefined}
      data-craft-color={colorId !== "default" ? colorId : undefined}
      style={{
        backgroundColor: resolvedBg,
        color: resolvedColor,
      }}
      className={`craft-task-item relative flex items-start gap-2.5 rounded-[9px] transition-colors ${
        isBlockCard ? "my-1 px-3 py-2" : "py-1"
      } ${isFocusStripe ? "pl-3.5" : ""}`}
    >
      {isFocusStripe && (
        <span
          aria-hidden="true"
          className="absolute bottom-1.5 left-0 top-1.5 w-[3px] rounded-full"
          style={{ backgroundColor: colorToken.stripe }}
        />
      )}

      {/* Tactile Craft Spring Checkbox */}
      <div
        contentEditable={false}
        className="relative mt-[3.5px] flex h-[20px] w-[20px] shrink-0 items-center justify-center select-none"
      >
        <AnimatePresence>
          {checked && (
            <motion.span
              key="check-burst"
              initial={{ scale: 0.6, opacity: 0.55 }}
              animate={{ scale: 1.55, opacity: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.35, ease: "easeOut" }}
              style={{ borderColor: accentHex }}
              className="pointer-events-none absolute inset-0 rounded-[6px] border"
            />
          )}
        </AnimatePresence>

        <motion.button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={checked ? "标记待办为未完成" : "标记待办为已完成"}
          whileHover={{ scale: 1.07 }}
          whileTap={{ scale: 0.85 }}
          animate={{ scale: checked ? [1, 1.14, 1] : 1 }}
          transition={CRAFT_SNAPPY_SPRING}
          onMouseDown={(e) => {
            // Prevent ProseMirror selection jump on checkbox click
            e.preventDefault();
          }}
          onClick={() => updateAttributes({ checked: !checked })}
          style={
            checked
              ? {
                  backgroundColor: accentHex,
                  borderColor: accentHex,
                }
              : undefined
          }
          className={`flex h-[17px] w-[17px] items-center justify-center rounded-[5.5px] border transition-colors ${
            checked
              ? "text-white shadow-2xs"
              : "border-black/24 bg-white/70 hover:border-[var(--craft-accent)] dark:border-white/28 dark:bg-white/[0.04]"
          }`}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 14 14"
            fill="none"
            className="h-3 w-3"
          >
            <motion.path
              d="M3 7.3L5.7 10L11 4.2"
              stroke="currentColor"
              strokeWidth="2.15"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={false}
              animate={{
                pathLength: checked ? 1 : 0,
                opacity: checked ? 1 : 0,
              }}
              transition={CRAFT_SNAPPY_SPRING}
            />
          </svg>
        </motion.button>
      </div>

      {/* Editable Rich Text Content */}
      <NodeViewContent
        className={`craft-task-content min-w-0 flex-1 transition-opacity duration-200 ${
          checked ? "line-through opacity-50" : "opacity-100"
        }`}
      />
    </NodeViewWrapper>
  );
}

export const CraftTaskItem = TaskItem.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CraftTaskItemView, {
      as: "li",
    });
  },

  addInputRules() {
    return [
      wrappingInputRule({
        find: CRAFT_TASK_INPUT_REGEX,
        type: this.type,
        getAttributes: (match) => ({
          checked: (match[1] ?? "").toLowerCase() === "x",
        }),
      }),
    ];
  },

  addProseMirrorPlugins() {
    const parentPlugins = this.parent?.() ?? [];
    const editor = this.editor;

    return [
      ...parentPlugins,
      new Plugin({
        key: BULLET_TO_TASK_PLUGIN_KEY,
        props: {
          handleTextInput(view, from, to, text) {
            // Support typing `- [] ` where `- ` already converted the block into a bulletList!
            if (text !== " ") return false;
            const $from = view.state.doc.resolve(from);
            const parentText = $from.parent.textBetween(
              0,
              $from.parentOffset,
              undefined,
              "\ufffc"
            );
            const match = /^\[([ xX]?)\]$/.exec(parentText);
            if (!match) return false;

            // Check if inside a bulletList
            let insideBulletList = false;
            for (let d = $from.depth; d >= 1; d -= 1) {
              if ($from.node(d).type.name === "bulletList") {
                insideBulletList = true;
                break;
              }
            }
            if (!insideBulletList) return false;

            const isChecked = (match[1] ?? "").toLowerCase() === "x";
            const startOfPara = from - parentText.length;
            view.dispatch(view.state.tr.delete(startOfPara, to));
            editor
              .chain()
              .focus()
              .toggleTaskList()
              .updateAttributes("taskItem", { checked: isChecked })
              .run();
            return true;
          },
        },
      }),
    ];
  },
});
