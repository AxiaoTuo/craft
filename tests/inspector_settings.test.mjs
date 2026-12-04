import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

let tempOutDir = "";
let stylePresetsMod;
let inspectorMod;
let docPageViewMod;
let settingsModalMod;
let shortcutsModalMod;
let appStoreMod;
let persistenceMod;
let editorBridgeMod;
let reactStubHooks;

function resolveAliasPath(subPath) {
  const base = path.join(projectRoot, "src", subPath);
  return [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
}

async function loadCompiledM5Modules() {
  tempOutDir = await mkdtemp(
    path.join(projectRoot, "tests", ".tmp-inspector-settings-")
  );

  const m5TestPlugin = {
    name: "xt-craft-m5-test-resolver",
    setup(buildCtx) {
      buildCtx.onResolve({ filter: /^@\/components\/editor\// }, (args) => ({
        path: args.path,
        namespace: "editor-ui-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "editor-ui-stub" }, () => ({
        contents: `
          export function CraftBlockEditor() { return null; }
        `,
        loader: "js",
      }));

      buildCtx.onResolve(
        { filter: /^@\/hooks\/useContextMenu$/ },
        (args) => ({
          path: args.path,
          namespace: "ctx-menu-stub",
        })
      );

      buildCtx.onLoad({ filter: /.*/, namespace: "ctx-menu-stub" }, () => ({
        contents: `
          export function openCraftContextMenu() {}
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

      buildCtx.onResolve({ filter: /^react$/ }, (args) => ({
        path: args.path,
        namespace: "react-stub",
      }));

      buildCtx.onResolve({ filter: /^react\/jsx-runtime$/ }, (args) => ({
        path: args.path,
        namespace: "react-jsx-runtime-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "react-jsx-runtime-stub" }, () => ({
        contents: `
          export const Fragment = Symbol.for("react.fragment");
          export function jsx(type, props) { return { type, props: props ?? {} }; }
          export function jsxs(type, props) { return { type, props: props ?? {} }; }
        `,
        loader: "js",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "react-stub" }, () => ({
        contents: `
          export const Fragment = Symbol.for("react.fragment");
          export function jsx(type, props) { return { type, props: props ?? {} }; }
          export function jsxs(type, props) { return { type, props: props ?? {} }; }
          export function createContext(v) { return { Provider: ({ children }) => children ?? null, _v: v }; }
          export function useContext(c) { return c?._v; }

          let hookStates = [];
          let hookIndex = 0;
          let pendingEffects = [];
          let activeCleanups = [];

          export function __resetHookRuntime() {
            for (const cleanup of activeCleanups) {
              if (typeof cleanup === "function") cleanup();
            }
            activeCleanups = [];
            hookStates = [];
            hookIndex = 0;
            pendingEffects = [];
          }

          export function __beginRender() {
            hookIndex = 0;
            pendingEffects = [];
          }

          export function __flushEffects() {
            for (const eff of pendingEffects) {
              const entry = eff.entry;
              if (typeof entry.cleanup === "function") {
                entry.cleanup();
              }
              const nextCleanup = eff.fn();
              entry.cleanup = typeof nextCleanup === "function" ? nextCleanup : undefined;
              if (entry.cleanup) {
                activeCleanups.push(entry.cleanup);
              }
            }
            pendingEffects = [];
          }

          export function useState(init) {
            const idx = hookIndex++;
            if (idx >= hookStates.length) {
              hookStates[idx] = typeof init === "function" ? init() : init;
            }
            const setState = (updater) => {
              const prev = hookStates[idx];
              hookStates[idx] = typeof updater === "function" ? updater(prev) : updater;
            };
            return [hookStates[idx], setState];
          }

          function depsChanged(prev, next) {
            if (!prev || !next) return true;
            if (prev.length !== next.length) return true;
            for (let i = 0; i < prev.length; i += 1) {
              if (!Object.is(prev[i], next[i])) return true;
            }
            return false;
          }

          export function useEffect(fn, deps) {
            const idx = hookIndex++;
            const entry = hookStates[idx] ?? { deps: undefined, cleanup: undefined };
            if (!hookStates[idx] || depsChanged(entry.deps, deps)) {
              entry.deps = deps;
              hookStates[idx] = entry;
              pendingEffects.push({ fn, entry });
            }
          }

          export function useMemo(fn, deps) {
            const idx = hookIndex++;
            const entry = hookStates[idx];
            if (!entry || depsChanged(entry.deps, deps)) {
              const value = fn();
              hookStates[idx] = { value, deps };
              return value;
            }
            return entry.value;
          }

          export function useRef(v) {
            const idx = hookIndex++;
            if (!hookStates[idx]) {
              hookStates[idx] = { current: v ?? null };
            }
            return hookStates[idx];
          }

          export function useCallback(fn, deps) {
            return useMemo(() => fn, deps);
          }

          export function useId() {
            const idx = hookIndex++;
            if (!hookStates[idx]) {
              hookStates[idx] = ":r" + idx + ":";
            }
            return hookStates[idx];
          }

          export function useSyncExternalStore(_subscribe, getSnapshot) {
            return getSnapshot();
          }

          export function useDebugValue() {}

          globalThis.__xtCraftTestReactRuntime = {
            reset: __resetHookRuntime,
            beginRender: __beginRender,
            flushEffects: __flushEffects,
          };

          export function forwardRef(fn) { return fn; }
          export default {
            Fragment,
            createContext,
            useContext,
            useState,
            useEffect,
            useMemo,
            useRef,
            useCallback,
            useId,
            useSyncExternalStore,
            useDebugValue,
            forwardRef,
          };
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
          const makeComp = (name) => (props) => ({ type: "radix-" + name, props: props ?? {} });
          export const Root = makeComp("Root");
          export const Trigger = makeComp("Trigger");
          export const Portal = makeComp("Portal");
          export const Content = makeComp("Content");
          export const Overlay = makeComp("Overlay");
          export const Title = makeComp("Title");
          export const Description = makeComp("Description");
          export const Close = makeComp("Close");
          export const Item = makeComp("Item");
          export const Separator = makeComp("Separator");
          export const Provider = makeComp("Provider");
          export const Thumb = makeComp("Thumb");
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
      path.join(projectRoot, "src/lib/stylePresets.ts"),
      path.join(projectRoot, "src/lib/editorBridge.ts"),
      path.join(projectRoot, "src/components/layout/Inspector.tsx"),
      path.join(projectRoot, "src/components/canvas/DocumentPageView.tsx"),
      path.join(projectRoot, "src/components/ui/SettingsModal.tsx"),
      path.join(projectRoot, "src/components/ui/ShortcutsModal.tsx"),
      path.join(projectRoot, "src/store/useAppStore.ts"),
      path.join(projectRoot, "src/lib/persistence.ts"),
    ],
    outdir: tempOutDir,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node20",
    jsx: "automatic",
    external: ["@tiptap/pm/*"],
    plugins: [m5TestPlugin],
    logLevel: "silent",
  });

  stylePresetsMod = await import(
    pathToFileURL(path.join(tempOutDir, "lib/stylePresets.js")).href
  );
  editorBridgeMod = await import(
    pathToFileURL(path.join(tempOutDir, "lib/editorBridge.js")).href
  );
  inspectorMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/layout/Inspector.js")).href
  );
  docPageViewMod = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/canvas/DocumentPageView.js")
    ).href
  );
  settingsModalMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/ui/SettingsModal.js")).href
  );
  shortcutsModalMod = await import(
    pathToFileURL(path.join(tempOutDir, "components/ui/ShortcutsModal.js")).href
  );
  appStoreMod = await import(
    pathToFileURL(path.join(tempOutDir, "store/useAppStore.js")).href
  );
  persistenceMod = await import(
    pathToFileURL(path.join(tempOutDir, "lib/persistence.js")).href
  );
  reactStubHooks = globalThis.__xtCraftTestReactRuntime;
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
  const styleProps = new Map();
  const attributes = new Map();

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
      const list = listeners.get(ev.type) ?? [];
      for (const fn of list) {
        fn(ev);
      }
      return !ev.defaultPrevented;
    },
    localStorage: createMemoryStorage(),
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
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
      if (this.cancelable) this.defaultPrevented = true;
    }
  }

  globalThis.window = mockWindow;
  globalThis.CustomEvent = MockCustomEvent;
  globalThis.localStorage = mockWindow.localStorage;
  globalThis.document = {
    querySelector: () => null,
    documentElement: {
      classList: { add() {}, remove() {} },
      style: {
        setProperty(name, value) {
          styleProps.set(name, value);
        },
        getPropertyValue(name) {
          return styleProps.get(name) ?? "";
        },
      },
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
      getAttribute(name) {
        return attributes.get(name) ?? null;
      },
    },
  };

  return { styleProps, attributes, storage: mockWindow.localStorage };
}

function makeBlock(overrides = {}) {
  return {
    id: overrides.id ?? "blk-1",
    parentId: overrides.parentId ?? "doc-1",
    type: overrides.type ?? "text",
    rank: overrides.rank ?? "0|a",
    content: {
      text: "Hello Craft",
      ...(overrides.content ?? {}),
    },
    style: {
      hierarchy: "body",
      decoration: "none",
      align: "left",
      listStyle: "none",
      color: "default",
      ...(overrides.style ?? {}),
    },
  };
}

function makeDoc(overrides = {}) {
  return {
    id: overrides.id ?? "doc-1",
    parentId: overrides.parentId ?? null,
    isCardSubpage: overrides.isCardSubpage ?? false,
    spaceId: overrides.spaceId ?? "space-personal",
    folderId: overrides.folderId ?? null,
    title: overrides.title ?? "测试文档",
    subtitle: overrides.subtitle ?? "副标题",
    icon: overrides.icon ?? "📄",
    rank: overrides.rank ?? "0|a",
    updatedAt: overrides.updatedAt ?? "刚刚",
    starred: overrides.starred ?? false,
    trashed: overrides.trashed ?? false,
    pageStyle: {
      fontFamily: "sans",
      backdrop: "default",
      pageWidth: "standard",
      showCoverBand: true,
      showSubtitleMeta: true,
      blockSpacing: "classic",
      ...(overrides.pageStyle ?? {}),
    },
    blocks: overrides.blocks ?? [],
  };
}

before(async () => {
  installMockBrowserEnvironment();
  await loadCompiledM5Modules();
});

after(async () => {
  if (tempOutDir) {
    await rm(tempOutDir, { recursive: true, force: true });
  }
});

describe("M5 Styles, CSS & Presets (F20/F21/F22)", () => {
  it("defines --font-rounded, .font-craft-rounded, block-spacing & @media print rules across CSS files", async () => {
    const tokensCss = await readFile(
      path.join(projectRoot, "src/styles/tokens.css"),
      "utf8"
    );
    const globalsCss = await readFile(
      path.join(projectRoot, "src/styles/globals.css"),
      "utf8"
    );
    const editorCss = await readFile(
      path.join(projectRoot, "src/styles/editor.css"),
      "utf8"
    );

    assert.match(tokensCss, /--font-rounded:/);
    assert.match(globalsCss, /\.font-craft-rounded/);
    assert.match(globalsCss, /@media print/);
    assert.match(globalsCss, /\.craft-print-scroll/);
    assert.match(globalsCss, /\.craft-print-sheet/);
    assert.match(globalsCss, /\.craft-no-print/);
    assert.match(globalsCss, /\[data-shortcut-hints="false"\]/);
    assert.match(editorCss, /\[data-block-spacing="classic"\]/);
    assert.match(editorCss, /\[data-block-spacing="dynamic"\]/);
  });

  it("includes rounded font, 16+ theme presets, line weights, card layouts & custom preset CRUD", () => {
    const {
      FONT_FAMILY_OPTIONS,
      CRAFT_THEME_PRESETS,
      LINE_WEIGHT_OPTIONS,
      CARD_LAYOUT_OPTIONS,
      CARD_QUICK_ICONS,
      saveCustomStylePreset,
      loadCustomStylePresets,
      deleteCustomStylePreset,
    } = stylePresetsMod;

    assert.equal(FONT_FAMILY_OPTIONS.length, 4);
    assert.ok(
      FONT_FAMILY_OPTIONS.some(
        (f) => f.id === "rounded" && f.cssClass === "font-craft-rounded"
      )
    );
    assert.ok(CRAFT_THEME_PRESETS.length >= 16);
    assert.equal(LINE_WEIGHT_OPTIONS.length, 4);
    assert.equal(CARD_LAYOUT_OPTIONS.length, 5);
    assert.ok(CARD_QUICK_ICONS.length >= 8);

    localStorage.clear();
    const saved = saveCustomStylePreset("我的阅读纸张", {
      fontFamily: "serif",
      backdrop: "paper",
      pageWidth: "wide",
      blockSpacing: "dynamic",
      showCoverBand: false,
      showSubtitleMeta: true,
    });
    assert.equal(saved.length, 1);
    assert.equal(loadCustomStylePresets().length, 1);
    assert.equal(loadCustomStylePresets()[0].name, "我的阅读纸张");

    const afterDelete = deleteCustomStylePreset(saved[0].id);
    assert.equal(afterDelete.length, 0);
  });

  it("applyAppSettingsToDocument syncs --craft-accent vars and data attributes", () => {
    const env = installMockBrowserEnvironment();
    const { applyAppSettingsToDocument } = stylePresetsMod;
    const { DEFAULT_APP_SETTINGS } = persistenceMod;

    applyAppSettingsToDocument(
      {
        ...DEFAULT_APP_SETTINGS,
        accentColor: "#8B5CF6",
        showShortcutHints: false,
        blockSpacing: "dynamic",
      },
      "dark"
    );

    assert.equal(env.styleProps.get("--craft-accent"), "#8B5CF6");
    assert.ok(env.styleProps.get("--craft-accent-soft").includes("139, 92, 246"));
    assert.equal(env.attributes.get("data-shortcut-hints"), "false");
    assert.equal(env.attributes.get("data-block-spacing-default"), "dynamic");
  });
});

describe("F20 — Tabbed Right Inspector Helpers & Structure", () => {
  it("extracts Outline TOC, Attachments, Tasks, and CJK-aware Stats cleanly", () => {
    const {
      INSPECTOR_TABS,
      extractDocumentOutline,
      extractDocumentAttachments,
      extractDocumentTasks,
      computeDocumentStats,
      formatByteSize,
      buildCopiedBlockStyleSnapshot,
    } = inspectorMod;

    assert.deepEqual(
      INSPECTOR_TABS.map((t) => t.id),
      ["style", "insert", "organize", "info"]
    );

    const rootDoc = makeDoc({
      id: "doc-root",
      title: "架构总览",
      subtitle: "System Design",
      blocks: [
        makeBlock({
          id: "b1",
          type: "heading",
          style: { hierarchy: "title" },
          content: { text: "第一章 引言" },
        }),
        makeBlock({
          id: "b2",
          type: "text",
          style: { hierarchy: "subtitle", decoration: "focus", color: "blue" },
          content: { text: "1.1 核心目标" },
        }),
        makeBlock({
          id: "b3",
          type: "card",
          style: { cardLayout: "small-right" },
          content: { text: "子卡片详情", title: "子卡片详情", icon: "🚀" },
        }),
        makeBlock({
          id: "b4",
          type: "todo",
          style: {
            listStyle: "todo",
            todoState: "open",
            scheduleDate: "2026-11-27",
          },
          content: { text: "完成测试" },
        }),
        makeBlock({
          id: "b5",
          type: "file",
          content: { text: "", fileName: "spec.pdf", fileSize: 2048 },
        }),
        makeBlock({
          id: "b6",
          type: "image",
          content: { text: "", imageCaption: "系统架构图" },
        }),
      ],
    });

    const childCardDoc = makeDoc({
      id: "b3",
      parentId: "doc-root",
      isCardSubpage: true,
      title: "子卡片详情",
      subtitle: "",
      blocks: [
        makeBlock({
          id: "c1",
          parentId: "b3",
          content: { text: "子页面正文 hello world" },
        }),
      ],
    });

    const outline = extractDocumentOutline(rootDoc);
    assert.equal(outline.length, 3);
    assert.deepEqual(
      outline.map((o) => [o.blockId, o.level, o.kind]),
      [
        ["b1", 1, "title"],
        ["b2", 2, "subtitle"],
        ["b3", 3, "card"],
      ]
    );

    const atts = extractDocumentAttachments(rootDoc);
    assert.equal(atts.length, 2);
    assert.equal(atts[0].label, "spec.pdf");
    assert.equal(formatByteSize(atts[0].byteSize), "2.0 KB");
    assert.equal(atts[1].label, "系统架构图");

    const tasks = extractDocumentTasks(rootDoc);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].todoState, "open");
    assert.equal(tasks[0].scheduleDate, "2026-11-27");

    const pageStats = computeDocumentStats(
      rootDoc,
      [rootDoc, childCardDoc],
      "page"
    );
    const fullStats = computeDocumentStats(
      rootDoc,
      [rootDoc, childCardDoc],
      "document"
    );
    assert.equal(pageStats.blockCount, 6);
    assert.equal(fullStats.blockCount, 7);
    assert.equal(fullStats.subpageCount, 1);
    assert.ok(fullStats.words > pageStats.words);

    const snap = buildCopiedBlockStyleSnapshot(rootDoc.blocks[1]);
    assert.equal(snap.hierarchy, "subtitle");
    assert.equal(snap.decoration, "focus");
    assert.equal(snap.color, "blue");
  });

  it("mutates table structure and evaluates formulas cleanly", () => {
    const { mutateTableStructure, mutateTableCell } = inspectorMod;
    const base = {
      hasHeaderRow: true,
      hasHeaderColumn: false,
      alternatingRows: true,
      rows: [
        [{ text: "项目" }, { text: "金额" }],
        [{ text: "A" }, { text: "10" }],
        [{ text: "B" }, { text: "25" }],
        [{ text: "合计" }, { text: "" }],
      ],
    };

    const withFormula = mutateTableCell(base, 3, 1, {
      formula: "=SUM(ABOVE)",
      format: "currency",
    });
    assert.equal(withFormula.rows[3][1].text, "$35.00");

    const addedRow = mutateTableStructure(withFormula, "add-row");
    assert.equal(addedRow.rows.length, 5);
    const removedCol = mutateTableStructure(addedRow, "remove-col");
    assert.equal(removedCol.rows[0].length, 1);
    // Cannot shrink below 1 column
    const floorCol = mutateTableStructure(removedCol, "remove-col");
    assert.equal(floorCol.rows[0].length, 1);
  });

  it("Inspector.tsx exposes accessible 4-tab markup, trash lock, and mounts F22 modals", async () => {
    const src = await readFile(
      path.join(projectRoot, "src/components/layout/Inspector.tsx"),
      "utf8"
    );
    assert.match(src, /role="tablist"/);
    assert.match(src, /role="tab"/);
    assert.match(src, /role="tabpanel"/);
    assert.match(src, /isDocumentOrAncestorTrashed/);
    assert.match(src, /<SettingsModal\s*\/>/);
    assert.match(src, /<ShortcutsModal\s*\/>/);
    assert.doesNotMatch(src, /\bas any\b|:\s*any\b/);
  });
});

describe("F21 — DocumentPageView Backlinks, Trash Read-Only & Block Spacing", () => {
  it("resolves highest trashed ancestor for nested Card subpages", () => {
    const { resolveRestoreTargetId } = docPageViewMod;
    const docs = [
      makeDoc({ id: "root", parentId: null, trashed: true }),
      makeDoc({ id: "card-1", parentId: "root", isCardSubpage: true, trashed: true }),
      makeDoc({ id: "card-2", parentId: "card-1", isCardSubpage: true, trashed: true }),
    ];

    assert.equal(resolveRestoreTargetId(docs, "card-2"), "root");
    assert.equal(resolveRestoreTargetId(docs, "card-1"), "root");
    assert.equal(resolveRestoreTargetId(docs, "root"), "root");
  });

  it("sorts backlinks by recent timestamp or source page title with divergent inputs", () => {
    const { sortBacklinks } = docPageViewMod;
    const items = [
      {
        id: "old-alpha",
        sourceBlockId: "b1",
        sourcePageId: "p1",
        sourcePageTitle: "Alpha Plan",
        sourcePageIcon: "📗",
        targetBlockId: "doc-1",
        linkType: "wikilink",
        label: "Doc",
        snippet: "first",
        createdAt: 100,
      },
      {
        id: "new-zeta",
        sourceBlockId: "b2",
        sourcePageId: "p2",
        sourcePageTitle: "Zeta Notes",
        sourcePageIcon: "📘",
        targetBlockId: "doc-1",
        linkType: "mention",
        label: "Doc",
        snippet: "second",
        createdAt: 200,
      },
    ];

    assert.deepEqual(
      sortBacklinks(items, "recent").map((x) => x.id),
      ["new-zeta", "old-alpha"]
    );
    assert.deepEqual(
      sortBacklinks(items, "title").map((x) => x.id),
      ["old-alpha", "new-zeta"]
    );
  });

  it("enforces store Trash read-only lock and restores entire subtree via toggleDocumentTrash", () => {
    const root = makeDoc({ id: "trash-root", title: "Root", trashed: true });
    const child = makeDoc({
      id: "trash-child",
      parentId: "trash-root",
      isCardSubpage: true,
      title: "Child",
      trashed: true,
    });
    appStoreMod.useAppStore.setState({
      documents: [root, child],
      activeDocumentId: "trash-child",
    });

    appStoreMod.useAppStore
      .getState()
      .updateDocumentMeta("trash-child", { title: "Should Not Mutate" });
    appStoreMod.useAppStore
      .getState()
      .updatePageStyle("trash-child", { pageWidth: "wide" });

    const blockedChild = appStoreMod.useAppStore
      .getState()
      .documents.find((d) => d.id === "trash-child");
    assert.equal(blockedChild.title, "Child");
    assert.equal(blockedChild.pageStyle.pageWidth, "standard");

    const restoreId = docPageViewMod.resolveRestoreTargetId(
      appStoreMod.useAppStore.getState().documents,
      "trash-child"
    );
    assert.equal(restoreId, "trash-root");

    appStoreMod.useAppStore.getState().toggleDocumentTrash(restoreId);
    const restoredDocs = appStoreMod.useAppStore.getState().documents;
    assert.equal(restoredDocs[0].trashed, false);
    assert.equal(restoredDocs[1].trashed, false);

    appStoreMod.useAppStore
      .getState()
      .updateDocumentMeta("trash-child", { title: "Now Editable" });
    assert.equal(
      appStoreMod.useAppStore
        .getState()
        .documents.find((d) => d.id === "trash-child").title,
      "Now Editable"
    );
  });

  it("DocumentPageView.tsx wires Backlinks footer, Trash Banner, Print classes, and Modals", async () => {
    const src = await readFile(
      path.join(projectRoot, "src/components/canvas/DocumentPageView.tsx"),
      "utf8"
    );
    assert.match(src, /@Links To This Page/);
    assert.match(src, /craft-print-scroll/);
    assert.match(src, /craft-print-sheet/);
    assert.match(src, /craft-no-print/);
    assert.match(src, /data-block-spacing/);
    assert.match(src, /readOnly=\{isTrashed\}/);
    assert.match(src, /<SettingsModal\s*\/>/);
    assert.match(src, /<ShortcutsModal\s*\/>/);
    assert.doesNotMatch(src, /\bas any\b|:\s*any\b/);
  });
});

describe("F22 — SettingsModal, ShortcutsModal & Dual Host Election", () => {
  it("elects a single primary modal host, transfers on unmount, and enforces mutual exclusion", () => {
    const {
      resetModalCoordinatorForTests,
      registerModalHost,
      isPrimaryModalHost,
      openAppModal,
      closeAppModal,
      getActiveModalState,
    } = settingsModalMod;

    resetModalCoordinatorForTests();
    const unsubA = registerModalHost("settings", "host-inspector");
    const unsubB = registerModalHost("settings", "host-docview");

    assert.equal(isPrimaryModalHost("settings", "host-inspector"), true);
    assert.equal(isPrimaryModalHost("settings", "host-docview"), false);

    openAppModal("settings");
    assert.equal(getActiveModalState(), "settings");

    // Mutual exclusion: opening shortcuts closes settings
    openAppModal("shortcuts");
    assert.equal(getActiveModalState(), "shortcuts");

    // Unmounting Inspector (Focus Mode) promotes DocumentPageView host seamlessly
    unsubA();
    assert.equal(isPrimaryModalHost("settings", "host-docview"), true);

    // 3-host coordinator with AppShell root host: unmounting Inspector & DocumentPageView (State D) promotes AppShell
    resetModalCoordinatorForTests();
    const unsubApp = registerModalHost("settings", "host-appshell");
    const unsubInsp = registerModalHost("settings", "host-inspector");
    const unsubDoc = registerModalHost("settings", "host-docview");
    assert.equal(isPrimaryModalHost("settings", "host-appshell"), true);
    assert.equal(isPrimaryModalHost("settings", "host-inspector"), false);
    assert.equal(isPrimaryModalHost("settings", "host-docview"), false);
    unsubInsp();
    unsubDoc();
    assert.equal(isPrimaryModalHost("settings", "host-appshell"), true);
    openAppModal("settings");
    assert.equal(getActiveModalState(), "settings");

    closeAppModal("settings");
    assert.equal(getActiveModalState(), null);
    unsubApp();
    unsubB();
  });

  it("persists all AppSettingsDto fields and supports Reset to Defaults", async () => {
    const env = installMockBrowserEnvironment();
    const { DEFAULT_APP_SETTINGS } = persistenceMod;
    const { getResetSettingsPatch } = settingsModalMod;

    appStoreMod.useAppStore.setState({
      appSettings: { ...DEFAULT_APP_SETTINGS },
      theme: "light",
    });

    const updated = await appStoreMod.useAppStore.getState().updateAppSettings({
      theme: "system",
      accentColor: "#10B981",
      defaultFont: "rounded",
      defaultPageWidth: "wide",
      blockSpacing: "dynamic",
      completedTaskStyle: "faded",
      showShortcutHints: false,
      dailyNoteTemplateId: "tpl-daily-1",
    });

    assert.equal(updated.defaultFont, "rounded");
    assert.equal(updated.blockSpacing, "dynamic");
    assert.equal(updated.showShortcutHints, false);
    assert.equal(updated.dailyNoteTemplateId, "tpl-daily-1");

    const stored = JSON.parse(
      env.storage.getItem("xt-craft:app-settings:v1")
    );
    assert.equal(stored.accentColor, "#10B981");
    assert.equal(stored.defaultFont, "rounded");

    const resetPatch = getResetSettingsPatch(updated);
    const resetResult = await appStoreMod.useAppStore
      .getState()
      .updateAppSettings(resetPatch);
    assert.equal(resetResult.defaultFont, "sans");
    assert.equal(resetResult.blockSpacing, "classic");
    assert.equal(resetResult.showShortcutHints, true);
  });

  it("filters Shortcuts & Markdown catalog accurately with zero duplicate IDs", () => {
    const {
      SHORTCUT_ITEMS,
      MARKDOWN_SHORTCUT_ITEMS,
      filterShortcutCatalog,
    } = shortcutsModalMod;

    const all = [...SHORTCUT_ITEMS, ...MARKDOWN_SHORTCUT_ITEMS];
    const uniqueIds = new Set(all.map((i) => i.id));
    assert.equal(uniqueIds.size, all.length);

    const toggleHits = filterShortcutCatalog("Toggle", "全部");
    assert.ok(toggleHits.some((item) => item.id === "md-toggle"));

    const dividerHits = filterShortcutCatalog("=--", "Markdown 语法");
    assert.equal(dividerHits.length, 1);
    assert.equal(dividerHits[0].id, "md-dividers");

    const none = filterShortcutCatalog("nonexistent-xyz-shortcut-999", "全部");
    assert.equal(none.length, 0);
  });
});

function expandElementTree(node) {
  if (node == null || typeof node === "boolean") return null;
  if (Array.isArray(node)) return node.map(expandElementTree);
  if (typeof node !== "object") return node;
  if (typeof node.type === "function") {
    return expandElementTree(node.type(node.props ?? {}));
  }
  const props = node.props ?? {};
  const children =
    "children" in props ? expandElementTree(props.children) : undefined;
  return {
    type: node.type,
    props: children !== undefined ? { ...props, children } : props,
  };
}

function collectText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "object" && node.props?.children !== undefined) {
    return collectText(node.props.children);
  }
  return "";
}

function findElements(root, predicate, acc = []) {
  if (!root || typeof root !== "object") return acc;
  if (Array.isArray(root)) {
    for (const item of root) findElements(item, predicate, acc);
    return acc;
  }
  if (predicate(root)) acc.push(root);
  if (root.props?.children !== undefined) {
    findElements(root.props.children, predicate, acc);
  }
  return acc;
}

function renderInspectorTree() {
  reactStubHooks.beginRender();
  const raw = inspectorMod.Inspector();
  const tree = expandElementTree(raw);
  reactStubHooks.flushEffects();
  return tree;
}

function findButtonByLabel(tree, ariaLabel) {
  return (
    findElements(
      tree,
      (el) => el.type === "button" && el.props?.["aria-label"] === ariaLabel
    )[0] ?? null
  );
}

function findButtonByText(tree, textSubstring) {
  return (
    findElements(
      tree,
      (el) =>
        el.type === "button" && collectText(el).includes(textSubstring)
    )[0] ?? null
  );
}

function createFakeLiveEditorForNodes(initialNodes) {
  const nodes = initialNodes.map((n) => ({
    type: { name: n.typeName },
    isAtom: Boolean(n.isAtom),
    attrs: { ...n.attrs },
    nodeSize: 4,
    firstChild: n.firstChild ?? null,
    content: { size: 2 },
  }));

  const buildDoc = () => ({
    content: { size: nodes.length * 4 },
    descendants(cb) {
      nodes.forEach((node, idx) => {
        cb(node, idx * 4, null);
      });
    },
    resolve(pos) {
      return { pos, depth: 1, parent: buildDoc() };
    },
  });

  const editor = {
    isEditable: true,
    state: {
      doc: buildDoc(),
      selection: { from: 1, to: 1 },
      tr: {
        setSelection() {
          return this;
        },
        setNodeMarkup(pos, _type, nextAttrs) {
          return { kind: "setNodeMarkup", pos, nextAttrs };
        },
      },
    },
    view: {
      dispatch(tr) {
        if (tr && tr.kind === "setNodeMarkup") {
          const idx = Math.floor(tr.pos / 4);
          if (nodes[idx]) {
            nodes[idx].attrs = { ...tr.nextAttrs };
          }
          editor.state.doc = buildDoc();
        }
      },
    },
    isActive: () => false,
    chain() {
      const api = {
        focus: () => api,
        setTextAlign: () => api,
        setHeading: () => api,
        setParagraph: () => api,
        updateAttributes: () => api,
        toggleBulletList: () => api,
        toggleOrderedList: () => api,
        toggleTaskList: () => api,
        run: () => true,
      };
      return api;
    },
    getNodes: () => nodes,
  };

  return editor;
}

describe("M5 Iteration 2 Regressions (Bugs 1–3 & Polish)", () => {
  it("Bug 1: Organize tab task toggle updates registered live TipTap editor node & falls back cleanly when unmounted", () => {
    installMockBrowserEnvironment();
    reactStubHooks.reset();
    settingsModalMod.resetModalCoordinatorForTests();

    const doc = makeDoc({
      id: "doc-live",
      blocks: [
        makeBlock({
          id: "blk-todo-live",
          parentId: "doc-live",
          type: "todo",
          content: { text: "Ship M5", checked: false, todoState: "open" },
          style: { listStyle: "todo", todoState: "open" },
        }),
      ],
    });

    appStoreMod.useAppStore.setState({
      documents: [doc],
      activeDocumentId: "doc-live",
      selectedBlockId: "blk-todo-live",
      isInspectorOpen: true,
      viewMode: "document",
    });

    const fakeEditor = createFakeLiveEditorForNodes([
      {
        typeName: "taskItem",
        attrs: {
          blockId: "blk-todo-live",
          todoState: "open",
          checked: false,
          completedAt: null,
        },
      },
    ]);
    editorBridgeMod.registerActiveEditorInstance("doc-live", fakeEditor);

    try {
      let tree = renderInspectorTree();
      const orgTab = findElements(
        tree,
        (el) => el.type === "button" && el.props?.id === "inspector-tab-organize"
      )[0];
      assert.ok(orgTab);
      orgTab.props.onClick();

      tree = renderInspectorTree();
      const toggleBtn = findButtonByLabel(tree, "切换任务 Ship M5 状态");
      assert.ok(toggleBtn);
      toggleBtn.props.onClick();

      const liveTaskAttrs = fakeEditor.getNodes()[0].attrs;
      assert.equal(liveTaskAttrs.todoState, "done");
      assert.equal(liveTaskAttrs.checked, true);
      assert.equal(typeof liveTaskAttrs.completedAt, "number");

      // Unmounted live editor (Grid View) falls back to updateTaskBlock
      editorBridgeMod.unregisterEditorInstance("doc-live", fakeEditor);
      appStoreMod.useAppStore.setState({ viewMode: "grid" });
      tree = renderInspectorTree();
      const gridToggleBtn = findButtonByLabel(tree, "切换任务 Ship M5 状态");
      assert.ok(gridToggleBtn);
      gridToggleBtn.props.onClick();

      const updatedDoc = appStoreMod.useAppStore
        .getState()
        .documents.find((d) => d.id === "doc-live");
      assert.equal(updatedDoc.blocks[0].style.todoState, "done");
      assert.equal(updatedDoc.blocks[0].content.todoState, "done");
      assert.equal(updatedDoc.blocks[0].content.checked, true);
    } finally {
      editorBridgeMod.unregisterEditorInstance("doc-live", fakeEditor);
      reactStubHooks.reset();
    }
  });

  it("Bug 2: Non-text blocks (table, card, divider) cannot be corrupted by text/list/paste/clear controls in Grid or Document view", () => {
    installMockBrowserEnvironment();
    reactStubHooks.reset();
    settingsModalMod.resetModalCoordinatorForTests();

    const { isTextFormattableBlock } = inspectorMod;
    for (const t of [
      "text",
      "heading",
      "todo",
      "bullet",
      "numbered",
      "toggle",
      "quote",
      "callout",
    ]) {
      assert.equal(isTextFormattableBlock(t), true);
    }
    for (const t of [
      "table",
      "card",
      "divider",
      "image",
      "equation",
      "mermaid",
      "file",
      "pagebreak",
      "code",
      "page",
    ]) {
      assert.equal(isTextFormattableBlock(t), false);
    }

    const sourceHeading = makeBlock({
      id: "blk-src",
      parentId: "doc-guard",
      type: "heading",
      style: {
        hierarchy: "title",
        decoration: "block",
        align: "center",
        listStyle: "bullet",
        color: "blue",
      },
      content: { text: "Heading Source" },
    });
    const tableBlk = makeBlock({
      id: "blk-tbl",
      parentId: "doc-guard",
      type: "table",
      content: { text: "" },
    });
    const cardBlk = makeBlock({
      id: "blk-crd",
      parentId: "doc-guard",
      type: "card",
      content: { text: "Card", title: "Card" },
    });
    const dividerBlk = makeBlock({
      id: "blk-div",
      parentId: "doc-guard",
      type: "divider",
      style: { lineWeight: "strong" },
      content: { text: "---" },
    });

    const doc = makeDoc({
      id: "doc-guard",
      blocks: [sourceHeading, tableBlk, cardBlk, dividerBlk],
    });

    appStoreMod.useAppStore.setState({
      documents: [doc],
      activeDocumentId: "doc-guard",
      selectedBlockId: "blk-src",
      isInspectorOpen: true,
      viewMode: "grid",
    });

    // Copy formatting from heading+bullet source block
    let tree = renderInspectorTree();
    const copyBtn = findButtonByText(tree, "复制格式");
    assert.ok(copyBtn);
    copyBtn.props.onClick();

    // Check table, card, divider in Grid View
    for (const [blkId, expectedType] of [
      ["blk-tbl", "table"],
      ["blk-crd", "card"],
      ["blk-div", "divider"],
    ]) {
      appStoreMod.useAppStore.setState({ selectedBlockId: blkId });
      tree = renderInspectorTree();

      assert.equal(findButtonByLabel(tree, "无序列表"), null);
      assert.equal(findButtonByLabel(tree, "有序列表"), null);
      assert.equal(findButtonByLabel(tree, "待办列表"), null);
      assert.equal(findButtonByLabel(tree, "折叠列表"), null);
      assert.equal(findButtonByLabel(tree, "左对齐"), null);
      assert.equal(findButtonByText(tree, "Title"), null);
      assert.equal(findButtonByText(tree, "将当前块转为卡片"), null);

      const pasteBtn = findButtonByText(tree, "粘贴格式");
      assert.ok(pasteBtn);
      pasteBtn.props.onClick();

      let currentBlk = appStoreMod.useAppStore
        .getState()
        .documents[0].blocks.find((b) => b.id === blkId);
      assert.equal(currentBlk.type, expectedType);
      assert.equal(currentBlk.style.color, "blue");
      assert.equal(currentBlk.style.decoration, "block");

      const clearBtn = findButtonByText(tree, "清除格式");
      assert.ok(clearBtn);
      clearBtn.props.onClick();

      currentBlk = appStoreMod.useAppStore
        .getState()
        .documents[0].blocks.find((b) => b.id === blkId);
      assert.equal(currentBlk.type, expectedType);
      assert.equal(currentBlk.style.color, "default");
      assert.equal(currentBlk.style.decoration, "none");
    }

    // Document View: clicking Clear Format with atom block selected must NOT dispatch format.clear onto unrelated cursor block
    let formatClearDispatched = false;
    const onCmd = (ev) => {
      if (ev.detail?.action === "format.clear") formatClearDispatched = true;
    };
    window.addEventListener("xtcraft:editor-command", onCmd);
    const liveEditor = createFakeLiveEditorForNodes([
      { typeName: "paragraph", attrs: { blockId: "blk-src" } },
      { typeName: "craftTable", isAtom: true, attrs: { blockId: "blk-tbl" } },
    ]);
    editorBridgeMod.registerActiveEditorInstance("doc-guard", liveEditor);

    try {
      appStoreMod.useAppStore.setState({
        viewMode: "document",
        selectedBlockId: "blk-tbl",
      });
      tree = renderInspectorTree();
      findButtonByText(tree, "清除格式").props.onClick();
      assert.equal(formatClearDispatched, false);

      // Selecting text block DOES dispatch format.clear
      appStoreMod.useAppStore.setState({ selectedBlockId: "blk-src" });
      tree = renderInspectorTree();
      findButtonByText(tree, "清除格式").props.onClick();
      assert.equal(formatClearDispatched, true);
    } finally {
      window.removeEventListener("xtcraft:editor-command", onCmd);
      editorBridgeMod.unregisterEditorInstance("doc-guard", liveEditor);
      reactStubHooks.reset();
    }
  });

  it("Bug 3: Table header toggles re-evaluate =SUM(ABOVE) / =SUM(LEFT) and mutateTableCell formats numeric cells", () => {
    installMockBrowserEnvironment();
    reactStubHooks.reset();
    settingsModalMod.resetModalCoordinatorForTests();

    const { mutateTableCell, toggleTableFlag } = inspectorMod;

    // 1. Direct helper tests for non-formula cell formatting & header toggle formula re-eval
    const plainTable = {
      hasHeaderRow: true,
      hasHeaderColumn: false,
      alternatingRows: true,
      rows: [
        [{ text: "Item" }, { text: "Amount" }],
        [{ text: "Coffee" }, { text: "10" }],
      ],
    };
    const formattedNum = mutateTableCell(plainTable, 1, 1, {
      format: "currency",
    });
    assert.equal(formattedNum.rows[1][1].text, "$10.00");

    const preservedText = mutateTableCell(formattedNum, 1, 0, {
      format: "currency",
    });
    assert.equal(preservedText.rows[1][0].text, "Coffee");

    const colHeaderTable = {
      hasHeaderRow: false,
      hasHeaderColumn: true,
      alternatingRows: true,
      rows: [
        [{ text: "50" }, { text: "10" }, { text: "10", formula: "=SUM(LEFT)" }],
      ],
    };
    const colEvaluated = toggleTableFlag(colHeaderTable, "hasHeaderColumn", false);
    assert.equal(colEvaluated.rows[0][2].text, "60");

    // 2. Rendered Inspector Table Switch interaction test
    const tableBlock = makeBlock({
      id: "blk-sum-above",
      parentId: "doc-tbl",
      type: "table",
      style: {
        tableData: {
          hasHeaderRow: true,
          hasHeaderColumn: false,
          alternatingRows: true,
          rows: [
            [{ text: "Label" }, { text: "100" }],
            [{ text: "Item" }, { text: "10" }],
            [{ text: "Total" }, { text: "10", formula: "=SUM(ABOVE)" }],
          ],
        },
      },
      content: { text: "" },
    });
    const doc = makeDoc({ id: "doc-tbl", blocks: [tableBlock] });

    appStoreMod.useAppStore.setState({
      documents: [doc],
      activeDocumentId: "doc-tbl",
      selectedBlockId: "blk-sum-above",
      isInspectorOpen: true,
      viewMode: "grid",
    });

    const tree = renderInspectorTree();
    const headerRowSwitch = findElements(
      tree,
      (el) =>
        el.type === "radix-Root" &&
        el.props?.checked === true &&
        typeof el.props?.onCheckedChange === "function"
    )[2]; // [0]=showCoverBand, [1]=showSubtitleMeta, [2]=hasHeaderRow
    assert.ok(headerRowSwitch);
    headerRowSwitch.props.onCheckedChange(false);

    const updatedTable = appStoreMod.useAppStore
      .getState()
      .documents[0].blocks[0].style.tableData;
    assert.equal(updatedTable.hasHeaderRow, false);
    assert.equal(updatedTable.rows[2][1].text, "110");
    reactStubHooks.reset();
  });

  it("Polish: resolves fallback activeDoc scoped to activeSpaceId and validates 3-digit & 6-digit hex accents", () => {
    const { resolveInspectorActiveDocument } = inspectorMod;
    const { normalizeCustomAccentHex } = settingsModalMod;

    const docs = [
      makeDoc({ id: "other-space", spaceId: "space-work", trashed: false }),
      makeDoc({ id: "trashed-root", spaceId: "space-personal", trashed: true }),
      makeDoc({
        id: "subpage",
        spaceId: "space-personal",
        isCardSubpage: true,
        trashed: false,
      }),
      makeDoc({
        id: "valid-root",
        spaceId: "space-personal",
        isCardSubpage: false,
        trashed: false,
      }),
    ];

    assert.equal(
      resolveInspectorActiveDocument(docs, null, "space-personal")?.id,
      "valid-root"
    );
    assert.equal(
      resolveInspectorActiveDocument(docs, "other-space", "space-personal")?.id,
      "other-space"
    );

    assert.equal(normalizeCustomAccentHex("#abc"), "#ABC");
    assert.equal(normalizeCustomAccentHex("08f"), "#08F");
    assert.equal(normalizeCustomAccentHex(" #0087ff "), "#0087FF");
    assert.equal(normalizeCustomAccentHex("#12"), null);
    assert.equal(normalizeCustomAccentHex("#12345"), null);
    assert.equal(normalizeCustomAccentHex("#GGGGGG"), null);
  });
});

describe("M5 Iteration 3 Regression — Document-View Atom-Block Selection Hijack", () => {
  it("preserves atom block selection (table, card, divider) & leaves earlier paragraph untouched when ProseMirror TextSelection is on blk-prev-para", async () => {
    const { Schema } = await import("@tiptap/pm/model");
    const { EditorState, NodeSelection, TextSelection } = await import(
      "@tiptap/pm/state"
    );

    installMockBrowserEnvironment();
    reactStubHooks.reset();
    settingsModalMod.resetModalCoordinatorForTests();

    const schema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: {
          group: "block",
          content: "text*",
          attrs: {
            blockId: { default: "" },
            rank: { default: "a0" },
            hierarchy: { default: "body" },
            textAlign: { default: "left" },
            decoration: { default: "none" },
            color: { default: "default" },
          },
        },
        craftTable: {
          group: "block",
          atom: true,
          selectable: true,
          attrs: {
            blockId: { default: "" },
            rank: { default: "a1" },
            decoration: { default: "none" },
            color: { default: "default" },
            tableData: { default: null },
          },
        },
        craftCard: {
          group: "block",
          atom: true,
          selectable: true,
          attrs: {
            blockId: { default: "" },
            rank: { default: "a2" },
            title: { default: "Subcard" },
            secondaryText: { default: "" },
            icon: { default: "🗂️" },
            cardBadge: { default: "Subpage Card" },
            cardTheme: { default: "sunset" },
            cardLayout: { default: "wide" },
            decoration: { default: "block" },
            color: { default: "amber" },
          },
        },
        horizontalRule: {
          group: "block",
          atom: true,
          selectable: true,
          attrs: {
            blockId: { default: "" },
            rank: { default: "a3" },
            lineWeight: { default: "regular" },
            decoration: { default: "none" },
            color: { default: "default" },
          },
        },
        text: { group: "inline" },
      },
    });

    const initialTableData = {
      hasHeaderRow: true,
      hasHeaderColumn: false,
      alternatingRows: true,
      rows: [
        [{ text: "ColA" }, { text: "100" }],
        [{ text: "Item" }, { text: "10" }],
        [{ text: "Total" }, { text: "10", formula: "=SUM(ABOVE)" }],
      ],
    };

    const pmDoc = schema.node("doc", null, [
      schema.node("paragraph", { blockId: "blk-prev-para", rank: "a0" }, [
        schema.text("Previous unrelated text block"),
      ]),
      schema.node("craftTable", {
        blockId: "blk-tbl-hijack",
        rank: "a1",
        tableData: initialTableData,
      }),
      schema.node("craftCard", {
        blockId: "blk-crd-hijack",
        rank: "a2",
        title: "Hijack Guard Card",
        cardTheme: "sunset",
        cardLayout: "wide",
        color: "amber",
        decoration: "block",
      }),
      schema.node("horizontalRule", {
        blockId: "blk-div-hijack",
        rank: "a3",
        lineWeight: "regular",
      }),
    ]);

    let pmState = EditorState.create({
      doc: pmDoc,
      selection: TextSelection.create(pmDoc, 2),
    });

    const docId = "doc-hijack";
    const initialBlocks = editorBridgeMod.tiptapDocToBlocks(
      pmState.doc.toJSON(),
      docId
    );
    const parentDoc = makeDoc({
      id: docId,
      blocks: initialBlocks,
    });
    const cardSubpage = makeDoc({
      id: "blk-crd-hijack",
      parentId: docId,
      isCardSubpage: true,
      title: "Hijack Guard Card",
      cardTheme: "sunset",
      cardColor: "amber",
    });

    appStoreMod.useAppStore.setState({
      documents: [parentDoc, cardSubpage],
      activeDocumentId: docId,
      selectedBlockId: "blk-tbl-hijack",
      isInspectorOpen: true,
      viewMode: "document",
    });

    const liveEditor = {
      isEditable: true,
      isDestroyed: false,
      get state() {
        return pmState;
      },
      view: {
        dispatch(tr) {
          pmState = pmState.apply(tr);
          if (tr.docChanged) {
            const nextBlocks = editorBridgeMod.tiptapDocToBlocks(
              pmState.doc.toJSON(),
              docId
            );
            const activeId = editorBridgeMod.resolveActiveBlockId(liveEditor);
            appStoreMod.useAppStore
              .getState()
              .syncDocumentBlocks(docId, nextBlocks, activeId);
          } else if (tr.selectionSet) {
            const activeId = editorBridgeMod.resolveActiveBlockId(liveEditor);
            if (activeId) {
              appStoreMod.useAppStore.getState().selectBlock(activeId);
            }
          }
        },
        nodeDOM() {
          return null;
        },
      },
      isActive: () => false,
      chain() {
        const api = {
          focus: () => api,
          setTextAlign: () => api,
          setHeading: () => api,
          setParagraph: () => api,
          updateAttributes: () => api,
          toggleBulletList: () => api,
          toggleOrderedList: () => api,
          toggleTaskList: () => api,
          run: () => true,
        };
        return api;
      },
    };

    const findSwitchAfterLabel = (tree, labelText) => {
      const labelEl = findElements(
        tree,
        (el) => el.type === "label" && collectText(el).includes(labelText)
      )[0];
      if (!labelEl) return null;
      return (
        findElements(labelEl, (el) => el.type === "radix-Root")[0] ?? null
      );
    };

    let formatClearDispatched = false;
    const onCmd = (ev) => {
      if (ev.detail?.action === "format.clear") formatClearDispatched = true;
    };
    window.addEventListener("xtcraft:editor-command", onCmd);
    editorBridgeMod.registerActiveEditorInstance(docId, liveEditor);

    try {
      // 1. Table hijack check: TextSelection is inside blk-prev-para, Zustand selectedBlockId is blk-tbl-hijack
      assert.equal(pmState.selection instanceof TextSelection, true);
      assert.equal(
        editorBridgeMod.resolveActiveBlockId(liveEditor),
        "blk-prev-para"
      );

      let tree = renderInspectorTree();
      assert.ok(collectText(tree).includes("表格样式与公式"));

      const headerRowSwitch = findSwitchAfterLabel(
        tree,
        "表头行 (Header Row)"
      );
      assert.ok(headerRowSwitch);
      headerRowSwitch.props.onCheckedChange(false);

      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-tbl-hijack"
      );
      assert.equal(pmState.selection instanceof NodeSelection, true);
      assert.equal(pmState.selection.node.attrs.blockId, "blk-tbl-hijack");

      tree = renderInspectorTree();
      assert.ok(
        collectText(tree).includes("表格样式与公式"),
        "Table panel must remain visible after toggling Header Row"
      );

      const headerColSwitch = findSwitchAfterLabel(
        tree,
        "表头列 (Header Col)"
      );
      assert.ok(headerColSwitch);
      headerColSwitch.props.onCheckedChange(true);

      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-tbl-hijack"
      );
      const updatedDocAfterTable = appStoreMod.useAppStore
        .getState()
        .documents.find((d) => d.id === docId);
      const tblBlk = updatedDocAfterTable.blocks.find(
        (b) => b.id === "blk-tbl-hijack"
      );
      assert.equal(tblBlk.style.tableData.hasHeaderRow, false);
      assert.equal(tblBlk.style.tableData.hasHeaderColumn, true);
      assert.equal(tblBlk.style.tableData.rows[2][1].text, "110");

      // 2. Card hijack check (layout + updateCardAppearance + Clear Formatting) with TextSelection reset to blk-prev-para
      pmState = pmState.apply(
        pmState.tr.setSelection(TextSelection.create(pmState.doc, 2))
      );
      appStoreMod.useAppStore.getState().selectBlock("blk-crd-hijack");
      tree = renderInspectorTree();
      assert.ok(collectText(tree).includes("卡片样式与封面"));

      const miniLayoutBtn = findButtonByText(tree, "迷你");
      assert.ok(miniLayoutBtn);
      miniLayoutBtn.props.onClick();
      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-crd-hijack"
      );
      assert.equal(pmState.selection instanceof NodeSelection, true);
      assert.equal(pmState.selection.node.attrs.blockId, "blk-crd-hijack");

      // Reset TextSelection to blk-prev-para and test updateCardAppearance (cover theme)
      pmState = pmState.apply(
        pmState.tr.setSelection(TextSelection.create(pmState.doc, 2))
      );
      appStoreMod.useAppStore.getState().selectBlock("blk-crd-hijack");
      tree = renderInspectorTree();
      const oceanBtn = findButtonByText(tree, "晴空极光");
      assert.ok(oceanBtn);
      oceanBtn.props.onClick();
      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-crd-hijack"
      );
      assert.equal(pmState.selection instanceof NodeSelection, true);
      assert.equal(pmState.selection.node.attrs.cardTheme, "ocean");

      // Reset TextSelection to blk-prev-para and test Clear Formatting on card
      pmState = pmState.apply(
        pmState.tr.setSelection(TextSelection.create(pmState.doc, 2))
      );
      appStoreMod.useAppStore.getState().selectBlock("blk-crd-hijack");
      tree = renderInspectorTree();
      const clearCardBtn = findButtonByText(tree, "清除格式");
      assert.ok(clearCardBtn);
      clearCardBtn.props.onClick();
      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-crd-hijack"
      );
      assert.equal(formatClearDispatched, false);

      // 3. Divider hijack check with TextSelection reset to blk-prev-para
      pmState = pmState.apply(
        pmState.tr.setSelection(TextSelection.create(pmState.doc, 2))
      );
      appStoreMod.useAppStore.getState().selectBlock("blk-div-hijack");
      tree = renderInspectorTree();
      const strongDivBtn = findButtonByText(tree, "粗分割线");
      assert.ok(strongDivBtn);
      strongDivBtn.props.onClick();
      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-div-hijack"
      );
      assert.equal(pmState.selection instanceof NodeSelection, true);
      assert.equal(pmState.selection.node.attrs.lineWeight, "strong");

      // Verify blk-prev-para remained completely untouched throughout all atom mutations
      const finalDoc = appStoreMod.useAppStore
        .getState()
        .documents.find((d) => d.id === docId);
      const prevPara = finalDoc.blocks.find((b) => b.id === "blk-prev-para");
      assert.equal(prevPara.type, "text");
      assert.equal(prevPara.content.text, "Previous unrelated text block");
      assert.equal(prevPara.style.hierarchy, "body");
      assert.equal(prevPara.style.decoration, "none");
      assert.equal(prevPara.style.color, "default");

      // 4. Organize tab jumpToBlock syncs NodeSelection onto atom card
      pmState = pmState.apply(
        pmState.tr.setSelection(TextSelection.create(pmState.doc, 2))
      );
      appStoreMod.useAppStore.getState().selectBlock("blk-prev-para");
      tree = renderInspectorTree();
      const orgTab = findElements(
        tree,
        (el) => el.type === "button" && el.props?.id === "inspector-tab-organize"
      )[0];
      assert.ok(orgTab);
      orgTab.props.onClick();
      tree = renderInspectorTree();
      const cardOutlineBtn = findButtonByText(tree, "Hijack Guard Card");
      assert.ok(cardOutlineBtn);
      cardOutlineBtn.props.onClick();
      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-crd-hijack"
      );
      assert.equal(pmState.selection instanceof NodeSelection, true);
      assert.equal(pmState.selection.node.attrs.blockId, "blk-crd-hijack");

      // Allow jumpToBlock's deferred attemptScroll timer (20ms) to settle cleanly within test scope
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(
        appStoreMod.useAppStore.getState().selectedBlockId,
        "blk-crd-hijack"
      );
      assert.equal(pmState.selection instanceof NodeSelection, true);
    } finally {
      window.removeEventListener("xtcraft:editor-command", onCmd);
      editorBridgeMod.unregisterEditorInstance(docId, liveEditor);
      reactStubHooks.reset();
    }
  });

  it("CraftTableBlock.tsx applies cell.textColor and syncs selected table block inside startEditCell", async () => {
    const tableSrc = await readFile(
      path.join(projectRoot, "src/components/editor/extensions/CraftTableBlock.tsx"),
      "utf8"
    );
    assert.match(tableSrc, /import\s*\{\s*NodeSelection(?:\s*,\s*TextSelection)?\s*\}\s*from\s*"@tiptap\/pm\/state"/);
    assert.match(tableSrc, /const startEditCell\s*=\s*\(r:\s*number,\s*c:\s*number\)\s*=>\s*\{\s*syncSelectedTableBlock\(\)/);
    assert.match(tableSrc, /key=\{`edit-\$\{rIdx\}-\$\{cIdx\}`\}/);
    assert.match(tableSrc, /style=\{\{\s*color:\s*cell\.textColor\s*\|\|\s*undefined\s*\}\}/);
    assert.match(tableSrc, /!cell\.text\.startsWith\("#"\)\s*&&\s*cell\.textColor/);
  });
});
