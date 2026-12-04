import type { Editor } from "@tiptap/core";
import { AnimatePresence, motion } from "framer-motion";
import {
  AtSign,
  Bold,
  Check,
  Code,
  ExternalLink,
  Highlighter,
  Italic,
  Layers,
  Link2,
  Sigma,
  Strikethrough,
  Underline,
  Unlink,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { resolveActiveBlockId } from "@/lib/editorBridge";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";

interface BubbleCoords {
  left: number;
  top: number;
  placeBelow: boolean;
}

const INLINE_TEXT_COLORS: Array<{
  id: string;
  label: string;
  color: string | null;
  swatch: string;
}> = [
  { id: "default", label: "默认字色", color: null, swatch: "#8E8E93" },
  { id: "gray", label: "石板灰", color: "#64748B", swatch: "#64748B" },
  { id: "blue", label: "海洋蓝", color: "#0087FF", swatch: "#0087FF" },
  { id: "emerald", label: "翡翠绿", color: "#10B981", swatch: "#10B981" },
  { id: "amber", label: "琥珀金", color: "#D97706", swatch: "#F59E0B" },
  { id: "rose", label: "珊瑚红", color: "#E11D48", swatch: "#F43F5E" },
  { id: "violet", label: "鸢尾紫", color: "#7C3AED", swatch: "#8B5CF6" },
];

const INLINE_HIGHLIGHT_COLORS: Array<{
  id: string;
  label: string;
  color: string | null;
  swatch: string;
}> = [
  { id: "none", label: "清除高亮", color: null, swatch: "transparent" },
  {
    id: "yellow",
    label: "暖阳黄荧光",
    color: "rgba(250, 204, 21, 0.36)",
    swatch: "#FACC15",
  },
  {
    id: "lime",
    label: "青柠黄荧光",
    color: "rgba(163, 230, 53, 0.34)",
    swatch: "#A3E635",
  },
  {
    id: "green",
    label: "薄荷绿荧光",
    color: "rgba(52, 211, 153, 0.30)",
    swatch: "#34D399",
  },
  {
    id: "cyan",
    label: "冰川青荧光",
    color: "rgba(34, 211, 238, 0.30)",
    swatch: "#22D3EE",
  },
  {
    id: "blue",
    label: "晴空蓝荧光",
    color: "rgba(56, 189, 248, 0.30)",
    swatch: "#38BDF8",
  },
  {
    id: "purple",
    label: "薰衣草紫荧光",
    color: "rgba(167, 139, 250, 0.30)",
    swatch: "#A78BFA",
  },
  {
    id: "pink",
    label: "樱花粉荧光",
    color: "rgba(251, 113, 133, 0.28)",
    swatch: "#FB7185",
  },
  {
    id: "red",
    label: "珊瑚红荧光",
    color: "rgba(248, 113, 113, 0.30)",
    swatch: "#F87171",
  },
  {
    id: "gray",
    label: "石板灰荧光",
    color: "rgba(148, 163, 184, 0.28)",
    swatch: "#94A3B8",
  },
];

interface SelectionBubbleMenuProps {
  docId?: string;
  editor: Editor | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  multiSelectActive?: boolean;
  onOpenWikiMenu?: (
    initialQuery: string,
    replaceRange: { from: number; to: number }
  ) => void;
}

export function SelectionBubbleMenu({
  docId,
  editor,
  scrollContainerRef,
  multiSelectActive = false,
  onOpenWikiMenu,
}: SelectionBubbleMenuProps) {
  const convertBlockToCard = useAppStore((s) => s.convertBlockToCard);
  const [coords, setCoords] = useState<BubbleCoords | null>(null);
  const [activeSubpanel, setActiveSubpanel] = useState<
    "none" | "color" | "link"
  >("none");
  const [linkDraft, setLinkDraft] = useState("");
  const savedRangeRef = useRef<{ from: number; to: number } | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const linkInputRef = useRef<HTMLInputElement | null>(null);
  const [, setRenderTick] = useState(0);

  const computeCoords = useCallback(() => {
    if (!editor || editor.isDestroyed || !editor.isEditable || multiSelectActive) {
      setCoords(null);
      setActiveSubpanel("none");
      return;
    }

    const { state, view } = editor;
    const { selection } = state;

    // Keep open while editing link URL in the bubble menu input
    if (activeSubpanel === "link" && savedRangeRef.current) {
      return;
    }

    if (
      selection.empty ||
      "node" in selection ||
      editor.isActive("codeBlock")
    ) {
      setCoords(null);
      setActiveSubpanel("none");
      return;
    }

    const selectedText = state.doc.textBetween(
      selection.from,
      selection.to,
      " "
    );
    if (selectedText.trim().length === 0) {
      setCoords(null);
      setActiveSubpanel("none");
      return;
    }

    savedRangeRef.current = { from: selection.from, to: selection.to };

    const start = view.coordsAtPos(selection.from);
    const end = view.coordsAtPos(selection.to);

    let centerX = (start.left + end.right) / 2;
    let topEdge = Math.min(start.top, end.top);
    let bottomEdge = Math.max(start.bottom, end.bottom);

    const domSel = window.getSelection();
    if (domSel && domSel.rangeCount > 0 && !domSel.isCollapsed) {
      const rangeRect = domSel.getRangeAt(0).getBoundingClientRect();
      if (rangeRect.width > 0 || rangeRect.height > 0) {
        centerX = rangeRect.left + rangeRect.width / 2;
        topEdge = rangeRect.top;
        bottomEdge = rangeRect.bottom;
      }
    }

    const estimatedHalfWidth = 158;
    const clampedCenterX = Math.max(
      estimatedHalfWidth + 12,
      Math.min(centerX, window.innerWidth - estimatedHalfWidth - 12)
    );

    const placeBelow = topEdge < 104;

    setCoords({
      left: clampedCenterX,
      top: placeBelow ? bottomEdge + 10 : topEdge - 10,
      placeBelow,
    });
    setRenderTick((t) => t + 1);
  }, [activeSubpanel, editor, multiSelectActive]);

  useEffect(() => {
    if (!editor) return;

    const handleUpdate = () => computeCoords();
    editor.on("selectionUpdate", handleUpdate);
    editor.on("transaction", handleUpdate);

    const scrollEl = scrollContainerRef.current;
    scrollEl?.addEventListener("scroll", handleUpdate, { passive: true });
    window.addEventListener("resize", handleUpdate);

    return () => {
      editor.off("selectionUpdate", handleUpdate);
      editor.off("transaction", handleUpdate);
      scrollEl?.removeEventListener("scroll", handleUpdate);
      window.removeEventListener("resize", handleUpdate);
    };
  }, [computeCoords, editor, scrollContainerRef]);

  // Dismiss when clicking completely outside editor and toolbar
  useEffect(() => {
    if (!coords) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (toolbarRef.current && target && toolbarRef.current.contains(target)) {
        return;
      }
      if (editor?.view.dom && target && editor.view.dom.contains(target)) {
        return;
      }
      setActiveSubpanel("none");
      setCoords(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [coords, editor]);

  // Roving tabindex fallback for browsers without native `focusgroup` (modern-web-guidance `toolbar`)
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || !coords) return;
    if ("focusGroup" in HTMLElement.prototype) return;

    const getControls = () =>
      Array.from(
        bar.querySelectorAll<HTMLButtonElement>(
          '[data-toolbar-item="true"]:not([disabled])'
        )
      );

    const items = getControls();
    items.forEach((btn, idx) => {
      btn.tabIndex = idx === 0 ? 0 : -1;
    });

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLButtonElement | null;
      const currentItems = getControls();
      if (target && currentItems.includes(target)) {
        currentItems.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const currentItems = getControls();
      if (currentItems.length === 0) return;
      const active = document.activeElement as HTMLButtonElement | null;
      const currentIdx = active ? currentItems.indexOf(active) : -1;
      if (currentIdx < 0) return;

      let nextIdx: number | null = null;
      if (e.key === "ArrowRight") {
        nextIdx = (currentIdx + 1) % currentItems.length;
      } else if (e.key === "ArrowLeft") {
        nextIdx = (currentIdx - 1 + currentItems.length) % currentItems.length;
      } else if (e.key === "Home") {
        nextIdx = 0;
      } else if (e.key === "End") {
        nextIdx = currentItems.length - 1;
      }

      if (nextIdx !== null) {
        e.preventDefault();
        currentItems[nextIdx]?.focus();
      }
    };

    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("keydown", onKeyDown);
    return () => {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("keydown", onKeyDown);
    };
  }, [coords, activeSubpanel]);

  if (!editor || typeof document === "undefined") return null;

  const isBold = editor.isActive("bold");
  const isItalic = editor.isActive("italic");
  const isUnderline = editor.isActive("underline");
  const isStrike = editor.isActive("strike");
  const isCode = editor.isActive("code");
  const isLink = editor.isActive("link");
  const isHighlight = editor.isActive("highlight");
  const activeColor =
    (editor.getAttributes("textStyle").color as string | undefined) ?? null;
  const activeHighlight =
    (editor.getAttributes("highlight").color as string | undefined) ?? null;
  const existingHref =
    (editor.getAttributes("link").href as string | undefined) ?? "";

  const openLinkEditor = () => {
    setLinkDraft(existingHref);
    setActiveSubpanel((prev) => (prev === "link" ? "none" : "link"));
    window.setTimeout(() => {
      linkInputRef.current?.focus();
      linkInputRef.current?.select();
    }, 30);
  };

  const applyLink = () => {
    const range = savedRangeRef.current;
    const raw = linkDraft.trim();
    const chain = editor.chain().focus();
    if (range) {
      chain.setTextSelection(range);
    }

    if (!raw) {
      chain.extendMarkRange("link").unsetLink().run();
    } else {
      const normalizedHref = /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(raw)
        ? raw
        : `https://${raw}`;
      chain.extendMarkRange("link").setLink({ href: normalizedHref }).run();
    }
    setActiveSubpanel("none");
  };

  const removeLink = () => {
    const range = savedRangeRef.current;
    const chain = editor.chain().focus();
    if (range) {
      chain.setTextSelection(range);
    }
    chain.extendMarkRange("link").unsetLink().run();
    setLinkDraft("");
    setActiveSubpanel("none");
  };

  return createPortal(
    <AnimatePresence>
      {coords && (
        <motion.div
          ref={toolbarRef}
          key="craft-selection-bubble-menu"
          role="toolbar"
          aria-label="选中文本格式工具栏"
          {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
          initial={{
            opacity: 0,
            scale: 0.93,
            y: coords.placeBelow ? -6 : 6,
            pointerEvents: "auto",
          }}
          animate={{
            opacity: 1,
            scale: 1,
            y: 0,
            pointerEvents: "auto",
          }}
          exit={{
            opacity: 0,
            scale: 0.95,
            y: coords.placeBelow ? -4 : 4,
            pointerEvents: "none",
            transition: { duration: 0.06 },
          }}
          transition={CRAFT_SNAPPY_SPRING}
          style={{
            position: "fixed",
            left: coords.left,
            top: coords.top,
          }}
          className={`z-50 flex -translate-x-1/2 flex-col items-center select-none ${
            coords.placeBelow ? "" : "-translate-y-full"
          }`}
        >
          {/* Main Horizontal Formatting Pill */}
          <div className="flex items-center gap-0.5 rounded-[11px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1 shadow-[var(--shadow-popover)] backdrop-blur-2xl">
            <div
              role="group"
              aria-label="基础文字格式"
              className="flex items-center gap-0.5"
            >
              <BubbleToggleButton
                label="加粗"
                shortcut="⌘B"
                pressed={isBold}
                onClick={() => editor.chain().focus().toggleBold().run()}
              >
                <Bold aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.2]" />
              </BubbleToggleButton>

              <BubbleToggleButton
                label="斜体"
                shortcut="⌘I"
                pressed={isItalic}
                onClick={() => editor.chain().focus().toggleItalic().run()}
              >
                <Italic aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.1]" />
              </BubbleToggleButton>

              <BubbleToggleButton
                label="下划线"
                shortcut="⌘U"
                pressed={isUnderline}
                onClick={() => editor.chain().focus().toggleUnderline().run()}
              >
                <Underline
                  aria-hidden="true"
                  className="h-3.5 w-3.5 stroke-[2.1]"
                />
              </BubbleToggleButton>

              <BubbleToggleButton
                label="删除线"
                shortcut="⌘⇧S"
                pressed={isStrike}
                onClick={() => editor.chain().focus().toggleStrike().run()}
              >
                <Strikethrough
                  aria-hidden="true"
                  className="h-3.5 w-3.5 stroke-[2.1]"
                />
              </BubbleToggleButton>

              <BubbleToggleButton
                label="行内代码"
                shortcut="⌘E"
                pressed={isCode}
                onClick={() => editor.chain().focus().toggleCode().run()}
              >
                <Code aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.1]" />
              </BubbleToggleButton>
            </div>

            <span
              role="separator"
              aria-orientation="vertical"
              className="mx-1 h-4 w-[1px] border-l border-[var(--border-subtle)]"
            />

            <div
              role="group"
              aria-label="色彩与超链接"
              className="flex items-center gap-0.5"
            >
              <BubbleToggleButton
                label="文字颜色与高亮"
                pressed={
                  activeSubpanel === "color" ||
                  Boolean(activeColor) ||
                  isHighlight
                }
                onClick={() =>
                  setActiveSubpanel((prev) =>
                    prev === "color" ? "none" : "color"
                  )
                }
              >
                <Highlighter
                  aria-hidden="true"
                  className="h-3.5 w-3.5 stroke-[2.05]"
                />
              </BubbleToggleButton>

              <BubbleToggleButton
                label="超链接"
                pressed={activeSubpanel === "link" || isLink}
                onClick={openLinkEditor}
              >
                <Link2 aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.1]" />
              </BubbleToggleButton>

              <BubbleToggleButton
                label="行内 TeX 公式"
                shortcut="⌘⇧E"
                pressed={false}
                onClick={() => {
                  const { from, to } = editor.state.selection;
                  const latex = editor.state.doc.textBetween(from, to, " ");
                  editor
                    .chain()
                    .focus()
                    .insertContentAt(
                      { from, to },
                      { type: "inlineEquation", attrs: { latex } }
                    )
                    .run();
                  setCoords(null);
                }}
              >
                <Sigma aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.1]" />
              </BubbleToggleButton>

              {onOpenWikiMenu && (
                <BubbleToggleButton
                  label="链接到页面或块"
                  shortcut="⌘⇧K"
                  pressed={false}
                  onClick={() => {
                    const { from, to } = editor.state.selection;
                    const q = editor.state.doc.textBetween(from, to, " ").trim();
                    setCoords(null);
                    onOpenWikiMenu(q, { from, to });
                  }}
                >
                  <AtSign aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.1]" />
                </BubbleToggleButton>
              )}

              {docId && (
                <>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    className="mx-1 h-4 w-[1px] border-l border-[var(--border-subtle)]"
                  />
                  <BubbleToggleButton
                    label="将此段落转为卡片"
                    shortcut="⌘⇧G"
                    pressed={false}
                    onClick={() => {
                      const blkId = resolveActiveBlockId(editor);
                      convertBlockToCard(docId, blkId, false);
                      setCoords(null);
                    }}
                  >
                    <Layers
                      aria-hidden="true"
                      className="h-3.5 w-3.5 stroke-[2.05] text-amber-500"
                    />
                  </BubbleToggleButton>
                </>
              )}
            </div>
          </div>

          {/* Subpanel 1: Color & Highlight Palette */}
          <AnimatePresence>
            {activeSubpanel === "color" && (
              <motion.div
                key="bubble-color-panel"
                initial={{ opacity: 0, y: -4, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.96 }}
                transition={CRAFT_SNAPPY_SPRING}
                className="mt-1.5 w-[264px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-2.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl"
              >
                <div className="mb-1.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                  文字颜色
                </div>
                <div className="flex items-center justify-between">
                  {INLINE_TEXT_COLORS.map((item) => {
                    const selected =
                      item.color === null
                        ? !activeColor
                        : activeColor?.toLowerCase() ===
                          item.color.toLowerCase();
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-label={item.label}
                        title={item.label}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (item.color === null) {
                            editor.chain().focus().unsetColor().run();
                          } else {
                            editor.chain().focus().setColor(item.color).run();
                          }
                        }}
                        style={{ backgroundColor: item.swatch }}
                        className={`flex h-5.5 w-5.5 items-center justify-center rounded-full transition-transform hover:scale-110 ${
                          selected
                            ? "ring-2 ring-[var(--craft-accent)] ring-offset-2 ring-offset-[var(--bg-elevated)]"
                            : "opacity-85 hover:opacity-100"
                        }`}
                      >
                        {selected && (
                          <Check
                            aria-hidden="true"
                            className="h-3 w-3 text-white stroke-[2.8]"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="my-2 h-[1px] bg-[var(--border-subtle)]" />

                <div className="mb-1.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                  背景荧光高亮
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {INLINE_HIGHLIGHT_COLORS.map((item) => {
                    const selected =
                      item.color === null
                        ? !isHighlight
                        : activeHighlight === item.color;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-highlight-color={item.id}
                        aria-label={item.label}
                        title={item.label}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          if (item.color === null) {
                            editor.chain().focus().unsetHighlight().run();
                          } else {
                            editor
                              .chain()
                              .focus()
                              .toggleHighlight({ color: item.color })
                              .run();
                          }
                        }}
                        style={{
                          backgroundColor:
                            item.color === null ? "transparent" : item.swatch,
                        }}
                        className={`flex h-6 w-6 items-center justify-center rounded-[7px] border transition-transform hover:scale-108 ${
                          selected
                            ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/30"
                            : "border-black/15 dark:border-white/20"
                        }`}
                      >
                        {item.color === null ? (
                          <X
                            aria-hidden="true"
                            className="h-3 w-3 text-[var(--text-muted)]"
                          />
                        ) : selected ? (
                          <Check
                            aria-hidden="true"
                            className="h-3 w-3 text-black/80 stroke-[2.6]"
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            )}

            {/* Subpanel 2: Hyperlink Input */}
            {activeSubpanel === "link" && (
              <motion.div
                key="bubble-link-panel"
                initial={{ opacity: 0, y: -4, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.96 }}
                transition={CRAFT_SNAPPY_SPRING}
                className="mt-1.5 flex w-[288px] items-center gap-1.5 rounded-[11px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl"
              >
                <label htmlFor="craft-bubble-link-input" className="sr-only">
                  超链接地址
                </label>
                <input
                  id="craft-bubble-link-input"
                  ref={linkInputRef}
                  type="url"
                  value={linkDraft}
                  onChange={(e) => setLinkDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      applyLink();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setActiveSubpanel("none");
                      editor.commands.focus();
                    }
                  }}
                  placeholder="输入或粘贴 https:// 链接…"
                  className="craft-selectable h-[28px] min-w-0 flex-1 rounded-[7px] bg-[var(--bg-control)] px-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                />

                <button
                  type="button"
                  aria-label="确认应用超链接"
                  title="应用链接"
                  onClick={applyLink}
                  className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] bg-[var(--craft-accent)] text-white hover:bg-[var(--craft-accent-hover)]"
                >
                  <Check aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.5]" />
                </button>

                {isLink && existingHref && (
                  <>
                    <a
                      href={existingHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label="在浏览器打开该链接"
                      title="打开链接"
                      className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                    >
                      <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                    </a>

                    <button
                      type="button"
                      aria-label="移除超链接"
                      title="移除链接"
                      onClick={removeLink}
                      className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] text-rose-500 hover:bg-rose-500/12"
                    >
                      <Unlink aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}

interface BubbleToggleButtonProps {
  label: string;
  shortcut?: string;
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}

function BubbleToggleButton({
  label,
  shortcut,
  pressed,
  onClick,
  children,
}: BubbleToggleButtonProps) {
  return (
    <button
      type="button"
      data-toolbar-item="true"
      aria-label={label}
      aria-pressed={pressed}
      title={shortcut ? `${label} (${shortcut})` : label}
      onMouseDown={(e) => {
        // Keep ProseMirror selection alive when clicking toolbar toggle
        e.preventDefault();
      }}
      onClick={onClick}
      className="craft-bubble-btn flex min-h-[28px] min-w-[28px] items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] aria-pressed:bg-[var(--craft-accent-soft)] aria-pressed:text-[var(--craft-accent)]"
    >
      {children}
    </button>
  );
}
