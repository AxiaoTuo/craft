import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import { AnimatePresence, motion } from "framer-motion";
import { Keyboard, Search, Settings, X } from "lucide-react";
import { useMemo, useState } from "react";
import {
  openAppModal,
  useCoordinatedModalHost,
} from "@/components/ui/SettingsModal";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";

export type ShortcutCategory =
  | "全部"
  | "通用与导航"
  | "文件与标签页"
  | "编辑与选区"
  | "排版与样式"
  | "组织与任务"
  | "Markdown 语法";

export const SHORTCUT_CATEGORIES: ShortcutCategory[] = [
  "全部",
  "通用与导航",
  "文件与标签页",
  "编辑与选区",
  "排版与样式",
  "组织与任务",
  "Markdown 语法",
];

export interface ShortcutCatalogItem {
  id: string;
  category: Exclude<ShortcutCategory, "全部">;
  label: string;
  keys: string[];
  description?: string;
}

export const SHORTCUT_ITEMS: ShortcutCatalogItem[] = [
  // 通用与导航
  { id: "global-settings", category: "通用与导航", label: "打开偏好设置", keys: ["⌘", ","] },
  { id: "global-shortcuts", category: "通用与导航", label: "打开快捷键速查表", keys: ["⌥", "⌘", ","] },
  { id: "global-search", category: "通用与导航", label: "全文语义检索", keys: ["⌘", "K"] },
  { id: "global-quick-open", category: "通用与导航", label: "快速打开文档 / 视图", keys: ["⌘", "O"] },
  { id: "global-find-kb", category: "通用与导航", label: "搜索知识库", keys: ["⇧", "⌘", "F"] },
  { id: "global-print", category: "通用与导航", label: "打印 / 导出 PDF", keys: ["⌘", "P"] },
  { id: "view-sidebar", category: "通用与导航", label: "显示 / 隐藏左侧栏", keys: ["⌘", "\\"] },
  { id: "view-inspector", category: "通用与导航", label: "显示 / 隐藏右侧检查器", keys: ["⌥", "⌘", "I"] },
  { id: "view-focus", category: "通用与导航", label: "切换专注模式 (Focus Mode)", keys: ["⌘", "."] },
  { id: "view-theme", category: "通用与导航", label: "切换浅色 / 深色外观", keys: ["⇧", "⌘", "L"] },
  { id: "nav-back", category: "通用与导航", label: "后退 / 返回上级卡片", keys: ["⌘", "["] },
  { id: "nav-forward", category: "通用与导航", label: "前进", keys: ["⌘", "]"] },
  { id: "nav-views", category: "通用与导航", label: "快速切换全部文档 / 日历 / 待办 / 标签 / 模板", keys: ["⌥", "⌘", "1–5"] },
  { id: "nav-deeplink", category: "通用与导航", label: "复制页面 Deeplink / Markdown 链接", keys: ["⌥", "⌘", "L"] },

  // 文件与标签页
  { id: "file-new-doc", category: "文件与标签页", label: "新建文档", keys: ["⌘", "N"] },
  { id: "file-daily-note", category: "文件与标签页", label: "打开今日 Daily Note", keys: ["⌥", "⌘", "N"] },
  { id: "file-from-template", category: "文件与标签页", label: "从模板新建文档", keys: ["⌥", "⇧", "⌘", "N"] },
  { id: "file-new-folder", category: "文件与标签页", label: "新建文件夹", keys: ["⇧", "⌘", "N"] },
  { id: "tab-new", category: "文件与标签页", label: "新建标签页", keys: ["⌘", "T"] },
  { id: "tab-close", category: "文件与标签页", label: "关闭当前标签页", keys: ["⌘", "W"] },
  { id: "tab-reopen", category: "文件与标签页", label: "重新打开已关闭标签页", keys: ["⇧", "⌘", "T"] },
  { id: "tab-switch", category: "文件与标签页", label: "切换到第 1–9 个标签页", keys: ["⌘", "1–9"] },
  { id: "tab-cycle", category: "文件与标签页", label: "下一个 / 上一个标签页", keys: ["⌃", "Tab"] },

  // 编辑与选区
  { id: "edit-undo", category: "编辑与选区", label: "撤销 / 重做", keys: ["⌘", "Z"] },
  { id: "edit-paste-plain", category: "编辑与选区", label: "粘贴为纯文本（无格式）", keys: ["⇧", "⌘", "V"] },
  { id: "edit-find", category: "编辑与选区", label: "文档内查找 / 查找与替换", keys: ["⌘", "F"] },
  { id: "edit-find-replace", category: "编辑与选区", label: "文档内查找与替换", keys: ["⌥", "⌘", "F"] },
  { id: "edit-select-all", category: "编辑与选区", label: "单按选当前块，连按两次选全部块", keys: ["⌘", "A"] },
  { id: "edit-multi-select", category: "编辑与选区", label: "连续多块选区", keys: ["⇧", "↑ / ↓"] },
  { id: "edit-esc", category: "编辑与选区", label: "两段式退出选区 / 进入块选中态", keys: ["Esc"] },
  { id: "edit-indent", category: "编辑与选区", label: "块缩进 / 取消缩进（支持 0–6 级）", keys: ["Tab"] },
  { id: "edit-enter-card", category: "编辑与选区", label: "展开当前卡片 / 切换折叠块", keys: ["⌘", "Enter"] },
  { id: "edit-slash", category: "编辑与选区", label: "打开斜杠插入菜单", keys: ["/"] },
  { id: "edit-link", category: "编辑与选区", label: "插入块链接 / 页面引用", keys: ["⇧", "⌘", "K"] },

  // 排版与样式
  { id: "fmt-bold", category: "排版与样式", label: "加粗", keys: ["⌘", "B"] },
  { id: "fmt-italic", category: "排版与样式", label: "斜体", keys: ["⌘", "I"] },
  { id: "fmt-underline", category: "排版与样式", label: "下划线", keys: ["⌘", "U"] },
  { id: "fmt-strike", category: "排版与样式", label: "删除线（待办内为设置排期）", keys: ["⇧", "⌘", "S"] },
  { id: "fmt-code", category: "排版与样式", label: "行内代码", keys: ["⌘", "E"] },
  { id: "fmt-equation", category: "排版与样式", label: "行内 TeX 公式", keys: ["⇧", "⌘", "E"] },
  { id: "fmt-hierarchy", category: "排版与样式", label: "Title / Subtitle / Heading / Strong / Body / Caption", keys: ["⌃", "1–6"] },
  { id: "fmt-block-dec", category: "排版与样式", label: "切换 Block 底色卡装饰", keys: ["⇧", "⌘", "B"] },
  { id: "fmt-copy-style", category: "排版与样式", label: "复制块格式 (Copy Format)", keys: ["⌥", "⌘", "C"] },
  { id: "fmt-paste-style", category: "排版与样式", label: "粘贴块格式 (Paste Format)", keys: ["⌥", "⌘", "V"] },

  // 组织与任务
  { id: "org-to-card", category: "组织与任务", label: "当前块转为子页面卡片", keys: ["⇧", "⌘", "G"] },
  { id: "org-group-card", category: "组织与任务", label: "将已选多块组合为卡片", keys: ["⌘", "G"] },
  { id: "task-done", category: "组织与任务", label: "切换待办完成状态", keys: ["⌥", "⌘", "T"] },
  { id: "task-cancel", category: "组织与任务", label: "切换待办取消状态", keys: ["⌥", "⇧", "⌘", "T"] },
  { id: "task-schedule", category: "组织与任务", label: "设置待办计划日期", keys: ["⇧", "⌘", "S"] },
  { id: "task-today", category: "组织与任务", label: "将待办排期至今天", keys: ["⌥", "⇧", "⌘", "S"] },
  { id: "task-deadline", category: "组织与任务", label: "设置待办截止日期", keys: ["⇧", "⌘", "D"] },
];

export const MARKDOWN_SHORTCUT_ITEMS: ShortcutCatalogItem[] = [
  { id: "md-headings", category: "Markdown 语法", label: "一级 / 二级 / 三级标题", keys: ["# ", "## ", "### "] },
  { id: "md-lists", category: "Markdown 语法", label: "无序列表 / 有序列表", keys: ["- ", "* ", "1. "] },
  { id: "md-todo", category: "Markdown 语法", label: "三态待办：未完成 / 已完成 / 已取消", keys: ["[] ", "[x] ", "[-] "] },
  { id: "md-toggle", category: "Markdown 语法", label: "折叠列表 (Toggle Block)", keys: ["+ "] },
  { id: "md-quote", category: "Markdown 语法", label: "引用块 / 提示框", keys: ["> ", "::: ", "!!! "] },
  { id: "md-code", category: "Markdown 语法", label: "代码块", keys: ["```"] },
  { id: "md-dividers", category: "Markdown 语法", label: "4 种分割线粗细（极细 / 轻细 / 标准 / 粗）", keys: ["..-", ".--", "---", "=--"] },
  { id: "md-pagebreak", category: "Markdown 语法", label: "打印分页符", keys: ["==="] },
  { id: "md-math", category: "Markdown 语法", label: "块级公式 / 行内 TeX 公式", keys: ["$$ ", "$$x^2$$"] },
  { id: "md-links", category: "Markdown 语法", label: "双向页面链接 / 日期 / 标签胶囊", keys: ["[[", "@", "#tag"] },
  { id: "md-inline", category: "Markdown 语法", label: "粗体 / 斜体 / 删除线 / 代码 / 高亮", keys: ["**b**", "*i*", "~~s~~", "`c`", "==h=="] },
];

export function filterShortcutCatalog(
  query: string,
  category: ShortcutCategory
): ShortcutCatalogItem[] {
  const allItems = [...SHORTCUT_ITEMS, ...MARKDOWN_SHORTCUT_ITEMS];
  const normalizedQuery = query.trim().toLowerCase();
  return allItems.filter((item) => {
    if (category !== "全部" && item.category !== category) {
      return false;
    }
    if (!normalizedQuery) return true;
    const haystack = [
      item.label,
      item.category,
      item.description ?? "",
      item.keys.join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export function ShortcutsModal() {
  const { isPrimary, isOpen, isSwitchingOut, setOpen } =
    useCoordinatedModalHost("shortcuts");
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ShortcutCategory>("全部");

  const filtered = useMemo(
    () => filterShortcutCatalog(query, category),
    [category, query]
  );

  const grouped = useMemo(() => {
    const map = new Map<
      Exclude<ShortcutCategory, "全部">,
      ShortcutCatalogItem[]
    >();
    for (const item of filtered) {
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  if (!isPrimary) return null;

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
                className="pointer-events-auto fixed left-1/2 top-[8%] z-50 flex max-h-[84vh] w-[720px] max-w-[95vw] -translate-x-1/2 flex-col overflow-hidden rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                {/* Header */}
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                      <Keyboard aria-hidden="true" className="h-4 w-4" />
                    </div>
                    <div>
                      <Dialog.Title className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                        快捷键与 Markdown 速查 · Shortcuts
                      </Dialog.Title>
                      <Dialog.Description className="text-[11.5px] text-[var(--text-muted)]">
                        覆盖 XT Craft 原生 macOS 快捷键、编辑器操作与 Markdown 输入规则
                      </Dialog.Description>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openAppModal("settings")}
                      className="inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                    >
                      <Settings aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>偏好设置</span>
                    </button>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="关闭快捷键速查"
                        className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <X aria-hidden="true" className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  </div>
                </div>

                {/* Search & Category Chips */}
                <div className="space-y-2.5 border-b border-[var(--border-subtle)] bg-black/[0.015] px-5 py-3 dark:bg-white/[0.02]">
                  <div className="relative">
                    <Search
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                    />
                    <input
                      type="text"
                      autoFocus
                      aria-label="搜索快捷键或 Markdown 语法"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索快捷键、功能名称或 Markdown 前缀（例如 ⌘K、Toggle、=--）…"
                      className="craft-selectable h-[34px] w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] pl-8.5 pr-8 text-[12.5px] text-[var(--text-primary)] focus:border-[var(--craft-accent)]"
                    />
                    {query && (
                      <button
                        type="button"
                        aria-label="清空搜索"
                        onClick={() => setQuery("")}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {SHORTCUT_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setCategory(cat)}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                          category === cat
                            ? "bg-[var(--craft-accent)] text-white"
                            : "bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Catalog */}
                <div className="craft-scroll flex-1 space-y-5 overflow-y-auto px-5 py-4">
                  {grouped.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] py-12 text-center">
                      <Keyboard className="h-7 w-7 text-[var(--text-muted)] opacity-45" />
                      <p className="mt-2.5 text-[13px] font-medium text-[var(--text-secondary)]">
                        未找到匹配的快捷键
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setQuery("");
                          setCategory("全部");
                        }}
                        className="mt-2.5 rounded-[7px] bg-[var(--bg-control)] px-3 py-1 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                      >
                        重置筛选条件
                      </button>
                    </div>
                  ) : (
                    grouped.map(([groupName, items]) => (
                      <section key={groupName}>
                        <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                          {groupName} · {items.length}
                        </h3>
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {items.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2"
                            >
                              <span className="truncate text-[12px] text-[var(--text-primary)]">
                                {item.label}
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                {item.keys.map((keycap, idx) => (
                                  <kbd
                                    key={`${item.id}-k-${idx}`}
                                    className="inline-flex min-w-[22px] items-center justify-center rounded-[5px] border border-[var(--border-strong)] bg-[var(--bg-control)] px-1.5 py-0.5 font-craft-mono text-[10.5px] font-medium text-[var(--text-secondary)]"
                                  >
                                    {keycap}
                                  </kbd>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>
                    ))
                  )}
                </div>

                {/* Footer with showShortcutHints inline toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
                  <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                    <Switch.Root
                      checked={appSettings.showShortcutHints}
                      onCheckedChange={(checked) =>
                        void updateAppSettings({ showShortcutHints: checked })
                      }
                      className="relative h-[18px] w-[32px] rounded-full bg-black/15 transition-colors data-[state=checked]:bg-[var(--craft-accent)] dark:bg-white/20"
                    >
                      <Switch.Thumb className="block h-[14px] w-[14px] translate-x-[2px] rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-[16px]" />
                    </Switch.Root>
                    <span>在页面与检查器显示快捷键提示</span>
                  </label>

                  <span className="text-[11px] text-[var(--text-muted)]">
                    共 {filtered.length} 项匹配 · 按 <kbd className="font-craft-mono">Esc</kbd> 关闭
                  </span>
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
