import { useState } from "react";
import { vaultError, vaultWrites } from "@/lib/vault";
import { useAppStore } from "@/store/useAppStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultNote, VaultPackage, VaultSnapshot, VaultTab } from "@/types/vault";
import { splitTags, VaultDialog } from "./VaultControls";

export type VaultAction = { kind: "thought" | "idea"; note: VaultNote } | { kind: "publish"; package: VaultPackage } | { kind: "settings" };

export function VaultActionDialog({ action, snapshot, close, open }: {
  action: VaultAction;
  snapshot: VaultSnapshot;
  close: () => void;
  open: (id: string) => void;
}) {
  const { vault, notes } = snapshot;
  const related = action.kind === "thought" || action.kind === "idea" ? action.note : null;
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [tags, setTags] = useState(related?.tags.join(", ") ?? "");
  const [angle, setAngle] = useState("");
  const [wechat, setWechat] = useState(true);
  const [xhs, setXhs] = useState(true);
  const [relatedIds, setRelatedIds] = useState(related ? [related.id] : []);
  const [date, setDate] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [baseline] = useState(() => action.kind === "publish"
    ? Object.fromEntries(notes.filter((note) => action.package.notes.includes(note.id)).map((note) => [note.id, note.contentHash])) : {});

  if (action.kind === "settings") return <VaultMountDialog close={close} />;
  const heading = action.kind === "publish" ? "登记发布" : action.kind === "idea" ? "立项选题" : "记观点";
  return <VaultDialog title={heading} close={() => { if (!busy) close(); }}>
    <form className="vault-form" onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setError("");
      void (async () => {
        if (action.kind === "publish") {
          const { moved } = await vaultWrites.publish({ vaultId: vault.id, packageKey: action.package.key, expectedHashes: baseline, publishedAt: date, publishedUrl: url });
          await useVaultStore.getState().reload(vault.id);
          const state = useAppStore.getState();
          const relocate = (value?: VaultTab): VaultTab | undefined => {
            if (!value || value.vaultId !== vault.id || value.target.type !== "note") return value;
            const next = moved[value.target.noteId];
            return next ? { ...value, target: { ...value.target, noteId: next } } : value;
          };
          useAppStore.setState({
            tabs: state.tabs.map((tab) => ({ ...tab, vault: relocate(tab.vault) })),
            closedTabs: state.closedTabs.map((tab) => ({ ...tab, vault: relocate(tab.vault) })),
            history: state.history.map((entry) => ({ ...entry, vault: relocate(entry.vault) })),
          });
          useAppStore.getState().showToast("已登记发布");
        } else {
          const { noteId } = await vaultWrites.derive({ vaultId: vault.id, kind: action.kind, title: title.trim(), summary: summary.trim(),
            tags: splitTags(tags), relatedNoteIds: relatedIds, angle: angle.trim() || undefined,
            platforms: action.kind === "idea" ? [wechat ? "wechat" : "", xhs ? "xhs" : ""].filter(Boolean) : undefined });
          await useVaultStore.getState().reload(vault.id);
          open(noteId);
        }
        close();
      })().catch((reason: unknown) => setError(vaultError(reason))).finally(() => setBusy(false));
    }}>
      {action.kind === "publish" ? <>
        <p>{action.package.topic} · {action.package.notes.length} 篇稿件</p>
        <ul className="vault-publish-list">{action.package.notes.map((id) => <li key={id}>{notes.find((note) => note.id === id)?.title ?? id}</li>)}</ul>
        <label>发布日期<input required type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>发布链接<input required type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></label>
      </> : <>
        <label>标题<input required autoFocus value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>摘要<input required value={summary} onChange={(e) => setSummary(e.target.value)} /></label>
        <label>标签<input required value={tags} onChange={(e) => setTags(e.target.value)} placeholder="用逗号分隔" /></label>
        <label>关联笔记<select multiple value={relatedIds} onChange={(e) => setRelatedIds([...e.target.selectedOptions].map((item) => item.value))}>
          {notes.map((note) => <option key={note.id} value={note.id}>{note.title}</option>)}
        </select></label>
        {action.kind === "idea" && <>
          <label>切入角度<input value={angle} onChange={(e) => setAngle(e.target.value)} /></label>
          <div className="vault-inline">
            <label><input type="checkbox" checked={wechat} onChange={(e) => setWechat(e.target.checked)} />公众号</label>
            <label><input type="checkbox" checked={xhs} onChange={(e) => setXhs(e.target.checked)} />小红书</label>
          </div>
        </>}
      </>}
      {error && <p role="alert" className="vault-error">{error}</p>}
      <button className="vault-primary" type="submit" disabled={busy}>{busy ? "正在保存…" : heading}</button>
    </form>
  </VaultDialog>;
}

export function VaultMountDialog({ close }: { close: () => void }) {
  const mount = useVaultStore((state) => state.mount);
  const [path, setPath] = useState(mount?.rootPath ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tools, setTools] = useState<Awaited<ReturnType<typeof vaultWrites.toolPaths>> | null>(null);
  const run = (action: () => Promise<void>) => {
    setError(""); setBusy(true);
    void action().catch((reason: unknown) => setError(vaultError(reason))).finally(() => setBusy(false));
  };
  return <VaultDialog title="Blog-Notes 设置" close={() => { if (!busy) close(); }}>
    <form className="vault-form" onSubmit={(event) => {
      event.preventDefault();
      run(async () => {
        const bound = await useVaultStore.getState().bind(path.trim());
        useAppStore.getState().clearVaultTabs(bound.id);
        useAppStore.getState().openVaultTab(bound.id, { type: "view", view: "desk" }, "主编台");
        close();
      });
    }}>
      <label>知识库目录<input required value={path} onChange={(event) => setPath(event.target.value)} placeholder="/…/Blog-Notes" /></label>
      <div className="vault-inline">
        <button type="submit" disabled={busy}>{mount ? "重新绑定" : "绑定"}</button>
        {mount && <button type="button" disabled={busy} onClick={() => run(async () => {
          await useVaultStore.getState().unbind();
          useAppStore.getState().clearVaultTabs(mount.id);
          close();
        })}>卸载</button>}
        {mount && <button type="button" disabled={busy} onClick={() => run(async () => setTools(await vaultWrites.toolPaths()))}>采集工具</button>}
      </div>
    </form>
    {tools && <form className="vault-form" onSubmit={(event) => {
      event.preventDefault();
      run(async () => { await vaultWrites.saveToolPaths(tools); await useVaultStore.getState().refreshHealth(); close(); });
    }}>
      {([["node", "Node.js"], ["python", "Python 3"], ["egoBrowser", "Ego Browser"]] as const).map(([key, title]) =>
        <label key={key}>{title}<input value={tools[key] ?? ""} placeholder="使用登录环境" onChange={(event) => setTools({ ...tools, [key]: event.target.value || null })} /></label>)}
      <button disabled={busy} type="submit">保存路径</button>
    </form>}
    {error && <p role="alert" className="vault-error">{error}</p>}
  </VaultDialog>;
}
