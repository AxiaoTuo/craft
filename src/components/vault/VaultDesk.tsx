import { useMemo, useState } from "react";
import {
  Activity,
  CircleAlert,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  PenLine,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { motion } from "framer-motion";
import { CRAFT_SPRING } from "@/lib/motion";
import { vaultError, vaultWrites } from "@/lib/vault";
import { vaultFilterLabel, vaultFolderName } from "@/lib/vaultNavigation";
import { getVaultZoneEditPolicy } from "@/lib/vaultWorkspaceBridge";
import { useAppStore } from "@/store/useAppStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultNote, VaultPackage, VaultSnapshot } from "@/types/vault";
import type { VaultAction } from "./VaultActions";
import { copyInstruction } from "./VaultControls";
import type { OpenNote } from "./VaultReader";

const queueLabels = [
  ["inboxPending", "待精读审批", "收件箱清空"],
  ["untappedGoldmines", "待转化金矿", "暂无可转化的知识卡"],
  ["ideasToDraft", "待开写选题", "暂无待开写的选题"],
  ["packagesToPublish", "待发布登记", "暂无待登记的内容包"],
  ["staleSeeds", "长期停滞", "没有超过阈值的 seed 笔记"],
] as const;

type DeskProps = { snapshot: VaultSnapshot; open: OpenNote; action: (action: VaultAction) => void };

export function VaultDesk({ snapshot, open, action, filter }: DeskProps & { filter?: string }) {
  const notesById = useMemo(() => new Map(snapshot.notes.map((note) => [note.id, note])), [snapshot.notes]);
  const byPackage = new Map(snapshot.packages.map((pack) => [pack.key, pack]));
  const [scope, setScope] = useState("all");
  const [sort, setSort] = useState("updated");
  const [compact, setCompact] = useState(false);
  const [expandingId, setExpandingId] = useState<string | null>(null);

  const inventory = snapshot.notes.filter((note) => note.id !== "90_System/catalog.md");
  const notes = (filter === "90_System" ? snapshot.notes : inventory)
    .filter((note) => {
      if (filter?.startsWith("tag:")) {
        const tag = filter.slice(4);
        if (!note.tags.some((value) => value === tag || value.startsWith(tag + "/"))) return false;
      } else if (filter && !note.id.startsWith(filter + "/")) return false;
      if (scope === "source") return note.zone === "10_Sources";
      if (scope === "evergreen") return note.status === "evergreen";
      if (scope === "output") return note.zone === "40_Content" || note.subZone === "thoughts";
      return true;
    })
    .sort((a, b) =>
      sort === "updated"
        ? b.updated.localeCompare(a.updated) || b.mtimeMs - a.mtimeMs
        : a.title.localeCompare(b.title, "zh-CN")
    );

  const mature = inventory.filter((note) => note.status === "evergreen").length;
  const seed = inventory.filter((note) => note.status === "seed").length;
  const percent = (n: number) => (inventory.length ? Math.round((n * 100) / inventory.length) : 0);

  const handleExpandIdea = async (ideaNoteId: string) => {
    if (expandingId) return;
    setExpandingId(ideaNoteId);
    try {
      const created = await vaultWrites.expandIdea(snapshot.vault.id, ideaNoteId);
      await useVaultStore.getState().reload(snapshot.vault.id);
      useAppStore.getState().showToast("已生成公众号 + 小红书双平台草稿包");
      open(created.wechatId);
    } catch (err: unknown) {
      useAppStore.getState().showToast(vaultError(err));
    } finally {
      setExpandingId(null);
    }
  };

  return (
    <>
      <HealthStrip snapshot={snapshot} open={open} />
      {!filter && (
        <section className="vault-queue-grid" aria-label="主编队列">
          {queueLabels.map(([key, title, empty]) => {
            const items = snapshot.queues[key];
            return (
              <motion.section layout="position" transition={CRAFT_SPRING} key={key} className="vault-panel vault-queue">
                <div className="vault-inline vault-spread">
                  <h2>{title}</h2>
                  <span className="vault-counter">{items.length}</span>
                </div>
                {!items.length && <p className="vault-muted">{empty}</p>}
                {items.length > 0 && key === "inboxPending" && (
                  <div className="vault-inline" style={{ flexWrap: "wrap" }}>
                    <button
                      className="vault-primary"
                      onClick={() =>
                        action({
                          kind: "triage",
                          noteIds: items.slice(0, 5).map((item) => item.noteId),
                        })
                      }
                    >
                      <Sparkles size={13} />
                      AI 精读审批（前 {Math.min(5, items.length)} 篇）
                    </button>
                  </div>
                )}
                {items.map((item) => {
                  const note = notesById.get(item.noteId);
                  if (!note) return null;
                  const pack = item.packageKey ? byPackage.get(item.packageKey) : undefined;
                  return (
                    <div className="vault-queue-item" key={item.noteId}>
                      <button className="vault-text-button" onClick={() => open(note.id)}>
                        {pack?.topic ?? note.title}
                      </button>
                      <p>{key === "ideasToDraft" ? note.angle ?? note.summary : note.summary}</p>
                      {item.days > 0 && <span className="vault-muted">{item.days} 天</span>}
                      {key === "inboxPending" && (
                        <div className="vault-inline">
                          <button onClick={() => action({ kind: "triage", noteIds: [note.id] })}>
                            <Sparkles size={12} /> 单篇精读审批
                          </button>
                        </div>
                      )}
                      {key === "untappedGoldmines" && (
                        <div className="vault-inline">
                          <button onClick={() => action({ kind: "thought", note })}>记观点</button>
                          <button onClick={() => action({ kind: "idea", note })}>转选题</button>
                        </div>
                      )}
                      {key === "ideasToDraft" && (
                        <div className="vault-inline">
                          <button
                            className="vault-primary"
                            disabled={expandingId === note.id}
                            onClick={() => void handleExpandIdea(note.id)}
                          >
                            {expandingId === note.id ? (
                              <>
                                <Loader2 size={12} className="animate-spin" /> 扩写中…
                              </>
                            ) : (
                              <>
                                <Sparkles size={12} /> AI 扩写草稿包
                              </>
                            )}
                          </button>
                          {item.prompt && (
                            <button onClick={() => void copyInstruction(item.prompt ?? "")}>
                              复制指令
                            </button>
                          )}
                        </div>
                      )}
                      {pack && (
                        <button onClick={() => action({ kind: "publish", package: pack })}>登记发布</button>
                      )}
                    </div>
                  );
                })}
              </motion.section>
            );
          })}
        </section>
      )}
      {!filter && (
        <section className="vault-overview vault-panel">
          <div>
            <strong>{inventory.length} 篇索引笔记</strong>
            <p className="vault-muted">
              seed {percent(seed)}% · evergreen {percent(mature)}%
            </p>
            <div className="vault-meter" aria-label="成熟度分布">
              <span style={{ width: `${percent(seed)}%` }} />
              <span style={{ width: `${percent(mature)}%` }} />
            </div>
          </div>
          <TrendStrip snapshot={snapshot} />
        </section>
      )}
      <section>
        <div className="vault-inline vault-spread vault-list-heading">
          <h2>
            {filter ? vaultFilterLabel(filter) : "全部笔记"} <span className="vault-muted">{notes.length}</span>
          </h2>
          <div className="vault-inline">
            <select aria-label="筛选笔记" value={scope} onChange={(event) => setScope(event.target.value)}>
              <option value="all">全部</option>
              <option value="source">素材</option>
              <option value="evergreen">常青</option>
              <option value="output">产出</option>
            </select>
            <select aria-label="排序" value={sort} onChange={(event) => setSort(event.target.value)}>
              <option value="updated">最近更新</option>
              <option value="title">标题</option>
            </select>
            <button onClick={() => setCompact(false)} aria-label="卡片视图" aria-pressed={!compact}>
              <LayoutGrid size={14} />
            </button>
            <button onClick={() => setCompact(true)} aria-label="列表视图" aria-pressed={compact}>
              <List size={14} />
            </button>
          </div>
        </div>
        {notes.length ? (
          <div className={compact ? "vault-list" : "vault-note-grid"}>
            {notes.map((note) => (
              <NoteCard key={note.id} note={note} open={open} />
            ))}
          </div>
        ) : (
          <p className="vault-muted">没有符合筛选条件的笔记</p>
        )}
      </section>
    </>
  );
}

function HealthStrip({ snapshot, open }: Pick<DeskProps, "snapshot" | "open">) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const isOffline = useVaultStore((s) => s.isOfflineCache);
  const connection = useVaultStore((s) => s.connection);
  const health = snapshot.health;
  return (
    <section className="vault-health">
      <div className="vault-inline vault-spread">
        <div className="vault-inline" role="status">
          <span
            className={`vault-dot ${
              !health.ranAt || !health.validatorAvailable ? "idle" : health.ok ? "ok" : "warning"
            }`}
          />
          {health.ranAt
            ? health.validatorAvailable
              ? health.ok
                ? "校验通过"
                : "校验发现问题"
              : health.reason ?? "无法校验"
            : "正在等待校验"}
          {health.validatorAvailable && (
            <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              <CircleAlert size={13} />
              {health.errorCount} 错误 · {health.warningCount} 警告
            </button>
          )}
          <span className="vault-tag">
            {isOffline ? "离线缓存只读" : connection.mode === "remote" ? "远程服务端" : "本地目录直连"}
          </span>
        </div>
        <button
          aria-label="刷新健康度"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            void useVaultStore
              .getState()
              .refreshHealth()
              .catch((err: unknown) => useAppStore.getState().showToast(vaultError(err)))
              .finally(() => setLoading(false));
          }}
        >
          <RefreshCw size={13} />
          {loading ? "校验中…" : "重新校验"}
        </button>
      </div>
      {expanded && (
        <ul>
          {health.issues.length ? (
            health.issues.map((issue, i) => {
              const path = issue.path;
              return (
                <li key={`${issue.code}-${i}`}>
                  {issue.severity === "error" ? "错误" : "警告"} · {issue.code} · {issue.message}
                  {path && snapshot.notes.some((note) => note.id === path) && (
                    <button onClick={() => open(path)}>打开笔记</button>
                  )}
                </li>
              );
            })
          ) : (
            <li>暂无校验问题</li>
          )}
        </ul>
      )}
    </section>
  );
}

function TrendStrip({ snapshot }: { snapshot: VaultSnapshot }) {
  const recent = snapshot.trend.slice(-6);
  const max = Math.max(
    1,
    ...recent.flatMap((value) => [value.sourcesAdded, value.knowledgeAdded, value.published])
  );
  return (
    <div className="vault-trends">
      <strong className="vault-inline">
        <Activity size={14} />
        近六个月输入与产出
      </strong>
      <div className="vault-bars">
        {recent.map((value) => {
          const label = `${value.month} · 输入 ${value.sourcesAdded} · 知识 ${value.knowledgeAdded} · 发布 ${value.published}`;
          return (
            <div className="vault-bar-group" key={value.month} title={label} tabIndex={0} aria-label={label}>
              <div>
                {[value.sourcesAdded, value.knowledgeAdded, value.published].map((count, index) => (
                  <span key={index} style={{ height: Math.max(2, (30 * count) / max) }} />
                ))}
              </div>
              <small>{value.month.slice(5)} 月</small>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function NoteCard({ note, open }: { note: VaultNote; open: OpenNote }) {
  const policy = getVaultZoneEditPolicy(note);
  return (
    <button className="vault-note-card" onClick={() => open(note.id)}>
      <div className="vault-inline vault-spread" style={{ width: "100%" }}>
        <span className="vault-card-zone">
          {vaultFolderName(note.zone)} · {note.status || note.noteType}
        </span>
        <span className="vault-muted" title={policy.label}>
          {policy.editableByDefault ? <PenLine size={11} /> : <Lock size={11} />}
        </span>
      </div>
      <strong>{note.title}</strong>
      {note.summary && (
        <span className="vault-card-summary">
          {note.summaryIsFallback && <span className="vault-muted">缺摘要 · </span>}
          {note.summary}
        </span>
      )}
      {note.tags.length > 0 && (
        <div className="vault-inline" style={{ flexWrap: "wrap", marginTop: "auto" }}>
          {note.tags.slice(0, 3).map((tag) => (
            <span key={tag} className="vault-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

export function VaultStudio({ snapshot, open, action }: DeskProps) {
  const { notes, packages } = snapshot;
  const [expandingId, setExpandingId] = useState<string | null>(null);

  const handleExpand = async (ideaId: string) => {
    if (expandingId) return;
    setExpandingId(ideaId);
    try {
      const created = await vaultWrites.expandIdea(snapshot.vault.id, ideaId);
      await useVaultStore.getState().reload(snapshot.vault.id);
      useAppStore.getState().showToast("已生成双平台草稿包");
      open(created.wechatId);
    } catch (err: unknown) {
      useAppStore.getState().showToast(vaultError(err));
    } finally {
      setExpandingId(null);
    }
  };

  const renderPackage = (pack: VaultPackage) => {
    const wechat = notes.find((n) => n.id === pack.wechat);
    const xhs = notes.find((n) => n.id === pack.xhs);
    const id = pack.wechat ?? pack.xhs ?? pack.notes[0];
    return (
      <div key={pack.key} className="vault-queue-item">
        <button className="vault-text-button" disabled={!id} onClick={() => open(id)}>
          {pack.topic}
        </button>
        <p>
          公众号 {wechat ? `${wechat.charCount} 字` : "缺稿"} · 小红书 {xhs?.status || "缺稿"} · {pack.assets.length} 张配图
        </p>
        {pack.stage === "drafts" && (
          <button onClick={() => action({ kind: "publish", package: pack })}>登记发布</button>
        )}
      </div>
    );
  };

  const columns = [
    {
      title: "观点",
      headerAction: <button onClick={() => action({ kind: "thought" })}>+ 记观点</button>,
      nodes: notes
        .filter((n) => n.subZone === "thoughts")
        .map((note) => (
          <div className="vault-studio-card" key={note.id}>
            <NoteCard note={note} open={open} />
            <button onClick={() => action({ kind: "idea", note })}>立项选题</button>
          </div>
        )),
    },
    {
      title: "选题池",
      headerAction: <button onClick={() => action({ kind: "idea" })}>+ 立选题</button>,
      nodes: notes
        .filter((n) => n.subZone === "ideas")
        .map((note) => (
          <div className="vault-studio-card" key={note.id}>
            <NoteCard note={note} open={open} />
            <button
              className="vault-primary"
              disabled={expandingId === note.id}
              onClick={() => void handleExpand(note.id)}
            >
              {expandingId === note.id ? "扩写中…" : "AI 扩写公众号+小红书"}
            </button>
          </div>
        )),
    },
    {
      title: "在写",
      headerAction: <button onClick={() => action({ kind: "draft" })}>+ 新草稿包</button>,
      nodes: packages.filter((p) => p.stage === "drafts").map(renderPackage),
    },
    {
      title: "已发布",
      headerAction: null,
      nodes: packages.filter((p) => p.stage === "published").map(renderPackage),
    },
  ];

  return (
    <section className="vault-studio" aria-label="观点与产出">
      {columns.map(({ title, headerAction, nodes }) => (
        <section className="vault-panel" key={title}>
          <div className="vault-inline vault-spread">
            <div className="vault-inline">
              <h2>{title}</h2>
              <span className="vault-counter">{nodes.length}</span>
            </div>
            {headerAction}
          </div>
          {nodes.length ? (
            nodes
          ) : (
            <p className="vault-muted">
              暂无{title === "在写" || title === "已发布" ? "内容包" : title}
            </p>
          )}
        </section>
      ))}
    </section>
  );
}
