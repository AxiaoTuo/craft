import {
  Download,
  ExternalLink,
  Eye,
  GitBranch,
  Link2,
  Loader2,
  Lock,
  PenLine,
  Save,
  Send,
  Sparkles,
  Unlock,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { downloadMarkdownFile } from "@/lib/persistence";
import { vaultApi, vaultAssetUrl, vaultError, vaultWrites } from "@/lib/vault";
import { getVaultZoneEditPolicy } from "@/lib/vaultWorkspaceBridge";
import { useAppStore } from "@/store/useAppStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultDetail, VaultSnapshot, VaultTabTarget } from "@/types/vault";
import { ReadOnlyCraftRenderer, scrollVaultHeading } from "./ReadOnlyCraftRenderer";
import type { VaultAction } from "./VaultActions";
import { copyInstruction, splitTags } from "./VaultControls";

export type OpenNote = (id: string, background?: boolean, heading?: string) => void;

export function VaultReader({
  snapshot,
  target,
  open,
  action,
}: {
  snapshot: VaultSnapshot;
  target: Extract<VaultTabTarget, { type: "note" }>;
  open: OpenNote;
  action: (action: VaultAction) => void;
}) {
  const origin = snapshot.notes.find((note) => note.id === target.noteId);
  const pack = snapshot.packages.find((candidate) => candidate.key === origin?.packageKey);
  const displayed =
    target.segment === "wechat"
      ? pack?.wechat ?? target.noteId
      : target.segment === "xhs"
      ? pack?.xhs ?? target.noteId
      : target.noteId;
  const version = snapshot.notes.find((note) => note.id === displayed)?.contentHash;

  const [loaded, setLoaded] = useState<{ id: string; root: string; detail: VaultDetail } | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [editState, setEditState] = useState<{
    noteId: string;
    editing: boolean;
    unlocked: boolean;
    draft: string;
    saving: boolean;
    saveError: string;
    linkFilter: string;
  } | null>(null);

  const body = useRef<HTMLDivElement>(null);
  const showInspector = useAppStore((state) => state.isInspectorOpen && !state.focusMode);
  const root = snapshot.vault.rootPath;

  useEffect(() => {
    if (!version) return;
    let current = true;
    setError(null);
    void vaultApi
      .detail(snapshot.vault.id, displayed)
      .then((detail) => {
        if (!current) return;
        setLoaded({ id: displayed, root, detail });
        const policy = getVaultZoneEditPolicy(detail.note);
        setEditState((prev) => {
          if (prev && prev.noteId === displayed && prev.draft !== detail.body && prev.editing) {
            return prev;
          }
          return {
            noteId: displayed,
            editing: policy.editableByDefault,
            unlocked: policy.editableByDefault,
            draft: detail.body.replace(/^\r?\n/, ""),
            saving: false,
            saveError: "",
            linkFilter: "",
          };
        });
      })
      .catch((err: unknown) => {
        if (current) setError({ id: displayed, message: vaultError(err) });
      });
    return () => {
      current = false;
    };
  }, [displayed, root, snapshot.vault.id, version, snapshot.generatedAt]);

  if (!origin) {
    const stem = target.noteId.split("/").at(-1)?.replace(/\.md$/iu, "");
    const found = snapshot.notes.filter((note) => note.stem === stem);
    return (
      <section className="vault-center">
        <h2>文件已移动或删除</h2>
        {found.map((note) => (
          <button key={note.id} onClick={() => open(note.id)}>
            打开 {note.title}
          </button>
        ))}
        {!found.length && (
          <button onClick={() => useAppStore.getState().setQuickSearchOpen(true)}>搜索笔记</button>
        )}
      </section>
    );
  }

  if (error?.id === displayed) {
    return (
      <div role="alert" className="vault-center vault-error">
        {error.message}
      </div>
    );
  }

  const detail = loaded?.id === displayed && loaded.root === root ? loaded.detail : null;
  const setSegment = (segment: "wechat" | "xhs" | "gallery") =>
    useAppStore
      .getState()
      .openVaultTab(snapshot.vault.id, { type: "note", noteId: origin.id, segment }, origin.title);

  if (!detail) {
    return (
      <div className="vault-center" role="status">
        正在读取笔记…
      </div>
    );
  }

  const policy = getVaultZoneEditPolicy(detail.note);
  const currentEdit =
    editState && editState.noteId === detail.note.id
      ? editState
      : {
          noteId: detail.note.id,
          editing: policy.editableByDefault,
          unlocked: policy.editableByDefault,
          draft: detail.body.replace(/^\r?\n/, ""),
          saving: false,
          saveError: "",
          linkFilter: "",
        };
  const isDirty = currentEdit.draft.trim() !== detail.body.trim();

  const handleSaveBody = async () => {
    if (currentEdit.saving || !policy.canUnlock) return;
    setEditState((prev) => (prev ? { ...prev, saving: true, saveError: "" } : prev));
    try {
      const nextDetail = await vaultWrites.updateBody({
        vaultId: snapshot.vault.id,
        noteId: detail.note.id,
        expectedHash: detail.contentHash,
        body: currentEdit.draft,
      });
      setLoaded({ id: detail.note.id, root, detail: nextDetail });
      setEditState({
        noteId: detail.note.id,
        editing: policy.editableByDefault ? currentEdit.editing : false,
        unlocked: policy.editableByDefault,
        draft: nextDetail.body.replace(/^\r?\n/, ""),
        saving: false,
        saveError: "",
        linkFilter: "",
      });
      await useVaultStore.getState().reload(snapshot.vault.id);
      useAppStore.getState().showToast("正文已保存并通过 validate_kb.py 校验");
    } catch (err: unknown) {
      setEditState((prev) => (prev ? { ...prev, saving: false, saveError: vaultError(err) } : prev));
    }
  };

  const linkCandidates = currentEdit.linkFilter.trim()
    ? snapshot.notes
        .filter(
          (n) =>
            n.id !== detail.note.id &&
            n.id !== "90_System/catalog.md" &&
            (n.title.toLowerCase().includes(currentEdit.linkFilter.toLowerCase()) ||
              n.stem.toLowerCase().includes(currentEdit.linkFilter.toLowerCase()))
        )
        .slice(0, 6)
    : [];

  return (
    <div className="vault-reader-layout">
      <article className="vault-reader craft-scroll">
        <header>
          <div className="vault-inline vault-spread" style={{ flexWrap: "wrap" }}>
            <div className="vault-inline vault-muted">
              {policy.editableByDefault || currentEdit.unlocked ? (
                <PenLine size={13} />
              ) : (
                <Lock size={13} />
              )}
              <span>{policy.label}</span>
              <span>· {detail.note.id}</span>
              <span>· {detail.note.charCount} 字</span>
            </div>

            {target.segment !== "gallery" && policy.canUnlock && (
              <div className="vault-inline">
                {policy.editableByDefault ? (
                  <>
                    <button
                      type="button"
                      className={currentEdit.editing ? "vault-primary" : ""}
                      onClick={() =>
                        setEditState({ ...currentEdit, editing: true })
                      }
                    >
                      <PenLine size={12} /> 编辑正文
                    </button>
                    <button
                      type="button"
                      className={!currentEdit.editing ? "vault-primary" : ""}
                      onClick={() =>
                        setEditState({ ...currentEdit, editing: false })
                      }
                    >
                      <Eye size={12} /> 阅读渲染
                    </button>
                  </>
                ) : !currentEdit.unlocked ? (
                  <button
                    type="button"
                    onClick={() =>
                      setEditState({
                        ...currentEdit,
                        unlocked: true,
                        editing: true,
                        draft: detail.body.replace(/^\r?\n/, ""),
                      })
                    }
                  >
                    <Unlock size={12} /> 解锁微调正文
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      setEditState({
                        ...currentEdit,
                        unlocked: false,
                        editing: false,
                        draft: detail.body.replace(/^\r?\n/, ""),
                        saveError: "",
                      })
                    }
                  >
                    <Lock size={12} /> 恢复只读保护
                  </button>
                )}

                {currentEdit.editing && (
                  <button
                    type="button"
                    className="vault-primary"
                    disabled={currentEdit.saving || !isDirty}
                    onClick={() => void handleSaveBody()}
                  >
                    {currentEdit.saving ? (
                      <>
                        <Loader2 size={12} className="animate-spin" /> 校验保存中…
                      </>
                    ) : (
                      <>
                        <Save size={12} /> {isDirty ? "保存正文 (⌘S)" : "已同步"}
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>

          <h1>{detail.note.title}</h1>
          {pack && (
            <div className="vault-inline vault-segments">
              <button
                disabled={!pack.wechat}
                aria-pressed={displayed === pack.wechat && target.segment !== "gallery"}
                onClick={() => setSegment("wechat")}
              >
                公众号长文
              </button>
              <button
                disabled={!pack.xhs}
                aria-pressed={displayed === pack.xhs && target.segment !== "gallery"}
                onClick={() => setSegment("xhs")}
              >
                小红书图文
              </button>
              <button
                aria-pressed={target.segment === "gallery"}
                onClick={() => setSegment("gallery")}
              >
                配图 · {pack.assets.length}
              </button>
            </div>
          )}
          {target.segment !== "gallery" && (
            <Metadata key={detail.note.id} detail={detail} snapshot={snapshot} />
          )}
        </header>

        {target.segment === "gallery" && pack ? (
          <div className="vault-gallery">
            {!pack.assets.length && <p className="vault-muted">暂无配图</p>}
            {pack.assets.map((asset) =>
              asset.toLowerCase().endsWith(".pdf") ? (
                <a key={asset} href={vaultAssetUrl(asset)} target="_blank" rel="noreferrer">
                  {asset.split("/").at(-1)}
                </a>
              ) : (
                <figure key={asset}>
                  <img src={vaultAssetUrl(asset)} alt={asset.split("/").at(-1) ?? ""} />
                  <figcaption>{asset.split("/").at(-1)}</figcaption>
                </figure>
              )
            )}
          </div>
        ) : currentEdit.editing && policy.canUnlock ? (
          <div className="vault-editor-pane">
            <div className="vault-inline vault-spread" style={{ marginBottom: 8 }}>
              <div className="vault-inline">
                <Link2 size={13} className="vault-muted" />
                <input
                  value={currentEdit.linkFilter}
                  onChange={(e) => setEditState({ ...currentEdit, linkFilter: e.target.value })}
                  placeholder="快速插入双链：输入笔记名…"
                  style={{ width: 220 }}
                />
                {linkCandidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    className="vault-tag"
                    onClick={() =>
                      setEditState({
                        ...currentEdit,
                        draft: `${currentEdit.draft.trimEnd()}\n- [[${cand.stem}]]`,
                        linkFilter: "",
                      })
                    }
                  >
                    + [[{cand.stem}]]
                  </button>
                ))}
              </div>
              {isDirty && (
                <button
                  type="button"
                  disabled={currentEdit.saving}
                  onClick={() =>
                    setEditState({
                      ...currentEdit,
                      draft: detail.body.replace(/^\r?\n/, ""),
                      saveError: "",
                    })
                  }
                >
                  放弃更改
                </button>
              )}
            </div>
            {currentEdit.saveError && (
              <p role="alert" className="vault-error" style={{ marginBottom: 8 }}>
                {currentEdit.saveError}
              </p>
            )}
            <textarea
              aria-label="笔记正文编辑器"
              className="vault-markdown-editor craft-selectable craft-scroll"
              value={currentEdit.draft}
              onChange={(e) => setEditState({ ...currentEdit, draft: e.target.value })}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void handleSaveBody();
                }
              }}
            />
          </div>
        ) : (
          <div ref={body}>
            <ReadOnlyCraftRenderer
              detail={detail}
              notes={snapshot.notes}
              heading={target.heading}
              onOpen={open}
            />
          </div>
        )}
      </article>
      {showInspector && (
        <ReaderInspector
          snapshot={snapshot}
          detail={detail}
          open={open}
          action={action}
          jump={(title) => scrollVaultHeading(body.current, title)}
        />
      )}
    </div>
  );
}

function Metadata({ detail, snapshot }: { detail: VaultDetail; snapshot: VaultSnapshot }) {
  const note = detail.note;
  const [editing, setEditing] = useState(false);
  const [base, setBase] = useState(detail);
  const [status, setStatus] = useState(note.status);
  const [tags, setTags] = useState(note.tags.join(", "));
  const [summary, setSummary] = useState(note.summaryIsFallback ? "" : note.summary);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEdit = note.id !== "90_System/catalog.md";
  const syncForm = () => {
    setBase(detail);
    setStatus(note.status);
    setTags(note.tags.join(", "));
    setSummary(note.summaryIsFallback ? "" : note.summary);
    setError("");
  };
  if (!editing) {
    return (
      <div className="vault-meta">
        <div className="vault-inline">
          <span className="vault-tag">{note.status || "无状态"}</span>
          {note.tags.map((tag) => (
            <span key={tag} className="vault-tag">
              {tag}
            </span>
          ))}
          {canEdit && (
            <button
              onClick={() => {
                syncForm();
                setEditing(true);
              }}
            >
              <PenLine size={13} />
              编辑元数据
            </button>
          )}
        </div>
        <p className="select-text">
          {note.summaryIsFallback && <span className="vault-muted">缺摘要 · </span>}
          {note.summary}
        </p>
        {(note.angle || note.platforms.length > 0) && (
          <p className="vault-muted">
            {note.angle} {note.platforms.join(" · ")}
          </p>
        )}
      </div>
    );
  }
  const inbox = note.zone === "00_Inbox";
  return (
    <form
      className="vault-meta vault-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const fields = {
          status: status !== base.note.status ? status : undefined,
          tags: tags !== base.note.tags.join(", ") ? splitTags(tags) : undefined,
          summary:
            summary !== (base.note.summaryIsFallback ? "" : base.note.summary) ? summary : undefined,
        };
        if (!fields.status && !fields.tags && fields.summary === undefined) {
          setEditing(false);
          return;
        }
        setBusy(true);
        setError("");
        void vaultWrites
          .update({
            ...fields,
            vaultId: snapshot.vault.id,
            noteId: note.id,
            expectedHash: base.contentHash,
          })
          .then(async () => {
            await useVaultStore.getState().reload(snapshot.vault.id);
            setEditing(false);
            useAppStore.getState().showToast("元数据已保存");
          })
          .catch((err: unknown) => {
            setError(vaultError(err));
            void useVaultStore.getState().reload(snapshot.vault.id);
          })
          .finally(() => setBusy(false));
      }}
    >
      <label>
        状态
        <select required value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="" disabled>
            选择状态
          </option>
          {(inbox ? ["inbox"] : ["seed", "evergreen", "archived"]).map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <label>
        标签
        <input
          required={!inbox}
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          placeholder="用逗号分隔"
        />
      </label>
      <div className="vault-inline">
        {Object.keys(snapshot.tagTree)
          .filter(
            (tag) =>
              !splitTags(tags).includes(tag) &&
              (!tags || tag.includes(tags.split(/[,，]/u).at(-1)?.trim() ?? ""))
          )
          .slice(0, 5)
          .map((tag) => (
            <button
              type="button"
              key={tag}
              onClick={() => {
                const parts = splitTags(tags);
                if (parts.length && tag.includes(parts.at(-1) ?? "")) parts.pop();
                setTags([...parts, tag].join(", "));
              }}
            >
              {tag}
            </button>
          ))}
      </div>
      <label>
        摘要
        <input
          required={!inbox}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
        />
      </label>
      {error && (
        <p className="vault-error" role="alert">
          {error}
        </p>
      )}
      <div className="vault-inline">
        <button className="vault-primary" disabled={busy} type="submit">
          {busy ? "正在保存…" : "保存"}
        </button>
        <button disabled={busy} type="button" onClick={() => setEditing(false)}>
          取消
        </button>
        {base.contentHash !== detail.contentHash && (
          <button disabled={busy} type="button" onClick={syncForm}>
            载入最新版
          </button>
        )}
      </div>
    </form>
  );
}

function ReaderInspector({
  snapshot,
  detail,
  open,
  jump,
  action,
}: {
  snapshot: VaultSnapshot;
  detail: VaultDetail;
  open: OpenNote;
  jump: (title: string) => void;
  action: (action: VaultAction) => void;
}) {
  const [tab, setTab] = useState<"relations" | "ai" | "meta" | "tools">("relations");
  const [editors, setEditors] = useState<Awaited<ReturnType<typeof vaultApi.editors>>>([]);
  const [expanding, setExpanding] = useState(false);
  const [syncingGit, setSyncingGit] = useState(false);

  const note = detail.note;
  const id = note.id;
  const pack = snapshot.packages.find((p) => p.key === note.packageKey);
  const noteIssues = useMemo(
    () => snapshot.health.issues.filter((issue) => issue.path === id),
    [id, snapshot.health.issues]
  );

  useEffect(() => {
    void vaultApi.editors().then(setEditors).catch(() => setEditors([]));
  }, []);

  const notes = new Map(snapshot.notes.map((n) => [n.id, n]));
  const edges = snapshot.edges.filter((edge) => edge.from === id || edge.to === id);
  const roles = [
    [
      "上游素材",
      edges
        .filter(
          (edge) =>
            edge.to === id &&
            (edge.kind === "source_to_knowledge" || edge.kind === "source_to_output")
        )
        .map((edge) => edge.from),
    ],
    [
      "上游知识",
      edges
        .filter((edge) => edge.to === id && edge.kind === "knowledge_to_output")
        .map((edge) => edge.from),
    ],
    [
      "下游知识",
      edges
        .filter((edge) => edge.from === id && edge.kind === "source_to_knowledge")
        .map((edge) => edge.to),
    ],
    [
      "下游产出",
      edges
        .filter(
          (edge) =>
            edge.from === id &&
            ["knowledge_to_output", "source_to_output"].includes(edge.kind)
        )
        .map((edge) => edge.to),
    ],
    [
      "同层关联",
      edges
        .filter((edge) => edge.kind === "peer_reference")
        .map((edge) => (edge.to === id ? edge.from : edge.to)),
    ],
    [
      "所属 MOC",
      edges
        .filter((edge) => edge.kind === "moc_membership" && edge.to === id)
        .map((edge) => edge.from),
    ],
  ] as const;

  const links = (ids: string[]) =>
    [...new Set(ids)].map((path) => (
      <button key={path} onClick={() => open(path)}>
        {notes.get(path)?.title ?? path}
      </button>
    ));
  const context = [...note.outgoing, ...note.incoming].filter(
    (path) => notes.get(path)?.role === "context"
  );

  const handleExpandIdea = async () => {
    if (expanding) return;
    setExpanding(true);
    try {
      const created = await vaultWrites.expandIdea(snapshot.vault.id, id);
      await useVaultStore.getState().reload(snapshot.vault.id);
      useAppStore.getState().showToast("已扩写公众号 + 小红书双平台草稿包");
      open(created.wechatId);
    } catch (err: unknown) {
      useAppStore.getState().showToast(vaultError(err));
    } finally {
      setExpanding(false);
    }
  };

  return (
    <aside className="vault-reader-inspector craft-scroll select-none">
      <div className="vault-inspector-tabs">
        {(
          [
            ["relations", "血缘"],
            ["ai", "AI 编排"],
            ["meta", "详情"],
            ["tools", "工具"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            className={tab === k ? "active" : ""}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "relations" && (
        <>
          {roles
            .filter(([, ids]) => ids.length > 0)
            .map(([title, ids]) => (
              <details key={title} open>
                <summary>
                  {title} · {ids.length}
                </summary>
                {links(ids)}
              </details>
            ))}
          {context.length > 0 && (
            <details>
              <summary>上下文</summary>
              {links(context)}
            </details>
          )}
          <details open>
            <summary>反向链接 · {detail.backlinks.length}</summary>
            {detail.backlinks.map((ref) => (
              <button key={ref.noteId} onClick={() => open(ref.noteId)}>
                <strong>{notes.get(ref.noteId)?.title}</strong>
                <span>{ref.excerpt}</span>
              </button>
            ))}
          </details>
          <details open>
            <summary>大纲 · {detail.outline.length}</summary>
            {detail.outline.map((heading) => (
              <button
                key={heading.index}
                onClick={() => jump(heading.title)}
                style={{ paddingLeft: 6 + (heading.level ?? 1) * 7 }}
              >
                {heading.title}
              </button>
            ))}
          </details>
        </>
      )}

      {tab === "ai" && (
        <div className="vault-inspector-stack">
          {note.zone === "00_Inbox" && (
            <button
              className="vault-primary"
              onClick={() => action({ kind: "triage", noteIds: [id] })}
            >
              <Sparkles size={13} /> 运行 AI 精读审批流
            </button>
          )}
          {note.subZone === "ideas" && (
            <button
              className="vault-primary"
              disabled={expanding}
              onClick={() => void handleExpandIdea()}
            >
              <Sparkles size={13} /> {expanding ? "正在扩写双平台…" : "AI 一键扩写公众号+小红书"}
            </button>
          )}
          {pack?.stage === "drafts" && (
            <button
              className="vault-primary"
              onClick={() => action({ kind: "publish", package: pack })}
            >
              <Send size={13} /> 登记发布到 published
            </button>
          )}
          <button onClick={() => action({ kind: "thought", note })}>基于此文衍生观点</button>
          <button onClick={() => action({ kind: "idea", note })}>基于此文立项选题</button>
          <button onClick={() => action({ kind: "draft", note })}>新建双平台草稿包</button>
          <button onClick={() => void copyInstruction(`请使用 kb-curator 阅读并整理：${id}`)}>
            复制 Agent 整理指令
          </button>
        </div>
      )}

      {tab === "meta" && (
        <div className="vault-inspector-stack">
          <p className="vault-muted">类型：{note.noteType || "-"}</p>
          <p className="vault-muted">状态：{note.status || "-"}</p>
          <p className="vault-muted">创建：{note.created || "-"}</p>
          <p className="vault-muted">更新：{note.updated || "-"}</p>
          <p className="vault-muted">字数：{note.charCount}</p>
          {note.publishedAt && <p className="vault-muted">发布日期：{note.publishedAt}</p>}
          {note.publishedUrl && (
            <a href={note.publishedUrl} target="_blank" rel="noreferrer">
              查看发布原文
            </a>
          )}
          <details open>
            <summary>校验问题 · {noteIssues.length}</summary>
            {noteIssues.length === 0 ? (
              <p className="vault-muted">当前笔记校验通过 ✓</p>
            ) : (
              noteIssues.map((iss, idx) => (
                <p key={idx} className="vault-error">
                  [{iss.code}] {iss.message}
                </p>
              ))
            )}
          </details>
        </div>
      )}

      {tab === "tools" && (
        <div className="vault-inspector-stack">
          <button onClick={() => void copyInstruction(`[[${note.stem}]]`)}>
            <Link2 size={13} /> 复制双链 [[{note.stem}]]
          </button>
          <button
            onClick={() => {
              downloadMarkdownFile(note.stem, detail.body);
              useAppStore.getState().showToast(`已导出 ${note.stem}.md`);
            }}
          >
            <Download size={13} /> 导出 Markdown
          </button>
          <button
            disabled={syncingGit}
            onClick={() => {
              setSyncingGit(true);
              void useVaultStore
                .getState()
                .syncGit("sync")
                .then((msg) => useAppStore.getState().showToast(msg))
                .catch((err: unknown) => useAppStore.getState().showToast(vaultError(err)))
                .finally(() => setSyncingGit(false));
            }}
          >
            <GitBranch size={13} /> {syncingGit ? "Git 同步中…" : "Git Pull / Push 同步"}
          </button>
          {editors.map((editor) => (
            <button
              key={editor.id}
              onClick={() =>
                void vaultApi
                  .openExternal(snapshot.vault.id, id, editor.id)
                  .catch((err: unknown) => useAppStore.getState().showToast(vaultError(err)))
              }
            >
              <ExternalLink size={13} />
              在 {editor.name} 中打开
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
