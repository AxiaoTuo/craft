import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { motion } from "framer-motion";
import {
  ArrowUpRight,
  Check,
  CheckSquare,
  Code2,
  Layers,
  Palette,
  Square,
  Trash2,
} from "lucide-react";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  BLOCK_COLOR_TOKENS,
  CARD_COVER_THEMES,
} from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type {
  Block,
  BlockColorId,
  CardCoverTheme,
  CardLayoutStyle,
} from "@/types/block";

const CARD_QUICK_ICONS = ["🗂️", "✨", "🧭", "🌿", "📐", "🧠", "🚀", "📌"];

const CARD_LAYOUT_OPTIONS: Array<{
  id: CardLayoutStyle;
  label: string;
}> = [
  { id: "wide", label: "宽幅" },
  { id: "large", label: "大图" },
  { id: "small-right", label: "右图" },
  { id: "mini-right", label: "迷你" },
  { id: "subtle", label: "极简" },
];

function coerceCardLayoutValue(raw: unknown): CardLayoutStyle {
  if (
    raw === "large" ||
    raw === "small-right" ||
    raw === "mini-right" ||
    raw === "subtle"
  ) {
    return raw;
  }
  return "wide";
}

function renderPreviewLine(blk: Block, idx: number) {
  const text = blk.content.text.trim();
  if (!text && blk.type !== "divider") return null;

  if (blk.type === "todo") {
    return (
      <div
        key={blk.id || idx}
        className="flex items-center gap-1.5 text-[12px] leading-[1.45] opacity-80"
      >
        {blk.content.checked ? (
          <CheckSquare
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-emerald-500"
          />
        ) : (
          <Square
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 opacity-50"
          />
        )}
        <span
          className={`truncate ${
            blk.content.checked ? "line-through opacity-65" : ""
          }`}
        >
          {text}
        </span>
      </div>
    );
  }

  if (blk.type === "code") {
    return (
      <div
        key={blk.id || idx}
        className="flex items-center gap-1.5 rounded-[6px] bg-black/[0.04] px-2 py-1 font-craft-mono text-[11px] opacity-80 dark:bg-white/[0.06]"
      >
        <Code2 aria-hidden="true" className="h-3 w-3 shrink-0 opacity-65" />
        <span className="truncate">{text.split("\n")[0]}</span>
      </div>
    );
  }

  if (blk.type === "callout") {
    return (
      <div
        key={blk.id || idx}
        className="flex items-start gap-1.5 text-[12px] leading-[1.45] opacity-82"
      >
        <span className="shrink-0 text-[12px]">
          {blk.content.calloutIcon ?? "💡"}
        </span>
        <span className="line-clamp-1">{text}</span>
      </div>
    );
  }

  if (blk.type === "card") {
    return (
      <div
        key={blk.id || idx}
        className="flex items-center gap-1.5 text-[11.5px] font-medium opacity-78"
      >
        <Layers aria-hidden="true" className="h-3 w-3 shrink-0 opacity-70" />
        <span className="truncate">
          {blk.content.title ?? blk.content.text}
        </span>
      </div>
    );
  }

  if (blk.type === "divider") {
    return null;
  }

  return (
    <p
      key={blk.id || idx}
      className={`line-clamp-1 text-[12.5px] leading-[1.48] ${
        blk.type === "heading" ? "font-semibold opacity-88" : "opacity-74"
      }`}
    >
      {blk.type === "quote" ? `“${text}”` : text}
    </p>
  );
}

function CraftCardView({
  node,
  selected,
  deleteNode,
  editor,
  updateAttributes,
}: ReactNodeViewProps) {
  const theme = useAppStore((s) => s.theme);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const documents = useAppStore((s) => s.documents);
  const openDocument = useAppStore((s) => s.openDocument);
  const ensureCardSubpage = useAppStore((s) => s.ensureCardSubpage);
  const updateCardAppearance = useAppStore((s) => s.updateCardAppearance);
  const isEditable = editor.isEditable;

  const blockId =
    typeof node.attrs.blockId === "string" && node.attrs.blockId.length > 0
      ? node.attrs.blockId
      : "";

  const subpage = documents.find((d) => d.id === blockId && !d.trashed);

  const title =
    subpage?.title ??
    (typeof node.attrs.title === "string" && node.attrs.title.length > 0
      ? node.attrs.title
      : "未命名子卡片");
  const secondaryText =
    subpage?.subtitle ??
    (typeof node.attrs.secondaryText === "string"
      ? node.attrs.secondaryText
      : "");
  const icon =
    subpage?.icon ??
    (typeof node.attrs.icon === "string" ? node.attrs.icon : "🗂️");
  const badge =
    subpage?.cardBadge ??
    (typeof node.attrs.cardBadge === "string"
      ? node.attrs.cardBadge
      : "Subpage Card");

  const cardThemeId = (subpage?.cardTheme ??
    node.attrs.cardTheme ??
    "sunset") as CardCoverTheme;
  const themePreset =
    CARD_COVER_THEMES[cardThemeId] ?? CARD_COVER_THEMES.sunset;

  const colorId = (subpage?.cardColor ??
    node.attrs.color ??
    themePreset.mappedColor) as BlockColorId;
  const colorToken = BLOCK_COLOR_TOKENS[colorId] ?? BLOCK_COLOR_TOKENS.amber;

  const cardLayout = coerceCardLayoutValue(node.attrs.cardLayout);

  const previewBlocks = (subpage?.blocks ?? [])
    .filter((b) => b.type !== "divider" && b.content.text.trim().length > 0)
    .slice(0, 3);
  const childCount = subpage?.blocks.length ?? 0;

  const parentId = subpage?.parentId ?? activeDocumentId ?? "";

  const handleOpenCardSubpage = () => {
    if (!blockId) return;
    if (!subpage && parentId) {
      ensureCardSubpage(parentId, {
        cardId: blockId,
        title,
        secondaryText,
        icon,
        color: colorId,
        cardTheme: cardThemeId,
        rank: typeof node.attrs.rank === "string" ? node.attrs.rank : "a1",
      });
    }
    openDocument(blockId);
  };

  const handleSelectLayout = (nextLayout: CardLayoutStyle) => {
    if (!isEditable) return;
    updateAttributes({ cardLayout: nextLayout });
    if (parentId && blockId) {
      useAppStore
        .getState()
        .updateBlockStyle(parentId, blockId, { cardLayout: nextLayout });
    }
  };

  const surfaceBg =
    theme === "dark" ? themePreset.surfaceDark : themePreset.surfaceLight;
  const coverGradient =
    theme === "dark"
      ? themePreset.coverGradientDark
      : themePreset.coverGradientLight;

  const hoverControls = (
    <div
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="flex items-center gap-1"
    >
      {isEditable && (
        <>
          <CardStylePopover
            currentTheme={cardThemeId}
            currentColor={colorId}
            currentIcon={icon}
            currentLayout={cardLayout}
            onSelectTheme={(nextTheme) => {
              if (parentId && blockId) {
                updateCardAppearance(parentId, blockId, {
                  cardTheme: nextTheme,
                });
              } else {
                updateAttributes({ cardTheme: nextTheme });
              }
            }}
            onSelectColor={(nextColor) => {
              if (parentId && blockId) {
                updateCardAppearance(parentId, blockId, {
                  color: nextColor,
                });
              } else {
                updateAttributes({ color: nextColor });
              }
            }}
            onSelectIcon={(nextIcon) => {
              if (parentId && blockId) {
                updateCardAppearance(parentId, blockId, {
                  icon: nextIcon,
                });
              } else {
                updateAttributes({ icon: nextIcon });
              }
            }}
            onSelectLayout={handleSelectLayout}
          />

          <button
            type="button"
            aria-label={`删除子卡片 ${title}`}
            title="删除卡片"
            onClick={() => deleteNode()}
            className="flex h-6.5 w-6.5 items-center justify-center rounded-full bg-white/65 text-black/60 opacity-0 backdrop-blur-md transition-all hover:bg-rose-500 hover:text-white group-hover/card:opacity-100 dark:bg-black/40 dark:text-white/70 dark:hover:bg-rose-500"
          >
            <Trash2 aria-hidden="true" className="h-3 w-3" />
          </button>
        </>
      )}

      <span
        aria-hidden="true"
        className="flex h-6.5 w-6.5 items-center justify-center rounded-full bg-white/75 text-black/75 shadow-2xs backdrop-blur-md transition-transform group-hover/card:translate-x-0.5 group-hover/card:-translate-y-0.5 dark:bg-black/45 dark:text-white/85"
      >
        <ArrowUpRight className="h-3.5 w-3.5" />
      </span>
    </div>
  );

  return (
    <NodeViewWrapper
      data-craft-card-block="true"
      data-card-layout={cardLayout}
      className="craft-card-nodeview relative z-0 my-3.5 select-none"
    >
      <motion.div
        layoutId={blockId ? `card-${blockId}` : undefined}
        layout="position"
        whileHover={{ y: -2 }}
        transition={CRAFT_SPRING}
        onClick={handleOpenCardSubpage}
        role="button"
        tabIndex={0}
        data-card-layout={cardLayout}
        aria-label={`打开子页面卡片：${title}`}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleOpenCardSubpage();
          }
        }}
        style={{
          backgroundColor: cardLayout === "subtle" ? undefined : surfaceBg,
        }}
        className={`group/card relative overflow-hidden transition-shadow ${
          cardLayout === "subtle"
            ? "rounded-[12px] border border-black/[0.055] bg-black/[0.018] px-3.5 py-2.5 hover:bg-black/[0.03] dark:border-white/[0.08] dark:bg-white/[0.03] dark:hover:bg-white/[0.05]"
            : "rounded-[16px] border border-black/[0.065] shadow-[var(--shadow-card)] hover:shadow-[var(--shadow-card-hover)] dark:border-white/[0.09]"
        } ${
          selected
            ? "ring-2 ring-[var(--craft-accent)] ring-offset-2 ring-offset-transparent"
            : ""
        }`}
      >
        {cardLayout === "subtle" ? (
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[14px]">
                {icon}
              </span>
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                  {title}
                </div>
                {secondaryText && (
                  <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                    {secondaryText}
                  </div>
                )}
              </div>
              {childCount > 0 && (
                <span className="shrink-0 rounded-full bg-black/[0.04] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] dark:bg-white/[0.07]">
                  {childCount} 块
                </span>
              )}
            </div>
            {hoverControls}
          </div>
        ) : cardLayout === "small-right" || cardLayout === "mini-right" ? (
          <div className="flex items-stretch justify-between gap-3 p-3.5">
            <div className="flex min-w-0 flex-1 flex-col justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.045] px-2 py-0.5 font-craft-sans text-[10px] font-semibold text-[var(--text-muted)] dark:bg-white/[0.07]">
                    <Layers aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>{badge}</span>
                    {childCount > 0 && <span>· {childCount} 块</span>}
                  </span>
                </div>
                <div className="mt-1.5 truncate text-[15px] font-semibold text-[var(--text-primary)]">
                  {title}
                </div>
                {cardLayout === "small-right" && secondaryText && (
                  <p className="mt-0.5 line-clamp-2 text-[12px] text-[var(--text-secondary)]">
                    {secondaryText}
                  </p>
                )}
              </div>

              {cardLayout === "small-right" && previewBlocks[0] && (
                <div className="mt-2 truncate opacity-80">
                  {renderPreviewLine(previewBlocks[0], 0)}
                </div>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <div
                style={{ background: coverGradient }}
                className={`flex flex-col items-center justify-center rounded-[11px] border border-black/[0.06] dark:border-white/[0.08] ${
                  cardLayout === "small-right"
                    ? "h-[88px] w-[106px]"
                    : "h-[52px] w-[62px]"
                }`}
              >
                <span
                  className={
                    cardLayout === "small-right" ? "text-[26px]" : "text-[20px]"
                  }
                >
                  {icon}
                </span>
              </div>
              {hoverControls}
            </div>
          </div>
        ) : (
          <>
            {/* Wide / Large Vertical Card Layouts */}
            {themePreset.hasCoverBand ? (
              <div
                style={{ background: coverGradient }}
                className={`relative flex items-center justify-between border-b border-black/[0.045] px-4 dark:border-white/[0.07] ${
                  cardLayout === "large" ? "h-[84px]" : "h-[48px]"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`flex items-center justify-center rounded-[9px] border border-black/[0.06] bg-white/75 shadow-2xs backdrop-blur-md dark:border-white/[0.1] dark:bg-black/40 ${
                      cardLayout === "large"
                        ? "h-10 w-10 text-[19px]"
                        : "h-7 w-7 text-[15px]"
                    }`}
                  >
                    {icon}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/65 px-2.5 py-0.5 font-craft-sans text-[10.5px] font-semibold tracking-wide text-black/75 backdrop-blur-md dark:bg-black/40 dark:text-white/80">
                    <Layers aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>{badge}</span>
                    {childCount > 0 && (
                      <span className="opacity-65">· {childCount} 块</span>
                    )}
                  </span>
                </div>

                {hoverControls}
              </div>
            ) : (
              <div className="flex items-center justify-between px-4 pt-3.5 pb-1">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] bg-black/[0.025] text-[15px] dark:bg-white/[0.05]">
                    {icon}
                  </span>
                  <span
                    style={{ color: colorToken.stripe }}
                    className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2 py-0.5 font-craft-sans text-[10.5px] font-semibold tracking-wide dark:bg-white/[0.07]"
                  >
                    <Layers aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>{badge}</span>
                    {childCount > 0 && (
                      <span className="opacity-65">· {childCount} 块</span>
                    )}
                  </span>
                </div>

                {hoverControls}
              </div>
            )}

            <div className="px-4 pt-3 pb-3.5 text-[var(--text-primary)]">
              <div className="flex items-baseline justify-between gap-3">
                <div
                  className={`font-semibold leading-[1.35] tracking-[-0.012em] ${
                    cardLayout === "large" ? "text-[18px]" : "text-[16px]"
                  }`}
                >
                  {title}
                </div>
              </div>

              {secondaryText && (
                <p className="mt-1 line-clamp-1 text-[12.5px] text-[var(--text-secondary)]">
                  {secondaryText}
                </p>
              )}

              {previewBlocks.length > 0 && (
                <div className="mt-2.5 space-y-1.5 rounded-[10px] border border-black/[0.045] bg-black/[0.018] px-3 py-2 text-[var(--text-primary)] dark:border-white/[0.06] dark:bg-white/[0.03]">
                  {previewBlocks.map((blk, idx) => renderPreviewLine(blk, idx))}
                </div>
              )}
            </div>

            {!themePreset.hasCoverBand && colorId !== "default" && (
              <span
                aria-hidden="true"
                style={{ backgroundColor: colorToken.stripe }}
                className="absolute bottom-3 left-0 top-3 w-[3px] rounded-r-full"
              />
            )}
          </>
        )}
      </motion.div>
    </NodeViewWrapper>
  );
}

interface CardStylePopoverProps {
  currentTheme: CardCoverTheme;
  currentColor: BlockColorId;
  currentIcon: string;
  currentLayout: CardLayoutStyle;
  onSelectTheme: (theme: CardCoverTheme) => void;
  onSelectColor: (color: BlockColorId) => void;
  onSelectIcon: (icon: string) => void;
  onSelectLayout: (layout: CardLayoutStyle) => void;
}

function CardStylePopover({
  currentTheme,
  currentColor,
  currentIcon,
  currentLayout,
  onSelectTheme,
  onSelectColor,
  onSelectIcon,
  onSelectLayout,
}: CardStylePopoverProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="定制卡片封面与布局"
          title="定制卡片封面、布局与颜色"
          onMouseDown={(e) => e.preventDefault()}
          className="flex h-6.5 w-6.5 items-center justify-center rounded-full bg-white/65 text-black/65 opacity-0 backdrop-blur-md transition-all hover:bg-white hover:text-[var(--craft-accent)] group-hover/card:opacity-100 data-[state=open]:opacity-100 dark:bg-black/40 dark:text-white/75 dark:hover:bg-black/70"
        >
          <Palette aria-hidden="true" className="h-3.5 w-3.5" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          onClick={(e) => e.stopPropagation()}
          className="z-50 w-[252px] rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-3 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
        >
          <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
            卡片布局 · Layout
          </div>
          <div className="grid grid-cols-5 gap-1">
            {CARD_LAYOUT_OPTIONS.map((opt) => {
              const active = currentLayout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onSelectLayout(opt.id)}
                  className={`rounded-[7px] border px-1 py-1 text-[10.5px] font-medium transition-colors ${
                    active
                      ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="my-2.5 h-[1px] bg-[var(--border-subtle)]" />

          <div className="mb-2 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
            卡片封面风格 · Card Cover
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {(Object.keys(CARD_COVER_THEMES) as CardCoverTheme[]).map(
              (themeId) => {
                const item = CARD_COVER_THEMES[themeId];
                const active = currentTheme === themeId;
                return (
                  <motion.button
                    key={themeId}
                    type="button"
                    whileTap={{ scale: 0.97 }}
                    transition={CRAFT_SNAPPY_SPRING}
                    onClick={() => onSelectTheme(themeId)}
                    className={`flex items-center gap-2 rounded-[8px] border px-2 py-1.5 text-left text-[11.5px] font-medium transition-colors ${
                      active
                        ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-full border border-black/10 dark:border-white/15"
                      style={{
                        background: item.hasCoverBand
                          ? item.coverGradientLight
                          : item.swatch,
                      }}
                    />
                    <span className="truncate">{item.label}</span>
                  </motion.button>
                );
              }
            )}
          </div>

          <div className="my-2.5 h-[1px] bg-[var(--border-subtle)]" />

          <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
            卡片图标 · Icon
          </div>
          <div className="grid grid-cols-8 gap-1">
            {CARD_QUICK_ICONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => onSelectIcon(emoji)}
                className={`flex h-6.5 w-6.5 items-center justify-center rounded-[6px] text-[14px] transition-colors ${
                  currentIcon === emoji
                    ? "bg-[var(--craft-accent-soft)] ring-1 ring-[var(--craft-accent)]"
                    : "hover:bg-[var(--bg-control-hover)]"
                }`}
              >
                {emoji}
              </button>
            ))}
          </div>

          <div className="my-2.5 h-[1px] bg-[var(--border-subtle)]" />

          <div className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
            强调色 · Accent
          </div>
          <div className="flex items-center justify-between px-0.5">
            {(Object.keys(BLOCK_COLOR_TOKENS) as BlockColorId[]).map((cid) => {
              const tk = BLOCK_COLOR_TOKENS[cid];
              const active = currentColor === cid;
              return (
                <button
                  key={cid}
                  type="button"
                  aria-label={`强调色 ${tk.label}`}
                  onClick={() => onSelectColor(cid)}
                  style={{ backgroundColor: tk.dot }}
                  className={`flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-110 ${
                    active
                      ? "ring-2 ring-[var(--craft-accent)] ring-offset-2 ring-offset-[var(--bg-elevated)]"
                      : "opacity-80 hover:opacity-100"
                  }`}
                >
                  {active && (
                    <Check
                      aria-hidden="true"
                      className="h-3 w-3 text-white stroke-[2.8]"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export const CraftCardBlock = Node.create({
  name: "craftCard",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      title: { default: "新建灵感子卡片" },
      secondaryText: {
        default: "点击展开子页面画布，收纳延伸思考与结构化细节",
      },
      icon: { default: "🗂️" },
      cardBadge: { default: "Subpage Card" },
      cardTheme: { default: "sunset" },
      cardLayout: {
        default: "wide" satisfies CardLayoutStyle,
        parseHTML: (element) =>
          coerceCardLayoutValue(element.getAttribute("data-card-layout")),
        renderHTML: (attributes) => ({
          "data-card-layout": coerceCardLayoutValue(attributes.cardLayout),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-craft-card-block="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-craft-card-block": "true" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftCardView);
  },

  addKeyboardShortcuts() {
    return {
      "Mod-Shift-g": () => {
        if (!this.editor.isEditable) return false;
        const state = useAppStore.getState();
        if (!state.activeDocumentId) return false;
        const convertedId = state.convertBlockToCard(
          state.activeDocumentId,
          state.selectedBlockId,
          false
        );
        return Boolean(convertedId);
      },
    };
  },
});
