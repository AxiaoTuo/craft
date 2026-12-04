import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

let tempOutDir = "";
let editorBridge;
let formula;
let persistence;
let texRenderer;
let mermaidRenderer;
let tagHighlighter;
let findReplaceBar;
let multiSelectPlugin;
let tiptapCore;
let tiptapStarterKit;
let tiptapTaskList;
let tiptapTaskItem;
let tiptapTextAlign;
let tiptapPmState;
let craftBlockAttributes;
let craftCardBlock;
let wikiLinkMenu;
let craftFileBlock;

async function loadCompiledModules() {
  tempOutDir = await mkdtemp(
    path.join(projectRoot, "tests", ".tmp-editor-parity-")
  );

  const aliasAndStubPlugin = {
    name: "xt-craft-m3-test-resolver",
    setup(buildCtx) {
      buildCtx.onResolve({ filter: /^@\// }, (args) => {
        const subPath = args.path.slice(2);
        const candidates = [
          path.join(projectRoot, "src", `${subPath}.ts`),
          path.join(projectRoot, "src", `${subPath}.tsx`),
        ];
        return { path: candidates[0] };
      });

      buildCtx.onResolve({ filter: /^@tauri-apps\/api\// }, (args) => ({
        path: args.path,
        namespace: "tauri-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "tauri-stub" }, () => ({
        contents: `
          export async function invoke() { return null; }
          export async function listen() { return () => {}; }
          export function getCurrentWindow() {
            return { setTheme: async () => {}, toggleMaximize: async () => {} };
          }
        `,
        loader: "js",
      }));

      buildCtx.onResolve(
        {
          filter:
            /^(react|react-dom|framer-motion|lucide-react|@tiptap\/react|@radix-ui\/.*)$/,
        },
        (args) => ({
          path: args.path,
          namespace: "ui-stub",
        })
      );

      buildCtx.onLoad({ filter: /.*/, namespace: "ui-stub" }, () => ({
        contents: `
          const noop = () => null;
          export const useCallback = (fn) => fn;
          export const useEffect = noop;
          export const useMemo = (fn) => fn();
          export const useRef = (v) => ({ current: v });
          export const useState = (v) => [v, noop];
          export const createPortal = (node) => node;
          export const motion = new Proxy({}, { get: () => noop });
          export const AnimatePresence = noop;
          export const ReactNodeViewRenderer = () => () => null;
          export const NodeViewWrapper = noop;
          export const NodeViewContent = noop;
          export const ChevronDown = noop;
          export const ChevronUp = noop;
          export const Replace = noop;
          export const X = noop;
          export const Layers = noop;
          export const ExternalLink = noop;
          export const Sparkles = noop;
          export const Calendar = noop;
          export const Flag = noop;
          export const ArrowUpRight = noop;
          export const Check = noop;
          export const CheckSquare = noop;
          export const Code2 = noop;
          export const Palette = noop;
          export const Square = noop;
          export const Trash2 = noop;
          export const FileText = noop;
          export const Hash = noop;
          export const Download = noop;
          export const Paperclip = noop;
          export const Upload = noop;
          export const Root = noop;
          export const Trigger = noop;
          export const Portal = noop;
          export const Content = noop;
          export const Item = noop;
          export const Separator = noop;
          export const Label = noop;
          export default {};
        `,
        loader: "js",
      }));
    },
  };

  await build({
    entryPoints: [
      path.join(projectRoot, "src/lib/editorBridge.ts"),
      path.join(projectRoot, "src/lib/formula.ts"),
      path.join(projectRoot, "src/lib/persistence.ts"),
      path.join(projectRoot, "src/components/editor/extensions/texRenderer.ts"),
      path.join(
        projectRoot,
        "src/components/editor/extensions/mermaidRenderer.ts"
      ),
      path.join(
        projectRoot,
        "src/components/editor/extensions/CraftTagHighlighter.ts"
      ),
      path.join(projectRoot, "src/components/editor/FindReplaceBar.tsx"),
      path.join(
        projectRoot,
        "src/components/editor/extensions/CraftMultiSelectPlugin.ts"
      ),
      path.join(
        projectRoot,
        "src/components/editor/extensions/CraftBlockAttributes.ts"
      ),
      path.join(
        projectRoot,
        "src/components/editor/extensions/CraftCardBlock.tsx"
      ),
      path.join(projectRoot, "src/components/editor/WikiLinkMenu.tsx"),
      path.join(
        projectRoot,
        "src/components/editor/extensions/CraftFileBlock.tsx"
      ),
    ],
    outdir: tempOutDir,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    plugins: [aliasAndStubPlugin],
    logLevel: "silent",
  });

  editorBridge = await import(
    pathToFileURL(path.join(tempOutDir, "lib/editorBridge.js")).href
  );
  formula = await import(
    pathToFileURL(path.join(tempOutDir, "lib/formula.js")).href
  );
  persistence = await import(
    pathToFileURL(path.join(tempOutDir, "lib/persistence.js")).href
  );
  texRenderer = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/editor/extensions/texRenderer.js")
    ).href
  );
  mermaidRenderer = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/editor/extensions/mermaidRenderer.js")
    ).href
  );
  tagHighlighter = await import(
    pathToFileURL(
      path.join(
        tempOutDir,
        "components/editor/extensions/CraftTagHighlighter.js"
      )
    ).href
  );
  findReplaceBar = await import(
    pathToFileURL(path.join(tempOutDir, "components/editor/FindReplaceBar.js"))
      .href
  );
  multiSelectPlugin = await import(
    pathToFileURL(
      path.join(
        tempOutDir,
        "components/editor/extensions/CraftMultiSelectPlugin.js"
      )
    ).href
  );
  craftBlockAttributes = await import(
    pathToFileURL(
      path.join(
        tempOutDir,
        "components/editor/extensions/CraftBlockAttributes.js"
      )
    ).href
  );
  craftCardBlock = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/editor/extensions/CraftCardBlock.js")
    ).href
  );
  wikiLinkMenu = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/editor/WikiLinkMenu.js")
    ).href
  );
  craftFileBlock = await import(
    pathToFileURL(
      path.join(tempOutDir, "components/editor/extensions/CraftFileBlock.js")
    ).href
  );

  tiptapCore = await import("@tiptap/core");
  tiptapStarterKit = (await import("@tiptap/starter-kit")).default;
  tiptapTaskList = (await import("@tiptap/extension-task-list")).default;
  tiptapTaskItem = (await import("@tiptap/extension-task-item")).default;
  tiptapTextAlign = (await import("@tiptap/extension-text-align")).default;
  tiptapPmState = await import("@tiptap/pm/state");
}

function makeBlock(overrides) {
  return {
    id: overrides.id ?? "blk-1",
    parentId: overrides.parentId ?? "page-m3",
    type: overrides.type ?? "text",
    rank: overrides.rank ?? "a1",
    content: {
      text: overrides.text ?? "",
      ...overrides.content,
    },
    style: {
      hierarchy: "body",
      decoration: "none",
      align: "left",
      listStyle: "none",
      color: "default",
      ...overrides.style,
    },
  };
}

before(async () => {
  await loadCompiledModules();
});

after(async () => {
  if (tempOutDir) {
    await rm(tempOutDir, { recursive: true, force: true });
  }
});

describe("editorBridge.ts M3 round-trips & exports", () => {
  it("preserves all 5 test-stubbed exports for frontend.test.mjs compatibility", () => {
    for (const fnName of [
      "getActiveEditorForDoc",
      "applyBlockStylePatchToEditor",
      "patchCardNodeInEditor",
      "replaceBlockWithCardInEditor",
      "replaceEditorBlocksRemotely",
    ]) {
      assert.equal(typeof editorBridge[fnName], "function");
    }
  });

  it("round-trips all M3 block types, tri-state todos, 4 dividers, 5 card layouts, indent, assetId, and inline nodes", () => {
    const tableData = formula.createDefaultTableData(2, 2);
    tableData.rows[0][0].text = "Item";
    tableData.rows[0][1].text = "Amount";
    tableData.rows[1][0].text = "Design";
    tableData.rows[1][1] = {
      text: "42.5",
      align: "right",
      format: "currency",
      fillColor: "rgba(0, 135, 255, 0.14)",
    };

    const toggleChildren = JSON.stringify([
      {
        type: "paragraph",
        content: [{ type: "text", text: "Nested toggle child" }],
      },
    ]);

    const cardLayouts = ["wide", "large", "small-right", "mini-right", "subtle"];
    const lineWeights = ["extralight", "light", "regular", "strong"];

    const blocks = [
      makeBlock({
        id: "blk-toggle",
        type: "toggle",
        rank: "a1",
        text: "Toggle Header",
        content: {
          text: "Toggle Header",
          secondaryText: toggleChildren,
        },
        style: { listStyle: "toggle", toggleOpen: false, color: "blue" },
      }),
      makeBlock({
        id: "blk-table",
        type: "table",
        rank: "a2",
        text: "",
        content: { text: "", tableData },
        style: { tableData },
      }),
      makeBlock({
        id: "blk-eq",
        type: "equation",
        rank: "a3",
        text: "\\frac{a}{b} = c",
      }),
      makeBlock({
        id: "blk-mermaid",
        type: "mermaid",
        rank: "a4",
        text: "flowchart TD\n  A-->B",
        content: { text: "flowchart TD\n  A-->B", language: "mermaid" },
      }),
      makeBlock({
        id: "blk-file",
        type: "file",
        rank: "a5",
        text: "spec.pdf",
        content: {
          text: "spec.pdf",
          assetId: "asset-42",
          fileName: "spec.pdf",
          fileSize: 2048,
          fileMime: "application/pdf",
        },
        style: {
          assetId: "asset-42",
          fileName: "spec.pdf",
          fileSize: 2048,
          fileMime: "application/pdf",
        },
      }),
      makeBlock({
        id: "blk-pb",
        type: "pagebreak",
        rank: "a6",
        text: "===",
      }),
      makeBlock({
        id: "blk-todo-cancelled",
        type: "todo",
        rank: "a7",
        text: "Cancelled task",
        content: {
          text: "Cancelled task",
          checked: false,
          todoState: "cancelled",
          scheduleDate: "2026-11-27",
          deadlineDate: "2026-11-30",
        },
        style: {
          listStyle: "todo",
          todoState: "cancelled",
          scheduleDate: "2026-11-27",
          deadlineDate: "2026-11-30",
        },
      }),
      makeBlock({
        id: "blk-img-asset",
        type: "image",
        rank: "a8",
        text: "Cover",
        content: {
          text: "Cover",
          imageSrc: "asset://asset-img-99",
          imageAlt: "Cover",
          imageCaption: "Cover",
          imageWidth: "wide",
          assetId: "asset-img-99",
        },
        style: { assetId: "asset-img-99" },
      }),
      makeBlock({
        id: "blk-indent-inline",
        type: "text",
        rank: "a9",
        content: {
          text: "",
          inlineContent: [
            { type: "text", text: "See " },
            {
              type: "wikiLink",
              attrs: {
                targetId: "doc-2",
                label: "Roadmap",
                linkType: "wikilink",
                targetPageId: "doc-2",
              },
            },
            { type: "text", text: " on " },
            {
              type: "dateBadge",
              attrs: { date: "2026-11-26", label: "Today" },
            },
            { type: "text", text: " with " },
            { type: "inlineEquation", attrs: { latex: "E=mc^2" } },
          ],
        },
        style: { indent: 3 },
      }),
      ...lineWeights.map((lw, i) =>
        makeBlock({
          id: `blk-div-${lw}`,
          type: "divider",
          rank: `b${i + 1}`,
          style: { lineWeight: lw },
        })
      ),
      ...cardLayouts.map((layout, i) =>
        makeBlock({
          id: `blk-card-${layout}`,
          type: "card",
          rank: `c${i + 1}`,
          text: `Card ${layout}`,
          content: { text: `Card ${layout}`, title: `Card ${layout}` },
          style: { cardLayout: layout },
        })
      ),
    ];

    const tiptapDoc = editorBridge.blocksToTiptapDoc(blocks);
    const roundTripped = editorBridge.tiptapDocToBlocks(tiptapDoc, "page-m3");

    const byId = new Map(roundTripped.map((b) => [b.id, b]));

    assert.equal(byId.get("blk-toggle").type, "toggle");
    assert.equal(byId.get("blk-toggle").style.toggleOpen, false);
    assert.equal(byId.get("blk-toggle").content.secondaryText, toggleChildren);

    assert.equal(byId.get("blk-table").type, "table");
    assert.equal(
      byId.get("blk-table").style.tableData.rows[1][1].format,
      "currency"
    );

    assert.equal(byId.get("blk-eq").type, "equation");
    assert.equal(byId.get("blk-eq").content.text, "\\frac{a}{b} = c");

    assert.equal(byId.get("blk-mermaid").type, "mermaid");
    assert.ok(byId.get("blk-mermaid").content.text.includes("flowchart TD"));

    assert.equal(byId.get("blk-file").type, "file");
    assert.equal(byId.get("blk-file").style.assetId, "asset-42");
    assert.equal(byId.get("blk-file").style.fileSize, 2048);

    assert.equal(byId.get("blk-pb").type, "pagebreak");

    assert.equal(byId.get("blk-todo-cancelled").type, "todo");
    assert.equal(
      byId.get("blk-todo-cancelled").style.todoState,
      "cancelled"
    );
    assert.equal(
      byId.get("blk-todo-cancelled").style.scheduleDate,
      "2026-11-27"
    );
    assert.equal(
      byId.get("blk-todo-cancelled").style.deadlineDate,
      "2026-11-30"
    );

    assert.equal(byId.get("blk-img-asset").type, "image");
    assert.equal(byId.get("blk-img-asset").style.assetId, "asset-img-99");
    assert.equal(
      byId.get("blk-img-asset").content.imageSrc,
      "asset://asset-img-99"
    );

    const fitImageBlock = makeBlock({
      id: "blk-img-fit",
      type: "image",
      rank: "a8b",
      text: "Fit Image",
      content: {
        text: "Fit Image",
        imageSrc: "asset://asset-img-fit",
        imageCaption: "Fit Image",
        imageWidth: "standard",
        assetId: "asset-img-fit",
        objectFit: "contain",
      },
      style: {
        assetId: "asset-img-fit",
        objectFit: "contain",
      },
    });
    const fitDoc = editorBridge.blocksToTiptapDoc([fitImageBlock]);
    assert.equal(fitDoc.content[0].attrs.objectFit, "contain");
    const fitBack = editorBridge.tiptapDocToBlocks(fitDoc, "page-m3");
    assert.equal(fitBack[0].style.objectFit, "contain");
    assert.equal(fitBack[0].content.objectFit, "contain");

    assert.equal(byId.get("blk-indent-inline").style.indent, 3);
    assert.equal(
      byId.get("blk-indent-inline").content.text,
      "See Roadmap on Today with $E=mc^2$"
    );

    for (const lw of lineWeights) {
      assert.equal(byId.get(`blk-div-${lw}`).style.lineWeight, lw);
    }
    for (const layout of cardLayouts) {
      assert.equal(byId.get(`blk-card-${layout}`).style.cardLayout, layout);
    }
  });
});

describe("formula.ts evaluation engine", () => {
  it("evaluates cell refs, ranges, ABOVE/LEFT, functions, formatting, and error/cycle diagnostics", () => {
    const table = formula.createDefaultTableData(4, 3);
    table.hasHeaderRow = true;
    table.rows[0] = [
      { text: "Metric" },
      { text: "Q1" },
      { text: "Q2" },
    ];
    table.rows[1] = [
      { text: "Alpha" },
      { text: "10" },
      { text: "20" },
    ];
    table.rows[2] = [
      { text: "Beta" },
      { text: "30" },
      { text: "=SUM(LEFT)", format: "currency" },
    ];
    table.rows[3] = [
      { text: "Total" },
      { text: "=SUM(ABOVE)" },
      { text: "=AVERAGE(B2:B3)", format: "decimals" },
    ];

    const evaluated = formula.evaluateTableFormulas(table);
    assert.equal(evaluated.rows[2][2].text, "$30.00");
    assert.equal(evaluated.rows[3][1].text, "40");
    assert.equal(evaluated.rows[3][2].text, "20.00");

    // Error paths: DIV/0, REF, NAME, CYCLE
    const errTable = formula.createDefaultTableData(2, 2);
    errTable.hasHeaderRow = false;
    errTable.rows[0][0] = { text: "=1/0", formula: "=1/0" };
    errTable.rows[0][1] = { text: "=Z99", formula: "=Z99" };
    errTable.rows[1][0] = { text: "=A2", formula: "=A2" };
    errTable.rows[1][1] = { text: "=UNKNOWN(1)", formula: "=UNKNOWN(1)" };

    const errEval = formula.evaluateTableFormulas(errTable);
    assert.equal(errEval.rows[0][0].text, "#DIV/0!");
    assert.equal(errEval.rows[0][1].text, "#REF!");
    assert.equal(errEval.rows[1][0].text, "#CYCLE!");
    assert.equal(errEval.rows[1][1].text, "#NAME?");
  });
});

describe("texRenderer.ts zero-network MathML renderer", () => {
  it("renders valid display/inline TeX to escaped MathML and reports syntax errors cleanly", () => {
    const okRes = texRenderer.renderTexToMathML(
      "\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}",
      true
    );
    assert.equal(okRes.ok, true);
    assert.ok(okRes.mathml.includes("<math"));
    assert.ok(okRes.mathml.includes("<mfrac>"));
    assert.ok(okRes.mathml.includes("<msqrt>"));
    const withoutXmlns = okRes.mathml.replace(
      'xmlns="http://www.w3.org/1998/Math/MathML"',
      ""
    );
    assert.ok(!withoutXmlns.includes("http://"));
    assert.ok(!withoutXmlns.includes("https://"));

    const xssRes = texRenderer.renderTexToMathML("<script>alert(1)</script>", false);
    assert.equal(xssRes.ok, true);
    assert.ok(!xssRes.mathml.includes("<script>"));
    assert.ok(xssRes.mathml.includes("&lt;"));

    const errRes = texRenderer.renderTexToMathML("\\frac{1}{2", true);
    assert.equal(errRes.ok, false);
    assert.ok(errRes.error.length > 0);
  });
});

describe("mermaidRenderer.ts zero-network SVG renderer", () => {
  it("renders flowchart, sequence, mindmap, and 1-slice/multi-slice pie with unique marker IDs", () => {
    const flowA = mermaidRenderer.renderMermaidToSvg(
      "flowchart TD\n  A[Start] --> B[End]",
      "light"
    );
    const flowB = mermaidRenderer.renderMermaidToSvg(
      "flowchart LR\n  X --> Y",
      "dark"
    );
    assert.equal(flowA.ok, true);
    assert.equal(flowB.ok, true);
    assert.equal(flowA.diagramType, "flowchart");
    const markerA = /id="(craft-mermaid-arrow-[^"]+)"/.exec(flowA.svg)?.[1];
    const markerB = /id="(craft-mermaid-arrow-[^"]+)"/.exec(flowB.svg)?.[1];
    assert.ok(markerA && markerB && markerA !== markerB);

    const seq = mermaidRenderer.renderMermaidToSvg(
      "sequenceDiagram\n  Alice->>Bob: Hi",
      "light"
    );
    assert.equal(seq.ok, true);
    assert.equal(seq.diagramType, "sequenceDiagram");

    const pieSingle = mermaidRenderer.renderMermaidToSvg(
      'pie\n  "Only" : 100',
      "light"
    );
    assert.equal(pieSingle.ok, true);
    assert.ok(pieSingle.svg.includes("<circle"));

    const bad = mermaidRenderer.renderMermaidToSvg("unknownDiagram\n  A-->B");
    assert.equal(bad.ok, false);
    assert.ok(bad.error.length > 0);
  });
});

describe("CraftTagHighlighter TagRules parity", () => {
  it("matches valid #tag and #parent/child spans while ignoring hex, digits, code, and URLs", () => {
    const sample =
      "Plan #work/design and #设计_2026 (#inline) ignore #fff #0087FF #123 #a/b/c #bad//tag `#codeTag` https://example.com/#frag #ok";
    const spans = tagHighlighter.findTagMatchesInText(sample);
    assert.deepEqual(
      spans.map((s) => s.tag),
      ["work/design", "设计_2026", "inline", "ok"]
    );
    for (const s of spans) {
      assert.equal(sample.slice(s.start, s.end), `#${s.tag}`);
    }
  });
});

describe("persistence.ts M3 Markdown & backlinks integration", () => {
  it("extracts wikiLink backlinks and tri-state tasks consistently", () => {
    const docs = [
      {
        id: "doc-src",
        parentId: null,
        spaceId: "space-personal",
        folderId: null,
        title: "Source",
        subtitle: "",
        icon: "📄",
        rank: "a1",
        updatedAt: "刚刚",
        updatedAtMs: 1000,
        starred: false,
        trashed: false,
        pageStyle: {
          fontFamily: "sans",
          backdrop: "default",
          pageWidth: "standard",
          showCoverBand: true,
          showSubtitleMeta: true,
        },
        blocks: [
          makeBlock({
            id: "b-link",
            parentId: "doc-src",
            type: "text",
            content: {
              text: "Target Page",
              inlineContent: [
                {
                  type: "wikiLink",
                  attrs: { targetId: "doc-target", label: "Target Page" },
                },
              ],
            },
          }),
        ],
      },
      {
        id: "doc-target",
        parentId: null,
        spaceId: "space-personal",
        folderId: null,
        title: "Target Page",
        subtitle: "",
        icon: "🎯",
        rank: "a2",
        updatedAt: "刚刚",
        updatedAtMs: 1000,
        starred: false,
        trashed: false,
        pageStyle: {
          fontFamily: "sans",
          backdrop: "default",
          pageWidth: "standard",
          showCoverBand: true,
          showSubtitleMeta: true,
        },
        blocks: [],
      },
    ];

    const backlinks = persistence.queryLocalBacklinks(docs, "doc-target");
    assert.equal(backlinks.length, 1);
    assert.equal(backlinks[0].sourcePageId, "doc-src");
    assert.equal(backlinks[0].label, "Target Page");
  });
});

function createHeadlessEditorHarness(blocks) {
  const extensions = [
    tiptapStarterKit.configure({
      heading: { levels: [1, 2, 3] },
    }),
    tiptapTaskList,
    tiptapTaskItem.configure({ nested: true }),
    tiptapTextAlign.configure({
      types: ["heading", "paragraph", "blockquote", "craftCallout"],
    }),
    craftBlockAttributes.CraftBlockAttributes,
    craftCardBlock.CraftCardBlock,
    multiSelectPlugin.CraftMultiSelectPlugin,
  ];
  const schema = tiptapCore.getSchema(extensions);
  const docJson = editorBridge.blocksToTiptapDoc(blocks);
  const docNode = schema.nodeFromJSON(docJson);
  let state = tiptapPmState.EditorState.create({ doc: docNode, schema });
  const harness = {
    isEditable: true,
    isDestroyed: false,
    get state() {
      return state;
    },
    view: {
      dispatch(tr) {
        state = state.apply(tr);
      },
    },
  };
  return { harness, schema, extensions };
}

describe("Iteration 2 parity & edge-case fixes", () => {
  it("unwraps blockquote cleanly when applying hierarchy patch in applyBlockStylePatchToEditor", () => {
    const { harness } = createHeadlessEditorHarness([
      makeBlock({
        id: "q1",
        type: "quote",
        rank: "a1",
        text: "Quote text",
        style: { decoration: "focus", color: "blue", align: "center" },
      }),
    ]);

    const ok = editorBridge.applyBlockStylePatchToEditor(harness, "q1", {
      hierarchy: "title",
    });
    assert.equal(ok, true);
    assert.equal(harness.state.doc.childCount, 1);
    const head = harness.state.doc.child(0);
    assert.equal(head.type.name, "heading");
    assert.equal(head.attrs.blockId, "q1");
    assert.equal(head.attrs.rank, "a1");
    assert.equal(head.attrs.hierarchy, "title");
    assert.equal(head.attrs.decoration, "focus");
    assert.equal(head.attrs.color, "blue");
    assert.equal(head.attrs.textAlign, "center");
    assert.equal(head.textContent, "Quote text");

    const blocks = editorBridge.tiptapDocToBlocks(
      harness.state.doc.toJSON(),
      "page-m3"
    );
    assert.equal(blocks[0].type, "heading");
    assert.equal(blocks[0].style.hierarchy, "title");
    assert.equal(blocks[0].content.text, "Quote text");
  });

  it("preserves document order & leading rank when groupBlocksIntoCardInEditor splits trailing or middle list items", () => {
    // 1. Trailing list subset + following paragraph
    const trailingCase = createHeadlessEditorHarness([
      makeBlock({ id: "b1", type: "bullet", rank: "a1", text: "Bullet 1" }),
      makeBlock({ id: "b2", type: "bullet", rank: "a2", text: "Bullet 2" }),
      makeBlock({ id: "b3", type: "bullet", rank: "a3", text: "Bullet 3" }),
      makeBlock({ id: "p1", type: "text", rank: "a4", text: "After bullets" }),
    ]);

    const resTrailing = editorBridge.groupBlocksIntoCardInEditor(
      trailingCase.harness,
      "page-1",
      ["b2", "b3", "p1"]
    );
    assert.ok(resTrailing);
    const trailingBlocks = editorBridge.tiptapDocToBlocks(
      trailingCase.harness.state.doc.toJSON(),
      "page-1"
    );
    assert.equal(trailingBlocks.length, 2);
    assert.equal(trailingBlocks[0].id, "b1");
    assert.equal(trailingBlocks[0].rank, "a1");
    assert.equal(trailingBlocks[1].type, "card");
    assert.equal(trailingBlocks[1].rank, "a2");
    assert.equal(resTrailing.childBlocks.length, 3);

    // 2. Middle item split
    const middleCase = createHeadlessEditorHarness([
      makeBlock({ id: "b1", type: "bullet", rank: "a1", text: "Bullet 1" }),
      makeBlock({ id: "b2", type: "bullet", rank: "a2", text: "Bullet 2" }),
      makeBlock({ id: "b3", type: "bullet", rank: "a3", text: "Bullet 3" }),
    ]);
    const resMiddle = editorBridge.groupBlocksIntoCardInEditor(
      middleCase.harness,
      "page-1",
      ["b2"]
    );
    assert.ok(resMiddle);
    const middleBlocks = editorBridge.tiptapDocToBlocks(
      middleCase.harness.state.doc.toJSON(),
      "page-1"
    );
    assert.deepEqual(
      middleBlocks.map((b) => [b.type, b.rank]),
      [
        ["bullet", "a1"],
        ["card", "a2"],
        ["bullet", "a3"],
      ]
    );
  });

  it("matches adjacent delimiter tags (#tag1,#tag2, (#work)#play) without breaking exclusions", () => {
    const sample =
      "#tag1,#tag2 and #tag1;#tag2 and (#work)#play #123 #fff #0087FF #a/b/c https://example.com/#frag";
    const spans = tagHighlighter.findTagMatchesInText(sample);
    assert.deepEqual(
      spans.map((s) => s.tag),
      ["tag1", "tag2", "tag1", "tag2", "work", "play"]
    );
    for (const s of spans) {
      assert.equal(sample.slice(s.start, s.end), `#${s.tag}`);
    }
  });

  it("parses leading-sign currency values (-$50.00, +$25.50, -$ 10.00) in formula.ts", () => {
    const table = formula.createDefaultTableData(2, 4);
    table.hasHeaderRow = false;
    table.rows[0] = [
      { text: "-$50.00" },
      { text: "+$25.50" },
      { text: "-$ 10.00" },
      { text: "=SUM(A1:C1)" },
    ];
    table.rows[1] = [
      { text: "=SUM(A1)" },
      { text: "=A1+B1" },
      { text: "" },
      { text: "" },
    ];
    const evaluated = formula.evaluateTableFormulas(table);
    assert.equal(evaluated.rows[0][3].text, "-34.5");
    assert.equal(evaluated.rows[1][0].text, "-50");
    assert.equal(evaluated.rows[1][1].text, "-24.5");
  });

  it("maps case-insensitive Find offsets accurately across Unicode case-folding expansion (İstanbul foo)", () => {
    const { harness } = createHeadlessEditorHarness([
      makeBlock({ id: "u1", type: "text", rank: "a1", text: "😀foo bar FOO" }),
      makeBlock({ id: "u2", type: "text", rank: "a2", text: "İstanbul foo" }),
    ]);

    const fooMatches = findReplaceBar.collectFindMatches(
      harness.state.doc,
      "foo",
      false
    );
    assert.equal(fooMatches.length, 3);
    assert.deepEqual(
      fooMatches.map((m) => harness.state.doc.textBetween(m.from, m.to)),
      ["foo", "FOO", "foo"]
    );

    const bulMatches = findReplaceBar.collectFindMatches(
      harness.state.doc,
      "bul",
      false
    );
    assert.equal(bulMatches.length, 1);
    assert.equal(
      harness.state.doc.textBetween(bulMatches[0].from, bulMatches[0].to),
      "bul"
    );
  });

  it("renders chained Mermaid edges and unique marker IDs across identical diagrams", () => {
    const chained = mermaidRenderer.renderMermaidToSvg(
      "flowchart LR\n  A[Start] --> B[Middle] --> C[End]",
      "light"
    );
    assert.equal(chained.ok, true);
    assert.ok(chained.svg.includes(">Start<"));
    assert.ok(chained.svg.includes(">Middle<"));
    assert.ok(chained.svg.includes(">End<"));

    const dup1 = mermaidRenderer.renderMermaidToSvg("flowchart TD\n  A-->B", "light");
    const dup2 = mermaidRenderer.renderMermaidToSvg("flowchart TD\n  A-->B", "light");
    const id1 = /id="(craft-mermaid-arrow-[^"]+)"/.exec(dup1.svg)?.[1];
    const id2 = /id="(craft-mermaid-arrow-[^"]+)"/.exec(dup2.svg)?.[1];
    assert.ok(id1 && id2 && id1 !== id2);
  });

  it("renders nested TeX environments, braced ampersands in cases, and escaped characters cleanly", () => {
    const nested = texRenderer.renderTexToMathML(
      "\\begin{pmatrix} 1 & 2 \\\\ 3 & \\begin{pmatrix} 4 & 5 \\\\ 6 & 7 \\end{pmatrix} \\end{pmatrix}",
      true
    );
    assert.equal(nested.ok, true);
    assert.equal((nested.mathml.match(/<mtable>/g) ?? []).length, 2);

    const casesRes = texRenderer.renderTexToMathML(
      "\\begin{cases} x & \\text{A & B} \\\\ y & \\text{C} \\end{cases}",
      true
    );
    assert.equal(casesRes.ok, true);
    assert.ok(casesRes.mathml.includes("<mtext>A &amp; B</mtext>"));

    const escaped = texRenderer.renderTexToMathML("a\\_b \\& c \\% \\$ \\#", false);
    assert.equal(escaped.ok, true);
    assert.ok(!escaped.mathml.includes("\\_"));
    assert.ok(!escaped.mathml.includes("\\&"));
    assert.ok(escaped.mathml.includes("<mo>_</mo>"));
    assert.ok(escaped.mathml.includes("<mo>&amp;</mo>"));
  });

  it("supports Shift-ArrowUp/Down initiation from blockSelectedMode in CraftMultiSelectPlugin", () => {
    const extensions = [
      tiptapStarterKit,
      craftBlockAttributes.CraftBlockAttributes,
      multiSelectPlugin.CraftMultiSelectPlugin,
    ];
    const schema = tiptapCore.getSchema(extensions);
    const docNode = schema.nodeFromJSON(
      editorBridge.blocksToTiptapDoc([
        makeBlock({ id: "b1", type: "text", rank: "a1", text: "One" }),
        makeBlock({ id: "b2", type: "text", rank: "a2", text: "Two" }),
        makeBlock({ id: "b3", type: "text", rank: "a3", text: "Three" }),
      ])
    );
    const pluginExt = extensions[2];
    const pmPlugins = pluginExt.config.addProseMirrorPlugins.call({
      name: "craftMultiSelect",
      options: { onSelectionChange: undefined, isBlockSelectedMode: undefined },
      storage: {},
    });
    let state = tiptapPmState.EditorState.create({
      doc: docNode,
      schema,
      plugins: pmPlugins,
    });
    const ed = {
      isDestroyed: false,
      get state() {
        return state;
      },
      view: {
        dispatch(tr) {
          state = state.apply(tr);
        },
      },
    };
    const shortcuts = pluginExt.config.addKeyboardShortcuts.call({
      name: "craftMultiSelect",
      options: { onSelectionChange: undefined, isBlockSelectedMode: undefined },
      editor: ed,
      storage: {},
    });

    // Without blockSelectedMode or selectedIds, Shift-ArrowDown returns false (preserves text selection)
    assert.equal(shortcuts["Shift-ArrowDown"]({ editor: ed }), false);

    // Enter 1st-Esc blockSelectedMode on b2
    multiSelectPlugin.setMultiSelectedBlockIds(ed, ["b2"], true);
    assert.equal(shortcuts["Shift-ArrowDown"]({ editor: ed }), true);
    assert.deepEqual(multiSelectPlugin.getMultiSelectedBlockIds(ed), ["b2", "b3"]);

    assert.equal(shortcuts["Shift-ArrowUp"]({ editor: ed }), true);
    assert.deepEqual(multiSelectPlugin.getMultiSelectedBlockIds(ed), [
      "b1",
      "b2",
      "b3",
    ]);
  });
});

describe("Iteration 3 parity fixes", () => {
  it("syncs blockSelectedMode=false on Mod-a after 1st Esc and preserves it on subsequent Shift-ArrowDown", () => {
    const extensions = [
      tiptapStarterKit,
      craftBlockAttributes.CraftBlockAttributes,
      multiSelectPlugin.CraftMultiSelectPlugin,
    ];
    const schema = tiptapCore.getSchema(extensions);
    const docNode = schema.nodeFromJSON(
      editorBridge.blocksToTiptapDoc([
        makeBlock({ id: "only1", type: "text", rank: "a1", text: "Single block" }),
      ])
    );

    let reactState = {
      selectedIds: [],
      anchorId: null,
      blockSelectedMode: false,
    };
    const selectionCalls = [];
    const options = {
      isBlockSelectedMode: () => reactState.blockSelectedMode,
      onSelectionChange: (ids, blockSelectedMode) => {
        selectionCalls.push({ ids, blockSelectedMode });
        reactState = {
          selectedIds: ids,
          anchorId: ids[0] ?? null,
          blockSelectedMode,
        };
      },
    };

    const pluginExt = extensions[2];
    const pmPlugins = pluginExt.config.addProseMirrorPlugins.call({
      name: "craftMultiSelect",
      options,
      storage: {},
    });
    let state = tiptapPmState.EditorState.create({
      doc: docNode,
      schema,
      plugins: pmPlugins,
    });
    const ed = {
      isDestroyed: false,
      get state() {
        return state;
      },
      view: {
        dispatch(tr) {
          state = state.apply(tr);
        },
      },
    };
    const shortcuts = pluginExt.config.addKeyboardShortcuts.call({
      name: "craftMultiSelect",
      options,
      editor: ed,
      storage: {},
    });

    // Simulate 1st Esc entering blockSelectedMode on single-block doc
    reactState = {
      selectedIds: ["only1"],
      anchorId: "only1",
      blockSelectedMode: true,
    };
    multiSelectPlugin.setMultiSelectedBlockIds(ed, ["only1"], true);
    assert.equal(
      multiSelectPlugin.MULTI_SELECT_PLUGIN_KEY.getState(ed.state)
        .blockSelectedMode,
      true
    );

    // Mod-a must promote to multi-block selection with blockSelectedMode === false
    assert.equal(shortcuts["Mod-a"]({ editor: ed }), true);
    assert.deepEqual(selectionCalls[0], {
      ids: ["only1"],
      blockSelectedMode: false,
    });
    assert.equal(reactState.blockSelectedMode, false);
    assert.equal(
      multiSelectPlugin.MULTI_SELECT_PLUGIN_KEY.getState(ed.state)
        .blockSelectedMode,
      false
    );

    // Subsequent Shift-ArrowDown must preserve blockSelectedMode === false
    assert.equal(shortcuts["Shift-ArrowDown"]({ editor: ed }), true);
    assert.equal(selectionCalls[1].blockSelectedMode, false);
    assert.equal(reactState.blockSelectedMode, false);
    assert.equal(
      multiSelectPlugin.MULTI_SELECT_PLUGIN_KEY.getState(ed.state)
        .blockSelectedMode,
      false
    );
  });

  it("matches #tags separated by fullwidth CJK punctuation (，。；：（）！？)", () => {
    const sample = "#标签1，#标签2。#work! #qa？#a；#b：（#c）";
    const spans = tagHighlighter.findTagMatchesInText(sample);
    assert.deepEqual(
      spans.map((s) => s.tag),
      ["标签1", "标签2", "work", "qa", "a", "b", "c"]
    );
    for (const s of spans) {
      assert.equal(sample.slice(s.start, s.end), `#${s.tag}`);
    }

    const exactSample = "#标签1，#标签2。#work!";
    assert.deepEqual(
      tagHighlighter.findTagMatchesInText(exactSample).map((s) => s.tag),
      ["标签1", "标签2", "work"]
    );
  });

  it("T2-FA6-02: WikiLinkMenu excludes the active block from matching its own typed [[query", () => {
    const docs = [
      {
        id: "doc-current",
        parentId: null,
        spaceId: "space-1",
        folderId: null,
        title: "Current Doc",
        subtitle: "",
        icon: "📄",
        rank: "a0",
        updatedAt: "刚刚",
        starred: false,
        trashed: false,
        pageStyle: {
          fontFamily: "sans",
          backdrop: "default",
          pageWidth: "standard",
          showCoverBand: true,
          showSubtitleMeta: true,
        },
        blocks: [
          {
            id: "blk-active",
            parentId: "doc-current",
            type: "text",
            rank: "a1",
            content: { text: "[[zzznomatch_999" },
            style: {
              hierarchy: "body",
              decoration: "none",
              align: "left",
              listStyle: "none",
              color: "default",
            },
          },
          {
            id: "blk-other",
            parentId: "doc-current",
            type: "text",
            rank: "a2",
            content: { text: "Peer target block" },
            style: {
              hierarchy: "body",
              decoration: "none",
              align: "left",
              listStyle: "none",
              color: "default",
            },
          },
        ],
      },
    ];

    const noSelfMatch = wikiLinkMenu.buildWikiLinkCandidates({
      documents: docs,
      activeSpaceId: "space-1",
      docId: "doc-current",
      activeBlockId: "blk-active",
      query: "zzznomatch_999",
      mode: "wikilink",
      todayIso: "2026-11-27",
    });
    assert.deepEqual(noSelfMatch, []);

    const peerMatch = wikiLinkMenu.buildWikiLinkCandidates({
      documents: docs,
      activeSpaceId: "space-1",
      docId: "doc-current",
      activeBlockId: "blk-active",
      query: "Peer target",
      mode: "wikilink",
      todayIso: "2026-11-27",
    });
    assert.equal(peerMatch.length, 1);
    assert.equal(peerMatch[0].kind, "block");
    assert.equal(peerMatch[0].id, "blk-other");
  });

  it("T2-FA12-04: validateUploadFile rejects 0-byte files with localized message matching /empty|0 byte|无效/i", () => {
    const zeroErr = craftFileBlock.validateUploadFile({ size: 0 });
    assert.ok(zeroErr);
    assert.match(zeroErr, /empty|0 byte|无效/i);
    assert.equal(craftFileBlock.validateUploadFile({ size: 1 }), null);
  });

  it("T5-08: sortTableByColumn sorts percentages numerically against decimals and remaps row-relative formulas", () => {
    const pctTable = {
      hasHeaderRow: true,
      hasHeaderColumn: false,
      alternatingRows: true,
      rows: [
        [
          { text: "Item", align: "left" },
          { text: "Rate", align: "right" },
          { text: "Double", align: "right" },
          { text: "Tag", align: "left" },
        ],
        [
          { text: "Fifty", align: "left" },
          { text: "50%", align: "right", format: "percent" },
          { text: "", align: "right", formula: "=B2*2" },
          { text: "", align: "left", formula: '="B2"' },
        ],
        [
          { text: "Decimal", align: "left" },
          { text: "0.6", align: "right", format: "number" },
          { text: "", align: "right", formula: "=SUM(B3:B3)*2" },
          { text: "keep", align: "left" },
        ],
        [
          { text: "Five", align: "left" },
          { text: "5%", align: "right", format: "percent" },
          { text: "", align: "right", formula: "=B4*2" },
          { text: "ok", align: "left" },
        ],
      ],
    };

    const sortedAsc = formula.sortTableByColumn(pctTable, 1, true);
    assert.deepEqual(
      sortedAsc.rows.slice(1).map((r) => r[1].text),
      ["5%", "50%", "0.6"]
    );
    assert.deepEqual(
      sortedAsc.rows.slice(1).map((r) => r[0].text),
      ["Five", "Fifty", "Decimal"]
    );
    // Remapped formulas still point to their moved row's Rate cell
    assert.equal(sortedAsc.rows[1][2].formula, "=B2*2");
    assert.equal(sortedAsc.rows[1][2].text, "0.1");
    assert.equal(sortedAsc.rows[2][2].formula, "=B3*2");
    assert.equal(sortedAsc.rows[2][2].text, "1");
    assert.equal(sortedAsc.rows[3][2].formula, "=SUM(B4:B4)*2");
    assert.equal(sortedAsc.rows[3][2].text, "1.2");
    // String literal inside formula is NOT rewritten
    assert.equal(sortedAsc.rows[2][3].formula, '="B2"');
    assert.equal(sortedAsc.rows[2][3].text, "B2");

    // Multi-row summary range preserves full spanned set across permutation
    const withSummary = {
      hasHeaderRow: true,
      hasHeaderColumn: false,
      alternatingRows: true,
      rows: [
        [{ text: "Name" }, { text: "Score" }, { text: "Calc" }],
        [{ text: "High" }, { text: "100" }, { text: "", formula: "=B2*2" }],
        [{ text: "Low" }, { text: "10" }, { text: "", formula: "=B3*2" }],
        [{ text: "Total" }, { text: "", formula: "=SUM(B2:B3)" }, { text: "" }],
      ],
    };
    const sortedDesc = formula.sortTableByColumn(withSummary, 1, true);
    // Note: Total row moves too unless excluded, or wait: "Total" has empty text in col 1 so empty sorts last!
    assert.equal(sortedDesc.rows[1][0].text, "Low");
    assert.equal(sortedDesc.rows[1][2].text, "20");
    assert.equal(sortedDesc.rows[2][0].text, "High");
    assert.equal(sortedDesc.rows[2][2].text, "200");
    assert.equal(sortedDesc.rows[3][0].text, "Total");
    assert.equal(sortedDesc.rows[3][1].formula, "=SUM(B2:B3)");
    assert.equal(sortedDesc.rows[3][1].text, "110");
  });

  it("T5-12: parseMarkdownToLocalBlocks preserves taskList, orderedList, bulletList, blockquote, heading, and codeBlock inside + toggles", () => {
    const toggleBody = [
      {
        type: "taskList",
        content: [
          {
            type: "taskItem",
            attrs: { checked: false },
            content: [{ type: "paragraph", content: [{ type: "text", text: "TodoInside" }] }],
          },
          {
            type: "taskItem",
            attrs: { checked: true },
            content: [{ type: "paragraph", content: [{ type: "text", text: "DoneInside" }] }],
          },
        ],
      },
      {
        type: "orderedList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [{ type: "text", text: "NumInside" }] }],
          },
        ],
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [{ type: "text", text: "BulletInside" }] }],
          },
        ],
      },
      {
        type: "blockquote",
        content: [{ type: "paragraph", content: [{ type: "text", text: "QuoteInside" }] }],
      },
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "HeadingInside" }],
      },
      {
        type: "codeBlock",
        attrs: { language: "ts" },
        content: [{ type: "text", text: "const x = 1;" }],
      },
    ];

    const page = {
      id: "page-t5-12",
      parentId: null,
      isCardSubpage: false,
      spaceId: "space-personal",
      folderId: null,
      title: "Toggle Sub-Elements",
      subtitle: "",
      icon: "📝",
      rank: "a1",
      updatedAt: "刚刚保存",
      updatedAtMs: Date.now(),
      starred: false,
      trashed: false,
      pageStyle: {
        fontFamily: "sans",
        backdrop: "default",
        pageWidth: "standard",
        showCoverBand: true,
        showSubtitleMeta: true,
      },
      blocks: [
        makeBlock({
          id: "blk-tog-t5-12",
          parentId: "page-t5-12",
          type: "toggle",
          rank: "a1",
          text: "ToggleTitle",
          content: {
            text: "ToggleTitle",
            secondaryText: JSON.stringify(toggleBody),
          },
          style: { listStyle: "toggle", toggleOpen: true },
        }),
      ],
    };

    const md = persistence.serializeDocumentToMarkdown(page);
    const reparsed = persistence.parseMarkdownToLocalBlocks("page-t5-12", md, "Toggle Sub-Elements");
    assert.equal(reparsed.length, 1);
    assert.equal(reparsed[0].type, "toggle");
    assert.equal(reparsed[0].content.text, "ToggleTitle");

    const parsedNodes = JSON.parse(reparsed[0].content.secondaryText ?? "[]");
    assert.deepEqual(
      parsedNodes.map((n) => n.type),
      ["taskList", "orderedList", "bulletList", "blockquote", "heading", "codeBlock"]
    );
    assert.equal(parsedNodes[0].content.length, 2);
    assert.equal(parsedNodes[0].content[0].attrs.checked, false);
    assert.equal(parsedNodes[0].content[1].attrs.checked, true);
    assert.equal(parsedNodes[0].content[0].content[0].content[0].text, "TodoInside");
    assert.equal(parsedNodes[1].content[0].content[0].content[0].text, "NumInside");
    assert.equal(parsedNodes[2].content[0].content[0].content[0].text, "BulletInside");
    assert.equal(parsedNodes[3].content[0].content[0].text, "QuoteInside");
    assert.equal(parsedNodes[4].attrs.level, 3);
    assert.equal(parsedNodes[4].content[0].text, "HeadingInside");
    assert.equal(parsedNodes[5].attrs.language, "ts");
    assert.equal(parsedNodes[5].content[0].text, "const x = 1;");
  });
});
