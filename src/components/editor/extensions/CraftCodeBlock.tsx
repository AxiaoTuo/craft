import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Code2, Copy } from "lucide-react";
import { useState } from "react";
import {
  CODE_LANGUAGE_OPTIONS,
  craftLowlight,
  normalizeCodeLanguage,
} from "@/lib/lowlight";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";

function CraftCodeBlockView({
  node,
  updateAttributes,
  editor,
}: ReactNodeViewProps) {
  const [copied, setCopied] = useState(false);
  const isEditable = editor.isEditable;

  const currentLang = normalizeCodeLanguage(
    typeof node.attrs.language === "string" ? node.attrs.language : "typescript"
  );
  const currentLangMeta =
    CODE_LANGUAGE_OPTIONS.find((opt) => opt.id === currentLang) ??
    CODE_LANGUAGE_OPTIONS[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(node.textContent);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard permission errors cleanly
    }
  };

  return (
    <NodeViewWrapper
      data-craft-code-block="true"
      className="craft-code-block group/code relative my-3 overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-code-surface)] shadow-2xs"
    >
      {/* Top macOS Craft Code Chrome Header */}
      <div
        contentEditable={false}
        className="flex h-[34px] items-center justify-between border-b border-[var(--border-subtle)] bg-black/[0.022] px-3 text-[11.5px] select-none dark:bg-white/[0.028]"
      >
        {/* Language Dropdown Selector */}
        <DropdownMenu.Root open={isEditable ? undefined : false}>
          <DropdownMenu.Trigger asChild disabled={!isEditable}>
            <button
              type="button"
              disabled={!isEditable}
              aria-label={`代码语言：${currentLangMeta.label}`}
              onMouseDown={(e) => e.preventDefault()}
              className={`inline-flex h-[24px] items-center gap-1.5 rounded-[6px] px-2 font-craft-sans text-[11.5px] font-medium text-[var(--text-secondary)] ${
                isEditable
                  ? "transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                  : "cursor-default"
              }`}
            >
              <Code2
                aria-hidden="true"
                className="h-3.5 w-3.5 text-[var(--craft-accent)]"
              />
              <span>{currentLangMeta.label}</span>
              {isEditable && (
                <ChevronDown aria-hidden="true" className="h-3 w-3 opacity-60" />
              )}
            </button>
          </DropdownMenu.Trigger>

          {isEditable && (
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="start"
                sideOffset={5}
                onCloseAutoFocus={(e) => {
                  e.preventDefault();
                  editor.commands.focus();
                }}
                className="craft-scroll z-50 max-h-[260px] w-[176px] overflow-y-auto rounded-[11px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                  语法高亮语言
                </div>
                {CODE_LANGUAGE_OPTIONS.map((lang) => {
                  const active = lang.id === currentLang;
                  return (
                    <DropdownMenu.Item
                      key={lang.id}
                      onSelect={() => {
                        if (!isEditable) return;
                        updateAttributes({ language: lang.id });
                      }}
                      className="flex items-center justify-between rounded-[7px] px-2.5 py-1.5 font-craft-sans text-[12px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--craft-accent-soft)] data-[highlighted]:text-[var(--craft-accent)]"
                    >
                      <span>{lang.label}</span>
                      {active && (
                        <Check
                          aria-hidden="true"
                          className="h-3.5 w-3.5 text-[var(--craft-accent)] stroke-[2.4]"
                        />
                      )}
                    </DropdownMenu.Item>
                  );
                })}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          )}
        </DropdownMenu.Root>

        {/* Right Copy Code Action */}
        <motion.button
          type="button"
          whileTap={{ scale: 0.94 }}
          transition={CRAFT_SNAPPY_SPRING}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void handleCopy()}
          aria-label="复制代码内容"
          className="inline-flex h-[24px] items-center gap-1 rounded-[6px] px-2 font-craft-sans text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
        >
          <AnimatePresence mode="wait" initial={false}>
            {copied ? (
              <motion.span
                key="copied"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={CRAFT_SNAPPY_SPRING}
                className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400"
              >
                <Check aria-hidden="true" className="h-3 w-3 stroke-[2.5]" />
                <span>已复制</span>
              </motion.span>
            ) : (
              <motion.span
                key="copy"
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={CRAFT_SNAPPY_SPRING}
                className="inline-flex items-center gap-1"
              >
                <Copy aria-hidden="true" className="h-3 w-3" />
                <span>复制</span>
              </motion.span>
            )}
          </AnimatePresence>
        </motion.button>
      </div>

      {/* Editable Syntax-Highlighted Code Body */}
      <NodeViewContent<"pre">
        as="pre"
        style={{ whiteSpace: "pre" }}
        className={`craft-selectable craft-scroll overflow-x-auto px-4 py-3.5 font-craft-mono text-[13px] leading-[1.66] text-[var(--text-primary)] language-${currentLang}`}
      />
    </NodeViewWrapper>
  );
}

export const CraftCodeBlock = CodeBlockLowlight.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CraftCodeBlockView, {
      contentDOMElementTag: "code",
    });
  },

  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => {
        if (!this.editor.isEditable || !this.editor.isActive("codeBlock")) return false;
        return this.editor.commands.insertContent("  ");
      },
    };
  },
}).configure({
  lowlight: craftLowlight,
  defaultLanguage: "typescript",
});
