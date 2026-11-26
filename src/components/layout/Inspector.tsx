import * as Switch from "@radix-ui/react-switch";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowUpRight,
  Check,
  CheckSquare,
  Layers,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  Palette,
  Quote,
  Square,
  Type,
} from "lucide-react";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  BLOCK_COLOR_TOKENS,
  CARD_COVER_THEMES,
  FONT_FAMILY_OPTIONS,
  PAGE_BACKDROP_PRESETS,
  TEXT_HIERARCHY_OPTIONS,
} from "@/lib/stylePresets";
import { toggleNativeWindowMaximize } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type {
  BlockAlignment,
  BlockColorId,
  BlockDecoration,
  BlockType,
  CardCoverTheme,
  ListStyleType,
  PageBackdropId,
} from "@/types/block";

const BLOCK_TYPE_LABELS: Record<BlockType, string> = {
  page: "页面",
  card: "子卡片",
  heading: "标题块",
  text: "正文块",
  todo: "待办项",
  bullet: "无序列表",
  numbered: "有序列表",
  quote: "引用块",
  code: "代码块",
  callout: "提示框",
  image: "图片块",
  divider: "分割线",
};

export function Inspector() {
  const theme = useAppStore((s) => s.theme);
  const isInspectorOpen = useAppStore((s) => s.isInspectorOpen);
  const documents = useAppStore((s) => s.documents);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const selectedBlockId = useAppStore((s) => s.selectedBlockId);
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const updatePageStyle = useAppStore((s) => s.updatePageStyle);
  const updateBlockStyle = useAppStore((s) => s.updateBlockStyle);
  const convertBlockToCard = useAppStore((s) => s.convertBlockToCard);
  const updateCardAppearance = useAppStore((s) => s.updateCardAppearance);
  const openDocument = useAppStore((s) => s.openDocument);

  const activeDoc =
    documents.find((d) => d.id === activeDocumentId) ?? documents[0];
  const selectedBlock =
    activeDoc?.blocks.find((b) => b.id === selectedBlockId) ??
    activeDoc?.blocks[0] ??
    null;

  return (
    <AnimatePresence initial={false}>
      {isInspectorOpen && activeDoc && (
        <motion.aside
          key="craft-right-inspector"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 276, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={CRAFT_SPRING}
          className="relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-inspector)] select-none"
        >
          <div className="flex h-full w-[276px] flex-col">
            {/* Top Drag Header aligned with 52px Titlebar */}
            <div
              data-tauri-drag-region
              onDoubleClick={() => void toggleNativeWindowMaximize()}
              className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4"
            >
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                <Palette
                  aria-hidden="true"
                  className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                />
                <span>样式与排版</span>
              </div>
              <span className="rounded-full bg-[var(--bg-control)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                Inspector
              </span>
            </div>

            {viewMode === "grid" && (
              <div className="mx-3.5 mt-3 rounded-[10px] border border-[var(--craft-accent-border)] bg-[var(--craft-accent-soft)] p-2.5 text-[11.5px] text-[var(--text-secondary)]">
                <div className="font-medium text-[var(--text-primary)]">
                  当前处于卡片墙预览
                </div>
                <p className="mt-0.5 leading-relaxed opacity-85">
                  以下修改将同步应用到当前选中文档卡片，也可切换至文档页查看完整排版效果。
                </p>
                <button
                  type="button"
                  onClick={() => setViewMode("document")}
                  className="mt-2 rounded-[6px] bg-[var(--craft-accent)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--craft-accent-hover)]"
                >
                  打开文档编辑页 →
                </button>
              </div>
            )}

            {/* Scrollable Controls */}
            <div className="craft-scroll flex-1 space-y-6 overflow-y-auto px-4 py-4">
              {/* SECTION 1: PAGE STYLE */}
              <section>
                <div className="mb-2.5 flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                    Page Style · 页面样式
                  </h3>
                  <span className="max-w-[110px] truncate text-[11px] text-[var(--text-muted)]">
                    {activeDoc.icon} {activeDoc.title}
                  </span>
                </div>

                {/* 1.1 Font Family Cards (Sans / Serif / Mono) */}
                <div className="grid grid-cols-3 gap-1.5">
                  {FONT_FAMILY_OPTIONS.map((font) => {
                    const active = activeDoc.pageStyle.fontFamily === font.id;
                    return (
                      <button
                        key={font.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          updatePageStyle(activeDoc.id, {
                            fontFamily: font.id,
                          })
                        }
                        className={`relative flex flex-col items-center rounded-[10px] border px-2 py-2.5 transition-colors ${
                          active
                            ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--text-primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                        }`}
                      >
                        <span
                          className={`text-[19px] font-semibold leading-none ${font.cssClass}`}
                        >
                          Ag
                        </span>
                        <span className="mt-1.5 text-[11.5px] font-medium">
                          {font.label}
                        </span>
                        <span className="text-[9.5px] text-[var(--text-muted)]">
                          {font.sublabel}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* 1.2 Page Backdrop Swatches */}
                <div className="mt-4">
                  <div className="mb-2 flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-secondary)]">
                      纸张背景色
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {
                        PAGE_BACKDROP_PRESETS[activeDoc.pageStyle.backdrop]
                          .label
                      }
                    </span>
                  </div>
                  <div className="grid grid-cols-6 gap-2">
                    {(
                      Object.keys(PAGE_BACKDROP_PRESETS) as PageBackdropId[]
                    ).map((backdropId) => {
                      const preset = PAGE_BACKDROP_PRESETS[backdropId];
                      const active =
                        activeDoc.pageStyle.backdrop === backdropId;
                      const swatch =
                        theme === "dark"
                          ? preset.swatchDark
                          : preset.swatchLight;
                      return (
                        <button
                          key={backdropId}
                          type="button"
                          aria-label={`纸张背景色：${preset.label}`}
                          title={preset.label}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() =>
                            updatePageStyle(activeDoc.id, {
                              backdrop: backdropId,
                            })
                          }
                          style={{ backgroundColor: swatch }}
                          className={`flex h-8 w-full items-center justify-center rounded-full border transition-transform hover:scale-105 ${
                            active
                              ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/30"
                              : "border-black/15 dark:border-white/20"
                          }`}
                        >
                          {active && (
                            <Check
                              aria-hidden="true"
                              className="h-3.5 w-3.5 text-[var(--craft-accent)] stroke-[2.6]"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 1.3 Page Width Control */}
                <div className="mt-4">
                  <div className="mb-2 text-[12px] text-[var(--text-secondary)]">
                    页面版心宽度
                  </div>
                  <div className="grid grid-cols-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                    {(
                      [
                        {
                          id: "standard",
                          label: "标准 (720px)",
                          icon: Minimize2,
                        },
                        { id: "wide", label: "宽屏 (960px)", icon: Maximize2 },
                      ] as const
                    ).map((opt) => {
                      const Icon = opt.icon;
                      const active = activeDoc.pageStyle.pageWidth === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() =>
                            updatePageStyle(activeDoc.id, {
                              pageWidth: opt.id,
                            })
                          }
                          className={`relative flex h-[28px] items-center justify-center gap-1.5 rounded-[7px] text-[11.5px] font-medium ${
                            active
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                          }`}
                        >
                          {active && (
                            <motion.div
                              layoutId="inspector-width-pill"
                              transition={CRAFT_SNAPPY_SPRING}
                              className="absolute inset-0 rounded-[7px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                            />
                          )}
                          <Icon
                            aria-hidden="true"
                            className="relative z-10 h-3 w-3"
                          />
                          <span className="relative z-10">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 1.4 Page Chrome Switches */}
                <div className="mt-3.5 space-y-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3">
                  <InspectorSwitchRow
                    label="顶部流体封面带"
                    checked={activeDoc.pageStyle.showCoverBand}
                    onCheckedChange={(val) =>
                      updatePageStyle(activeDoc.id, { showCoverBand: val })
                    }
                  />
                  <div className="h-[1px] bg-[var(--border-subtle)]" />
                  <InspectorSwitchRow
                    label="显示副标题与时间"
                    checked={activeDoc.pageStyle.showSubtitleMeta}
                    onCheckedChange={(val) =>
                      updatePageStyle(activeDoc.id, { showSubtitleMeta: val })
                    }
                  />
                </div>
              </section>

              <div className="h-[1px] bg-[var(--border-subtle)]" />

              {/* SECTION 2: ACTIVE BLOCK FORMAT (Live Bidirectional Sync with TipTap) */}
              {selectedBlock && (
                <section>
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                      <Type aria-hidden="true" className="h-3 w-3" />
                      <span>Active Block · 当前块</span>
                    </h3>
                    <div className="flex items-center gap-1">
                      <span className="rounded-full bg-[var(--craft-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--craft-accent)]">
                        {BLOCK_TYPE_LABELS[selectedBlock.type]}
                      </span>
                      <span className="font-craft-mono text-[10px] text-[var(--text-muted)]">
                        #{selectedBlock.rank}
                      </span>
                    </div>
                  </div>

                  {/* Craft Soul Feature: Block <-> Card Controls */}
                  {selectedBlock.type === "card" ? (
                    <div className="mb-4 rounded-[11px] border border-amber-500/25 bg-amber-500/[0.06] p-3 dark:border-amber-400/25 dark:bg-amber-400/[0.08]">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                          <Layers
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-amber-500"
                          />
                          <span>子页面卡片封面</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => openDocument(selectedBlock.id)}
                          className="inline-flex items-center gap-1 rounded-[7px] bg-[var(--craft-accent)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--craft-accent-hover)]"
                        >
                          <span>展开子页面</span>
                          <ArrowUpRight aria-hidden="true" className="h-3 w-3" />
                        </button>
                      </div>

                      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                        {(Object.keys(CARD_COVER_THEMES) as CardCoverTheme[]).map(
                          (themeKey) => {
                            const preset = CARD_COVER_THEMES[themeKey];
                            const currentCardTheme =
                              selectedBlock.content.cardTheme ?? "sunset";
                            const active = currentCardTheme === themeKey;
                            return (
                              <button
                                key={themeKey}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() =>
                                  updateCardAppearance(
                                    activeDoc.id,
                                    selectedBlock.id,
                                    { cardTheme: themeKey }
                                  )
                                }
                                className={`flex items-center gap-1.5 rounded-[8px] border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                                  active
                                    ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                                }`}
                              >
                                <span
                                  className="h-3 w-3 shrink-0 rounded-full border border-black/10 dark:border-white/15"
                                  style={{
                                    background: preset.hasCoverBand
                                      ? preset.coverGradientLight
                                      : preset.swatch,
                                  }}
                                />
                                <span className="truncate">{preset.label}</span>
                              </button>
                            );
                          }
                        )}
                      </div>
                    </div>
                  ) : (
                    selectedBlock.type !== "divider" &&
                    selectedBlock.type !== "image" && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          convertBlockToCard(
                            activeDoc.id,
                            selectedBlock.id,
                            false
                          )
                        }
                        className="mb-3.5 flex h-[34px] w-full items-center justify-between rounded-[9px] border border-amber-500/25 bg-amber-500/[0.08] px-3 text-[12px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/[0.15] dark:border-amber-400/25 dark:bg-amber-400/[0.11] dark:text-amber-300"
                      >
                        <span className="flex items-center gap-1.5">
                          <Layers aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>将当前块转为卡片 (Card)</span>
                        </span>
                        <kbd className="font-craft-mono text-[10px] opacity-75">
                          ⌘⇧G
                        </kbd>
                      </button>
                    )
                  )}

                  {/* 2.1 Typography Hierarchy Grid */}
                  <div className="grid grid-cols-3 gap-1.5">
                    {TEXT_HIERARCHY_OPTIONS.map((item) => {
                      const active =
                        selectedBlock.style.hierarchy === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() =>
                            updateBlockStyle(activeDoc.id, selectedBlock.id, {
                              hierarchy: item.id,
                            })
                          }
                          className={`flex h-[32px] items-center justify-between rounded-[8px] border px-2.5 text-[11.5px] transition-colors ${
                            active
                              ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] font-semibold text-[var(--craft-accent)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                          }`}
                        >
                          <span>{item.label}</span>
                          <span className="font-craft-mono text-[10px] opacity-60">
                            {item.shortLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* 2.2 Craft Signature Block Decorations (None / Focus / Block) */}
                  <div className="mt-4">
                    <div className="mb-2 text-[12px] text-[var(--text-secondary)]">
                      块级视觉装饰（Craft Decorations）
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          {
                            id: "focus",
                            label: "Focus 竖线",
                            icon: Quote,
                          },
                          {
                            id: "block",
                            label: "Block 底色卡",
                            icon: Square,
                          },
                        ] as const
                      ).map((dec) => {
                        const Icon = dec.icon;
                        const active =
                          selectedBlock.style.decoration === dec.id;
                        return (
                          <button
                            key={dec.id}
                            type="button"
                            aria-pressed={active}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              const next: BlockDecoration = active
                                ? "none"
                                : dec.id;
                              updateBlockStyle(
                                activeDoc.id,
                                selectedBlock.id,
                                { decoration: next }
                              );
                            }}
                            className={`flex h-[34px] items-center justify-center gap-1.5 rounded-[9px] border text-[12px] font-medium transition-colors ${
                              active
                                ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                            }`}
                          >
                            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>{dec.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 2.3 List Style & Alignment */}
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <div>
                      <div className="mb-1.5 text-[11.5px] text-[var(--text-secondary)]">
                        对齐方式
                      </div>
                      <div className="flex h-[30px] items-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                        {(
                          [
                            { id: "left", label: "左对齐", icon: AlignLeft },
                            {
                              id: "center",
                              label: "居中对齐",
                              icon: AlignCenter,
                            },
                            { id: "right", label: "右对齐", icon: AlignRight },
                            {
                              id: "justify",
                              label: "两端对齐",
                              icon: AlignJustify,
                            },
                          ] as Array<{
                            id: BlockAlignment;
                            label: string;
                            icon: typeof AlignLeft;
                          }>
                        ).map((al) => {
                          const Icon = al.icon;
                          const active = selectedBlock.style.align === al.id;
                          return (
                            <button
                              key={al.id}
                              type="button"
                              aria-label={al.label}
                              aria-pressed={active}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() =>
                                updateBlockStyle(
                                  activeDoc.id,
                                  selectedBlock.id,
                                  { align: al.id }
                                )
                              }
                              className={`flex h-full flex-1 items-center justify-center rounded-[6px] ${
                                active
                                  ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Icon
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="mb-1.5 text-[11.5px] text-[var(--text-secondary)]">
                        列表标记
                      </div>
                      <div className="flex h-[30px] items-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                        {(
                          [
                            { id: "bullet", label: "无序列表", icon: List },
                            {
                              id: "numbered",
                              label: "有序列表",
                              icon: ListOrdered,
                            },
                            {
                              id: "todo",
                              label: "待办列表",
                              icon: CheckSquare,
                            },
                          ] as Array<{
                            id: ListStyleType;
                            label: string;
                            icon: typeof List;
                          }>
                        ).map((ls) => {
                          const Icon = ls.icon;
                          const active =
                            selectedBlock.style.listStyle === ls.id;
                          return (
                            <button
                              key={ls.id}
                              type="button"
                              aria-label={ls.label}
                              aria-pressed={active}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() =>
                                updateBlockStyle(
                                  activeDoc.id,
                                  selectedBlock.id,
                                  {
                                    listStyle: active ? "none" : ls.id,
                                  }
                                )
                              }
                              className={`flex h-full flex-1 items-center justify-center rounded-[6px] ${
                                active
                                  ? "bg-[var(--bg-segment-active)] text-[var(--craft-accent)] shadow-[var(--shadow-xs)]"
                                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Icon
                                aria-hidden="true"
                                className="h-3.5 w-3.5"
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* 2.4 Semantic Block Color Dots */}
                  <div className="mt-4">
                    <div className="mb-2 flex items-center justify-between text-[12px]">
                      <span className="text-[var(--text-secondary)]">
                        块强调色与装饰色
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {BLOCK_COLOR_TOKENS[selectedBlock.style.color].label}
                      </span>
                    </div>
                    <div className="flex items-center justify-between rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2">
                      {(Object.keys(BLOCK_COLOR_TOKENS) as BlockColorId[]).map(
                        (colorId) => {
                          const token = BLOCK_COLOR_TOKENS[colorId];
                          const active = selectedBlock.style.color === colorId;
                          return (
                            <button
                              key={colorId}
                              type="button"
                              aria-label={`块强调色：${token.label}`}
                              title={token.label}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() =>
                                updateBlockStyle(
                                  activeDoc.id,
                                  selectedBlock.id,
                                  { color: colorId }
                                )
                              }
                              style={{ backgroundColor: token.dot }}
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
                        }
                      )}
                    </div>
                  </div>
                </section>
              )}
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}

interface InspectorSwitchRowProps {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function InspectorSwitchRow({
  label,
  checked,
  onCheckedChange,
}: InspectorSwitchRowProps) {
  return (
    <label className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
      <span>{label}</span>
      <Switch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="relative h-[20px] w-[34px] rounded-full bg-black/15 transition-colors data-[state=checked]:bg-[var(--craft-accent)] dark:bg-white/20"
      >
        <Switch.Thumb className="block h-[16px] w-[16px] translate-x-[2px] rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-[16px]" />
      </Switch.Root>
    </label>
  );
}
