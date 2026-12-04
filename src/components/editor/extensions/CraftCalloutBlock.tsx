import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { mergeAttributes, Node, textblockTypeInputRule } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { BLOCK_COLOR_TOKENS } from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type { BlockAlignment, BlockColorId, BlockDecoration } from "@/types/block";

const CALLOUT_ICONS = ["💡", "✨", "📌", "🎯", "🧠", "⚠️", "🔥", "🌿"];

/**
 * Supports `::: ` or `!!! ` Markdown input shortcut to create a Craft Callout block.
 */
const CALLOUT_INPUT_REGEX = /^(?::::|!!!)\s$/;

function CraftCalloutView({
  node,
  updateAttributes,
  editor,
}: ReactNodeViewProps) {
  const theme = useAppStore((s) => s.theme);
  const isEditable = editor.isEditable;
  const icon = typeof node.attrs.icon === "string" ? node.attrs.icon : "💡";
  const colorId = (node.attrs.color ?? "blue") as BlockColorId;
  const decoration = (node.attrs.decoration ?? "block") as BlockDecoration;
  const align = (node.attrs.textAlign ?? "left") as BlockAlignment;

  const colorToken = BLOCK_COLOR_TOKENS[colorId] ?? BLOCK_COLOR_TOKENS.blue;
  const bg =
    decoration === "none"
      ? undefined
      : theme === "dark"
      ? colorToken.bgDark
      : colorToken.bgLight;
  const textColor =
    colorId === "default"
      ? undefined
      : theme === "dark"
      ? colorToken.textDark
      : colorToken.textLight;

  const alignClass =
    align === "center"
      ? "text-center"
      : align === "right"
      ? "text-right"
      : align === "justify"
      ? "text-justify"
      : "text-left";

  return (
    <NodeViewWrapper
      data-craft-callout="true"
      style={{
        backgroundColor: bg,
        color: textColor,
      }}
      className={`craft-callout-block relative my-2.5 flex items-start gap-3 rounded-[12px] border border-black/[0.05] px-4 py-3 transition-colors dark:border-white/[0.07] ${alignClass}`}
    >
      {/* Left Accent Stripe */}
      <span
        aria-hidden="true"
        className="absolute bottom-2.5 left-1.5 top-2.5 w-[3px] rounded-full"
        style={{ backgroundColor: colorToken.stripe }}
      />

      {/* Interactive Callout Emoji Switcher */}
      <DropdownMenu.Root open={isEditable ? undefined : false}>
        <DropdownMenu.Trigger asChild disabled={!isEditable}>
          <button
            type="button"
            disabled={!isEditable}
            contentEditable={false}
            aria-label="切换提示框图标"
            onMouseDown={(e) => e.preventDefault()}
            className={`ml-1.5 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] text-[15px] select-none ${
              isEditable
                ? "transition-transform hover:scale-110 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                : "cursor-default"
            }`}
          >
            {icon}
          </button>
        </DropdownMenu.Trigger>

        {isEditable && (
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              onCloseAutoFocus={(e) => {
                e.preventDefault();
                editor.commands.focus();
              }}
              className="z-50 grid grid-cols-4 gap-1 rounded-[11px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
            >
              {CALLOUT_ICONS.map((emoji) => (
                <DropdownMenu.Item
                  key={emoji}
                  onSelect={() => {
                    if (!isEditable) return;
                    updateAttributes({ icon: emoji });
                  }}
                  className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[15px] outline-none data-[highlighted]:bg-[var(--craft-accent-soft)]"
                >
                  {emoji}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        )}
      </DropdownMenu.Root>

      <NodeViewContent className="craft-selectable min-w-0 flex-1 text-[15px] leading-[1.68]" />
    </NodeViewWrapper>
  );
}

export const CraftCalloutBlock = Node.create({
  name: "craftCallout",
  group: "block",
  content: "inline*",
  defining: true,

  addAttributes() {
    return {
      icon: {
        default: "💡",
      },
      textAlign: {
        default: "left",
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-craft-callout="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-craft-callout": "true" }),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftCalloutView);
  },

  addInputRules() {
    return [
      textblockTypeInputRule({
        find: CALLOUT_INPUT_REGEX,
        type: this.type,
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        if (!editor.isEditable || !editor.isActive("craftCallout")) return false;
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parent.type.name !== "craftCallout") return false;
        // Exit Callout into a fresh paragraph below when pressing Enter at the end
        if ($from.parentOffset === $from.parent.content.size) {
          const afterPos = $from.after();
          return editor
            .chain()
            .insertContentAt(afterPos, { type: "paragraph" })
            .setTextSelection(afterPos + 1)
            .run();
        }
        return false;
      },
    };
  },
});
