import { listen } from "@tauri-apps/api/event";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  CheckSquare,
  HardDrive,
  LayoutDashboard,
  LayoutGrid,
  LayoutTemplate,
  Plug,
  Network,
  PanelLeft,
  PanelRight,
  PenLine,
  Search,
  Settings2,
  Tags,
} from "lucide-react";
import { useEffect, useState } from "react";
import { CRAFT_SPRING } from "@/lib/motion";
import { isTauriRuntime } from "@/lib/tauri";
import { vaultApi, vaultError } from "@/lib/vault";
import { vaultFolderName, vaultViews, vaultViewTitle } from "@/lib/vaultNavigation";
import { useShellStore } from "@/store/useShellStore";
import { subscribeVaultCapture } from "@/store/useVaultCapture";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultSearchHit, VaultTab, VaultViewKind } from "@/types/vault";
import { VaultActionDialog, VaultMountDialog, type VaultAction } from "./VaultActions";
import { VaultDialog } from "./VaultControls";
import { VaultDesk, VaultStudio } from "./VaultDesk";
import { KnowledgeMatrix, LineageFlow, TopicNetwork } from "./VaultExplore";
import { VaultFolderTree } from "./VaultFolderTree";
import { VaultQuickCapture } from "./VaultQuickCapture";
import { VaultReader, type OpenNote } from "./VaultReader";
import {
  VaultAllNotesView,
  VaultCalendarView,
  VaultTagWorkspaceView,
  VaultTasksView,
  VaultTemplatesView,
} from "./VaultViews";
import "@/styles/vault.css";

function openView(vaultId: string, view: VaultViewKind, filter?: string) {
  useShellStore.getState().openVaultTab(vaultId, { type: "view", view, filter }, vaultViewTitle(view, filter));
}

function ensureDefaultVaultTab(vaultId: string) {
  const app = useShellStore.getState();
  if (!app.tabs.some((tab) => tab.vault.vaultId === vaultId)) {
    app.openVaultTab(vaultId, { type: "view", view: "desk" }, "主编台");
  }
}

export function useVaultBootstrap() {
  useEffect(() => {
    let active = true;
    const stopCapture = subscribeVaultCapture();

    let stopTauriListen: (() => void) | null = null;
    if (isTauriRuntime()) {
      void listen<{ vaultId: string }>("vault:changed", ({ payload }) => {
        const store = useVaultStore.getState();
        if (active && store.mount?.id === payload.vaultId) void store.reload(payload.vaultId);
      })
        .then((unlisten) => {
          if (active) stopTauriListen = unlisten;
          else unlisten();
        })
        .catch(() => undefined);
    }

    void useVaultStore
      .getState()
      .loadMount()
      .then(async (mount) => {
        if (!active || !mount) return;
        await useVaultStore.getState().reload(mount.id);
        void useVaultStore.getState().loadAgentConfig();
        if (active) ensureDefaultVaultTab(mount.id);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      stopCapture();
      stopTauriListen?.();
    };
  }, []);
}

export function VaultSidebar({ tab }: { tab: VaultTab }) {
  const state = useVaultStore((store) => store.snapshot);
  const shown = useShellStore((store) => store.isSidebarOpen && !store.focusMode);
  const [settings, setSettings] = useState(false);
  const { vaultId, target } = tab;
  const selected = target.type === "view" ? target : null;

  if (!shown) return null;
  return (
    <motion.aside
      className="vault-sidebar select-none"
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={CRAFT_SPRING}
    >
      <div className="vault-drag" data-tauri-drag-region />
      <div className="vault-inline vault-spread vault-sidebar-title">
        <button onClick={() => openView(vaultId, "desk")}>
          <span className="vault-kb">KB</span>
          <strong>Blog-Notes</strong>
        </button>
        <div className="vault-inline">
          <span className="vault-tag"><HardDrive size={11} /> 本地
          </span>
          <button aria-label="设置" onClick={() => setSettings(true)}>
            <Settings2 size={15} />
          </button>
        </div>
      </div>

      <div className="vault-side-scroll craft-scroll">
        <nav aria-label="工作台视图">
          <button
            aria-current={selected?.view === "desk" && !selected.filter ? "page" : undefined}
            onClick={() => openView(vaultId, "desk")}
          >
            <LayoutDashboard size={15} /> 主编台
          </button>
          <button
            aria-current={selected?.view === "all-notes" ? "page" : undefined}
            onClick={() => openView(vaultId, "all-notes")}
          >
            <LayoutGrid size={15} /> 全部文档
          </button>
          <button
            aria-current={selected?.view === "studio" ? "page" : undefined}
            onClick={() => openView(vaultId, "studio")}
          >
            <PenLine size={15} /> 观点与产出
          </button>
          <button
            aria-current={selected?.view === "calendar" ? "page" : undefined}
            onClick={() => openView(vaultId, "calendar")}
          >
            <CalendarDays size={15} /> 时间线日历
          </button>
          <button
            aria-current={selected?.view === "tasks" ? "page" : undefined}
            onClick={() => openView(vaultId, "tasks")}
          >
            <CheckSquare size={15} /> 待办与队列
            {state && (
              <span className="vault-counter" style={{ marginLeft: "auto" }}>
                {state.queues.inboxPending.length +
                  state.queues.ideasToDraft.length +
                  state.queues.packagesToPublish.length}
              </span>
            )}
          </button>
          <button
            aria-current={selected?.view === "tags" ? "page" : undefined}
            onClick={() => openView(vaultId, "tags")}
          >
            <Tags size={15} /> 层级标签
          </button>
          <button
            aria-current={selected?.view === "templates" ? "page" : undefined}
            onClick={() => openView(vaultId, "templates")}
          >
            <LayoutTemplate size={15} /> 规范模板库
          </button>
          {state && (
            <details open>
              <summary>
                <Network size={14} /> 知识探索
              </summary>
              {(["lineage", "network", "knowledge"] as const).map((view) => (
                <button
                  key={view}
                  aria-current={selected?.view === view ? "page" : undefined}
                  onClick={() => openView(vaultId, view)}
                >
                  {vaultViews[view]}
                </button>
              ))}
            </details>
          )}
        </nav>

        {state && (
          <VaultFolderTree
            key={state.vault.rootPath}
            snapshot={state}
            activeFolder={
              selected?.view === "desk" && !selected.filter?.startsWith("tag:")
                ? selected.filter
                : undefined
            }
            activeNote={target.type === "note" ? target.noteId : undefined}
            openFolder={(path) => openView(vaultId, "desk", path)}
            openNote={(note) =>
              useShellStore.getState().openVaultTab(vaultId, { type: "note", noteId: note.id }, note.title)
            }
          />
        )}

      </div>

      <footer className="vault-inline">
        <button aria-label="知识库 MCP" title="知识库 MCP" onClick={() => window.dispatchEvent(new CustomEvent("xtcraft:shell-dialog", { detail: "mcp" }))}><Plug size={14} /></button>
        <span
          className={`vault-dot ${
            state?.health.validatorAvailable ? (state.health.ok ? "ok" : "warning") : "idle"
          }`}
        />
        <span>
          本地更新 {state?.generatedAt ? new Date(state.generatedAt).toLocaleTimeString("zh-CN") : ""}
        </span>
      </footer>
      {settings && <VaultMountDialog close={() => setSettings(false)} />}
    </motion.aside>
  );
}

export function VaultTopBar({ tab }: { tab: VaultTab }) {
  const state = useShellStore();
  const title =
    tab.target.type === "view"
      ? vaultViewTitle(tab.target.view, tab.target.filter)
      : state.tabs.find((candidate) => candidate.id === state.activeTabId)?.title;
  return (
    <header
      className={`vault-toolbar select-none ${
        state.isSidebarOpen && !state.focusMode ? "" : "vault-traffic-inset"
      }`}
      data-tauri-drag-region
    >
      <button
        aria-label="切换侧栏"
        onClick={() => {
          if (state.focusMode) {
            state.setFocusMode(false);
            state.setSidebarOpen(true);
          } else state.toggleSidebar();
        }}
      >
        <PanelLeft size={16} />
      </button>
      <button
        aria-label="后退"
        disabled={state.historyIndex <= 0}
        onClick={state.navigateBack}
      >
        <ArrowLeft size={16} />
      </button>
      <button
        aria-label="前进"
        disabled={state.historyIndex >= state.history.length - 1}
        onClick={state.navigateForward}
      >
        <ArrowRight size={16} />
      </button>
      <strong data-tauri-drag-region>{title}</strong>
      <div className="vault-toolbar-tail" data-tauri-drag-region />
      <button onClick={() => state.setQuickSearchOpen(true)}>
        <Search size={15} />
        <span>搜索</span>
        <kbd>⌘K</kbd>
      </button>
      {tab.target.type === "note" && (
        <button
          aria-label="切换检查器"
          onClick={() => {
            if (state.focusMode) {
              state.setFocusMode(false);
              if (!state.isInspectorOpen) state.toggleInspector();
            } else state.toggleInspector();
          }}
        >
          <PanelRight size={16} />
        </button>
      )}
    </header>
  );
}

export function VaultSurface({ tab }: { tab: VaultTab }) {
  const snapshot = useVaultStore((state) => state.snapshot);
  const error = useVaultStore((state) => state.error);
  const [action, setAction] = useState<VaultAction | null>(null);
  const target = tab.target;
  const view = target.type === "view" ? target.view : null;
  const open: OpenNote = (noteId, background, heading) => {
    const current = useVaultStore.getState().snapshot;
    const title =
      current?.notes.find((note) => note.id === noteId)?.title ?? noteId.split("/").at(-1) ?? "笔记";
    useShellStore
      .getState()
      .openVaultTab(tab.vaultId, { type: "note", noteId, heading }, title, background);
  };

  useEffect(() => {
    if (!snapshot) void useVaultStore.getState().reload(tab.vaultId);
  }, [snapshot, tab.vaultId]);

  if (error) {
    return (
      <div className="vault-center" role="alert">
        <p className="vault-error">{error}</p>
        <div className="vault-inline">
          <button onClick={() => void useVaultStore.getState().reload(tab.vaultId)}>重试</button>
          <button onClick={() => setAction({ kind: "settings" })}>连接设置</button>
        </div>
        {action && (
          <VaultActionDialog
            key={action.kind}
            action={action}
            snapshot={
              snapshot ?? {
                vault: {
                  id: tab.vaultId,
                  name: "Blog-Notes",
                  rootPath: "",
                  obsidianVaultName: "Blog-Notes",
                  staleDays: 14,
                },
                notes: [],
                folderPaths: [],
                packages: [],
                edges: [],
                zoneCounts: {},
                tagTree: {},
                queues: {
                  inboxPending: [],
                  untappedGoldmines: [],
                  ideasToDraft: [],
                  packagesToPublish: [],
                  staleSeeds: [],
                },
                health: {
                  ok: false,
                  errorCount: 0,
                  warningCount: 0,
                  issues: [],
                  ranAt: 0,
                  validatorAvailable: false,
                  reason: null,
                },
                generatedAt: 0,
                trend: [],
              }
            }
            close={() => setAction(null)}
            open={open}
          />
        )}
      </div>
    );
  }
  if (!snapshot) {
    return (
      <div className="vault-center" role="status">
        正在加载 Blog-Notes…
      </div>
    );
  }

  const content =
    view === "studio" ? (
      <VaultStudio snapshot={snapshot} open={open} action={setAction} />
    ) : view === "all-notes" ? (
      <VaultAllNotesView snapshot={snapshot} open={open} action={setAction} />
    ) : view === "calendar" ? (
      <VaultCalendarView snapshot={snapshot} open={open} />
    ) : view === "tasks" ? (
      <VaultTasksView snapshot={snapshot} open={open} action={setAction} />
    ) : view === "templates" ? (
      <VaultTemplatesView action={setAction} />
    ) : view === "tags" ? (
      <VaultTagWorkspaceView snapshot={snapshot} open={open} />
    ) : view === "lineage" ? (
      <LineageFlow snapshot={snapshot} open={open} />
    ) : view === "network" ? (
      <TopicNetwork snapshot={snapshot} open={open} />
    ) : view === "knowledge" ? (
      <KnowledgeMatrix snapshot={snapshot} open={open} />
    ) : (
      <VaultDesk
        snapshot={snapshot}
        open={open}
        action={setAction}
        filter={target.type === "view" ? target.filter : undefined}
      />
    );

  return (
    <>
      <div
        className={target.type === "note" ? "vault-hide" : "vault-workspace craft-scroll"}
        hidden={target.type === "note"}
      >
        <motion.section
          className="vault-quick-wrapper"
          hidden={view !== "desk" || (target.type === "view" && Boolean(target.filter))}
        >
          <VaultQuickCapture />
        </motion.section>
        {target.type === "view" && (
          <motion.section
            key={JSON.stringify(target)}
            className="vault-content"
            initial={{ opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={CRAFT_SPRING}
          >
            {content}
          </motion.section>
        )}
      </div>
      {target.type === "note" && (
        <VaultReader snapshot={snapshot} target={target} open={open} action={setAction} />
      )}
      {action && (
        <VaultActionDialog
          key={`${action.kind}-${action.kind === "triage" ? (action.noteIds ?? []).join(",") : ""}`}
          action={action}
          snapshot={snapshot}
          close={() => setAction(null)}
          open={open}
        />
      )}
    </>
  );
}

export function VaultSearch({ vaultId }: { vaultId: string }) {
  const open = useShellStore((state) => state.isQuickSearchOpen);
  return open ? <SearchDialog vaultId={vaultId} /> : null;
}

function SearchDialog({ vaultId }: { vaultId: string }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<VaultSearchHit[]>([]);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const close = () => useShellStore.getState().setQuickSearchOpen(false);
  const choose = (hit: VaultSearchHit) => {
    close();
    useShellStore.getState().openVaultTab(vaultId, { type: "note", noteId: hit.note.id }, hit.note.title);
  };
  useEffect(() => {
    let current = true;
    setResult([]);
    setIndex(0);
    setError("");
    const timer = setTimeout(() => {
      if (!query.trim()) return;
      void vaultApi
        .search(vaultId, query)
        .then((items) => {
          if (current) setResult(items);
        })
        .catch((err: unknown) => {
          if (current) setError(vaultError(err));
        });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, vaultId]);

  return (
    <VaultDialog title="搜索 Blog-Notes" close={close}>
      <input
        autoFocus
        aria-label="搜索笔记"
        value={query}
        placeholder="搜索标题、摘要、标签或正文…"
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter" && result[index]) {
            event.preventDefault();
            choose(result[index]);
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setIndex((old) => Math.min(old + 1, result.length - 1));
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((old) => Math.max(0, old - 1));
          }
        }}
      />
      {error && <p className="vault-error">{error}</p>}
      <ul className="vault-search-hits craft-scroll">
        {result.map((hit, i) => (
          <li key={hit.note.id}>
            <button aria-current={i === index ? "true" : undefined} onClick={() => choose(hit)}>
              <span className="vault-tag">{vaultFolderName(hit.note.zone)}</span>
              <strong>{hit.note.title}</strong>
              <span>{hit.note.summary}</span>
              {hit.snippet !== hit.note.summary && <span>{hit.snippet}</span>}
            </button>
          </li>
        ))}
      </ul>
      {query.trim() && !result.length && !error && <p className="vault-muted">没有匹配结果</p>}
    </VaultDialog>
  );
}
