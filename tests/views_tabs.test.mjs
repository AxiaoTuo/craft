import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

let tempOutDir = "";
let tabBarMod;
let sidebarMod;
let topBarMod;
let quickSearchMod;
let gridViewMod;
let calendarViewMod;
let tasksViewMod;
let tagsViewMod;
let templatesViewMod;
let templatePickerMod;
let shortcutsMod;
let appMod;
let appStoreMod;

function resolveAliasPath(subPath) {
  const base = path.join(projectRoot, "src", subPath);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  return candidates;
}

async function loadCompiledM4Modules() {
  tempOutDir = await mkdtemp(path.join(tmpdir(), "xt-craft-m4-unit-"));
  const { existsSync } = await import("node:fs");

  const m4TestPlugin = {
    name: "xt-craft-m4-test-resolver",
    setup(buildCtx) {
      buildCtx.onResolve({ filter: /^@\/lib\/editorBridge$/ }, () => ({
        path: "editor-bridge-stub",
        namespace: "editor-bridge-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "editor-bridge-stub" }, () => ({
        contents: `
          export function getActiveEditorForDoc() { return null; }
          export function applyBlockStylePatchToEditor() {}
          export function patchCardNodeInEditor() {}
          export function replaceBlockWithCardInEditor() { return null; }
          export function replaceEditorBlocksRemotely() {}
        `,
        loader: "js",
      }));

      buildCtx.onResolve({ filter: /^@tauri-apps\/api\// }, (args) => ({
        path: args.path,
        namespace: "tauri-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "tauri-stub" }, () => ({
        contents: `
          export async function invoke() { return null; }
          export async function listen() { return () => {}; }
          export function getCurrentWindow() {
            return {
              setTheme: async () => {},
              toggleMaximize: async () => {},
            };
          }
        `,
        loader: "js",
      }));

      buildCtx.onResolve(
        {
          filter:
            /^(\.\/(Inspector|AgentMcpModal)|@\/(components\/layout\/(Inspector|AgentMcpModal)|components\/canvas\/DocumentPageView|components\/ui\/CraftContextMenu|hooks\/useContextMenu))$/,
        },
        (args) => ({
          path: args.path,
          namespace: "ui-local-stub",
        })
      );

      buildCtx.onLoad({ filter: /.*/, namespace: "ui-local-stub" }, () => ({
        contents: `
          export function Inspector() { return null; }
          export function AgentMcpModal() { return null; }
          export function DocumentPageView() { return null; }
          export function CraftContextMenuHost() { return null; }
          export function openCraftContextMenu() {}
        `,
        loader: "js",
      }));

      // Craft regression tests exercise store and menu behavior without mounting the Vault reader.
      buildCtx.onResolve({ filter: /^@\/components\/vault\/VaultSurface$/ }, () => ({
        path: "vault-surface",
        namespace: "vault-surface-stub",
      }));
      buildCtx.onLoad({ filter: /.*/, namespace: "vault-surface-stub" }, () => ({
        contents: `
          export function useVaultBootstrap() {}
          export function VaultSwitchEntry() { return null; }
          export function VaultSearch() { return null; }
          export function VaultSidebar() { return null; }
          export function VaultSurface() { return null; }
          export function VaultTopBar() { return null; }
        `,
        loader: "js",
      }));

      buildCtx.onResolve({ filter: /^react(\/jsx-runtime)?$/ }, (args) => ({
        path: args.path,
        namespace: "react-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "react-stub" }, () => ({
        contents: `
          const noop = () => {};
          export const Fragment = Symbol.for("react.fragment");
          export function jsx(type, props) { return { type, props }; }
          export function jsxs(type, props) { return { type, props }; }
          export function createContext(v) { return { Provider: () => null, _v: v }; }
          export function useContext(c) { return c?._v; }
          export function useState(init) { return [typeof init === "function" ? init() : init, noop]; }
          export function useEffect() {}
          export function useMemo(fn) { return fn(); }
          export function useRef(v) { return { current: v ?? null }; }
          export function useCallback(fn) { return fn; }
          export function useId() { return ":r0:"; }
          export function forwardRef(fn) { return fn; }
          export default { Fragment, createContext, useContext, useState, useEffect, useMemo, useRef, useCallback, useId, forwardRef };
        `,
        loader: "js",
      }));

      buildCtx.onResolve({ filter: /^react-dom$/ }, () => ({
        path: "react-dom",
        namespace: "react-dom-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "react-dom-stub" }, () => ({
        contents: `
          export function createPortal(node) { return node; }
          export default { createPortal };
        `,
        loader: "js",
      }));

      buildCtx.onResolve({ filter: /^framer-motion$/ }, () => ({
        path: "framer-motion",
        namespace: "framer-motion-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "framer-motion-stub" }, () => ({
        contents: `
          export const motion = new Proxy({}, {
            get: () => (props) => props?.children ?? null,
          });
          export function AnimatePresence({ children }) { return children ?? null; }
          export function LayoutGroup({ children }) { return children ?? null; }
        `,
        loader: "js",
      }));

      buildCtx.onResolve({ filter: /^lucide-react$/ }, () => ({
        path: "lucide-react",
        namespace: "lucide-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "lucide-stub" }, async () => {
        const lucideSrc = await readFile(
          path.join(
            projectRoot,
            "node_modules/lucide-react/dist/esm/lucide-react.js"
          ),
          "utf8"
        );
        const names = new Set();
        for (const m of lucideSrc.matchAll(/default as ([A-Za-z0-9_]+)/g)) {
          if (m[1]) names.add(m[1]);
        }
        const exportsCode = Array.from(names)
          .map((n) => `export const ${n} = IconStub;`)
          .join("\n");
        return {
          contents: `const IconStub = () => null;\n${exportsCode}\n`,
          loader: "js",
        };
      });

      buildCtx.onResolve({ filter: /^@radix-ui\// }, (args) => ({
        path: args.path,
        namespace: "radix-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "radix-stub" }, () => ({
        contents: `
          const Comp = ({ children }) => children ?? null;
          export const Root = Comp;
          export const Trigger = Comp;
          export const Portal = Comp;
          export const Content = Comp;
          export const Overlay = Comp;
          export const Title = Comp;
          export const Description = Comp;
          export const Close = Comp;
          export const Item = Comp;
          export const Separator = Comp;
          export const Provider = Comp;
          export const Thumb = Comp;
          export default { Root, Trigger, Portal, Content, Overlay, Title, Description, Close, Item, Separator, Provider, Thumb };
        `,
        loader: "js",
      }));

      buildCtx.onResolve({ filter: /^@\// }, (args) => {
        const subPath = args.path.slice(2);
        const candidates = resolveAliasPath(subPath);
        for (const candidate of candidates) {
          if (existsSync(candidate)) {
            return { path: candidate };
          }
        }
        return { path: `${path.join(projectRoot, "src", subPath)}.ts` };
      });
    },
  };

  await build({
    entryPoints: [
      path.join(projectRoot, "src/components/layout/TabBar.tsx"),
      path.join(projectRoot, "src/components/layout/Sidebar.tsx"),
      path.join(projectRoot, "src/components/layout/TopBar.tsx"),
      path.join(projectRoot, "src/components/layout/QuickSearchModal.tsx"),
      path.join(projectRoot, "src/components/canvas/DocumentGridView.tsx"),
      path.join(projectRoot, "src/components/canvas/CalendarView.tsx"),
      path.join(projectRoot, "src/components/canvas/TasksView.tsx"),
      path.join(projectRoot, "src/components/canvas/TagsView.tsx"),
      path.join(projectRoot, "src/components/canvas/TemplatesView.tsx"),
      path.join(projectRoot, "src/components/ui/TemplatePickerModal.tsx"),
      path.join(projectRoot, "src/hooks/useGlobalShortcuts.ts"),
      path.join(projectRoot, "src/App.tsx"),
      path.join(projectRoot, "src/store/useAppStore.ts"),
    ],
    outdir: tempOutDir,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node20",
    jsx: "automatic",
    plugins: [m4TestPlugin],
    logLevel: "silent",
  });

  tabBarMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/layout/TabBar.js")).href
  );
  sidebarMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/layout/Sidebar.js")).href
  );
  topBarMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/layout/TopBar.js")).href
  );
  quickSearchMod = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/layout/QuickSearchModal.js")
    ).href
  );
  gridViewMod = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/canvas/DocumentGridView.js")
    ).href
  );
  calendarViewMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/canvas/CalendarView.js"))
      .href
  );
  tasksViewMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/canvas/TasksView.js")).href
  );
  tagsViewMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/canvas/TagsView.js")).href
  );
  templatesViewMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/canvas/TemplatesView.js"))
      .href
  );
  templatePickerMod = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/ui/TemplatePickerModal.js")
    ).href
  );
  shortcutsMod = await import(
    pathToFileURL(path.join(tempOutDir, "hooks/useGlobalShortcuts.js")).href
  );
  appMod = await import(
    pathToFileURL(path.join(tempOutDir, "App.js")).href
  );
  appStoreMod = await import(
    pathToFileURL(path.join(tempOutDir, "store/useAppStore.js")).href
  );
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

function installMockBrowserEnvironment() {
  const listeners = new Map();
  const dispatchedEvents = [];
  let printCount = 0;

  const mockWindow = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      const list = listeners.get(ev.type) ?? [];
      for (const fn of list) {
        fn(ev);
      }
      return !ev.defaultPrevented;
    },
    print() {
      printCount += 1;
    },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
    }
    preventDefault() {
      if (this.cancelable) {
        this.defaultPrevented = true;
      }
    }
  }

  const fakeStorage = createMemoryStorage();
  const createdDownloads = [];

  globalThis.window = mockWindow;
  globalThis.CustomEvent = MockCustomEvent;
  globalThis.localStorage = fakeStorage;
  globalThis.URL = {
    ...globalThis.URL,
    createObjectURL: () => "blob:xt-craft-test",
    revokeObjectURL: () => {},
  };
  globalThis.document = {
    title: "",
    documentElement: { classList: { add() {}, remove() {} } },
    body: {
      append(node) {
        createdDownloads.push(node);
      },
    },
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        href: "",
        download: "",
        click() {
          createdDownloads.push({ clicked: true, download: this.download });
        },
        remove() {},
      };
    },
  };

  return {
    dispatchedEvents,
    fakeStorage,
    getPrintCount: () => printCount,
    createdDownloads,
  };
}

function makeDoc(overrides = {}) {
  return {
    id: overrides.id ?? "doc-1",
    parentId: overrides.parentId ?? null,
    isCardSubpage: overrides.isCardSubpage ?? false,
    spaceId: overrides.spaceId ?? "space-personal",
    folderId: overrides.folderId ?? null,
    title: overrides.title ?? "Untitled",
    subtitle: overrides.subtitle ?? "",
    icon: overrides.icon ?? "📝",
    rank: overrides.rank ?? "a1",
    updatedAt: overrides.updatedAt ?? "刚刚",
    updatedAtMs: overrides.updatedAtMs ?? 1_700_000_000_000,
    dailyDate: overrides.dailyDate,
    starred: overrides.starred ?? false,
    trashed: overrides.trashed ?? false,
    pageStyle: {
      fontFamily: "sans",
      backdrop: "default",
      pageWidth: "standard",
      showCoverBand: true,
      showSubtitleMeta: true,
    },
    blocks: overrides.blocks ?? [],
  };
}

function makeTask(overrides = {}) {
  return {
    blockId: overrides.blockId ?? "blk-t1",
    pageId: overrides.pageId ?? "doc-1",
    pageTitle: overrides.pageTitle ?? "Doc 1",
    pageIcon: overrides.pageIcon ?? "📝",
    folderId: overrides.folderId ?? null,
    spaceId: overrides.spaceId ?? "space-personal",
    text: overrides.text ?? "Sample task",
    todoState: overrides.todoState ?? "open",
    scheduleDate:
      overrides.scheduleDate === undefined ? null : overrides.scheduleDate,
    deadlineDate:
      overrides.deadlineDate === undefined ? null : overrides.deadlineDate,
    completedAt:
      overrides.completedAt === undefined ? null : overrides.completedAt,
    rank: overrides.rank ?? "a1",
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000,
  };
}

before(async () => {
  await loadCompiledM4Modules();
});

after(async () => {
  if (tempOutDir) {
    await rm(tempOutDir, { recursive: true, force: true });
  }
});

describe("1. TabBar & useAppStore multi-tab lifecycle (a4, b11)", () => {
  it("resolves Cmd+1..9 tab indices and wraps adjacent tab switching", () => {
    assert.equal(tabBarMod.resolveTabIndexForShortcut("1", 4), 0);
    assert.equal(tabBarMod.resolveTabIndexForShortcut("4", 4), 3);
    assert.equal(tabBarMod.resolveTabIndexForShortcut("5", 4), null);
    assert.equal(tabBarMod.resolveTabIndexForShortcut("9", 4), 3);
    assert.equal(tabBarMod.resolveTabIndexForShortcut("0", 4), null);
    assert.equal(tabBarMod.resolveTabIndexForShortcut("a", 4), null);
    assert.equal(tabBarMod.resolveTabIndexForShortcut("1", 0), null);

    const tabs = [
      { id: "t1", docId: "d1", viewMode: "document", sidebarSection: "all", title: "1", icon: "📝", spaceId: "s" },
      { id: "t2", docId: "d2", viewMode: "document", sidebarSection: "all", title: "2", icon: "📝", spaceId: "s" },
      { id: "t3", docId: null, viewMode: "grid", sidebarSection: "tasks", title: "Tasks", icon: "✅", spaceId: "s" },
    ];
    assert.equal(tabBarMod.getAdjacentTabId(tabs, "t1", 1), "t2");
    assert.equal(tabBarMod.getAdjacentTabId(tabs, "t3", 1), "t1");
    assert.equal(tabBarMod.getAdjacentTabId(tabs, "t1", -1), "t3");
    assert.equal(tabBarMod.getAdjacentTabId(tabs, null, 1), "t1");
    assert.equal(tabBarMod.getAdjacentTabId([], "t1", 1), null);
  });

  it("supports openTab deduplication, closeTab neighbor activation, closedTabs cap, and reopenClosedTab", () => {
    const store = appStoreMod.useAppStore;
    const initialSnap = store.getState();
    const firstDoc = initialSnap.documents.find((d) => !d.trashed && !d.isCardSubpage);
    const secondDoc = initialSnap.documents.find(
      (d) => !d.trashed && !d.isCardSubpage && d.id !== firstDoc?.id
    );
    assert.ok(firstDoc && secondDoc);

    const t1 = store.getState().openTab({ viewMode: "document", docId: firstDoc.id });
    const t1Dup = store.getState().openTab({ viewMode: "document", docId: firstDoc.id });
    assert.equal(t1, t1Dup);

    const t2 = store.getState().openTab({ viewMode: "document", docId: secondDoc.id });
    const tGrid = store.getState().openTab({
      viewMode: "grid",
      docId: null,
      sidebarSection: "tasks",
    });
    assert.notEqual(t1, t2);
    assert.notEqual(t2, tGrid);
    assert.equal(store.getState().activeTabId, tGrid);

    store.getState().closeTab(tGrid);
    assert.equal(store.getState().closedTabs[0]?.sidebarSection, "tasks");
    assert.notEqual(store.getState().activeTabId, tGrid);

    store.getState().reopenClosedTab();
    const activeAfterReopen = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(activeAfterReopen?.sidebarSection, "tasks");
  });

  it("opens separate Vault tabs, keeps the Craft space, and restores both surfaces from history", () => {
    const store = appStoreMod.useAppStore;
    const baseline = store.getState();
    const craft = baseline.tabs.find((tab) => tab.id === baseline.activeTabId);
    assert.ok(craft);
    const vaultId = "vault-blog-notes";
    const desk = { type: "view", view: "desk" };
    const note = { type: "note", noteId: "20_Knowledge/concepts/样本.md" };
    try {
      store.getState().openVaultTab(vaultId, desk, "主编台");
      const deskId = store.getState().activeTabId;
      store.getState().openVaultTab(vaultId, note, "样本", true);
      assert.equal(store.getState().activeTabId, deskId);
      store.getState().openVaultTab(vaultId, note, "样本");
      const readerId = store.getState().activeTabId;
      store.getState().openVaultTab(vaultId, { ...note, segment: "gallery" }, "样本");
      assert.equal(store.getState().activeTabId, readerId);
      assert.equal(store.getState().tabs.filter((tab) => tab.vault?.target.noteId === note.noteId).length, 1);
      assert.equal(store.getState().activeSpaceId, baseline.activeSpaceId);
      assert.equal(store.getState().activeDocumentId, null);
      assert.deepEqual(store.getState().tabs.find((tab) => tab.id === craft.id), craft);
      store.getState().navigateBack();
      assert.deepEqual(store.getState().tabs.find((tab) => tab.id === readerId)?.vault?.target, note);
      store.getState().navigateBack();
      assert.equal(store.getState().activeTabId, deskId);
      store.getState().navigateBack();
      assert.equal(appStoreMod.activeSurface(store.getState()).kind, "space");
      store.getState().navigateForward();
      assert.equal(store.getState().activeTabId, deskId);
      store.getState().switchTab(readerId);
      store.getState().closeTab(readerId);
      store.getState().reopenClosedTab();
      assert.equal(appStoreMod.activeSurface(store.getState()).kind, "vault");
      store.getState().clearVaultTabs(vaultId);
      assert.equal(appStoreMod.activeSurface(store.getState()).kind, "space");
      assert.equal(store.getState().tabs.some((tab) => tab.vault), false);
    } finally {
      store.setState(baseline);
    }
  });

  it("preserves Vault back history through a new Craft space and restores a folder tab", () => {
    const store = appStoreMod.useAppStore;
    const baseline = store.getState();
    const space = "space-tab-history-fixture";
    const folder = "folder-tab-history-fixture";
    const vault = "vault-blog-notes";
    try {
      store.setState({ folders: [...baseline.folders, { id: folder, name: "Folder", spaceId: space, parentId: null, rank: "a0" }] });
      store.getState().openVaultTab(vault, { type: "view", view: "desk" }, "主编台");
      store.getState().switchSpace(space);
      assert.equal(store.getState().activeSpaceId, space);
      store.getState().navigateBack();
      assert.equal(appStoreMod.activeSurface(store.getState()).kind, "vault");
      store.getState().navigateForward();
      assert.equal(store.getState().activeSpaceId, space);
      const folderTab = store.getState().openTab({ spaceId: space, folderId: folder, viewMode: "grid", docId: null });
      store.getState().openVaultTab(vault, { type: "view", view: "desk" }, "主编台");
      store.getState().switchTab(folderTab);
      store.getState().navigateBack();
      assert.equal(appStoreMod.activeSurface(store.getState()).kind, "vault");
      store.getState().navigateForward();
      assert.deepEqual(store.getState().sidebarSelection, { kind: "folder", folderId: folder });
      assert.equal(store.getState().activeTabId, folderTab);
    } finally {
      store.setState(baseline);
    }
  });
});

describe("2. Sidebar Unsorted, sections & preference persistence (b5, b6, b8)", () => {
  it("normalizes, reorders, protects core sections, and persists sidebar prefs", () => {
    const mockEnv = installMockBrowserEnvironment();
    const hiddenProtected = sidebarMod.toggleSidebarSectionHidden([], "all");
    assert.deepEqual(hiddenProtected, []);

    const hiddenTasks = sidebarMod.toggleSidebarSectionHidden([], "tasks");
    assert.deepEqual(hiddenTasks, ["tasks"]);

    const visible = sidebarMod.getVisibleOrderedSidebarSections(
      ["trash", "tasks", "all"],
      ["all", "tasks"]
    );
    assert.ok(visible.includes("all"), "core section 'all' cannot be hidden");
    assert.ok(visible.includes("daily"), "core section 'daily' cannot be hidden");
    assert.ok(visible.includes("trash"), "core section 'trash' cannot be hidden");
    assert.ok(!visible.includes("tasks"), "optional 'tasks' can be hidden");
    assert.equal(visible[0], "trash");

    const movedUp = sidebarMod.moveSidebarSection(["all", "unsorted", "tasks"], "unsorted", -1);
    assert.deepEqual(movedUp, ["unsorted", "all", "tasks"]);
    const boundary = sidebarMod.moveSidebarSection(movedUp, "unsorted", -1);
    assert.deepEqual(boundary, movedUp);

    sidebarMod.saveSidebarPreferences({
      sectionOrder: ["calendar", "all"],
      hiddenSections: ["tags", "all"],
    });
    const loaded = sidebarMod.loadSidebarPreferences();
    assert.equal(loaded.sectionOrder[0], "calendar");
    assert.deepEqual(loaded.hiddenSections, ["tags"]);
    assert.ok(mockEnv.fakeStorage.getItem(sidebarMod.SIDEBAR_PREFS_STORAGE_KEY));

    // resolveTasksBadgeCount never resurrects stale remoteTaskCount once hydrated
    assert.equal(
      sidebarMod.resolveTasksBadgeCount({
        isHydrated: true,
        localCount: 0,
        remoteCount: 5,
      }),
      0
    );
    assert.equal(
      sidebarMod.resolveTasksBadgeCount({
        isHydrated: false,
        localCount: 0,
        remoteCount: 5,
      }),
      5
    );

    const unsorted = appStoreMod.selectUnsortedRootDocuments(
      [
        makeDoc({ id: "u1", folderId: null }),
        makeDoc({ id: "f1", folderId: "folder-1" }),
        makeDoc({ id: "c1", folderId: null, isCardSubpage: true }),
        makeDoc({ id: "t1", folderId: null, trashed: true }),
      ],
      "space-personal"
    );
    assert.deepEqual(
      unsorted.map((d) => d.id),
      ["u1"]
    );
  });
});

describe("3. DocumentGridView layout filtering & sorting (b10)", () => {
  it("excludes Daily Notes when requested and sorts by updated, title, and blocks", () => {
    const docs = [
      makeDoc({
        id: "doc-daily-2026-11-26",
        title: "2026年11月26日",
        dailyDate: "11月26日",
        updatedAtMs: 300,
        blocks: [{ id: "1" }],
      }),
      makeDoc({
        id: "doc-daily-legacy",
        title: "Daily Legacy",
        updatedAtMs: 500,
        blocks: [],
      }),
      makeDoc({
        id: "doc-b",
        title: "Beta Spec",
        updatedAtMs: 200,
        rank: "a2",
        blocks: [{ id: "1" }, { id: "2" }, { id: "3" }],
      }),
      makeDoc({
        id: "doc-a",
        title: "Alpha Spec",
        updatedAtMs: 200,
        rank: "a1",
        blocks: [{ id: "1" }],
      }),
    ];

    const noDaily = gridViewMod.filterAndSortGridDocuments(docs, {
      hideDailyNotes: true,
      sortBy: "updated",
    });
    assert.deepEqual(
      noDaily.map((d) => d.id),
      ["doc-a", "doc-b"]
    );

    const byTitle = gridViewMod.filterAndSortGridDocuments(noDaily, {
      hideDailyNotes: false,
      sortBy: "title",
    });
    assert.deepEqual(
      byTitle.map((d) => d.id),
      ["doc-a", "doc-b"]
    );

    const byBlocks = gridViewMod.filterAndSortGridDocuments(noDaily, {
      hideDailyNotes: false,
      sortBy: "blocks",
    });
    assert.deepEqual(
      byBlocks.map((d) => d.id),
      ["doc-b", "doc-a"]
    );
  });
});

describe("4. CalendarView month grid, Daily Notes, year collision & tasks (e1, e2)", () => {
  it("builds 42-cell Monday-start calendar grid and avoids cross-year Daily Note collisions", () => {
    const grid = calendarViewMod.buildMonthCalendarGrid(2026, 10, "2026-11-26");
    assert.equal(grid.length, 42);
    assert.equal(grid[0].isoDate, "2026-10-26");
    assert.equal(grid[0].inCurrentMonth, false);
    assert.equal(grid[41].isoDate, "2026-12-06");
    const todayCell = grid.find((c) => c.isoDate === "2026-11-26");
    assert.equal(todayCell?.isToday, true);
    assert.equal(todayCell?.inCurrentMonth, true);

    const docs = [
      makeDoc({
        id: "doc-daily-2025-11-25",
        title: "11月25日 · Daily Note",
        subtitle: "2025年11月25日 星期二",
        dailyDate: "11月25日",
        updatedAtMs: new Date(2026, 0, 10).getTime(), // edited in 2026!
      }),
      makeDoc({
        id: "doc-daily-2026-11-25-trashed",
        title: "2026年11月25日 · Daily Note",
        dailyDate: "11月25日",
        trashed: true,
      }),
    ];

    // Must NOT return the 2025 note or the trashed 2026 note
    assert.equal(
      calendarViewMod.findDailyNoteForDate(docs, "space-personal", "2026-11-25"),
      null
    );
    // Should still find the 2025 note when querying 2025-11-25
    assert.equal(
      calendarViewMod.findDailyNoteForDate(docs, "space-personal", "2025-11-25")
        ?.id,
      "doc-daily-2025-11-25"
    );

    // Regression: legacy note with NO explicit text year and 2025 updatedAtMs must NOT match 2026
    const legacy2025 = makeDoc({
      id: "legacy-note-1",
      title: "11月25日 · Daily Note",
      subtitle: "",
      dailyDate: "11月25日",
      updatedAtMs: new Date(2025, 10, 25).getTime(),
    });
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [legacy2025],
        "space-personal",
        "2026-11-25"
      ),
      null
    );
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [legacy2025],
        "space-personal",
        "2025-11-25"
      )?.id,
      "legacy-note-1"
    );

    // Regression: 2025 note whose title mentions "2026" must NOT match 2026
    const note2025Mentioning2026 = makeDoc({
      id: "doc-daily-2025-11-25",
      title: "2025年11月25日 · 2026规划草稿",
      subtitle: "2025年11月25日",
      dailyDate: "11月25日",
      updatedAtMs: new Date(2025, 10, 25).getTime(),
    });
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [note2025Mentioning2026],
        "space-personal",
        "2026-11-25"
      ),
      null
    );
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [note2025Mentioning2026],
        "space-personal",
        "2025-11-25"
      )?.id,
      "doc-daily-2025-11-25"
    );

    // Regression: subtitle explicit 2025 takes precedence over title mentioning 2026
    const subtitlePrecedence = makeDoc({
      id: "legacy-sub-2025",
      title: "2026年11月25日 · 误标标题",
      subtitle: "2025年11月25日",
      dailyDate: "11月25日",
      updatedAtMs: new Date(2025, 10, 25).getTime(),
    });
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [subtitlePrecedence],
        "space-personal",
        "2026-11-25"
      ),
      null
    );

    // Regression: authoritative full-date title ("2026 年 11 月 25 日 · 今日随记") must win over incidental 2025 mention in subtitle
    const authoritativeTitleIncidentalSubtitle = makeDoc({
      id: "doc-daily-today",
      title: "2026 年 11 月 25 日 · 今日随记",
      subtitle: "星期三 · Daily Note · 回顾 2025 目标",
      dailyDate: "11月25日",
      updatedAtMs: undefined,
    });
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [authoritativeTitleIncidentalSubtitle],
        "space-personal",
        "2026-11-25"
      )?.id,
      "doc-daily-today"
    );
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [authoritativeTitleIncidentalSubtitle],
        "space-personal",
        "2025-11-25"
      ),
      null
    );

    // Regression: 2025 note (subtitle: "2025年11月25日") whose title mentions "2026" ("2026规划草稿") must still be rejected for 2026
    const subtitle2025IncidentalTitle = makeDoc({
      id: "legacy-incidental-title",
      title: "2026规划草稿",
      subtitle: "2025年11月25日",
      dailyDate: "11月25日",
      updatedAtMs: new Date(2025, 10, 25).getTime(),
    });
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [subtitle2025IncidentalTitle],
        "space-personal",
        "2026-11-25"
      ),
      null
    );
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [subtitle2025IncidentalTitle],
        "space-personal",
        "2025-11-25"
      )?.id,
      "legacy-incidental-title"
    );

    // Regression: incidental year in title ("11月25日 · 2026计划") with 2025 updatedAtMs must NOT match 2026
    const incidentalTitleOnly = makeDoc({
      id: "legacy-incidental-only",
      title: "11月25日 · 2026计划",
      subtitle: "",
      dailyDate: "11月25日",
      updatedAtMs: new Date(2025, 10, 25).getTime(),
    });
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [incidentalTitleOnly],
        "space-personal",
        "2026-11-25"
      ),
      null
    );
    assert.equal(
      calendarViewMod.findDailyNoteForDate(
        [incidentalTitleOnly],
        "space-personal",
        "2025-11-25"
      )?.id,
      "legacy-incidental-only"
    );
  });

  it("creates today's Daily Note even when dailyNoteTemplateId is null and a prior-year Daily Note shares month/day", () => {
    installMockBrowserEnvironment();
    const store = appStoreMod.useAppStore;
    const prevState = store.getState();
    const todayIso = calendarViewMod.formatIsoDate(new Date());
    const { year, month, day } = calendarViewMod.parseIsoDateParts(todayIso);
    const prevYear = year - 1;
    const prevIso = `${prevYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const cnLabel = calendarViewMod.formatCnMonthDay(todayIso);
    const prevDoc = makeDoc({
      id: `doc-daily-${prevIso}`,
      spaceId: prevState.activeSpaceId,
      title: `${prevYear}年${cnLabel} · Daily Note`,
      subtitle: `${prevYear}年${cnLabel}`,
      dailyDate: cnLabel,
      updatedAtMs: new Date(prevYear, month - 1, day).getTime(),
    });

    try {
      store.setState({
        documents: [prevDoc],
        activeDocumentId: null,
        appSettings: { ...prevState.appSettings, dailyNoteTemplateId: null },
      });

      calendarViewMod.openOrCreateDailyNoteForDate(todayIso);
      const after = store.getState();
      const expectedTodayId =
        after.activeSpaceId === "space-personal"
          ? `doc-daily-${todayIso}`
          : `doc-daily-${todayIso}-${after.activeSpaceId}`;

      assert.equal(after.activeDocumentId, expectedTodayId);
      assert.notEqual(after.activeDocumentId, prevDoc.id);
      assert.ok(after.documents.some((d) => d.id === expectedTodayId));

      // Repeat call opens today's created doc without creating another duplicate
      const docCount = after.documents.length;
      calendarViewMod.openOrCreateDailyNoteForDate(todayIso);
      assert.equal(store.getState().documents.length, docCount);
      assert.equal(store.getState().activeDocumentId, expectedTodayId);
    } finally {
      store.setState({
        documents: prevState.documents,
        activeDocumentId: prevState.activeDocumentId,
        appSettings: prevState.appSettings,
        tabs: prevState.tabs,
        activeTabId: prevState.activeTabId,
        sidebarSelection: prevState.sidebarSelection,
        activeSidebarSection: prevState.activeSidebarSection,
        viewMode: prevState.viewMode,
      });
    }
  });

  it("filters tasks for date and creates templated Daily Notes without duplicates", () => {
    installMockBrowserEnvironment();
    const tasks = [
      makeTask({ blockId: "t-sched", scheduleDate: "2026-11-28" }),
      makeTask({ blockId: "t-dead", deadlineDate: "2026-11-28" }),
      makeTask({ blockId: "t-daily-unsched", pageId: "doc-daily-2026-11-28", scheduleDate: null }),
      makeTask({ blockId: "t-daily-moved", pageId: "doc-daily-2026-11-28", scheduleDate: "2026-11-30" }),
    ];

    const dayTasks = calendarViewMod.getTasksForDate(
      tasks,
      "2026-11-28",
      "doc-daily-2026-11-28"
    );
    assert.deepEqual(
      dayTasks.map((t) => t.blockId),
      ["t-sched", "t-dead", "t-daily-unsched"]
    );

    const store = appStoreMod.useAppStore;
    const tpl = {
      id: "tpl-daily-custom",
      spaceId: null,
      name: "Daily Standup",
      category: "Daily",
      icon: "☀️",
      description: "Daily standup",
      contentMarkdown: "# {{title}}\n\n- [ ] Check {{date}} ({{cn_date}} {{weekday}})",
      isBuiltin: false,
      createdAt: 1,
      updatedAt: 1,
    };
    store.setState((st) => ({
      templates: [tpl, ...st.templates],
      appSettings: { ...st.appSettings, dailyNoteTemplateId: tpl.id },
    }));

    calendarViewMod.openOrCreateDailyNoteForDate("2026-11-28");
    const activeSpace = store.getState().activeSpaceId;
    const expectedId =
      activeSpace === "space-personal"
        ? "doc-daily-2026-11-28"
        : `doc-daily-2026-11-28-${activeSpace}`;
    const created = store
      .getState()
      .documents.find((d) => d.id === expectedId);
    assert.ok(created);
    assert.equal(created.blocks.some((b) => b.content.text.includes("2026-11-28")), true);

    const countBefore = store.getState().documents.length;
    calendarViewMod.openOrCreateDailyNoteForDate("2026-11-28");
    assert.equal(store.getState().documents.length, countBefore);
  });
});

describe("5. TasksView grouping, tri-state cycle & completed styles (c4, e4)", () => {
  it("groups tasks accurately, resolves hydrated tasks without resurrection, and styles completed states", () => {
    const tasks = [
      makeTask({ blockId: "in1", todoState: "open", scheduleDate: null, deadlineDate: null }),
      makeTask({ blockId: "td1", pageId: "doc-a", pageTitle: "Alpha", todoState: "open", scheduleDate: "2026-11-27" }),
      makeTask({ blockId: "td2", pageId: "doc-a", pageTitle: "Alpha", todoState: "open", scheduleDate: "2026-11-25" }),
      makeTask({ blockId: "dn1", pageId: "doc-a", pageTitle: "Alpha", todoState: "done", completedAt: 200 }),
      makeTask({ blockId: "cn1", pageId: "doc-b", pageTitle: "Beta", todoState: "cancelled", completedAt: 300 }),
    ];

    const grouped = tasksViewMod.groupWorkspaceTasks(tasks, "2026-11-26");
    assert.deepEqual(
      grouped.inbox.map((t) => t.blockId),
      ["in1"]
    );
    assert.deepEqual(
      grouped.todayAndUpcoming.map((t) => t.blockId),
      ["td2", "td1"]
    );
    assert.equal(grouped.allOpen.length, 3);
    assert.equal(grouped.docsWithTasks[0].pageId, "doc-a");
    assert.equal(grouped.docsWithTasks[0].openCount, 2);
    assert.equal(grouped.docsWithTasks[0].doneCount, 1);
    assert.deepEqual(
      grouped.logbook.map((t) => t.blockId),
      ["cn1", "dn1"]
    );

    assert.equal(tasksViewMod.cycleTodoState("open"), "done");
    assert.equal(tasksViewMod.cycleTodoState("done"), "cancelled");
    assert.equal(tasksViewMod.cycleTodoState("cancelled"), "open");

    assert.ok(
      tasksViewMod
        .getCompletedTextClass("done", "strikethrough")
        .includes("line-through")
    );
    assert.ok(
      !tasksViewMod.getCompletedTextClass("done", "faded").includes("line-through")
    );
    assert.ok(
      tasksViewMod
        .getCompletedTextClass("cancelled", "none")
        .includes("line-through")
    );

    // Hydrated localTasks must override stale remoteTasks
    const resolved = tasksViewMod.resolveWorkspaceTasks(
      [makeTask({ blockId: "live-1" })],
      [makeTask({ blockId: "live-1" }), makeTask({ blockId: "deleted-1" })],
      true
    );
    assert.deepEqual(
      resolved.map((t) => t.blockId),
      ["live-1"]
    );
  });
});

describe("6. TagsView hierarchy, pinning & persistence (e6)", () => {
  it("builds nested tag trees, propagates child pins, and persists per-space pins", () => {
    installMockBrowserEnvironment();
    const summaries = [
      { tag: "work", parentTag: null, count: 2, occurrences: [] },
      { tag: "work/design", parentTag: "work", count: 3, occurrences: [] },
      { tag: "inbox/triage", parentTag: "inbox", count: 1, occurrences: [] },
    ];

    const tree = tagsViewMod.buildTagHierarchy(summaries, ["inbox/triage"], "");
    assert.equal(tree[0].fullTag, "inbox");
    assert.equal(tree[0].pinned, true);
    assert.equal(tree[0].children[0].tag, "inbox/triage");
    assert.equal(tree[1].fullTag, "work");
    assert.equal(tree[1].totalCount, 5);

    const filtered = tagsViewMod.buildTagHierarchy(summaries, [], "design");
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].children.length, 1);

    const nextPins = tagsViewMod.togglePinnedTagList(["Work"], "work");
    assert.deepEqual(nextPins, []);
    const added = tagsViewMod.togglePinnedTagList([], "roadmap");
    tagsViewMod.savePinnedTagsForSpace("space-alpha", added);
    assert.deepEqual(tagsViewMod.loadPinnedTagsForSpace("space-alpha"), ["roadmap"]);
    assert.deepEqual(tagsViewMod.loadPinnedTagsForSpace("space-beta"), []);

    // Regression: empty-string or whitespace parentTag must fall back to tag prefix across hierarchy, activeTag, and occurrences
    assert.equal(
      tagsViewMod.resolveSummaryParentTag({ tag: "a/b", parentTag: "" }),
      "a"
    );
    assert.equal(
      tagsViewMod.resolveSummaryParentTag({ tag: "a/b", parentTag: "   " }),
      "a"
    );
    assert.equal(
      tagsViewMod.resolveSummaryParentTag({ tag: "a/b", parentTag: null }),
      "a"
    );
    assert.equal(
      tagsViewMod.resolveSummaryParentTag({ tag: "a", parentTag: "" }),
      null
    );
    assert.equal(
      tagsViewMod.resolveSummaryParentTag({ tag: "a/b", parentTag: "custom" }),
      "custom"
    );

    const remoteStyleSummaries = [
      {
        tag: "a/b",
        parentTag: "",
        count: 1,
        occurrences: [
          {
            blockId: "blk-ab",
            pageId: "doc-1",
            pageTitle: "Doc 1",
            pageIcon: "📝",
            snippet: "Hello #a/b",
            updatedAt: 100,
          },
        ],
      },
      {
        tag: "a/c",
        parentTag: "   ",
        count: 1,
        occurrences: [
          {
            blockId: "blk-ac",
            pageId: "doc-2",
            pageTitle: "Doc 2",
            pageIcon: "📝",
            snippet: "Hello #a/c",
            updatedAt: 200,
          },
        ],
      },
    ];
    const emptyParentTree = tagsViewMod.buildTagHierarchy(
      remoteStyleSummaries,
      [],
      ""
    );
    assert.equal(emptyParentTree.length, 1);
    assert.equal(emptyParentTree[0].fullTag, "a");
    assert.equal(emptyParentTree[0].totalCount, 2);
    assert.equal(emptyParentTree[0].children.length, 2);

    const activeResolved = tagsViewMod.resolveActiveTag(
      remoteStyleSummaries,
      emptyParentTree,
      "a"
    );
    assert.equal(activeResolved, "a");

    const parentOccurrences = tagsViewMod.getSelectedTagOccurrences(
      remoteStyleSummaries,
      activeResolved
    );
    assert.deepEqual(
      parentOccurrences.map((o) => o.occurrence.blockId),
      ["blk-ac", "blk-ab"]
    );
  });
});

describe("7. TemplatesView & TemplatePickerModal guards & creation (e7)", () => {
  it("guards trashed/Daily docs, isolates spaces, normalizes Markdown, and recovers history doc", async () => {
    const normalDoc = makeDoc({ id: "doc-norm", title: "Architecture" });
    const trashedDoc = makeDoc({ id: "doc-trash", trashed: true });
    const dailyDoc = makeDoc({ id: "doc-daily-2026-11-26", dailyDate: "11月26日" });
    const subOfTrashed = makeDoc({
      id: "doc-sub",
      parentId: "doc-trash",
      isCardSubpage: true,
    });
    const docs = [normalDoc, trashedDoc, dailyDoc, subOfTrashed];

    assert.equal(
      templatesViewMod.canSaveDocumentAsTemplate(normalDoc, docs).allowed,
      true
    );
    assert.equal(
      templatesViewMod.canSaveDocumentAsTemplate(trashedDoc, docs).allowed,
      false
    );
    assert.equal(
      templatesViewMod.canSaveDocumentAsTemplate(subOfTrashed, docs).allowed,
      false
    );
    assert.equal(
      templatesViewMod.canSaveDocumentAsTemplate(dailyDoc, docs).allowed,
      false
    );

    const resolvedFromHistory = templatesViewMod.resolveTemplateSourceDocument({
      activeDocumentId: null,
      documents: docs,
      history: [
        { viewMode: "document", activeDocumentId: "doc-norm" },
        { viewMode: "grid", activeDocumentId: null },
      ],
      historyIndex: 1,
      activeSpaceId: "space-personal",
    });
    assert.equal(resolvedFromHistory.selectedDoc?.id, "doc-norm");

    // Regression: resolveTemplateSourceDocument must enforce activeSpaceId on activeDocumentId
    const otherSpaceDoc = makeDoc({
      id: "doc-other-space",
      spaceId: "space-work",
      title: "Work Doc",
    });
    const resolvedCrossSpace = templatesViewMod.resolveTemplateSourceDocument({
      activeDocumentId: "doc-other-space",
      documents: [normalDoc, otherSpaceDoc],
      history: [],
      historyIndex: -1,
      activeSpaceId: "space-personal",
    });
    assert.equal(resolvedCrossSpace.selectedDoc?.id, "doc-norm");
    assert.notEqual(resolvedCrossSpace.selectedDoc?.spaceId, "space-work");

    // Regression: TemplatePickerModal preserves explicit root ("") selection even when sidebar folder is active
    const pickerFolders = [
      { id: "f-personal", spaceId: "space-personal", parentId: null, name: "Personal", icon: "Layers", accentColor: "#0087FF" },
      { id: "f-work", spaceId: "space-work", parentId: null, name: "Work", icon: "Layers", accentColor: "#0087FF" },
    ];
    assert.equal(
      templatePickerMod.resolveInitialTemplateTargetFolderId(
        { kind: "folder", folderId: "f-personal" },
        pickerFolders,
        "space-personal"
      ),
      "f-personal"
    );
    assert.equal(
      templatePickerMod.resolveInitialTemplateTargetFolderId(
        { kind: "folder", folderId: "f-work" },
        pickerFolders,
        "space-personal"
      ),
      ""
    );
    assert.equal(
      templatePickerMod.resolveSubmittedTemplateFolderId(""),
      null
    );
    assert.equal(
      templatePickerMod.resolveSubmittedTemplateFolderId("f-personal"),
      "f-personal"
    );

    assert.equal(
      templatesViewMod.normalizeMarkdownForTemplate(
        "# Architecture\r\n\r\nBody",
        "Architecture"
      ),
      "# {{title}}\n\nBody"
    );
    assert.equal(
      templatesViewMod.normalizeMarkdownForTemplate("Plain body", "Architecture"),
      "# {{title}}\n\nPlain body"
    );

    const tpls = [
      { id: "t-builtin", spaceId: null, name: "Builtin", category: "Work", icon: "📄", description: "", contentMarkdown: "# {{title}}", isBuiltin: true, createdAt: 1, updatedAt: 1 },
      { id: "t-a", spaceId: "space-a", name: "Space A", category: "Custom", icon: "📄", description: "", contentMarkdown: "# {{title}}", isBuiltin: false, createdAt: 1, updatedAt: 1 },
      { id: "t-b", spaceId: "space-b", name: "Space B", category: "Custom", icon: "📄", description: "", contentMarkdown: "# {{title}}", isBuiltin: false, createdAt: 1, updatedAt: 1 },
    ];
    const spaceATpls = templatesViewMod.filterTemplatesForSpace(
      tpls,
      "space-a",
      "All",
      ""
    );
    assert.deepEqual(
      spaceATpls.map((t) => t.id),
      ["t-builtin", "t-a"]
    );

    const store = appStoreMod.useAppStore;
    const builtinTpl = store.getState().templates.find((t) => t.isBuiltin);
    assert.ok(builtinTpl);
    assert.equal(await store.getState().deleteTemplate(builtinTpl.id), false);
    const newPageId = await store
      .getState()
      .createPageFromTemplate(builtinTpl.id, { title: "From Unit Test" });
    assert.ok(newPageId);
    assert.equal(
      store.getState().documents.find((d) => d.id === newPageId)?.title,
      "From Unit Test"
    );
  });
});

describe("8. QuickSearchModal & TopBar helpers (b15, a6, a8)", () => {
  it("filters quick jump views/folders, builds create labels, and formats deeplinks & plain text", () => {
    const folders = [
      { id: "f1", spaceId: "s1", parentId: null, name: "Product Roadmap", icon: "Layers", accentColor: "#0087FF" },
      { id: "f2", spaceId: "s2", parentId: null, name: "Private Notes", icon: "Layers", accentColor: "#0087FF" },
    ];
    const viewHits = quickSearchMod.filterQuickJumpTargets("calendar", folders, "s1", false);
    assert.ok(viewHits.some((v) => v.kind === "view" && v.section === "calendar"));

    const scopedFolders = quickSearchMod.filterQuickJumpTargets("notes", folders, "s1", true);
    assert.equal(
      scopedFolders.some((i) => i.kind === "folder" && i.folderId === "f2"),
      false
    );

    assert.equal(
      quickSearchMod.buildQuickOpenCreateLabel("  Architecture Spec  "),
      "新建文档「Architecture Spec」"
    );
    assert.equal(quickSearchMod.buildQuickOpenCreateLabel("   "), null);

    assert.equal(
      topBarMod.buildCraftDeeplink("blk-123"),
      "craftdocs://open?blockId=blk-123"
    );
    assert.equal(
      topBarMod.buildMarkdownDeeplink("My [Spec]", "blk-123"),
      "[My \\[Spec\\]](craftdocs://open?blockId=blk-123)"
    );

    const plain = topBarMod.serializeDocumentToPlainText(
      makeDoc({
        title: "Design Doc",
        subtitle: "Summary",
        blocks: [
          {
            id: "b1",
            parentId: "doc-1",
            type: "todo",
            rank: "a1",
            content: { text: "Ship M4", checked: true },
            style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "todo", todoState: "done", color: "default" },
          },
          {
            id: "b2",
            parentId: "doc-1",
            type: "numbered",
            rank: "a2",
            content: { text: "Step one" },
            style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "numbered", color: "default" },
          },
          {
            id: "b3",
            parentId: "doc-1",
            type: "table",
            rank: "a3",
            content: {
              text: "",
              tableData: {
                hasHeaderRow: true,
                hasHeaderColumn: false,
                alternatingRows: false,
                rows: [
                  [{ text: "ColA" }, { text: "ColB" }],
                  [{ text: "Val1" }, { text: "Val2" }],
                ],
              },
            },
            style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "none", color: "default" },
          },
          {
            id: "b4",
            parentId: "doc-1",
            type: "table",
            rank: "a4",
            content: { text: "" },
            style: {
              hierarchy: "body",
              decoration: "none",
              align: "left",
              listStyle: "none",
              color: "default",
              tableData: {
                hasHeaderRow: true,
                hasHeaderColumn: false,
                alternatingRows: false,
                rows: [[{ text: "StyleH1" }, { text: "StyleH2" }]],
              },
            },
          },
        ],
      })
    );
    assert.ok(plain.includes("Design Doc\nSummary\n\n[x] Ship M4\n1. Step one\nColA\tColB\nVal1\tVal2\nStyleH1\tStyleH2"));
    assert.equal(
      topBarMod.resolveGridSectionTitle({ kind: "quick", key: "unsorted" }, folders),
      "Unsorted"
    );
    assert.equal(
      topBarMod.resolveGridSectionTitle({ kind: "folder", folderId: "f1" }, folders),
      "Product Roadmap"
    );
  });

  it("routes Daily Note (Today) jump via openOrCreateDailyNoteForDate without calling ensureTodayDailyNote", async () => {
    installMockBrowserEnvironment();
    const m4Files = [
      "src/components/layout/QuickSearchModal.tsx",
      "src/components/layout/Sidebar.tsx",
      "src/components/layout/TopBar.tsx",
      "src/components/layout/TabBar.tsx",
      "src/components/layout/AppShell.tsx",
      "src/components/canvas/CalendarView.tsx",
      "src/components/canvas/DocumentGridView.tsx",
      "src/components/canvas/TasksView.tsx",
      "src/components/canvas/TagsView.tsx",
      "src/components/canvas/TemplatesView.tsx",
      "src/components/ui/TemplatePickerModal.tsx",
      "src/hooks/useGlobalShortcuts.ts",
      "src/App.tsx",
    ];
    for (const relPath of m4Files) {
      const src = await readFile(path.join(projectRoot, relPath), "utf8");
      assert.equal(
        src.includes("ensureTodayDailyNote"),
        false,
        `${relPath} must not reference year-unaware ensureTodayDailyNote`
      );
    }

    const store = appStoreMod.useAppStore;
    const prevState = store.getState();
    const todayIso = calendarViewMod.formatIsoDate(new Date());
    const { year, month, day } = calendarViewMod.parseIsoDateParts(todayIso);
    const prevYear = year - 1;
    const prevIso = `${prevYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const cnLabel = calendarViewMod.formatCnMonthDay(todayIso);
    const prevDoc = makeDoc({
      id: `doc-daily-${prevIso}`,
      spaceId: prevState.activeSpaceId,
      title: `${prevYear}年${cnLabel} · Daily Note`,
      subtitle: `${prevYear}年${cnLabel}`,
      dailyDate: cnLabel,
      updatedAtMs: new Date(prevYear, month - 1, day).getTime(),
    });

    try {
      store.setState({
        documents: [prevDoc],
        activeDocumentId: null,
        appSettings: { ...prevState.appSettings, dailyNoteTemplateId: null },
      });

      quickSearchMod.navigateQuickJumpView("daily", false);
      const after = store.getState();
      const expectedTodayId =
        after.activeSpaceId === "space-personal"
          ? `doc-daily-${todayIso}`
          : `doc-daily-${todayIso}-${after.activeSpaceId}`;

      assert.equal(after.activeDocumentId, expectedTodayId);
      assert.notEqual(after.activeDocumentId, prevDoc.id);
      assert.ok(after.documents.some((d) => d.id === expectedTodayId));
    } finally {
      store.setState({
        documents: prevState.documents,
        activeDocumentId: prevState.activeDocumentId,
        appSettings: prevState.appSettings,
        tabs: prevState.tabs,
        activeTabId: prevState.activeTabId,
        sidebarSelection: prevState.sidebarSelection,
        activeSidebarSection: prevState.activeSidebarSection,
        viewMode: prevState.viewMode,
      });
    }
  });
});

describe("9. useGlobalShortcuts & App.tsx 53 menu:action parity (a3, a4, a12, a14, a15, a16, f5)", () => {
  it("resolves all M4 global shortcuts including macOS Option dead-key codes without TipTap conflicts", () => {
    const r = shortcutsMod.resolveGlobalShortcut;

    // Respect defaultPrevented (e.g. TipTap Strike Cmd+Shift+S or Card Cmd+Shift+G)
    assert.equal(
      r({ key: "S", code: "KeyS", metaKey: true, shiftKey: true, defaultPrevented: true }),
      null
    );
    // Cmd+I inside editable target must not hijack TipTap Italic
    assert.equal(
      r({ key: "i", code: "KeyI", metaKey: true, isEditableTarget: true }),
      null
    );

    // macOS Option+Cmd produces dead-key characters in event.key, matched via event.code
    assert.deepEqual(
      r({ key: "˜", code: "KeyN", metaKey: true, altKey: true }),
      { type: "daily_note_today" }
    );
    assert.deepEqual(
      r({ key: "˜", code: "KeyN", metaKey: true, altKey: true, shiftKey: true }),
      { type: "open_template_picker" }
    );
    assert.deepEqual(
      r({ key: "N", code: "KeyN", metaKey: true, shiftKey: true }),
      { type: "new_folder" }
    );
    assert.deepEqual(
      r({ key: "¡", code: "Digit1", metaKey: true, altKey: true }),
      { type: "select_quick_section", key: "all" }
    );
    assert.deepEqual(
      r({ key: "™", code: "Digit2", metaKey: true, altKey: true }),
      { type: "select_quick_section", key: "calendar" }
    );
    assert.deepEqual(
      r({ key: "£", code: "Digit3", metaKey: true, altKey: true }),
      { type: "select_quick_section", key: "tasks" }
    );
    assert.deepEqual(
      r({ key: "¢", code: "Digit4", metaKey: true, altKey: true }),
      { type: "select_quick_section", key: "tags" }
    );
    assert.deepEqual(
      r({ key: "∞", code: "Digit5", metaKey: true, altKey: true }),
      { type: "select_quick_section", key: "templates" }
    );
    assert.deepEqual(
      r({ key: "¬", code: "KeyL", metaKey: true, altKey: true }),
      { type: "copy_deeplink", markdown: false }
    );
    assert.deepEqual(
      r({ key: "Ò", code: "KeyL", metaKey: true, altKey: true, shiftKey: true }),
      { type: "copy_deeplink", markdown: true }
    );
    assert.deepEqual(
      r({ key: "≤", code: "Comma", metaKey: true, altKey: true }),
      { type: "open_modal", modal: "shortcuts" }
    );

    // Tab & navigation shortcuts
    assert.deepEqual(r({ key: "t", code: "KeyT", metaKey: true }), { type: "new_tab" });
    assert.deepEqual(r({ key: "w", code: "KeyW", metaKey: true }), { type: "close_tab" });
    assert.deepEqual(r({ key: "T", code: "KeyT", metaKey: true, shiftKey: true }), { type: "reopen_closed_tab" });
    assert.deepEqual(r({ key: "3", code: "Digit3", metaKey: true }), { type: "switch_tab_index", key: "3" });
    assert.deepEqual(r({ key: "Tab", code: "Tab", ctrlKey: true }), { type: "adjacent_tab", direction: 1 });
    assert.deepEqual(r({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: true }), { type: "adjacent_tab", direction: -1 });
    assert.deepEqual(r({ key: "{", code: "BracketLeft", metaKey: true, shiftKey: true }), { type: "adjacent_tab", direction: -1 });
    assert.deepEqual(r({ key: "}", code: "BracketRight", metaKey: true, shiftKey: true }), { type: "adjacent_tab", direction: 1 });
    assert.deepEqual(r({ key: ".", code: "Period", metaKey: true }), { type: "toggle_focus_mode" });
    assert.deepEqual(r({ key: "o", code: "KeyO", metaKey: true }), { type: "open_quick_search", mode: "quick-open" });
    assert.deepEqual(r({ key: "p", code: "KeyP", metaKey: true }), { type: "print_pdf" });
    assert.deepEqual(r({ key: ",", code: "Comma", metaKey: true }), { type: "open_modal", modal: "settings" });
  });

  it("handles 100% of all 53 menu:action IDs from src-tauri/src/menu.rs", async () => {
    const mockEnv = installMockBrowserEnvironment();
    const menuRs = await readFile(
      path.join(projectRoot, "src-tauri/src/menu.rs"),
      "utf8"
    );
    const rustSpecIds = Array.from(
      menuRs.matchAll(/id:\s*"([^"]+)"/g),
      (m) => m[1]
    ).filter((id) => id !== "window.close");

    assert.equal(rustSpecIds.length, 53);
    assert.deepEqual(
      [...appMod.ALL_NATIVE_MENU_ACTION_IDS].sort(),
      [...rustSpecIds].sort()
    );

    for (const actionId of rustSpecIds) {
      const handled = await appMod.dispatchMenuAction(actionId);
      assert.equal(handled, true, `Expected menu action '${actionId}' to be handled`);
    }

    assert.equal(
      mockEnv.dispatchedEvents.some(
        (ev) => ev.type === "xtcraft:open-modal" && ev.detail?.modal === "import-markdown"
      ),
      true
    );
    assert.equal(
      mockEnv.dispatchedEvents.some(
        (ev) => ev.type === "xtcraft:open-quick-search" && ev.detail?.mode === "quick-open"
      ),
      true
    );
    assert.equal(
      mockEnv.dispatchedEvents.some(
        (ev) => ev.type === "xtcraft:editor-command" && ev.detail?.action === "insert.table"
      ),
      true
    );
    assert.ok(mockEnv.getPrintCount() >= 1);
  });

  it("AppShell mounts SettingsModal & ShortcutsModal and M4 layout components wire .craft-shortcut-hint safely", async () => {
    const appShellSrc = await readFile(
      path.join(projectRoot, "src/components/layout/AppShell.tsx"),
      "utf8"
    );
    assert.match(appShellSrc, /<SettingsModal\s*\/>/);
    assert.match(appShellSrc, /<ShortcutsModal\s*\/>/);

    for (const relPath of [
      "src/components/layout/TopBar.tsx",
      "src/components/layout/Sidebar.tsx",
      "src/components/layout/TabBar.tsx",
      "src/components/layout/QuickSearchModal.tsx",
    ]) {
      const src = await readFile(path.join(projectRoot, relPath), "utf8");
      assert.match(src, /craft-shortcut-hint/, `${relPath} must wire .craft-shortcut-hint`);
      assert.doesNotMatch(
        src,
        /className="[^"]*craft-shortcut-hint[^"]*"[\s\S]{0,200}<kbd/,
        `${relPath} must not nest <kbd> inside a .craft-shortcut-hint wrapper`
      );
    }
  });
});
