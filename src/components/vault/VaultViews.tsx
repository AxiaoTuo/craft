import { useMemo, useState } from "react";
import {
  CalendarDays,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  LayoutTemplate,
  Pin,
  PinOff,
  Search,
  Sparkles,
  Tags as TagsIcon,
} from "lucide-react";
import { motion } from "framer-motion";
import { CRAFT_SPRING } from "@/lib/motion";
import { vaultError, vaultWrites } from "@/lib/vault";
import { vaultFolderName } from "@/lib/vaultNavigation";
import {
  buildVaultCalendarIndex,
  isVaultCatalogNote,
  projectVaultSnapshotToWorkspace,
  VAULT_STANDARD_TEMPLATES,
} from "@/lib/vaultWorkspaceBridge";
import { useShellStore } from "@/store/useShellStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultSnapshot } from "@/types/vault";
import type { VaultAction } from "./VaultActions";
import { NoteCard } from "./VaultDesk";
import type { OpenNote } from "./VaultReader";

const PINNED_TAGS_KEY = "xt-craft:vault-pinned-tags:v1";

function loadPinnedVaultTags(): string[] {
  try {
    if (typeof globalThis.localStorage === "undefined") return [];
    const raw = globalThis.localStorage.getItem(PINNED_TAGS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function savePinnedVaultTags(tags: string[]): void {
  try {
    if (typeof globalThis.localStorage === "undefined") return;
    globalThis.localStorage.setItem(PINNED_TAGS_KEY, JSON.stringify(tags));
  } catch {
    // Ignore storage quota errors
  }
}

export function VaultAllNotesView({
  snapshot,
  open,
  action,
}: {
  snapshot: VaultSnapshot;
  open: OpenNote;
  action: (action: VaultAction) => void;
}) {
  const [zone, setZone] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [query, setQuery] = useState("");
  const all = snapshot.notes.filter((n) => !isVaultCatalogNote(n));
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all
      .filter((note) => {
        if (zone !== "all" && note.zone !== zone) return false;
        if (status === "goldmine" && !note.isUntappedGoldmine) return false;
        if (status !== "all" && status !== "goldmine" && note.status !== status) return false;
        if (!q) return true;
        return (
          note.title.toLowerCase().includes(q) ||
          note.summary.toLowerCase().includes(q) ||
          note.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => b.updated.localeCompare(a.updated) || b.mtimeMs - a.mtimeMs);
  }, [all, query, status, zone]);

  return (
    <section className="vault-fused-view">
      <div className="vault-panel vault-inline vault-spread" style={{ flexWrap: "wrap" }}>
        <div className="vault-inline" style={{ flexWrap: "wrap" }}>
          {(
            [
              ["all", "全部"],
              ["00_Inbox", "收件箱"],
              ["10_Sources", "素材库"],
              ["20_Knowledge", "知识卡"],
              ["30_Me", "我的空间"],
              ["40_Content", "创作输出"],
              ["90_System", "系统资料"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={zone === key ? "vault-primary" : ""}
              onClick={() => setZone(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="vault-inline">
          <select aria-label="状态筛选" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">全部状态</option>
            <option value="seed">seed</option>
            <option value="evergreen">evergreen</option>
            <option value="inbox">inbox</option>
            <option value="goldmine">未转化金矿</option>
          </select>
          <div className="vault-inline">
            <Search size={14} />
            <input
              aria-label="筛选卡片"
              value={query}
              placeholder="过滤标题、摘要或标签…"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button className="vault-primary" onClick={() => action({ kind: "thought" })}>
            + 记观点
          </button>
          <button onClick={() => action({ kind: "idea" })}>+ 立选题</button>
        </div>
      </div>

      {filtered.length ? (
        <div className="vault-note-grid">
          {filtered.map((note) => (
            <NoteCard key={note.id} note={note} open={open} />
          ))}
        </div>
      ) : (
        <p className="vault-muted">当前筛选条件下暂无笔记</p>
      )}
    </section>
  );
}

export function VaultCalendarView({ snapshot, open }: { snapshot: VaultSnapshot; open: OpenNote }) {
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedDate, setSelectedDate] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const calendarMap = useMemo(() => buildVaultCalendarIndex(snapshot.notes), [snapshot.notes]);

  const monthStr = `${cursor.year}-${String(cursor.month + 1).padStart(2, "0")}`;
  const firstDay = new Date(cursor.year, cursor.month, 1).getDay();
  const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const cells: Array<string | null> = [
    ...Array.from({ length: firstDay }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => `${monthStr}-${String(i + 1).padStart(2, "0")}`),
  ];

  const selectedBucket = calendarMap.get(selectedDate);
  const shiftMonth = (delta: number) => {
    const next = new Date(cursor.year, cursor.month + delta, 1);
    setCursor({ year: next.getFullYear(), month: next.getMonth() });
  };

  return (
    <section className="vault-calendar-layout">
      <section className="vault-panel">
        <div className="vault-inline vault-spread" style={{ marginBottom: 12 }}>
          <h2 className="vault-inline">
            <CalendarDays size={16} />
            {cursor.year} 年 {cursor.month + 1} 月知识脉搏
          </h2>
          <div className="vault-inline">
            <button aria-label="上个月" onClick={() => shiftMonth(-1)}>
              <ChevronLeft size={14} />
            </button>
            <button
              onClick={() => {
                const now = new Date();
                setCursor({ year: now.getFullYear(), month: now.getMonth() });
                setSelectedDate(now.toLocaleDateString("sv-SE"));
              }}
            >
              今天
            </button>
            <button aria-label="下个月" onClick={() => shiftMonth(1)}>
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
        <div className="vault-cal-weekdays">
          {["日", "一", "二", "三", "四", "五", "六"].map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div className="vault-cal-grid">
          {cells.map((dateStr, idx) => {
            if (!dateStr) return <div key={`empty-${idx}`} className="vault-cal-empty" />;
            const bucket = calendarMap.get(dateStr);
            const total = bucket
              ? bucket.created.length + bucket.updated.length + bucket.published.length
              : 0;
            return (
              <button
                key={dateStr}
                className={`vault-cal-cell ${selectedDate === dateStr ? "active" : ""}`}
                onClick={() => setSelectedDate(dateStr)}
              >
                <span>{Number(dateStr.slice(-2))}</span>
                {total > 0 && (
                  <small className="vault-cal-dots">
                    {bucket?.created.length ? <i className="c" title="新建" /> : null}
                    {bucket?.updated.length ? <i className="u" title="更新" /> : null}
                    {bucket?.published.length ? <i className="p" title="发布" /> : null}
                  </small>
                )}
              </button>
            );
          })}
        </div>
      </section>

      <section className="vault-panel">
        <h2>{selectedDate} 知识记录</h2>
        {!selectedBucket ? (
          <p className="vault-muted">当天暂无创建、更新或发布记录</p>
        ) : (
          <div className="vault-cal-feed">
            {(
              [
                ["新建入库", selectedBucket.created],
                ["推进更新", selectedBucket.updated],
                ["正式发布", selectedBucket.published],
              ] as const
            ).map(
              ([label, list]) =>
                list.length > 0 && (
                  <div key={label}>
                    <strong className="vault-muted">{label}</strong>
                    <div className="vault-note-grid" style={{ marginTop: 8 }}>
                      {list.map((note) => (
                        <NoteCard key={`${label}-${note.id}`} note={note} open={open} />
                      ))}
                    </div>
                  </div>
                )
            )}
          </div>
        )}
      </section>
    </section>
  );
}

export function VaultTasksView({
  snapshot,
  open,
  action,
}: {
  snapshot: VaultSnapshot;
  open: OpenNote;
  action: (action: VaultAction) => void;
}) {
  const projected = useMemo(() => projectVaultSnapshotToWorkspace(snapshot), [snapshot]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const byId = useMemo(() => new Map(snapshot.notes.map((n) => [n.id, n])), [snapshot.notes]);
  const byPkg = useMemo(() => new Map(snapshot.packages.map((p) => [p.key, p])), [snapshot.packages]);

  const categoryLabels = {
    inbox: "待精读审批",
    goldmine: "待转化金矿",
    idea: "待开写选题",
    publish: "待发布登记",
    stale: "长期停滞",
  } as const;

  const handleExpand = async (noteId: string) => {
    setBusyId(noteId);
    try {
      const res = await vaultWrites.expandIdea(snapshot.vault.id, noteId);
      await useVaultStore.getState().reload(snapshot.vault.id);
      useShellStore.getState().showToast("双平台草稿包已生成");
      open(res.wechatId);
    } catch (err: unknown) {
      useShellStore.getState().showToast(vaultError(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="vault-fused-view">
      <div className="vault-panel vault-inline vault-spread">
        <div className="vault-inline">
          <CheckSquare size={16} />
          <h2>知识库待办与决策中心</h2>
          <span className="vault-counter">{projected.tasks.length}</span>
        </div>
        {snapshot.queues.inboxPending.length > 0 && (
          <button
            className="vault-primary"
            onClick={() =>
              action({
                kind: "triage",
                noteIds: snapshot.queues.inboxPending.slice(0, 5).map((i) => i.noteId),
              })
            }
          >
            <Sparkles size={14} /> 批量 AI 精读审批
          </button>
        )}
      </div>

      {!projected.tasks.length ? (
        <div className="vault-panel">
          <p className="vault-muted">所有主编队列已清空，知识流转顺畅 ✓</p>
        </div>
      ) : (
        <div className="vault-list">
          {projected.tasks.map((task) => {
            const note = byId.get(task.noteId);
            const pack = task.packageKey ? byPkg.get(task.packageKey) : undefined;
            return (
              <motion.div
                layout="position"
                transition={CRAFT_SPRING}
                key={task.id}
                className="vault-panel vault-inline vault-spread"
              >
                <div style={{ minWidth: 0 }}>
                  <div className="vault-inline">
                    <span className="vault-tag">{categoryLabels[task.category]}</span>
                    {task.days > 0 && <span className="vault-muted">{task.days} 天</span>}
                  </div>
                  <button className="vault-text-button" onClick={() => open(task.noteId)}>
                    {task.title}
                  </button>
                  <p className="vault-muted">{task.subtitle}</p>
                </div>
                <div className="vault-inline">
                  {task.category === "inbox" && (
                    <button
                      className="vault-primary"
                      onClick={() => action({ kind: "triage", noteIds: [task.noteId] })}
                    >
                      AI 精读审批
                    </button>
                  )}
                  {task.category === "goldmine" && note && (
                    <>
                      <button onClick={() => action({ kind: "thought", note })}>记观点</button>
                      <button onClick={() => action({ kind: "idea", note })}>转选题</button>
                    </>
                  )}
                  {task.category === "idea" && (
                    <button
                      className="vault-primary"
                      disabled={busyId === task.noteId}
                      onClick={() => void handleExpand(task.noteId)}
                    >
                      {busyId === task.noteId ? "扩写中…" : "AI 一键扩写"}
                    </button>
                  )}
                  {task.category === "publish" && pack && (
                    <button onClick={() => action({ kind: "publish", package: pack })}>登记发布</button>
                  )}
                  <button onClick={() => open(task.noteId)}>打开</button>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function VaultTemplatesView({
  action,
}: {
  action: (action: VaultAction) => void;
}) {
  return (
    <section className="vault-fused-view">
      <div className="vault-panel">
        <div className="vault-inline">
          <LayoutTemplate size={16} />
          <h2>90_System/templates 规范模板库</h2>
        </div>
        <p className="vault-muted" style={{ marginTop: 6 }}>
          所有笔记与内容包严格按七字段 Frontmatter 模板派生，写入后自动通过 validate_kb.py 校验门禁。
        </p>
      </div>
      <div className="vault-note-grid">
        {VAULT_STANDARD_TEMPLATES.map((tpl) => (
          <div key={tpl.id} className="vault-panel vault-studio-card">
            <span className="vault-card-zone">{tpl.zone}</span>
            <strong>{tpl.name}</strong>
            <p className="vault-muted">{tpl.description}</p>
            <code className="vault-muted">{tpl.filePath}</code>
            {tpl.directCreateKind && (
              <button
                className="vault-primary"
                onClick={() => action({ kind: tpl.directCreateKind! })}
              >
                <FilePlus2 size={13} /> 基于此模板新建
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function VaultTagWorkspaceView({
  snapshot,
  open,
}: {
  snapshot: VaultSnapshot;
  open: OpenNote;
}) {
  const [pinned, setPinned] = useState<string[]>(() => loadPinnedVaultTags());
  const tags = useMemo(() => Object.keys(snapshot.tagTree).sort(), [snapshot.tagTree]);
  const [selectedTag, setSelectedTag] = useState<string>(() => pinned[0] ?? tags[0] ?? "");

  const togglePin = (tag: string) => {
    const next = pinned.includes(tag) ? pinned.filter((t) => t !== tag) : [...pinned, tag];
    setPinned(next);
    savePinnedVaultTags(next);
  };

  const matchingNotes = useMemo(
    () =>
      snapshot.notes.filter(
        (n) =>
          !isVaultCatalogNote(n) &&
          selectedTag &&
          n.tags.some((t) => t === selectedTag || t.startsWith(`${selectedTag}/`))
      ),
    [selectedTag, snapshot.notes]
  );

  return (
    <section className="vault-tags-workspace">
      <aside className="vault-panel craft-scroll">
        {pinned.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <strong className="vault-muted">置顶标签</strong>
            <ul className="vault-tag-tree" style={{ marginTop: 6 }}>
              {pinned.map((tag) => (
                <li key={`pin-${tag}`} className="vault-inline vault-spread">
                  <button
                    className={selectedTag === tag ? "vault-primary" : ""}
                    onClick={() => setSelectedTag(tag)}
                  >
                    <TagsIcon size={12} /> {tag}
                  </button>
                  <button aria-label="取消置顶" onClick={() => togglePin(tag)}>
                    <PinOff size={12} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <strong className="vault-muted">全部层级标签 ({tags.length})</strong>
        <ul className="vault-tag-tree" style={{ marginTop: 6 }}>
          {tags.map((tag) => {
            const count = snapshot.tagTree[tag] ?? 0;
            const isPinned = pinned.includes(tag);
            return (
              <li key={tag} className="vault-inline vault-spread">
                <button
                  className={selectedTag === tag ? "vault-primary" : ""}
                  onClick={() => setSelectedTag(tag)}
                >
                  <TagsIcon size={12} /> {tag} <span className="vault-counter">{count}</span>
                </button>
                <button
                  aria-label={isPinned ? "取消置顶" : "置顶标签"}
                  onClick={() => togglePin(tag)}
                >
                  {isPinned ? <PinOff size={12} /> : <Pin size={12} />}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="vault-panel">
        <div className="vault-inline vault-spread" style={{ marginBottom: 12 }}>
          <h2>
            {selectedTag ? `#${selectedTag}` : "选择标签"} · {matchingNotes.length} 篇
          </h2>
          {selectedTag && (
            <span className="vault-muted">
              覆盖 {new Set(matchingNotes.map((n) => vaultFolderName(n.zone))).size} 个分区
            </span>
          )}
        </div>
        {matchingNotes.length ? (
          <div className="vault-note-grid">
            {matchingNotes.map((note) => (
              <NoteCard key={note.id} note={note} open={open} />
            ))}
          </div>
        ) : (
          <p className="vault-muted">暂无关联笔记</p>
        )}
      </section>
    </section>
  );
}
