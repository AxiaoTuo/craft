import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Keyboard,
  LayoutTemplate,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import * as ReactDOM from "react-dom";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { DEFAULT_APP_SETTINGS } from "@/lib/persistence";
import {
  ACCENT_COLOR_PALETTE,
  BLOCK_SPACING_OPTIONS,
  FONT_FAMILY_OPTIONS,
  applyAppSettingsToDocument,
} from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type {
  AppSettingsDto,
  CompletedTaskStyle,
  PageWidthStyle,
  SettingsThemeMode,
} from "@/types/block";

export type AppModalKind = "settings" | "shortcuts";

interface ModalCoordinatorState {
  hosts: Record<AppModalKind, string[]>;
  activeModal: AppModalKind | null;
}

const modalCoordinator: ModalCoordinatorState = {
  hosts: {
    settings: [],
    shortcuts: [],
  },
  activeModal: null,
};

const coordinatorListeners = new Set<() => void>();

function notifyModalCoordinator(sync = false): void {
  const run = () => {
    for (const listener of coordinatorListeners) {
      listener();
    }
  };
  if (sync) {
    const maybeFlushSync = (
      ReactDOM as unknown as { flushSync?: (fn: () => void) => void }
    ).flushSync;
    if (typeof maybeFlushSync === "function") {
      try {
        maybeFlushSync(run);
        return;
      } catch {
        // Fallback if invoked inside an active React render cycle
      }
    }
  }
  run();
}

export function subscribeModalCoordinator(listener: () => void): () => void {
  coordinatorListeners.add(listener);
  return () => {
    coordinatorListeners.delete(listener);
  };
}

export function registerModalHost(
  kind: AppModalKind,
  hostId: string
): () => void {
  const list = modalCoordinator.hosts[kind];
  if (!list.includes(hostId)) {
    list.push(hostId);
    notifyModalCoordinator();
  }
  return () => {
    const idx = modalCoordinator.hosts[kind].indexOf(hostId);
    if (idx >= 0) {
      modalCoordinator.hosts[kind].splice(idx, 1);
      notifyModalCoordinator();
    }
  };
}

export function isPrimaryModalHost(
  kind: AppModalKind,
  hostId: string
): boolean {
  return modalCoordinator.hosts[kind][0] === hostId;
}

export function openAppModal(kind: AppModalKind): void {
  if (modalCoordinator.activeModal === kind) return;
  modalCoordinator.activeModal = kind;
  notifyModalCoordinator(true);
}

export function closeAppModal(kind?: AppModalKind): void {
  if (kind && modalCoordinator.activeModal !== kind) return;
  if (modalCoordinator.activeModal === null) return;
  modalCoordinator.activeModal = null;
  notifyModalCoordinator(true);
}

export function getActiveModalState(): AppModalKind | null {
  return modalCoordinator.activeModal;
}

export function getRegisteredHostCount(kind: AppModalKind): number {
  return modalCoordinator.hosts[kind].length;
}

export function resetModalCoordinatorForTests(): void {
  modalCoordinator.hosts.settings = [];
  modalCoordinator.hosts.shortcuts = [];
  modalCoordinator.activeModal = null;
  coordinatorListeners.clear();
}

export function useCoordinatedModalHost(kind: AppModalKind): {
  isPrimary: boolean;
  isOpen: boolean;
  isSwitchingOut: boolean;
  open: () => void;
  close: () => void;
  setOpen: (next: boolean) => void;
} {
  const hostId = useId();
  const [, setVersion] = useState(0);

  useEffect(() => {
    const unsub = subscribeModalCoordinator(() => {
      setVersion((v) => v + 1);
    });
    const unregister = registerModalHost(kind, hostId);
    return () => {
      unregister();
      unsub();
    };
  }, [hostId, kind]);

  const isPrimary = isPrimaryModalHost(kind, hostId);
  const isOpen = isPrimary && modalCoordinator.activeModal === kind;
  const isSwitchingOut =
    isPrimary &&
    modalCoordinator.activeModal !== null &&
    modalCoordinator.activeModal !== kind;

  useEffect(() => {
    if (!isPrimary || typeof window === "undefined") return;
    const onOpenModal = (e: Event) => {
      const detail = (e as CustomEvent<{ modal?: string }>).detail;
      if (detail?.modal === kind) {
        openAppModal(kind);
      }
    };
    window.addEventListener("xtcraft:open-modal", onOpenModal);
    return () => window.removeEventListener("xtcraft:open-modal", onOpenModal);
  }, [isPrimary, kind]);

  return {
    isPrimary,
    isOpen,
    isSwitchingOut,
    open: () => openAppModal(kind),
    close: () => closeAppModal(kind),
    setOpen: (next: boolean) => {
      if (next) openAppModal(kind);
      else closeAppModal(kind);
    },
  };
}

export type SettingsTabId = "appearance" | "editor" | "workspace";

export const SETTINGS_TABS: Array<{
  id: SettingsTabId;
  label: string;
}> = [
  { id: "appearance", label: "外观与主题" },
  { id: "editor", label: "默认排版" },
  { id: "workspace", label: "工作区与日常" },
];

export const SETTINGS_ACCENT_SWATCHES = ACCENT_COLOR_PALETTE;

export function normalizeCustomAccentHex(raw: string): string | null {
  const trimmed = raw.trim();
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (!/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(withHash)) {
    return null;
  }
  return withHash.toUpperCase();
}

export function getResetSettingsPatch(
  current: AppSettingsDto
): Partial<AppSettingsDto> {
  return {
    theme: DEFAULT_APP_SETTINGS.theme,
    accentColor: DEFAULT_APP_SETTINGS.accentColor,
    defaultFont: DEFAULT_APP_SETTINGS.defaultFont,
    defaultPageWidth: DEFAULT_APP_SETTINGS.defaultPageWidth,
    blockSpacing: DEFAULT_APP_SETTINGS.blockSpacing,
    completedTaskStyle: DEFAULT_APP_SETTINGS.completedTaskStyle,
    showShortcutHints: DEFAULT_APP_SETTINGS.showShortcutHints,
    dailyNoteTemplateId: DEFAULT_APP_SETTINGS.dailyNoteTemplateId,
    isSidebarOpen: current.isSidebarOpen,
    isInspectorOpen: current.isInspectorOpen,
    expandedFolderIds: { ...current.expandedFolderIds },
  };
}

export function SettingsModal() {
  const { isPrimary, isOpen, isSwitchingOut, setOpen } =
    useCoordinatedModalHost("settings");

  const theme = useAppStore((s) => s.theme);
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const templates = useAppStore((s) => s.templates);
  const loadTemplates = useAppStore((s) => s.loadTemplates);
  const showToast = useAppStore((s) => s.showToast);

  const [activeTab, setActiveTab] = useState<SettingsTabId>("appearance");
  const [customHex, setCustomHex] = useState(appSettings.accentColor);

  useEffect(() => {
    setCustomHex(appSettings.accentColor);
  }, [appSettings.accentColor]);

  // Keep document CSS vars & shortcut hint attribute synchronized on primary host
  useEffect(() => {
    if (!isPrimary) return;
    applyAppSettingsToDocument(appSettings, theme);
  }, [appSettings, isPrimary, theme]);

  // Live OS theme change listener when appSettings.theme === "system"
  useEffect(() => {
    if (!isPrimary || appSettings.theme !== "system") return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const syncOsTheme = (matches: boolean) => {
      useAppStore.setState({ theme: matches ? "dark" : "light" });
    };
    syncOsTheme(mq.matches);
    const onChange = (event: MediaQueryListEvent) => {
      syncOsTheme(event.matches);
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    return undefined;
  }, [appSettings.theme, isPrimary]);

  useEffect(() => {
    if (isPrimary && isOpen) {
      void loadTemplates(activeSpaceId);
    }
  }, [activeSpaceId, isOpen, isPrimary, loadTemplates]);

  const spaceTemplates = useMemo(
    () =>
      templates.filter(
        (tpl) => tpl.spaceId === null || tpl.spaceId === activeSpaceId
      ),
    [activeSpaceId, templates]
  );

  if (!isPrimary) return null;

  const handlePatch = (patch: Partial<AppSettingsDto>) => {
    const optimistic: AppSettingsDto = { ...appSettings, ...patch };
    applyAppSettingsToDocument(optimistic, theme);
    void updateAppSettings(patch);
  };

  const handleApplyCustomHex = () => {
    const normalized = normalizeCustomAccentHex(customHex);
    if (!normalized) {
      showToast("请输入有效的 3 位或 6 位十六进制颜色，例如 #08F 或 #0087FF");
      return;
    }
    handlePatch({ accentColor: normalized });
  };

  const handleReset = () => {
    const patch = getResetSettingsPatch(appSettings);
    const optimistic: AppSettingsDto = { ...appSettings, ...patch };
    applyAppSettingsToDocument(optimistic, "light");
    void updateAppSettings(patch);
    showToast("已恢复默认偏好设置");
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={setOpen}>
      {isSwitchingOut ? null : (
        <AnimatePresence>
          {isOpen && (
            <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0, pointerEvents: "auto" }}
                animate={{ opacity: 1, pointerEvents: "auto" }}
                exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                className="fixed inset-0 z-50 bg-black/28 backdrop-blur-[3px] dark:bg-black/55"
              />
            </Dialog.Overlay>

            <Dialog.Content asChild>
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: -10, pointerEvents: "auto" }}
                animate={{ opacity: 1, scale: 1, y: 0, pointerEvents: "auto" }}
                exit={{ opacity: 0, scale: 0.97, y: -8, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                className="pointer-events-auto fixed left-1/2 top-[9%] z-50 flex max-h-[82vh] w-[620px] max-w-[94vw] -translate-x-1/2 flex-col overflow-hidden rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                {/* Header */}
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                      <Settings aria-hidden="true" className="h-4 w-4" />
                    </div>
                    <div>
                      <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                        偏好设置 · Preferences
                      </Dialog.Title>
                      <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                        所有配置实时持久化至本地 SQLite (`app_settings`)
                      </Dialog.Description>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openAppModal("shortcuts")}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                    >
                      <Keyboard aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>快捷键速查</span>
                    </button>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭偏好设置"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <X aria-hidden="true" className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>
                </div>

                {/* Accessible Segment Tabs */}
                <div className="border-b border-[var(--border-subtle)] bg-black/[0.015] px-5 py-2.5 dark:bg-white/[0.02]">
                  <div
                    role="tablist"
                    aria-label="设置分类"
                    className="grid grid-cols-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5"
                  >
                    {SETTINGS_TABS.map((tab) => {
                      const selected = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          id={`settings-tab-${tab.id}`}
                          aria-selected={selected}
                          aria-controls={`settings-panel-${tab.id}`}
                          onClick={() => setActiveTab(tab.id)}
                          className={`relative flex h-[30px] items-center justify-center rounded-[8px] text-[12px] font-medium transition-colors ${
                            selected
                              ? "text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                          }`}
                        >
                          {selected && (
                            <motion.div
                              layoutId="settings-tab-pill"
                              transition={CRAFT_SNAPPY_SPRING}
                              className="absolute inset-0 rounded-[8px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                            />
                          )}
                          <span className="relative z-10">{tab.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Tab Panels */}
                <div className="craft-scroll flex-1 space-y-5 overflow-y-auto px-5 py-4">
                  {activeTab === "appearance" && (
                    <div
                      role="tabpanel"
                      id="settings-panel-appearance"
                      aria-labelledby="settings-tab-appearance"
                      className="space-y-5"
                    >
                      {/* Theme Mode */}
                      <section>
                        <div className="mb-2 flex items-center justify-between">
                          <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                            <Palette
                              aria-hidden="true"
                              className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                            />
                            外观模式
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            当前：
                            {appSettings.theme === "system"
                              ? `跟随系统 (${theme === "dark" ? "深色" : "浅色"})`
                              : appSettings.theme === "dark"
                                ? "深色模式"
                                : "浅色模式"}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {(
                            [
                              { id: "light", label: "浅色外观", icon: Sun },
                              { id: "dark", label: "深色外观", icon: Moon },
                              {
                                id: "system",
                                label: "跟随系统",
                                icon: Monitor,
                              },
                            ] as Array<{
                              id: SettingsThemeMode;
                              label: string;
                              icon: typeof Sun;
                            }>
                          ).map((opt) => {
                            const Icon = opt.icon;
                            const active = appSettings.theme === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => handlePatch({ theme: opt.id })}
                                className={`flex h-[42px] items-center justify-center gap-2 rounded-[10px] border text-[12.5px] font-medium transition-colors ${
                                  active
                                    ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                                }`}
                              >
                                <Icon aria-hidden="true" className="h-4 w-4" />
                                <span>{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </section>

                      {/* Accent Color */}
                      <section>
                        <div className="mb-2 flex items-center justify-between">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            主题强调色 (Accent Color)
                          </span>
                          <span className="font-craft-mono text-[11px] text-[var(--text-muted)]">
                            {appSettings.accentColor}
                          </span>
                        </div>
                        <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
                          {SETTINGS_ACCENT_SWATCHES.map((swatch) => {
                            const active =
                              appSettings.accentColor.toUpperCase() ===
                              swatch.hex.toUpperCase();
                            return (
                              <button
                                key={swatch.id}
                                type="button"
                                aria-label={swatch.label}
                                title={swatch.label}
                                onClick={() =>
                                  handlePatch({ accentColor: swatch.hex })
                                }
                                style={{ backgroundColor: swatch.hex }}
                                className={`flex h-9 w-full items-center justify-center rounded-[10px] border transition-transform hover:scale-105 ${
                                  active
                                    ? "border-white ring-2 ring-[var(--craft-accent)]"
                                    : "border-black/10 dark:border-white/15"
                                }`}
                              >
                                {active && (
                                  <Check
                                    aria-hidden="true"
                                    className="h-4 w-4 stroke-[2.8] text-white"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>

                        <div className="mt-2.5 flex items-center gap-2">
                          <input
                            type="text"
                            aria-label="自定义强调色 HEX"
                            value={customHex}
                            onChange={(e) => setCustomHex(e.target.value)}
                            placeholder="#0087FF"
                            className="craft-selectable h-[31px] w-32 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 font-craft-mono text-[12px] text-[var(--text-primary)] focus:border-[var(--craft-accent)]"
                          />
                          <button
                            type="button"
                            onClick={handleApplyCustomHex}
                            className="h-[31px] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                          >
                            应用自定义色值
                          </button>
                        </div>
                      </section>
                    </div>
                  )}

                  {activeTab === "editor" && (
                    <div
                      role="tabpanel"
                      id="settings-panel-editor"
                      aria-labelledby="settings-tab-editor"
                      className="space-y-5"
                    >
                      {/* Default Font */}
                      <section>
                        <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                          <SlidersHorizontal
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                          />
                          <span>新建文档默认字体</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          {FONT_FAMILY_OPTIONS.map((font) => {
                            const active = appSettings.defaultFont === font.id;
                            return (
                              <button
                                key={font.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  handlePatch({ defaultFont: font.id })
                                }
                                className={`flex flex-col items-center rounded-[10px] border px-2.5 py-2.5 transition-colors ${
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
                                <span className="mt-1.5 text-[12px] font-medium">
                                  {font.label}
                                </span>
                                <span className="text-[10px] text-[var(--text-muted)]">
                                  {font.sublabel}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </section>

                      {/* Default Page Width & Block Spacing */}
                      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <div className="mb-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                            默认页面宽度
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(
                              [
                                { id: "standard", label: "标准 (720px)" },
                                { id: "wide", label: "宽屏 (960px)" },
                              ] as Array<{
                                id: PageWidthStyle;
                                label: string;
                              }>
                            ).map((w) => {
                              const active =
                                appSettings.defaultPageWidth === w.id;
                              return (
                                <button
                                  key={w.id}
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() =>
                                    handlePatch({ defaultPageWidth: w.id })
                                  }
                                  className={`h-[34px] rounded-[8px] border text-[12px] font-medium ${
                                    active
                                      ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                                  }`}
                                >
                                  {w.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div>
                          <div className="mb-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                            全局块间距 (Block Spacing)
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {BLOCK_SPACING_OPTIONS.map((sp) => {
                              const active = appSettings.blockSpacing === sp.id;
                              return (
                                <button
                                  key={sp.id}
                                  type="button"
                                  aria-pressed={active}
                                  title={sp.description}
                                  onClick={() =>
                                    handlePatch({ blockSpacing: sp.id })
                                  }
                                  className={`h-[34px] rounded-[8px] border text-[11.5px] font-medium ${
                                    active
                                      ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                                  }`}
                                >
                                  {sp.id === "classic"
                                    ? "Classic 紧凑"
                                    : "Dynamic 舒展"}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </section>

                      {/* Completed Task Style */}
                      <section>
                        <div className="mb-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                          已完成待办项显示样式
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {(
                            [
                              { id: "strikethrough", label: "删除线 + 柔化" },
                              { id: "faded", label: "仅柔化弱显" },
                              { id: "none", label: "保持原样" },
                            ] as Array<{
                              id: CompletedTaskStyle;
                              label: string;
                            }>
                          ).map((st) => {
                            const active =
                              appSettings.completedTaskStyle === st.id;
                            return (
                              <button
                                key={st.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() =>
                                  handlePatch({ completedTaskStyle: st.id })
                                }
                                className={`h-[34px] rounded-[8px] border text-[12px] font-medium ${
                                  active
                                    ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                                }`}
                              >
                                {st.label}
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    </div>
                  )}

                  {activeTab === "workspace" && (
                    <div
                      role="tabpanel"
                      id="settings-panel-workspace"
                      aria-labelledby="settings-tab-workspace"
                      className="space-y-4"
                    >
                      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5">
                        <label className="flex items-center justify-between gap-3">
                          <div>
                            <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              显示快捷键提示徽章
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                              在页面底部、子页面返回条与检查器按钮上显示快捷键提示
                            </div>
                          </div>
                          <Switch.Root
                            checked={appSettings.showShortcutHints}
                            onCheckedChange={(checked) =>
                              handlePatch({ showShortcutHints: checked })
                            }
                            className="relative h-[22px] w-[38px] shrink-0 rounded-full bg-black/15 transition-colors data-[state=checked]:bg-[var(--craft-accent)] dark:bg-white/20"
                          >
                            <Switch.Thumb className="block h-[18px] w-[18px] translate-x-[2px] rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-[18px]" />
                          </Switch.Root>
                        </label>
                      </div>

                      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5">
                        <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                          <LayoutTemplate
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                          />
                          <span>Daily Notes 默认模板</span>
                        </div>
                        <p className="mb-2.5 text-[11.5px] text-[var(--text-muted)]">
                          创建当日每日笔记（⌥⌘N 或点击日历日期）时自动套用所选模板。
                        </p>
                        <select
                          aria-label="Daily Notes 默认模板"
                          value={appSettings.dailyNoteTemplateId ?? ""}
                          onChange={(e) =>
                            handlePatch({
                              dailyNoteTemplateId: e.target.value || null,
                            })
                          }
                          className="h-[34px] w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--craft-accent)]"
                        >
                          <option value="">默认每日笔记结构（内置）</option>
                          {spaceTemplates.map((tpl) => (
                            <option key={tpl.id} value={tpl.id}>
                              {tpl.icon} {tpl.name} · {tpl.category}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-center justify-between rounded-[12px] border border-dashed border-[var(--border-strong)] px-3.5 py-3">
                        <div className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                          <Sparkles
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                          />
                          <span>恢复所有视觉与编辑器偏好为初始默认值</span>
                        </div>
                        <button
                          type="button"
                          onClick={handleReset}
                          className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                        >
                          <RotateCcw aria-hidden="true" className="h-3 w-3" />
                          <span>恢复默认设置</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-5 py-3">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    打开偏好设置：<kbd className="font-craft-mono">⌘,</kbd> ·
                    快捷键速查：<kbd className="font-craft-mono">⌥⌘,</kbd>
                  </span>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      className="h-[30px] rounded-[8px] bg-[var(--craft-accent)] px-4 text-[12px] font-medium text-white shadow-xs hover:bg-[var(--craft-accent-hover)]"
                    >
                      完成
                    </button>
                  </Dialog.Close>
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
        </AnimatePresence>
      )}
    </Dialog.Root>
  );
}
