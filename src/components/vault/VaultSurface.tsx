import { listen } from "@tauri-apps/api/event";
import { motion } from "framer-motion";
import { ArrowLeft, ArrowRight, BookOpen, ChevronRight, LayoutDashboard, Network, PanelLeft, PanelRight, PenLine, Search, Settings2, Tags } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CRAFT_SPRING } from "@/lib/motion";
import { isTauriRuntime } from "@/lib/tauri";
import { vaultApi, vaultError } from "@/lib/vault";
import { vaultFolderName, vaultViews, vaultViewTitle } from "@/lib/vaultNavigation";
import { useAppStore } from "@/store/useAppStore";
import { subscribeVaultCapture } from "@/store/useVaultCapture";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultSearchHit, VaultSnapshot, VaultTab, VaultViewKind } from "@/types/vault";
import { VaultActionDialog, VaultMountDialog, type VaultAction } from "./VaultActions";
import { VaultDialog } from "./VaultControls";
import { VaultDesk, VaultStudio } from "./VaultDesk";
import { canExplore, KnowledgeMatrix, LineageFlow, TopicNetwork } from "./VaultExplore";
import { VaultFolderTree } from "./VaultFolderTree";
import { VaultQuickCapture } from "./VaultQuickCapture";
import { VaultReader, type OpenNote } from "./VaultReader";
import "@/styles/vault.css";

function openView(vaultId: string, view: VaultViewKind, filter?: string) {
  useAppStore.getState().openVaultTab(vaultId, { type: "view", view, filter }, vaultViewTitle(view, filter));
}

export function useVaultBootstrap() {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const stopCapture = subscribeVaultCapture();
    const subscription = listen<{ vaultId: string }>("vault:changed", ({ payload }) => {
      const store = useVaultStore.getState();
      if (active && store.mount?.id === payload.vaultId) void store.reload(payload.vaultId);
    });
    void subscription.then(async () => {
      if (!active) return;
      const mount = await useVaultStore.getState().loadMount();
      if (active && mount) await useVaultStore.getState().reload(mount.id);
    }).catch(() => undefined);
    return () => {
      active = false;
      stopCapture();
      void subscription.then((stop) => stop()).catch(() => undefined);
    };
  }, []);
}

export function VaultSwitchEntry() {
  const mount = useVaultStore((state) => state.mount);
  const [settings, setSettings] = useState(false);
  if (!isTauriRuntime()) return null;
  return <div className="vault-entry">
    <button onClick={() => mount ? openView(mount.id, "desk") : setSettings(true)}><span className="vault-kb">KB</span>Blog-Notes</button>
    <button aria-label="Blog-Notes 设置" onClick={() => setSettings(true)}><Settings2 size={15} /></button>
    {settings && <VaultMountDialog close={() => setSettings(false)} />}
  </div>;
}

export function VaultSidebar({ tab }: { tab: VaultTab }) {
  const state = useVaultStore((store) => store.snapshot);
  const spaces = useAppStore((store) => store.spaces);
  const shown = useAppStore((store) => store.isSidebarOpen && !store.focusMode);
  const [settings, setSettings] = useState(false);
  const { vaultId, target } = tab;
  const selected = target.type === "view" ? target : null;
  if (!shown) return null;
  return <motion.aside className="vault-sidebar select-none" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={CRAFT_SPRING}>
    <div className="vault-drag" data-tauri-drag-region />
    <div className="vault-inline vault-spread vault-sidebar-title">
      <button onClick={() => openView(vaultId, "desk")}><span className="vault-kb">KB</span><strong>Blog-Notes</strong></button>
      <button aria-label="设置" onClick={() => setSettings(true)}><Settings2 size={15} /></button>
    </div>
    <div className="vault-side-scroll craft-scroll">
      <nav aria-label="Vault 视图">
        <button aria-current={selected?.view === "desk" && !selected.filter ? "page" : undefined} onClick={() => openView(vaultId, "desk")}><LayoutDashboard size={15} />主编台</button>
        <button aria-current={selected?.view === "studio" ? "page" : undefined} onClick={() => openView(vaultId, "studio")}><PenLine size={15} />观点与产出</button>
        {state && canExplore(state) && <details><summary><Network size={14} />探索</summary>
          {(["lineage", "network", "knowledge"] as const).map((view) => <button key={view} aria-current={selected?.view === view ? "page" : undefined} onClick={() => openView(vaultId, view)}>{vaultViews[view]}</button>)}
        </details>}
        <button aria-current={selected?.view === "tags" ? "page" : undefined} onClick={() => openView(vaultId, "tags")}><Tags size={15} />层级标签</button>
      </nav>
      {state && <VaultFolderTree key={state.vault.rootPath} snapshot={state}
        activeFolder={selected?.view === "desk" && !selected.filter?.startsWith("tag:") ? selected.filter : undefined}
        activeNote={target.type === "note" ? target.noteId : undefined}
        openFolder={(path) => openView(vaultId, "desk", path)}
        openNote={(note) => useAppStore.getState().openVaultTab(vaultId, { type: "note", noteId: note.id }, note.title)}
      />}
      <h2>Craft 空间</h2>
      <nav aria-label="Craft 空间">
        {spaces.map((space) => <button key={space.id} onClick={() => useAppStore.getState().switchSpace(space.id)}><BookOpen size={14} />{space.name}<ChevronRight size={13} /></button>)}
      </nav>
    </div>
    <footer className="vault-inline">
      <span className={`vault-dot ${state?.health.validatorAvailable ? state.health.ok ? "ok" : "warning" : "idle"}`} />
      <span>秒级同步 {state?.generatedAt ? new Date(state.generatedAt).toLocaleTimeString("zh-CN") : ""}</span>
    </footer>
    {settings && <VaultMountDialog close={() => setSettings(false)} />}
  </motion.aside>;
}

export function VaultTopBar({ tab }: { tab: VaultTab }) {
  const state = useAppStore();
  const title = tab.target.type === "view" ? vaultViewTitle(tab.target.view, tab.target.filter)
    : state.tabs.find((candidate) => candidate.id === state.activeTabId)?.title;
  return <header className={`vault-toolbar select-none ${state.isSidebarOpen && !state.focusMode ? "" : "vault-traffic-inset"}`} data-tauri-drag-region>
    <button aria-label="切换侧栏" onClick={() => {
      if (state.focusMode) { state.setFocusMode(false); state.setSidebarOpen(true); }
      else state.toggleSidebar();
    }}><PanelLeft size={16} /></button>
    <button aria-label="后退" disabled={state.historyIndex <= 0} onClick={state.navigateBack}><ArrowLeft size={16} /></button>
    <button aria-label="前进" disabled={state.historyIndex >= state.history.length - 1} onClick={state.navigateForward}><ArrowRight size={16} /></button>
    <strong data-tauri-drag-region>{title}</strong>
    <div className="vault-toolbar-tail" data-tauri-drag-region />
    <button onClick={() => state.setQuickSearchOpen(true)}><Search size={15} /><span>搜索</span><kbd>⌘K</kbd></button>
    {tab.target.type === "note" && <button aria-label="切换检查器" onClick={() => {
      if (state.focusMode) { state.setFocusMode(false); if (!state.isInspectorOpen) state.toggleInspector(); }
      else state.toggleInspector();
    }}><PanelRight size={16} /></button>}
  </header>;
}

export function VaultSurface({ tab }: { tab: VaultTab }) {
  const snapshot = useVaultStore((state) => state.snapshot);
  const error = useVaultStore((state) => state.error);
  const [action, setAction] = useState<VaultAction | null>(null);
  const target = tab.target;
  const view = target.type === "view" ? target.view : null;
  const open: OpenNote = (noteId, background, heading) => {
    const current = useVaultStore.getState().snapshot;
    const title = current?.notes.find((note) => note.id === noteId)?.title ?? noteId.split("/").at(-1) ?? "笔记";
    useAppStore.getState().openVaultTab(tab.vaultId, { type: "note", noteId, heading }, title, background);
  };
  useEffect(() => { if (!snapshot) void useVaultStore.getState().reload(tab.vaultId); }, [snapshot, tab.vaultId]);
  if (error) return <div className="vault-center" role="alert"><p className="vault-error">{error}</p><button onClick={() => void useVaultStore.getState().reload(tab.vaultId)}>重试</button></div>;
  if (!snapshot) return <div className="vault-center" role="status">正在加载 Blog-Notes…</div>;
  const content = view === "studio" ? <VaultStudio snapshot={snapshot} open={open} action={setAction} />
    : view === "tags" ? <TagDirectory snapshot={snapshot} />
    : view === "lineage" || view === "network" || view === "knowledge" ? canExplore(snapshot)
      ? view === "lineage" ? <LineageFlow snapshot={snapshot} open={open} />
      : view === "network" ? <TopicNetwork snapshot={snapshot} open={open} />
      : <KnowledgeMatrix snapshot={snapshot} open={open} />
      : <p>探索视图在知识卡达到 30 篇后启用。</p>
    : <VaultDesk snapshot={snapshot} open={open} action={setAction} filter={target.type === "view" ? target.filter : undefined} />;
  return <>
    <div className={target.type === "note" ? "vault-hide" : "vault-workspace craft-scroll"} hidden={target.type === "note"}>
      <motion.section className="vault-quick-wrapper" hidden={view !== "desk" || (target.type === "view" && Boolean(target.filter))}>
        <VaultQuickCapture />
      </motion.section>
      {target.type === "view" && <motion.section key={JSON.stringify(target)} className="vault-content" initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={CRAFT_SPRING}>
        {content}
      </motion.section>}
    </div>
    {target.type === "note" && <VaultReader snapshot={snapshot} target={target} open={open} action={setAction} />}
    {action && <VaultActionDialog key={action.kind} action={action} snapshot={snapshot} close={() => setAction(null)} open={open} />}
  </>;
}

type TagBranch = { name: string; path: string; children: Map<string, TagBranch> };
function TagDirectory({ snapshot }: { snapshot: VaultSnapshot }) {
  const tree = useMemo(() => {
    const root = new Map<string, TagBranch>();
    for (const tag of Object.keys(snapshot.tagTree).sort()) {
      let level = root;
      let path = "";
      for (const name of tag.split("/")) {
        path = path ? `${path}/${name}` : name;
        const branch = level.get(name) ?? { name, path, children: new Map() };
        level.set(name, branch);
        level = branch.children;
      }
    }
    return root;
  }, [snapshot.tagTree]);
  function render(branches: Map<string, TagBranch>) {
    return <ul className="vault-tag-tree">{[...branches.values()].map((branch) => {
      const count = snapshot.notes.filter((note) => note.tags.some((tag) => tag === branch.path || tag.startsWith(branch.path + "/"))).length;
      const button = <button onClick={() => openView(snapshot.vault.id, "desk", "tag:" + branch.path)}><Tags size={13} />{branch.name}<span className="vault-counter">{count}</span></button>;
      return <li key={branch.path}>{branch.children.size > 0 ? <details open><summary>{button}</summary>{render(branch.children)}</details> : button}</li>;
    })}</ul>;
  }
  return tree.size ? render(tree) : <p className="vault-muted">暂无标签</p>;
}

export function VaultSearch({ vaultId }: { vaultId: string }) {
  const open = useAppStore((state) => state.isQuickSearchOpen);
  return open ? <SearchDialog vaultId={vaultId} /> : null;
}

function SearchDialog({ vaultId }: { vaultId: string }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<VaultSearchHit[]>([]);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const close = () => useAppStore.getState().setQuickSearchOpen(false);
  const choose = (hit: VaultSearchHit) => {
    close();
    useAppStore.getState().openVaultTab(vaultId, { type: "note", noteId: hit.note.id }, hit.note.title);
  };
  useEffect(() => {
    let current = true;
    setResult([]); setIndex(0); setError("");
    const timer = setTimeout(() => {
      if (!query.trim()) return;
      void vaultApi.search(vaultId, query).then((items) => { if (current) setResult(items); })
        .catch((err: unknown) => { if (current) setError(vaultError(err)); });
    }, 120);
    return () => { current = false; clearTimeout(timer); };
  }, [query, vaultId]);
  return <VaultDialog title="搜索 Blog-Notes" close={close}>
    <input autoFocus aria-label="搜索笔记" value={query} placeholder="搜索标题、摘要、标签或正文…" onChange={(e) => setQuery(e.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" && result[index]) { event.preventDefault(); choose(result[index]); }
        if (event.key === "ArrowDown") { event.preventDefault(); setIndex((old) => Math.min(old + 1, result.length - 1)); }
        if (event.key === "ArrowUp") { event.preventDefault(); setIndex((old) => Math.max(0, old - 1)); }
      }} />
    {error && <p className="vault-error">{error}</p>}
    <ul className="vault-search-hits craft-scroll">
      {result.map((hit, i) => <li key={hit.note.id}><button aria-current={i === index ? "true" : undefined} onClick={() => choose(hit)}>
        <span className="vault-tag">{vaultFolderName(hit.note.zone)}</span><strong>{hit.note.title}</strong><span>{hit.note.summary}</span>
        {hit.snippet !== hit.note.summary && <span>{hit.snippet}</span>}
      </button></li>)}
    </ul>
    {query.trim() && !result.length && !error && <p className="vault-muted">没有匹配结果</p>}
  </VaultDialog>;
}
