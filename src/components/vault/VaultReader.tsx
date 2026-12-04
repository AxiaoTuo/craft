import { ExternalLink, Lock, PenLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { vaultApi, vaultAssetUrl, vaultError, vaultWrites } from "@/lib/vault";
import { useAppStore } from "@/store/useAppStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultDetail, VaultSnapshot, VaultTabTarget } from "@/types/vault";
import { ReadOnlyCraftRenderer, scrollVaultHeading } from "./ReadOnlyCraftRenderer";
import { copyInstruction, splitTags } from "./VaultControls";
import type { VaultAction } from "./VaultActions";

export type OpenNote = (id: string, background?: boolean, heading?: string) => void;

export function VaultReader({ snapshot, target, open, action }: {
  snapshot: VaultSnapshot;
  target: Extract<VaultTabTarget, { type: "note" }>;
  open: OpenNote;
  action: (action: VaultAction) => void;
}) {
  const origin = snapshot.notes.find((note) => note.id === target.noteId);
  const pack = snapshot.packages.find((candidate) => candidate.key === origin?.packageKey);
  const displayed = target.segment === "wechat" ? pack?.wechat ?? target.noteId
    : target.segment === "xhs" ? pack?.xhs ?? target.noteId : target.noteId;
  const version = snapshot.notes.find((note) => note.id === displayed)?.contentHash;
  const [loaded, setLoaded] = useState<{ id: string; root: string; detail: VaultDetail } | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const showInspector = useAppStore((state) => state.isInspectorOpen && !state.focusMode);
  const root = snapshot.vault.rootPath;
  useEffect(() => {
    if (!version) return;
    let current = true;
    setError(null);
    void vaultApi.detail(snapshot.vault.id, displayed).then((detail) => {
      if (current) setLoaded({ id: displayed, root, detail });
    }).catch((err: unknown) => { if (current) setError({ id: displayed, message: vaultError(err) }); });
    return () => { current = false; };
  }, [displayed, root, snapshot.vault.id, version, snapshot.generatedAt]);

  if (!origin) {
    const stem = target.noteId.split("/").at(-1)?.replace(/\.md$/iu, "");
    const found = snapshot.notes.filter((note) => note.stem === stem);
    return <section className="vault-center">
      <h2>文件已移动或删除</h2>
      {found.map((note) => <button key={note.id} onClick={() => open(note.id)}>打开 {note.title}</button>)}
      {!found.length && <button onClick={() => useAppStore.getState().setQuickSearchOpen(true)}>搜索笔记</button>}
    </section>;
  }
  if (error?.id === displayed) return <div role="alert" className="vault-center vault-error">{error.message}</div>;
  const detail = loaded?.id === displayed && loaded.root === root ? loaded.detail : null;
  const setSegment = (segment: "wechat" | "xhs" | "gallery") => useAppStore.getState().openVaultTab(
    snapshot.vault.id, { type: "note", noteId: origin.id, segment }, origin.title);
  if (!detail) return <div className="vault-center" role="status">正在读取笔记…</div>;
  return <div className="vault-reader-layout">
    <article className="vault-reader craft-scroll">
      <header>
        <div className="vault-inline vault-muted"><Lock size={13} />正文只读 <span>{detail.note.id}</span></div>
        <h1>{detail.note.title}</h1>
        {pack && <div className="vault-inline vault-segments">
          <button disabled={!pack.wechat} aria-pressed={displayed === pack.wechat && target.segment !== "gallery"} onClick={() => setSegment("wechat")}>公众号长文</button>
          <button disabled={!pack.xhs} aria-pressed={displayed === pack.xhs && target.segment !== "gallery"} onClick={() => setSegment("xhs")}>小红书图文</button>
          <button aria-pressed={target.segment === "gallery"} onClick={() => setSegment("gallery")}>配图 · {pack.assets.length}</button>
        </div>}
        {target.segment !== "gallery" && <Metadata key={detail.note.id} detail={detail} snapshot={snapshot} />}
      </header>
      {target.segment === "gallery" && pack ? <div className="vault-gallery">
        {!pack.assets.length && <p className="vault-muted">暂无配图</p>}
        {pack.assets.map((asset) => asset.toLowerCase().endsWith(".pdf") ? <a key={asset} href={vaultAssetUrl(asset)} target="_blank" rel="noreferrer">{asset.split("/").at(-1)}</a>
          : <figure key={asset}><img src={vaultAssetUrl(asset)} alt={asset.split("/").at(-1) ?? ""} /><figcaption>{asset.split("/").at(-1)}</figcaption></figure>)}
      </div> : <div ref={body}><ReadOnlyCraftRenderer detail={detail} notes={snapshot.notes} heading={target.heading} onOpen={open} /></div>}
    </article>
    {showInspector && <ReaderInspector snapshot={snapshot} detail={detail} open={open} action={action} jump={(title) => scrollVaultHeading(body.current, title)} />}
  </div>;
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
    setBase(detail); setStatus(note.status); setTags(note.tags.join(", ")); setSummary(note.summaryIsFallback ? "" : note.summary); setError("");
  };
  if (!editing) return <div className="vault-meta">
    <div className="vault-inline"><span className="vault-tag">{note.status || "无状态"}</span>
      {note.tags.map((tag) => <span key={tag} className="vault-tag">{tag}</span>)}
      {canEdit && <button onClick={() => { syncForm(); setEditing(true); }}><PenLine size={13} />编辑元数据</button>}
    </div>
    <p className="select-text">{note.summaryIsFallback && <span className="vault-muted">缺摘要 · </span>}{note.summary}</p>
    {(note.angle || note.platforms.length > 0) && <p>{note.angle} {note.platforms.join(" · ")}</p>}
  </div>;
  const inbox = note.zone === "00_Inbox";
  return <form className="vault-meta vault-form" onSubmit={(event) => {
    event.preventDefault();
    if (busy) return;
    const fields = {
      status: status !== base.note.status ? status : undefined,
      tags: tags !== base.note.tags.join(", ") ? splitTags(tags) : undefined,
      summary: summary !== (base.note.summaryIsFallback ? "" : base.note.summary) ? summary : undefined,
    };
    if (!fields.status && !fields.tags && fields.summary === undefined) { setEditing(false); return; }
    setBusy(true);
    setError("");
    void vaultWrites.update({ ...fields, vaultId: snapshot.vault.id, noteId: note.id, expectedHash: base.contentHash })
      .then(async () => {
        await useVaultStore.getState().reload(snapshot.vault.id);
        setEditing(false);
        useAppStore.getState().showToast("元数据已保存");
      }).catch((err: unknown) => {
        setError(vaultError(err));
        void useVaultStore.getState().reload(snapshot.vault.id);
      }).finally(() => setBusy(false));
  }}>
    <label>状态<select required value={status} onChange={(event) => setStatus(event.target.value)}>
      <option value="" disabled>选择状态</option>
      {(inbox ? ["inbox"] : ["seed", "evergreen", "archived"]).map((value) => <option key={value}>{value}</option>)}
    </select></label>
    <label>标签<input required={!inbox} value={tags} onChange={(event) => setTags(event.target.value)} placeholder="用逗号分隔" /></label>
    <div className="vault-inline">{Object.keys(snapshot.tagTree).filter((tag) => !splitTags(tags).includes(tag) && (!tags || tag.includes(tags.split(/[,，]/u).at(-1)?.trim() ?? ""))).slice(0, 5).map((tag) =>
      <button type="button" key={tag} onClick={() => {
        const parts = splitTags(tags);
        if (parts.length && tag.includes(parts.at(-1) ?? "")) parts.pop();
        setTags([...parts, tag].join(", "));
      }}>{tag}</button>)}</div>
    <label>摘要<input required={!inbox} value={summary} onChange={(event) => setSummary(event.target.value)} /></label>
    {error && <p className="vault-error" role="alert">{error}</p>}
    <div className="vault-inline">
      <button className="vault-primary" disabled={busy} type="submit">{busy ? "正在保存…" : "保存"}</button>
      <button disabled={busy} type="button" onClick={() => setEditing(false)}>取消</button>
      {base.contentHash !== detail.contentHash && <button disabled={busy} type="button" onClick={syncForm}>载入最新版</button>}
    </div>
  </form>;
}

function ReaderInspector({ snapshot, detail, open, jump, action }: {
  snapshot: VaultSnapshot;
  detail: VaultDetail;
  open: OpenNote;
  jump: (title: string) => void;
  action: (action: VaultAction) => void;
}) {
  const [editors, setEditors] = useState<Awaited<ReturnType<typeof vaultApi.editors>>>([]);
  const note = detail.note;
  const id = note.id;
  useEffect(() => { void vaultApi.editors().then(setEditors).catch(() => setEditors([])); }, []);
  const notes = new Map(snapshot.notes.map((n) => [n.id, n]));
  const edges = snapshot.edges.filter((edge) => edge.from === id || edge.to === id);
  const roles = [
    ["上游素材", edges.filter((edge) => edge.to === id && (edge.kind === "source_to_knowledge" || edge.kind === "source_to_output")).map((edge) => edge.from)],
    ["上游知识", edges.filter((edge) => edge.to === id && edge.kind === "knowledge_to_output").map((edge) => edge.from)],
    ["下游知识", edges.filter((edge) => edge.from === id && edge.kind === "source_to_knowledge").map((edge) => edge.to)],
    ["下游产出", edges.filter((edge) => edge.from === id && ["knowledge_to_output", "source_to_output"].includes(edge.kind)).map((edge) => edge.to)],
    ["同层关联", edges.filter((edge) => edge.kind === "peer_reference").map((edge) => edge.to === id ? edge.from : edge.to)],
    ["所属 MOC", edges.filter((edge) => edge.kind === "moc_membership" && edge.to === id).map((edge) => edge.from)],
  ] as const;
  const links = (ids: string[]) => [...new Set(ids)].map((path) => <button key={path} onClick={() => open(path)}>{notes.get(path)?.title ?? path}</button>);
  const context = [...note.outgoing, ...note.incoming].filter((path) => notes.get(path)?.role === "context");
  return <aside className="vault-reader-inspector craft-scroll select-none">
    <h2>笔记关系</h2>
    {roles.filter(([, ids]) => ids.length > 0).map(([title, ids]) => <details key={title} open><summary>{title} · {ids.length}</summary>{links(ids)}</details>)}
    {context.length > 0 && <details><summary>上下文</summary>{links(context)}</details>}
    <details open><summary>反向链接 · {detail.backlinks.length}</summary>
      {detail.backlinks.map((ref) => <button key={ref.noteId} onClick={() => open(ref.noteId)}><strong>{notes.get(ref.noteId)?.title}</strong><span>{ref.excerpt}</span></button>)}
    </details>
    <details open><summary>大纲</summary>
      {detail.outline.map((heading) => <button key={heading.index} onClick={() => jump(heading.title)} style={{ paddingLeft: 6 + (heading.level ?? 1) * 7 }}>{heading.title}</button>)}
    </details>
    <details open><summary>动作</summary>
      <button onClick={() => action({ kind: "thought", note })}>衍生观点</button>
      <button onClick={() => action({ kind: "idea", note })}>立项选题</button>
      <button onClick={() => void copyInstruction(`请使用 kb-curator 阅读并整理：${id}`)}>复制 Agent 指令</button>
      {editors.map((editor) => <button key={editor.id} onClick={() => void vaultApi.openExternal(snapshot.vault.id, id, editor.id).catch((err: unknown) =>
        useAppStore.getState().showToast(vaultError(err)))}><ExternalLink size={13} />{editor.name}</button>)}
    </details>
  </aside>;
}
