import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRightCircle,
  Calendar as CalendarIcon,
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  ListTodo,
  Minus,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { createBlockId, generateRankBetween } from "@/lib/fractionalRank";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  findDailyNoteForDate,
  formatCnMonthDay,
  formatIsoDate,
  parseIsoDateParts,
  parseMarkdownToLocalBlocks,
  persistContainerImmediately,
  queryLocalTasks,
} from "@/lib/persistence";
import { useAppStore } from "@/store/useAppStore";
import type {
  DocumentPage,
  SidebarSelection,
  TaskItemDto,
} from "@/types/block";
import {
  cycleTodoState,
  getCompletedTextClass,
  resolveWorkspaceTasks,
} from "./TasksView";

const WEEKDAY_LABELS = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
];

export const CALENDAR_WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;

export interface CalendarDayCell {
  isoDate: string;
  year: number;
  monthIndex0: number;
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

export { findDailyNoteForDate, formatCnMonthDay, formatIsoDate, parseIsoDateParts };

export function buildMonthCalendarGrid(
  year: number,
  monthIndex0: number,
  todayIso: string = formatIsoDate(new Date())
): CalendarDayCell[] {
  const firstDay = new Date(year, monthIndex0, 1);
  // Convert Sunday=0..Saturday=6 into Monday=0..Sunday=6
  const startOffset = (firstDay.getDay() + 6) % 7;
  const gridStart = new Date(year, monthIndex0, 1 - startOffset);

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i
    );
    const isoDate = formatIsoDate(cellDate);
    cells.push({
      isoDate,
      year: cellDate.getFullYear(),
      monthIndex0: cellDate.getMonth(),
      day: cellDate.getDate(),
      inCurrentMonth:
        cellDate.getFullYear() === year && cellDate.getMonth() === monthIndex0,
      isToday: isoDate === todayIso,
    });
  }
  return cells;
}

export function getTasksForDate(
  tasks: TaskItemDto[],
  isoDate: string,
  dailyNoteId: string | null
): TaskItemDto[] {
  return tasks.filter(
    (t) =>
      t.scheduleDate === isoDate ||
      t.deadlineDate === isoDate ||
      (dailyNoteId !== null && t.pageId === dailyNoteId && !t.scheduleDate)
  );
}

export function getOpenTasksForDate(
  tasks: TaskItemDto[],
  isoDate: string,
  dailyNoteId: string | null
): TaskItemDto[] {
  return getTasksForDate(tasks, isoDate, dailyNoteId).filter(
    (t) => t.todoState === "open"
  );
}

export function openOrCreateDailyNoteForDate(isoDate: string): void {
  const state = useAppStore.getState();
  const existing = findDailyNoteForDate(
    state.documents,
    state.activeSpaceId,
    isoDate
  );

  if (existing) {
    state.openDocument(existing.id);
    return;
  }

  const { year, month, day } = parseIsoDateParts(isoDate);
  const targetDateObj = new Date(year, month - 1, day);
  const cnLabel = `${month}月${day}日`;
  const weekday = WEEKDAY_LABELS[targetDateObj.getDay()] ?? "";
  const preferredId =
    state.activeSpaceId === "space-personal"
      ? `doc-daily-${isoDate}`
      : `doc-daily-${isoDate}-${state.activeSpaceId}`;
  const idOccupied = state.documents.some((d) => d.id === preferredId);
  const newId = idOccupied ? createBlockId("doc-daily") : preferredId;

  const rootDocsInSpace = state.documents.filter(
    (d) => d.spaceId === state.activeSpaceId && !d.isCardSubpage
  );
  const newPageRank = generateRankBetween(
    null,
    rootDocsInSpace[0]?.rank ?? null
  );

  const pageTitle = `${year}年${cnLabel} · Daily Note`;
  const templateId = state.appSettings.dailyNoteTemplateId;
  const tpl = templateId
    ? state.templates.find((t) => t.id === templateId)
    : undefined;

  const blocks = tpl
    ? parseMarkdownToLocalBlocks(
        newId,
        tpl.contentMarkdown
          .replace(/\{\{date\}\}/g, isoDate)
          .replace(/\{\{cn_date\}\}/g, cnLabel)
          .replace(/\{\{weekday\}\}/g, weekday)
          .replace(/\{\{title\}\}/g, pageTitle),
        pageTitle
      )
    : [
        {
          id: createBlockId("blk"),
          parentId: newId,
          type: "heading" as const,
          rank: "a1",
          content: { text: "今日核心聚焦" },
          style: {
            hierarchy: "subtitle" as const,
            decoration: "none" as const,
            align: "left" as const,
            listStyle: "none" as const,
            color: "default" as const,
          },
        },
        {
          id: createBlockId("blk"),
          parentId: newId,
          type: "todo" as const,
          rank: "a2",
          content: {
            text: "完成当天最重要的一件事",
            checked: false,
          },
          style: {
            hierarchy: "body" as const,
            decoration: "none" as const,
            align: "left" as const,
            listStyle: "todo" as const,
            todoState: "open" as const,
            scheduleDate: isoDate,
            color: "default" as const,
          },
        },
        {
          id: createBlockId("blk"),
          parentId: newId,
          type: "heading" as const,
          rank: "a3",
          content: { text: "灵感与记录" },
          style: {
            hierarchy: "subtitle" as const,
            decoration: "none" as const,
            align: "left" as const,
            listStyle: "none" as const,
            color: "default" as const,
          },
        },
        {
          id: createBlockId("blk"),
          parentId: newId,
          type: "text" as const,
          rank: "a4",
          content: {
            text: "记录当日想法、会议要点与行动计划…",
          },
          style: {
            hierarchy: "body" as const,
            decoration: "focus" as const,
            align: "left" as const,
            listStyle: "none" as const,
            color: "amber" as const,
          },
        },
      ];

  const newDailyDoc: DocumentPage = {
    id: newId,
    parentId: null,
    spaceId: state.activeSpaceId,
    folderId: null,
    title: pageTitle,
    subtitle: `${year}年${cnLabel} ${weekday} · Daily Note`,
    icon: tpl?.icon ?? "📅",
    rank: newPageRank,
    updatedAt: "刚刚创建",
    updatedAtMs: Date.now(),
    dailyDate: cnLabel,
    starred: false,
    trashed: false,
    pageStyle: {
      fontFamily: state.appSettings.defaultFont,
      backdrop: "morning",
      pageWidth: state.appSettings.defaultPageWidth,
      showCoverBand: true,
      showSubtitleMeta: true,
      blockSpacing: state.appSettings.blockSpacing,
    },
    blocks,
  };

  const dailySelection: SidebarSelection = { kind: "quick", key: "daily" };
  useAppStore.setState((prev) => ({
    documents: [newDailyDoc, ...prev.documents],
    sidebarSelection: dailySelection,
    activeSidebarSection: "daily",
  }));

  void persistContainerImmediately(
    newDailyDoc,
    useAppStore.getState().setSaveStatus
  );
  useAppStore.getState().openDocument(newId);
  useAppStore
    .getState()
    .showToast(
      tpl
        ? `已按模板「${tpl.name}」创建 ${cnLabel} Daily Note`
        : `已创建 ${cnLabel} Daily Note`
    );
}

export function CalendarView() {
  const documents = useAppStore((s) => s.documents);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const isHydrated = useAppStore((s) => s.isHydrated);
  const templates = useAppStore((s) => s.templates);
  const appSettings = useAppStore((s) => s.appSettings);
  const listWorkspaceTasks = useAppStore((s) => s.listWorkspaceTasks);
  const updateTaskBlock = useAppStore((s) => s.updateTaskBlock);
  const openSearchResult = useAppStore((s) => s.openSearchResult);
  const showToast = useAppStore((s) => s.showToast);

  const todayIso = useMemo(() => formatIsoDate(new Date()), []);
  const todayDate = useMemo(() => new Date(), []);

  const [viewYear, setViewYear] = useState(todayDate.getFullYear());
  const [viewMonthIndex0, setViewMonthIndex0] = useState(todayDate.getMonth());
  const [selectedIsoDate, setSelectedIsoDate] = useState(todayIso);
  const [remoteTasks, setRemoteTasks] = useState<TaskItemDto[] | null>(null);

  // Hydrate from SQLite on mount/space switch (for external MCP edits)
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

  // Always keep live reactive tasks synced with Zustand documents
  const localTasks = useMemo(
    () => queryLocalTasks(documents, activeSpaceId),
    [activeSpaceId, documents]
  );

  const workspaceTasks = useMemo(
    () => resolveWorkspaceTasks(localTasks, remoteTasks, isHydrated),
    [isHydrated, localTasks, remoteTasks]
  );

  const monthCells = useMemo(
    () => buildMonthCalendarGrid(viewYear, viewMonthIndex0, todayIso),
    [todayIso, viewMonthIndex0, viewYear]
  );

  const dailyNotesByIso = useMemo(() => {
    const map = new Map<string, DocumentPage>();
    for (const cell of monthCells) {
      const note = findDailyNoteForDate(documents, activeSpaceId, cell.isoDate);
      if (note) map.set(cell.isoDate, note);
    }
    return map;
  }, [activeSpaceId, documents, monthCells]);

  const taskStatsByIso = useMemo(() => {
    const map = new Map<string, { open: number; total: number }>();
    for (const cell of monthCells) {
      const note = dailyNotesByIso.get(cell.isoDate) ?? null;
      const dayTasks = getTasksForDate(
        workspaceTasks,
        cell.isoDate,
        note?.id ?? null
      );
      if (dayTasks.length > 0) {
        map.set(cell.isoDate, {
          open: dayTasks.filter((t) => t.todoState === "open").length,
          total: dayTasks.length,
        });
      }
    }
    return map;
  }, [dailyNotesByIso, monthCells, workspaceTasks]);

  const selectedDailyNote = useMemo(
    () => findDailyNoteForDate(documents, activeSpaceId, selectedIsoDate),
    [activeSpaceId, documents, selectedIsoDate]
  );

  const selectedDayTasks = useMemo(
    () =>
      getTasksForDate(
        workspaceTasks,
        selectedIsoDate,
        selectedDailyNote?.id ?? null
      ),
    [selectedDailyNote?.id, selectedIsoDate, workspaceTasks]
  );

  const openTasksForSelectedDay = useMemo(
    () => selectedDayTasks.filter((t) => t.todoState === "open"),
    [selectedDayTasks]
  );

  const configuredDailyTemplate = useMemo(
    () =>
      appSettings.dailyNoteTemplateId
        ? templates.find((t) => t.id === appSettings.dailyNoteTemplateId) ?? null
        : null,
    [appSettings.dailyNoteTemplateId, templates]
  );

  const { year: selYear, month: selMonth, day: selDay } =
    parseIsoDateParts(selectedIsoDate);
  const selectedWeekday =
    WEEKDAY_LABELS[new Date(selYear, selMonth - 1, selDay).getDay()] ?? "";

  const handlePrevMonth = () => {
    if (viewMonthIndex0 === 0) {
      setViewYear((y) => y - 1);
      setViewMonthIndex0(11);
    } else {
      setViewMonthIndex0((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonthIndex0 === 11) {
      setViewYear((y) => y + 1);
      setViewMonthIndex0(0);
    } else {
      setViewMonthIndex0((m) => m + 1);
    }
  };

  const handleJumpToToday = () => {
    const now = new Date();
    setViewYear(now.getFullYear());
    setViewMonthIndex0(now.getMonth());
    setSelectedIsoDate(formatIsoDate(now));
  };

  const handleMoveUncompletedToToday = () => {
    if (openTasksForSelectedDay.length === 0) return;
    for (const task of openTasksForSelectedDay) {
      updateTaskBlock(task.pageId, task.blockId, { scheduleDate: todayIso });
    }
    showToast(
      `已将 ${openTasksForSelectedDay.length} 项未完成任务移至今天（${formatCnMonthDay(
        todayIso
      )}）`
    );
  };

  return (
    <div className="craft-scroll h-full w-full overflow-y-auto px-8 py-7 select-none">
      <div className="mx-auto max-w-[1100px]">
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-bold tracking-[-0.02em] text-[var(--text-primary)]">
              Calendar & Daily Notes
            </h1>
            <p className="mt-1 text-[13px] text-[var(--text-muted)]">
              按日历时间轴浏览每日笔记、到期与排期任务
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleJumpToToday}
              className="flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              <CalendarIcon className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
              <span>回到今天</span>
            </button>

            <motion.button
              type="button"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              transition={CRAFT_SPRING}
              onClick={() => openOrCreateDailyNoteForDate(todayIso)}
              className="flex h-[32px] items-center gap-1.5 rounded-[9px] bg-[var(--craft-accent)] px-3.5 text-[12.5px] font-medium text-white shadow-xs hover:bg-[var(--craft-accent-hover)]"
            >
              <CalendarPlus className="h-3.5 w-3.5" />
              <span>打开今日笔记 (⌥⌘N)</span>
            </motion.button>
          </div>
        </div>

        {/* Two-column layout: 6x7 Month Grid + Selected Day Detail */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left: Month Calendar Grid */}
          <div className="rounded-[16px] border border-[var(--border-card)] bg-[var(--bg-elevated)] p-5 shadow-[var(--shadow-card)] lg:col-span-7">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
                {viewYear} 年 {viewMonthIndex0 + 1} 月
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handlePrevMonth}
                  aria-label="上个月"
                  className="flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleNextMonth}
                  aria-label="下个月"
                  className="flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Weekday Header */}
            <div className="mb-2 grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-[var(--text-muted)]">
              {CALENDAR_WEEKDAY_HEADERS.map((wd) => (
                <div key={wd} className="py-1">
                  周{wd}
                </div>
              ))}
            </div>

            {/* 6x7 Day Cells */}
            <div className="grid grid-cols-7 gap-1.5">
              {monthCells.map((cell) => {
                const isSelected = cell.isoDate === selectedIsoDate;
                const hasNote = dailyNotesByIso.has(cell.isoDate);
                const taskStat = taskStatsByIso.get(cell.isoDate);

                return (
                  <button
                    key={cell.isoDate}
                    type="button"
                    onClick={() => {
                      setSelectedIsoDate(cell.isoDate);
                      if (!cell.inCurrentMonth) {
                        setViewYear(cell.year);
                        setViewMonthIndex0(cell.monthIndex0);
                      }
                    }}
                    onDoubleClick={() => openOrCreateDailyNoteForDate(cell.isoDate)}
                    className={`relative flex h-[62px] flex-col items-start justify-between rounded-[11px] border p-2 text-left transition-colors ${
                      isSelected
                        ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)]"
                        : cell.isToday
                        ? "border-[var(--craft-accent)]/45 bg-[var(--bg-control)]"
                        : "border-transparent hover:border-[var(--border-subtle)] hover:bg-[var(--bg-control)]"
                    } ${
                      cell.inCurrentMonth
                        ? "text-[var(--text-primary)]"
                        : "text-[var(--text-muted)] opacity-50"
                    }`}
                  >
                    <span
                      className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1 text-[12px] font-medium tabular-nums ${
                        cell.isToday
                          ? "bg-[var(--craft-accent)] font-semibold text-white"
                          : ""
                      }`}
                    >
                      {cell.day}
                    </span>

                    <div className="flex w-full items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        {hasNote && (
                          <span
                            title="已有 Daily Note"
                            className="h-1.5 w-1.5 rounded-full bg-[var(--craft-accent)]"
                          />
                        )}
                        {taskStat && taskStat.open > 0 && (
                          <span
                            title={`${taskStat.open} 项未完成任务`}
                            className="h-1.5 w-1.5 rounded-full bg-amber-500"
                          />
                        )}
                      </div>
                      {taskStat && taskStat.total > 0 && (
                        <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                          {taskStat.open > 0 ? taskStat.open : "✓"}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Selected Day Detail Panel */}
          <div className="flex flex-col gap-4 rounded-[16px] border border-[var(--border-card)] bg-[var(--bg-elevated)] p-5 shadow-[var(--shadow-card)] lg:col-span-5">
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[17px] font-bold text-[var(--text-primary)]">
                    {selYear}年{selMonth}月{selDay}日
                  </h2>
                  {selectedIsoDate === todayIso && (
                    <span className="rounded-full bg-[var(--craft-accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--craft-accent)]">
                      今天
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                  {selectedWeekday} · {selectedIsoDate}
                </p>
              </div>

              <button
                type="button"
                onClick={() => openOrCreateDailyNoteForDate(selectedIsoDate)}
                className="flex h-[30px] shrink-0 items-center gap-1.5 rounded-[8px] bg-[var(--craft-accent)] px-3 text-[12px] font-medium text-white shadow-xs transition-colors hover:bg-[var(--craft-accent-hover)]"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>
                  {selectedDailyNote ? "打开 Daily Note" : "创建 Daily Note"}
                </span>
              </button>
            </div>

            {/* Daily Note Preview Card */}
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={`day-note-${selectedIsoDate}-${selectedDailyNote?.id ?? "none"}`}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={CRAFT_SNAPPY_SPRING}
                className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-3.5"
              >
                {selectedDailyNote ? (
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="text-[16px]">
                          {selectedDailyNote.icon}
                        </span>
                        <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                          {selectedDailyNote.title}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          openOrCreateDailyNoteForDate(selectedIsoDate)
                        }
                        className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--craft-accent)] hover:underline"
                      >
                        <span>进入编辑</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="mt-2.5 space-y-1">
                      {selectedDailyNote.blocks.slice(0, 4).map((blk) => (
                        <p
                          key={blk.id}
                          className="truncate text-[12px] text-[var(--text-secondary)]"
                        >
                          {blk.type === "todo"
                            ? `${
                                blk.style.todoState === "done" ||
                                blk.content.checked
                                  ? "☑ "
                                  : blk.style.todoState === "cancelled"
                                  ? "☒ "
                                  : "☐ "
                              }${blk.content.text}`
                            : blk.content.text || "（空白块）"}
                        </p>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-[12.5px] text-[var(--text-secondary)]">
                      <div>该日期尚未创建 Daily Note</div>
                      {configuredDailyTemplate && (
                        <div className="mt-1 flex items-center gap-1 text-[11px] text-[var(--craft-accent)]">
                          <Sparkles className="h-3 w-3" />
                          <span>
                            将自动套用模板「{configuredDailyTemplate.name}」
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </motion.div>
            </AnimatePresence>

            {/* Day Tasks Section */}
            <div className="flex flex-1 flex-col">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                  <ListTodo className="h-4 w-4 text-[var(--craft-accent)]" />
                  <span>当日任务 ({selectedDayTasks.length})</span>
                </div>

                {selectedIsoDate !== todayIso &&
                  openTasksForSelectedDay.length > 0 && (
                    <button
                      type="button"
                      onClick={handleMoveUncompletedToToday}
                      className="flex items-center gap-1 rounded-[7px] border border-[var(--craft-accent)]/30 bg-[var(--craft-accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--craft-accent)] transition-colors hover:bg-[var(--craft-accent)] hover:text-white"
                    >
                      <ArrowRightCircle className="h-3 w-3" />
                      <span>
                        将 {openTasksForSelectedDay.length} 项未完成移至今天
                      </span>
                    </button>
                  )}
              </div>

              {selectedDayTasks.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-subtle)] py-10 text-center text-[12.5px] text-[var(--text-muted)]">
                  当日暂无排期或截止任务
                </div>
              ) : (
                <div className="craft-scroll max-h-[300px] space-y-1.5 overflow-y-auto pr-1">
                  {selectedDayTasks.map((task) => {
                    const isDone = task.todoState === "done";
                    const isCancelled = task.todoState === "cancelled";

                    return (
                      <div
                        key={task.blockId}
                        className="group flex items-start gap-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 py-2 transition-colors hover:bg-[var(--bg-control-hover)]"
                      >
                        <button
                          type="button"
                          aria-label={`切换任务状态：${task.text}`}
                          onClick={() =>
                            updateTaskBlock(task.pageId, task.blockId, {
                              todoState: cycleTodoState(task.todoState),
                            })
                          }
                          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                            isDone
                              ? "border-[var(--craft-accent)] bg-[var(--craft-accent)] text-white"
                              : isCancelled
                              ? "border-[var(--text-muted)] bg-black/10 text-[var(--text-muted)] dark:bg-white/10"
                              : "border-[var(--border-strong)] bg-transparent hover:border-[var(--craft-accent)]"
                          }`}
                        >
                          {isDone && <Check className="h-3 w-3 stroke-[2.5]" />}
                          {isCancelled && (
                            <Minus className="h-3 w-3 stroke-[2.5]" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1">
                          <div
                            className={`text-[12.5px] leading-snug ${getCompletedTextClass(
                              task.todoState,
                              appSettings.completedTaskStyle
                            )}`}
                          >
                            {task.text || "（空白待办）"}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              openSearchResult(
                                task.pageId,
                                task.blockId,
                                task.text
                              )
                            }
                            className="mt-1 inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--craft-accent)]"
                          >
                            <span>{task.pageIcon}</span>
                            <span className="max-w-[180px] truncate">
                              {task.pageTitle}
                            </span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
