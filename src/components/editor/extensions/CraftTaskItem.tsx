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
import { Calendar, Flag, X } from "lucide-react";
import { useEffect, useState } from "react";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { BLOCK_COLOR_TOKENS } from "@/lib/stylePresets";
import { useAppStore } from "@/store/useAppStore";
import type { BlockColorId, BlockDecoration, TodoState } from "@/types/block";

/**
 * Matches `[] `, `[ ] `, `[x] `, `[X] `, `[-] `, `- [] `, `- [ ] `, `- [x] `, `- [-] ` at start of a block.
 */
const CRAFT_TASK_INPUT_REGEX = /^\s*(?:[-+*]\s+)?\[([ xX-]?)\]\s$/;

const BULLET_TO_TASK_PLUGIN_KEY = new PluginKey("craftBulletToTaskShortcut");

interface TaskDatePickerEventDetail {
  blockId: string;
  field: "schedule" | "deadline";
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysIso(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split("-").map(Number);
  const dt = new Date(y || 2026, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(dt.getDate()).padStart(2, "0")}`;
}

function formatTaskDateLabel(isoDate: string): string {
  const today = getLocalTodayIso();
  if (isoDate === today) return "今天";
  if (isoDate === addDaysIso(today, 1)) return "明天";
  if (isoDate === addDaysIso(today, -1)) return "昨天";
  const currentYear = today.slice(0, 4);
  return isoDate.startsWith(currentYear) ? isoDate.slice(5) : isoDate;
}

function parseTodoMarker(rawMarker: string | undefined): {
  todoState: TodoState;
  checked: boolean;
  completedAt: number | null;
} {
  const ch = (rawMarker ?? "").toLowerCase();
  if (ch === "x") {
    return { todoState: "done", checked: true, completedAt: Date.now() };
  }
  if (ch === "-") {
    return { todoState: "cancelled", checked: false, completedAt: null };
  }
  return { todoState: "open", checked: false, completedAt: null };
}

function resolveNodeTodoState(
  attrs: Record<string, unknown> | undefined
): TodoState {
  const raw = attrs?.todoState;
  if (raw === "open" || raw === "done" || raw === "cancelled") {
    return raw;
  }
  return attrs?.checked ? "done" : "open";
}

function CraftTaskItemView({
  node,
  updateAttributes,
  editor,
}: ReactNodeViewProps) {
  const theme = useAppStore((s) => s.theme);
  const completedTaskStyle = useAppStore(
    (s) => s.appSettings.completedTaskStyle
  );
  const isEditable = editor.isEditable;

  const todoState = resolveNodeTodoState(node.attrs);
  const checked = todoState === "done";
  const cancelled = todoState === "cancelled";
  const scheduleDate =
    typeof node.attrs.scheduleDate === "string" &&
    node.attrs.scheduleDate.length > 0
      ? node.attrs.scheduleDate
      : null;
  const deadlineDate =
    typeof node.attrs.deadlineDate === "string" &&
    node.attrs.deadlineDate.length > 0
      ? node.attrs.deadlineDate
      : null;
  const blockId =
    typeof node.attrs.blockId === "string" ? node.attrs.blockId : "";

  const decoration = (node.attrs.decoration ?? "none") as BlockDecoration;
  const colorId = (node.attrs.color ?? "default") as BlockColorId;
  const colorToken = BLOCK_COLOR_TOKENS[colorId] ?? BLOCK_COLOR_TOKENS.default;

  const [datePickerField, setDatePickerField] = useState<
    "schedule" | "deadline" | null
  >(null);

  useEffect(() => {
    if (!blockId || typeof window === "undefined") return;
    const onOpenPicker = (event: Event) => {
      const custom = event as CustomEvent<TaskDatePickerEventDetail>;
      if (custom.detail?.blockId === blockId) {
        setDatePickerField(custom.detail.field);
      }
    };
    window.addEventListener("xtcraft:task-date-picker", onOpenPicker);
    return () =>
      window.removeEventListener("xtcraft:task-date-picker", onOpenPicker);
  }, [blockId]);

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

  const todayIso = getLocalTodayIso();
  const isOverdue = Boolean(
    deadlineDate && deadlineDate < todayIso && todoState === "open"
  );

  const handleCheckboxClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!isEditable) return;
    if (e.altKey) {
      const nextState: TodoState = cancelled ? "open" : "cancelled";
      updateAttributes({
        todoState: nextState,
        checked: false,
        completedAt: null,
      });
      return;
    }

    if (todoState === "open") {
      updateAttributes({
        todoState: "done",
        checked: true,
        completedAt: Date.now(),
      });
    } else {
      updateAttributes({
        todoState: "open",
        checked: false,
        completedAt: null,
      });
    }
  };

  const applyDateChange = (
    field: "schedule" | "deadline",
    nextIso: string | null
  ) => {
    if (!isEditable) return;
    if (field === "schedule") {
      updateAttributes({ scheduleDate: nextIso });
    } else {
      updateAttributes({ deadlineDate: nextIso });
    }
  };

  const completedContentClass = cancelled
    ? "line-through opacity-45"
    : checked
    ? completedTaskStyle === "none"
      ? "opacity-100"
      : completedTaskStyle === "faded"
      ? "opacity-50"
      : "line-through opacity-50"
    : "opacity-100";

  return (
    <NodeViewWrapper
      as="div"
      data-checked={checked ? "true" : "false"}
      data-todo-state={todoState}
      data-completed-style={completedTaskStyle}
      data-schedule-date={scheduleDate ?? undefined}
      data-deadline-date={deadlineDate ?? undefined}
      data-craft-decoration={decoration !== "none" ? decoration : undefined}
      data-craft-color={colorId !== "default" ? colorId : undefined}
      style={{
        backgroundColor: resolvedBg,
        color: resolvedColor,
      }}
      className={`craft-task-item group/task relative flex items-start gap-2.5 rounded-[9px] transition-colors ${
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

      {/* Tactile Craft Spring Tri-State Checkbox */}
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
          disabled={!isEditable}
          aria-checked={cancelled ? "mixed" : checked}
          aria-label={
            cancelled
              ? "已取消的任务（点击恢复为待办）"
              : checked
              ? "标记待办为未完成"
              : "标记待办为已完成（Alt+点击取消）"
          }
          title="点击切换完成状态 · ⌥点击切换取消"
          whileHover={isEditable ? { scale: 1.07 } : undefined}
          whileTap={isEditable ? { scale: 0.85 } : undefined}
          animate={{ scale: checked ? [1, 1.14, 1] : 1 }}
          transition={CRAFT_SNAPPY_SPRING}
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={handleCheckboxClick}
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
              : cancelled
              ? "border-slate-400/60 bg-slate-400/20 text-slate-500 dark:border-slate-500/70 dark:bg-slate-500/25 dark:text-slate-300"
              : "border-black/24 bg-white/70 hover:border-[var(--craft-accent)] dark:border-white/28 dark:bg-white/[0.04]"
          } ${!isEditable ? "cursor-default opacity-75" : ""}`}
        >
          {cancelled ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 14 14"
              fill="none"
              className="h-3 w-3"
            >
              <line
                x1="3.2"
                y1="7"
                x2="10.8"
                y2="7"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
            </svg>
          ) : (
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
          )}
        </motion.button>
      </div>

      {/* Editable Rich Text Content + Schedule/Deadline Badges */}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <NodeViewContent
            className={`craft-task-content min-w-[120px] flex-1 transition-opacity duration-200 ${completedContentClass}`}
          />

          {(scheduleDate || deadlineDate) && (
            <div
              contentEditable={false}
              className="flex shrink-0 items-center gap-1 select-none"
            >
              {scheduleDate && (
                <button
                  type="button"
                  disabled={!isEditable}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    setDatePickerField((prev) =>
                      prev === "schedule" ? null : "schedule"
                    )
                  }
                  title={`计划日期：${scheduleDate}`}
                  className="inline-flex items-center gap-1 rounded-full border border-black/[0.06] bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-600 transition-colors hover:bg-sky-500/18 dark:border-white/[0.08] dark:text-sky-300"
                >
                  <Calendar aria-hidden="true" className="h-2.5 w-2.5" />
                  <span>{formatTaskDateLabel(scheduleDate)}</span>
                </button>
              )}

              {deadlineDate && (
                <button
                  type="button"
                  disabled={!isEditable}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    setDatePickerField((prev) =>
                      prev === "deadline" ? null : "deadline"
                    )
                  }
                  title={`截止日期：${deadlineDate}`}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    isOverdue
                      ? "border-rose-500/30 bg-rose-500/14 text-rose-600 dark:text-rose-300"
                      : "border-black/[0.06] bg-amber-500/10 text-amber-700 hover:bg-amber-500/18 dark:border-white/[0.08] dark:text-amber-300"
                  }`}
                >
                  <Flag aria-hidden="true" className="h-2.5 w-2.5" />
                  <span>{formatTaskDateLabel(deadlineDate)}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Inline Date Picker Popover */}
        {isEditable && datePickerField && (
          <div
            contentEditable={false}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDatePickerField(null);
                editor.commands.focus();
              }
            }}
            className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-popover)] px-2.5 py-1.5 text-[11.5px] shadow-[var(--shadow-popover)] backdrop-blur-xl select-none"
          >
            <span className="font-medium text-[var(--text-secondary)]">
              {datePickerField === "schedule" ? "计划日期" : "截止日期"}:
            </span>
            <input
              autoFocus
              type="date"
              aria-label={
                datePickerField === "schedule" ? "选择计划日期" : "选择截止日期"
              }
              value={
                (datePickerField === "schedule"
                  ? scheduleDate
                  : deadlineDate) ?? todayIso
              }
              onChange={(e) => {
                applyDateChange(
                  datePickerField,
                  e.target.value ? e.target.value : null
                );
                setDatePickerField(null);
              }}
              className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-craft-mono text-[11px] text-[var(--text-primary)] outline-none"
            />
            <button
              type="button"
              onClick={() => {
                applyDateChange(datePickerField, todayIso);
                setDatePickerField(null);
              }}
              className="rounded-[6px] bg-[var(--craft-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--craft-accent)] hover:opacity-90"
            >
              今天
            </button>
            <button
              type="button"
              onClick={() => {
                applyDateChange(datePickerField, null);
                setDatePickerField(null);
              }}
              className="rounded-[6px] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
            >
              清除
            </button>
            <button
              type="button"
              aria-label="关闭日期选择器"
              onClick={() => setDatePickerField(null)}
              className="rounded-[6px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
            >
              <X aria-hidden="true" className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
}

function findActiveTaskItemNode(editor: {
  state: {
    selection: {
      $from: {
        depth: number;
        node: (d: number) => {
          type: { name: string };
          attrs: Record<string, unknown>;
        };
        before: (d: number) => number;
      };
    };
  };
}) {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const n = $from.node(d);
    if (n.type.name === "taskItem") {
      return { node: n, pos: $from.before(d) };
    }
  }
  return null;
}

export const CraftTaskItem = TaskItem.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      todoState: {
        default: "open" satisfies TodoState,
        parseHTML: (element) => {
          const raw = element.getAttribute("data-todo-state");
          if (raw === "open" || raw === "done" || raw === "cancelled") {
            return raw;
          }
          return element.getAttribute("data-checked") === "true"
            ? "done"
            : "open";
        },
        renderHTML: (attributes) => ({
          "data-todo-state": String(
            attributes.todoState ?? (attributes.checked ? "done" : "open")
          ),
        }),
      },
      scheduleDate: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-schedule-date"),
        renderHTML: (attributes) =>
          attributes.scheduleDate
            ? { "data-schedule-date": String(attributes.scheduleDate) }
            : {},
      },
      deadlineDate: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-deadline-date"),
        renderHTML: (attributes) =>
          attributes.deadlineDate
            ? { "data-deadline-date": String(attributes.deadlineDate) }
            : {},
      },
      completedAt: {
        default: null,
        parseHTML: (element) => {
          const raw = element.getAttribute("data-completed-at");
          const num = raw ? Number(raw) : Number.NaN;
          return Number.isFinite(num) ? num : null;
        },
        renderHTML: (attributes) =>
          typeof attributes.completedAt === "number"
            ? { "data-completed-at": String(attributes.completedAt) }
            : {},
      },
    };
  },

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
        getAttributes: (match) => parseTodoMarker(match[1]),
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      "Mod-Alt-t": () => {
        if (!this.editor.isEditable) return false;
        const active = findActiveTaskItemNode(this.editor);
        if (!active) return false;
        const current = resolveNodeTodoState(active.node.attrs);
        const nextState: TodoState = current === "done" ? "open" : "done";
        this.editor.view.dispatch(
          this.editor.state.tr.setNodeMarkup(active.pos, undefined, {
            ...active.node.attrs,
            todoState: nextState,
            checked: nextState === "done",
            completedAt: nextState === "done" ? Date.now() : null,
          })
        );
        return true;
      },
      "Mod-Alt-Shift-t": () => {
        if (!this.editor.isEditable) return false;
        const active = findActiveTaskItemNode(this.editor);
        if (!active) return false;
        const current = resolveNodeTodoState(active.node.attrs);
        const nextState: TodoState =
          current === "cancelled" ? "open" : "cancelled";
        this.editor.view.dispatch(
          this.editor.state.tr.setNodeMarkup(active.pos, undefined, {
            ...active.node.attrs,
            todoState: nextState,
            checked: false,
            completedAt: null,
          })
        );
        return true;
      },
      "Mod-Shift-s": () => {
        if (!this.editor.isEditable) return false;
        const active = findActiveTaskItemNode(this.editor);
        if (!active || typeof window === "undefined") return false;
        const blkId = String(active.node.attrs.blockId ?? "");
        if (!blkId) return false;
        window.dispatchEvent(
          new CustomEvent<TaskDatePickerEventDetail>(
            "xtcraft:task-date-picker",
            { detail: { blockId: blkId, field: "schedule" } }
          )
        );
        return true;
      },
      "Mod-Alt-Shift-s": () => {
        if (!this.editor.isEditable) return false;
        const active = findActiveTaskItemNode(this.editor);
        if (!active) return false;
        this.editor.view.dispatch(
          this.editor.state.tr.setNodeMarkup(active.pos, undefined, {
            ...active.node.attrs,
            scheduleDate: getLocalTodayIso(),
          })
        );
        return true;
      },
      "Mod-Shift-d": () => {
        if (!this.editor.isEditable) return false;
        const active = findActiveTaskItemNode(this.editor);
        if (!active || typeof window === "undefined") return false;
        const blkId = String(active.node.attrs.blockId ?? "");
        if (!blkId) return false;
        window.dispatchEvent(
          new CustomEvent<TaskDatePickerEventDetail>(
            "xtcraft:task-date-picker",
            { detail: { blockId: blkId, field: "deadline" } }
          )
        );
        return true;
      },
    };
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
            // Support typing `- [] ` or `- [-] ` where `- ` already converted the block into a bulletList!
            if (text !== " " || !editor.isEditable) return false;
            const $from = view.state.doc.resolve(from);
            const parentText = $from.parent.textBetween(
              0,
              $from.parentOffset,
              undefined,
              "\ufffc"
            );
            const match = /^\[([ xX-]?)\]$/.exec(parentText);
            if (!match) return false;

            let insideBulletList = false;
            for (let d = $from.depth; d >= 1; d -= 1) {
              if ($from.node(d).type.name === "bulletList") {
                insideBulletList = true;
                break;
              }
            }
            if (!insideBulletList) return false;

            const parsed = parseTodoMarker(match[1]);
            const startOfPara = from - parentText.length;
            view.dispatch(view.state.tr.delete(startOfPara, to));
            editor
              .chain()
              .focus()
              .toggleTaskList()
              .updateAttributes("taskItem", parsed)
              .run();
            return true;
          },
        },
      }),
    ];
  },
});
