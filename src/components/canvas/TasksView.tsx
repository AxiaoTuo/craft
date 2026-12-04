import { AnimatePresence, motion } from "framer-motion";
import {
  Archive,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  Inbox,
  ListChecks,
  Minus,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { queryLocalTasks } from "@/lib/persistence";
import { useAppStore } from "@/store/useAppStore";
import type {
  CompletedTaskStyle,
  TaskItemDto,
  TodoState,
} from "@/types/block";
import { formatIsoDate } from "./CalendarView";

export type TaskTabId = "inbox" | "today" | "all" | "docs" | "logbook";

export interface DocTaskGroup {
  pageId: string;
  pageTitle: string;
  pageIcon: string;
  openCount: number;
  doneCount: number;
  tasks: TaskItemDto[];
}

export interface GroupedWorkspaceTasks {
  inbox: TaskItemDto[];
  todayAndUpcoming: TaskItemDto[];
  allOpen: TaskItemDto[];
  docsWithTasks: DocTaskGroup[];
  logbook: TaskItemDto[];
}

export function resolveWorkspaceTasks(
  localTasks: TaskItemDto[],
  remoteTasks: TaskItemDto[] | null,
  isHydrated: boolean
): TaskItemDto[] {
  if (isHydrated || !remoteTasks) {
    return localTasks;
  }
  const byId = new Map<string, TaskItemDto>();
  for (const t of remoteTasks) byId.set(t.blockId, t);
  for (const t of localTasks) byId.set(t.blockId, t);
  return Array.from(byId.values());
}

export function groupWorkspaceTasks(
  tasks: TaskItemDto[],
  todayIso: string
): GroupedWorkspaceTasks {
  const openTasks = tasks.filter((t) => t.todoState === "open");
  const inbox = openTasks.filter((t) => !t.scheduleDate && !t.deadlineDate);

  const earliestDate = (t: TaskItemDto): string => {
    if (t.scheduleDate && t.deadlineDate) {
      return t.scheduleDate <= t.deadlineDate
        ? t.scheduleDate
        : t.deadlineDate;
    }
    return t.scheduleDate ?? t.deadlineDate ?? "9999-12-31";
  };

  const todayAndUpcoming = openTasks
    .filter((t) => Boolean(t.scheduleDate || t.deadlineDate))
    .sort((a, b) => {
      const dateA = earliestDate(a);
      const dateB = earliestDate(b);
      const aTodayOrOverdue = dateA <= todayIso ? 0 : 1;
      const bTodayOrOverdue = dateB <= todayIso ? 0 : 1;
      if (aTodayOrOverdue !== bTodayOrOverdue) {
        return aTodayOrOverdue - bTodayOrOverdue;
      }
      if (dateA !== dateB) return dateA.localeCompare(dateB);
      return b.updatedAt - a.updatedAt;
    });

  const allOpen = [...openTasks].sort(
    (a, b) => b.updatedAt - a.updatedAt || (a.rank < b.rank ? -1 : 1)
  );

  const docMap = new Map<string, DocTaskGroup>();
  for (const task of tasks) {
    const existing = docMap.get(task.pageId);
    if (existing) {
      existing.tasks.push(task);
      if (task.todoState === "open") existing.openCount += 1;
      else existing.doneCount += 1;
    } else {
      docMap.set(task.pageId, {
        pageId: task.pageId,
        pageTitle: task.pageTitle,
        pageIcon: task.pageIcon,
        openCount: task.todoState === "open" ? 1 : 0,
        doneCount: task.todoState === "open" ? 0 : 1,
        tasks: [task],
      });
    }
  }
  const docsWithTasks = Array.from(docMap.values()).sort(
    (a, b) => b.openCount - a.openCount || a.pageTitle.localeCompare(b.pageTitle)
  );

  const logbook = tasks
    .filter((t) => t.todoState === "done" || t.todoState === "cancelled")
    .sort(
      (a, b) =>
        (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)
    );

  return {
    inbox,
    todayAndUpcoming,
    allOpen,
    docsWithTasks,
    logbook,
  };
}

export function cycleTodoState(state: TodoState): TodoState {
  if (state === "open") return "done";
  if (state === "done") return "cancelled";
  return "open";
}

export function getCompletedTextClass(
  todoState: TodoState,
  completedTaskStyle: CompletedTaskStyle
): string {
  if (todoState === "open") return "text-[var(--text-primary)]";
  if (todoState === "cancelled") {
    return "line-through text-[var(--text-muted)] opacity-60";
  }
  if (completedTaskStyle === "strikethrough") {
    return "line-through text-[var(--text-muted)] opacity-65";
  }
  if (completedTaskStyle === "faded") {
    return "text-[var(--text-muted)] opacity-55";
  }
  return "text-[var(--text-secondary)]";
}

export function TasksView() {
  const documents = useAppStore((s) => s.documents);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const isHydrated = useAppStore((s) => s.isHydrated);
  const appSettings = useAppStore((s) => s.appSettings);
  const listWorkspaceTasks = useAppStore((s) => s.listWorkspaceTasks);
  const updateTaskBlock = useAppStore((s) => s.updateTaskBlock);
  const openSearchResult = useAppStore((s) => s.openSearchResult);
  const openDocument = useAppStore((s) => s.openDocument);

  const [activeTab, setActiveTab] = useState<TaskTabId>("today");
  const [remoteTasks, setRemoteTasks] = useState<TaskItemDto[] | null>(null);
  const todayIso = useMemo(() => formatIsoDate(new Date()), []);

  useEffect(() => {
    let cancelled = false;
    setRemoteTasks(null);
    void listWorkspaceTasks(activeSpaceId).then((res) => {
      if (!cancelled) {
        setRemoteTasks(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeSpaceId, listWorkspaceTasks]);

  const localTasks = useMemo(
    () => queryLocalTasks(documents, activeSpaceId),
    [activeSpaceId, documents]
  );

  const mergedTasks = useMemo(
    () => resolveWorkspaceTasks(localTasks, remoteTasks, isHydrated),
    [isHydrated, localTasks, remoteTasks]
  );

  const grouped = useMemo(
    () => groupWorkspaceTasks(mergedTasks, todayIso),
    [mergedTasks, todayIso]
  );

  const tabs: Array<{
    id: TaskTabId;
    label: string;
    icon: typeof Inbox;
    count: number;
  }> = [
    {
      id: "inbox",
      label: "Inbox",
      icon: Inbox,
      count: grouped.inbox.length,
    },
    {
      id: "today",
      label: "Today & Upcoming",
      icon: CalendarClock,
      count: grouped.todayAndUpcoming.length,
    },
    {
      id: "all",
      label: "All Tasks",
      icon: ListChecks,
      count: grouped.allOpen.length,
    },
    {
      id: "docs",
      label: "Docs With Tasks",
      icon: FileText,
      count: grouped.docsWithTasks.length,
    },
    {
      id: "logbook",
      label: "Logbook",
      icon: Archive,
      count: grouped.logbook.length,
    },
  ];

  const renderTaskRow = (task: TaskItemDto) => {
    const isDone = task.todoState === "done";
    const isCancelled = task.todoState === "cancelled";
    const isOverdue =
      task.todoState === "open" &&
      ((task.scheduleDate && task.scheduleDate < todayIso) ||
        (task.deadlineDate && task.deadlineDate < todayIso));

    return (
      <div
        key={`${task.pageId}-${task.blockId}`}
        className="group flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-2.5 shadow-2xs transition-colors hover:border-[var(--border-strong)]"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <button
            type="button"
            aria-label={`切换任务状态：${task.text}`}
            title="点击循环切换：待办 -> 完成 -> 已取消"
            onClick={() =>
              updateTaskBlock(task.pageId, task.blockId, {
                todoState: cycleTodoState(task.todoState),
              })
            }
            className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
              isDone
                ? "border-[var(--craft-accent)] bg-[var(--craft-accent)] text-white"
                : isCancelled
                ? "border-[var(--text-muted)] bg-black/10 text-[var(--text-muted)] dark:bg-white/10"
                : "border-[var(--border-strong)] bg-transparent hover:border-[var(--craft-accent)]"
            }`}
          >
            {isDone && <Check className="h-3 w-3 stroke-[2.6]" />}
            {isCancelled && <Minus className="h-3 w-3 stroke-[2.6]" />}
          </button>

          <div className="min-w-0 flex-1">
            <div
              className={`text-[13.5px] leading-snug ${getCompletedTextClass(
                task.todoState,
                appSettings.completedTaskStyle
              )}`}
            >
              {task.text || "（空白待办项）"}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <button
                type="button"
                onClick={() =>
                  openSearchResult(task.pageId, task.blockId, task.text)
                }
                className="inline-flex items-center gap-1 rounded-[5px] bg-[var(--bg-control)] px-1.5 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--craft-accent-soft)] hover:text-[var(--craft-accent)]"
              >
                <span>{task.pageIcon}</span>
                <span className="max-w-[190px] truncate">
                  {task.pageTitle}
                </span>
                <ExternalLink className="h-2.5 w-2.5" />
              </button>

              {isOverdue && (
                <span className="rounded-full bg-rose-500/12 px-2 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400">
                  已逾期
                </span>
              )}
              {isCancelled && (
                <span className="rounded-full bg-black/5 px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)] dark:bg-white/10">
                  已取消
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Inline Schedule & Deadline Date Pickers + Quick State Buttons */}
        <div className="flex shrink-0 items-center gap-2">
          <label className="flex items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
            <Calendar className="h-3 w-3 text-[var(--craft-accent)]" />
            <span className="hidden sm:inline">排期</span>
            <input
              type="date"
              aria-label="排期日期"
              value={task.scheduleDate ?? ""}
              onChange={(e) =>
                updateTaskBlock(task.pageId, task.blockId, {
                  scheduleDate: e.target.value || null,
                })
              }
              className="craft-selectable bg-transparent text-[11px] text-[var(--text-primary)] outline-none"
            />
          </label>

          <label className="flex items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 py-1 text-[11px] text-[var(--text-secondary)]">
            <CalendarClock className="h-3 w-3 text-amber-500" />
            <span className="hidden sm:inline">截止</span>
            <input
              type="date"
              aria-label="截止日期"
              value={task.deadlineDate ?? ""}
              onChange={(e) =>
                updateTaskBlock(task.pageId, task.blockId, {
                  deadlineDate: e.target.value || null,
                })
              }
              className="craft-selectable bg-transparent text-[11px] text-[var(--text-primary)] outline-none"
            />
          </label>

          {task.todoState === "open" ? (
            <button
              type="button"
              title="标记为已取消"
              aria-label={`取消任务：${task.text}`}
              onClick={() =>
                updateTaskBlock(task.pageId, task.blockId, {
                  todoState: "cancelled",
                })
              }
              className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] opacity-70 transition-colors hover:bg-rose-500/10 hover:text-rose-500 hover:opacity-100"
            >
              <XCircle className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              title="重新打开任务"
              aria-label={`重开任务：${task.text}`}
              onClick={() =>
                updateTaskBlock(task.pageId, task.blockId, {
                  todoState: "open",
                })
              }
              className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] opacity-70 transition-colors hover:bg-[var(--craft-accent-soft)] hover:text-[var(--craft-accent)] hover:opacity-100"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  };

  const activeList =
    activeTab === "inbox"
      ? grouped.inbox
      : activeTab === "today"
      ? grouped.todayAndUpcoming
      : activeTab === "all"
      ? grouped.allOpen
      : activeTab === "logbook"
      ? grouped.logbook
      : [];

  return (
    <div className="craft-scroll h-full w-full overflow-y-auto px-8 py-7 select-none">
      <div className="mx-auto max-w-[1040px]">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              Tasks
            </h1>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              聚合当前空间所有文档中的待办任务 · 未完成 {grouped.allOpen.length}{" "}
              项 · 已归档 {grouped.logbook.length} 项
            </p>
          </div>
        </div>

        {/* 5-Tab Segmented Bar */}
        <div
          role="tablist"
          aria-label="任务视图分类"
          className="mb-5 inline-flex flex-wrap items-center gap-1 rounded-[11px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-1"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex h-[30px] items-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-medium transition-colors ${
                  active
                    ? "text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                {active && (
                  <motion.div
                    layoutId="tasks-view-tab-pill"
                    transition={CRAFT_SNAPPY_SPRING}
                    className="absolute inset-0 rounded-[8px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                  />
                )}
                <Icon className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10">{tab.label}</span>
                <span className="relative z-10 rounded-full bg-black/[0.05] px-1.5 py-0.2 text-[10.5px] tabular-nums dark:bg-white/[0.08]">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={`tasks-tab-${activeTab}`}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={CRAFT_SNAPPY_SPRING}
          >
            {activeTab === "docs" ? (
              grouped.docsWithTasks.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] py-16 text-center text-[13px] text-[var(--text-muted)]">
                  当前空间暂无包含任务的文档
                </div>
              ) : (
                <div className="space-y-4">
                  {grouped.docsWithTasks.map((docGroup) => (
                    <div
                      key={docGroup.pageId}
                      className="rounded-[15px] border border-[var(--border-card)] bg-[var(--bg-elevated)] p-4 shadow-[var(--shadow-card)]"
                    >
                      <div className="mb-3 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                        <button
                          type="button"
                          onClick={() => openDocument(docGroup.pageId)}
                          className="flex items-center gap-2 text-left text-[14px] font-semibold text-[var(--text-primary)] hover:text-[var(--craft-accent)]"
                        >
                          <span>{docGroup.pageIcon}</span>
                          <span>{docGroup.pageTitle}</span>
                        </button>
                        <span className="text-[11.5px] text-[var(--text-muted)]">
                          待办 {docGroup.openCount} · 已处理{" "}
                          {docGroup.doneCount}
                        </span>
                      </div>
                      <div className="space-y-2">
                        {docGroup.tasks.map(renderTaskRow)}
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : activeList.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-[16px] border border-dashed border-[var(--border-strong)] py-16 text-center">
                <ListChecks className="h-8 w-8 text-[var(--text-muted)] opacity-45" />
                <p className="mt-2.5 text-[13.5px] font-medium text-[var(--text-secondary)]">
                  该任务分组当前为空
                </p>
              </div>
            ) : (
              <div className="space-y-2">{activeList.map(renderTaskRow)}</div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
