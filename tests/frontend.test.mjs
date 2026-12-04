import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

let tempOutDir = "";
let fractionalRank;
let localVector;
let persistence;
let appStoreModule;
let seedData;
let vaultBridge;

/**
 * Compiles the pure TypeScript modules under test to ESM in a temp directory
 * using the workspace's existing `esbuild` (bundled with Vite), resolving `@/*`
 * and stubbing `@tauri-apps/api/*` and `@/lib/editorBridge` cleanly for Node execution.
 */
async function loadCompiledModules() {
  tempOutDir = await mkdtemp(path.join(tmpdir(), "xt-craft-unit-"));

  const aliasAndStubPlugin = {
    name: "xt-craft-test-resolver",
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

      buildCtx.onResolve({ filter: /^@\// }, (args) => {
        const subPath = args.path.slice(2);
        const fullPath = path.join(projectRoot, "src", `${subPath}.ts`);
        return { path: fullPath };
      });

      buildCtx.onResolve({ filter: /^@tauri-apps\/api\// }, (args) => ({
        path: args.path,
        namespace: "tauri-stub",
      }));

      buildCtx.onLoad({ filter: /.*/, namespace: "tauri-stub" }, () => ({
        contents: `
          export async function invoke(cmd, args) {
            if (typeof globalThis.__TEST_TAURI_INVOKE__ === "function") {
              return await globalThis.__TEST_TAURI_INVOKE__(cmd, args);
            }
            return null;
          }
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
    },
  };

  await build({
    entryPoints: [
      path.join(projectRoot, "src/lib/fractionalRank.ts"),
      path.join(projectRoot, "src/lib/localVector.ts"),
      path.join(projectRoot, "src/lib/persistence.ts"),
      path.join(projectRoot, "src/store/useAppStore.ts"),
      path.join(projectRoot, "src/mocks/seedData.ts"),
      path.join(projectRoot, "src/lib/vaultWorkspaceBridge.ts"),
    ],
    outdir: tempOutDir,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    plugins: [aliasAndStubPlugin],
    logLevel: "silent",
  });

  fractionalRank = await import(
    pathToFileURL(path.join(tempOutDir, "lib/fractionalRank.js")).href
  );
  localVector = await import(
    pathToFileURL(path.join(tempOutDir, "lib/localVector.js")).href
  );
  persistence = await import(
    pathToFileURL(path.join(tempOutDir, "lib/persistence.js")).href
  );
  appStoreModule = await import(
    pathToFileURL(path.join(tempOutDir, "store/useAppStore.js")).href
  );
  seedData = await import(
    pathToFileURL(path.join(tempOutDir, "mocks/seedData.js")).href
  );
  vaultBridge = await import(
    pathToFileURL(path.join(tempOutDir, "lib/vaultWorkspaceBridge.js")).href
  );
}

function makeFixturePage(overrides) {
  return {
    id: overrides.id ?? "page-1",
    parentId: overrides.parentId ?? null,
    isCardSubpage: overrides.isCardSubpage ?? false,
    spaceId: overrides.spaceId ?? "space-main",
    folderId: overrides.folderId ?? "folder-design",
    title: overrides.title ?? "Untitled",
    subtitle: overrides.subtitle ?? "",
    icon: overrides.icon ?? "📝",
    rank: overrides.rank ?? "a1",
    updatedAt: overrides.updatedAt ?? "刚刚",
    updatedAtMs: overrides.updatedAtMs ?? 1_700_000_000_000,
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

function makeFixtureBlock(overrides) {
  return {
    id: overrides.id ?? "blk-1",
    parentId: overrides.parentId ?? "page-1",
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

describe("fractionalRank.ts", () => {
  it("generates strictly ascending sequential ranks without trailing zeros", () => {
    const ranks = Array.from({ length: 220 }, (_, i) =>
      fractionalRank.generateRankAt(i)
    );

    for (let i = 0; i < ranks.length; i += 1) {
      assert.ok(ranks[i].length > 0, `rank at ${i} should be non-empty`);
      assert.notEqual(
        ranks[i].at(-1),
        "0",
        `rank ${ranks[i]} should not end with '0'`
      );
      if (i > 0) {
        assert.ok(
          ranks[i - 1] < ranks[i],
          `expected ${ranks[i - 1]} < ${ranks[i]} at index ${i}`
        );
      }
    }
  });

  it("handles 100-step consecutive front insertions strictly decreasing", () => {
    let head = fractionalRank.generateRankBetween(null, null);
    assert.equal(head, "a1");

    const seen = new Set([head]);
    for (let step = 0; step < 100; step += 1) {
      const inserted = fractionalRank.generateRankBetween(null, head);
      assert.ok(
        inserted < head,
        `step ${step}: expected front rank '${inserted}' < '${head}'`
      );
      assert.ok(!seen.has(inserted), `step ${step}: duplicate rank '${inserted}'`);
      seen.add(inserted);
      head = inserted;
    }
  });

  it("handles 100-step consecutive back insertions strictly increasing", () => {
    let tail = "a1";
    const seen = new Set([tail]);

    for (let step = 0; step < 100; step += 1) {
      const inserted = fractionalRank.generateRankBetween(tail, null);
      assert.ok(
        tail < inserted,
        `step ${step}: expected back rank '${tail}' < '${inserted}'`
      );
      assert.ok(!seen.has(inserted), `step ${step}: duplicate rank '${inserted}'`);
      seen.add(inserted);
      tail = inserted;
    }
  });

  it("handles 100-step consecutive interior midpoint insertions preserving strict order", () => {
    let left = "a1";
    let right = "a2";
    const seen = new Set([left, right]);

    for (let step = 0; step < 100; step += 1) {
      const mid = fractionalRank.generateRankBetween(left, right);
      assert.ok(
        left < mid && mid < right,
        `step ${step}: expected '${left}' < '${mid}' < '${right}'`
      );
      assert.ok(!seen.has(mid), `step ${step}: duplicate midpoint '${mid}'`);
      seen.add(mid);

      // Alternate narrowing left and right bounds to stress both bisection sides
      if (step % 2 === 0) {
        left = mid;
      } else {
        right = mid;
      }
    }
  });
});

describe("localVector.ts", () => {
  it("produces deterministic 256-dim L2-normalized embeddings and zero vector for empty text", () => {
    const v1 = localVector.embedText("macOS 原生毛玻璃设计", "SQLite 本地知识库");
    const v2 = localVector.embedText("macOS 原生毛玻璃设计", "SQLite 本地知识库");

    assert.equal(v1.length, localVector.VECTOR_DIM);
    assert.equal(localVector.VECTOR_DIM, 256);
    assert.deepEqual(Array.from(v1), Array.from(v2));

    let sumSq = 0;
    for (let i = 0; i < v1.length; i += 1) {
      sumSq += v1[i] * v1[i];
    }
    const norm = Math.sqrt(sumSq);
    assert.ok(
      Math.abs(norm - 1.0) < 1e-5,
      `expected unit L2 norm ~1.0, got ${norm}`
    );

    const emptyVec = localVector.embedText("   ", "!!! ---");
    const emptyNorm = Math.sqrt(
      Array.from(emptyVec).reduce((acc, x) => acc + x * x, 0)
    );
    assert.equal(emptyNorm, 0);
    assert.equal(localVector.cosineSimilarity(v1, emptyVec), 0);
  });

  it("ranks semantically related CJK + English notes far above unrelated notes", () => {
    const queryCjk = localVector.embedText("毛玻璃质感视觉设计", "毛玻璃质感视觉设计");
    const relevantCjk = localVector.embedText(
      "macOS 毛玻璃材质与视觉规范",
      "使用半透明毛玻璃背景和细腻边框营造原生质感"
    );
    const unrelatedCjk = localVector.embedText(
      "财务报销单据与发票归档",
      "季度差旅票据汇总及税务核算流程"
    );

    const simRelevantCjk = localVector.cosineSimilarity(queryCjk, relevantCjk);
    const simUnrelatedCjk = localVector.cosineSimilarity(queryCjk, unrelatedCjk);
    assert.ok(
      simRelevantCjk > 0.35 && simRelevantCjk > simUnrelatedCjk + 0.25,
      `expected CJK relevant (${simRelevantCjk}) >> unrelated (${simUnrelatedCjk})`
    );

    const queryEn = localVector.embedText("semantic vector searching", "semantic vector searching");
    const relevantEn = localVector.embedText(
      "Local Semantic Vector Search Engine",
      "Hybrid retrieval using cosine similarity and embeddings"
    );
    const unrelatedEn = localVector.embedText(
      "Italian Pasta Cooking Guide",
      "Boil salted water and simmer fresh tomato basil sauce"
    );

    const simRelevantEn = localVector.cosineSimilarity(queryEn, relevantEn);
    const simUnrelatedEn = localVector.cosineSimilarity(queryEn, unrelatedEn);
    assert.ok(
      simRelevantEn > 0.35 && simRelevantEn > simUnrelatedEn + 0.25,
      `expected English relevant (${simRelevantEn}) >> unrelated (${simUnrelatedEn})`
    );
  });

  it("fuses FTS and semantic ranks with RRF so dual-source matches outrank single-source hits", () => {
    const fused = localVector.fuseReciprocalRank(
      ["doc-fts-only", "doc-both", "doc-fts-2"],
      [
        { id: "doc-sem-only", similarity: 0.78 },
        { id: "doc-both", similarity: 0.74 },
      ],
      60
    );

    assert.equal(fused[0].id, "doc-both");
    assert.equal(fused[0].matchSource, "hybrid");
    assert.ok(fused[0].rrfScore > fused[1].rrfScore);

    const semOnly = fused.find((x) => x.id === "doc-sem-only");
    const ftsOnly = fused.find((x) => x.id === "doc-fts-only");
    assert.equal(semOnly.matchSource, "semantic");
    assert.equal(ftsOnly.matchSource, "fts");
  });

  it("executes Hybrid, FTS, and Semantic search with space scoping and trash exclusion", () => {
    const spaces = [
      {
        id: "space-main",
        name: "个人知识库",
        badge: "主空间",
        accentGradient: "",
        roleLabel: "Local",
      },
      {
        id: "space-work",
        name: "工作空间",
        badge: "团队",
        accentGradient: "",
        roleLabel: "Work",
      },
    ];
    const folders = [
      {
        id: "folder-design",
        spaceId: "space-main",
        parentId: null,
        name: "设计规范",
        icon: "Layers",
        accentColor: "#3B82F6",
      },
    ];
    const docs = [
      makeFixturePage({
        id: "page-vibrancy",
        spaceId: "space-main",
        folderId: "folder-design",
        title: "macOS 毛玻璃视觉规范",
        subtitle: "原生 Vibrancy 窗口与弹簧动效参数",
        blocks: [
          makeFixtureBlock({
            id: "blk-spring",
            parentId: "page-vibrancy",
            type: "text",
            text: "Framer Motion 物理弹簧动画采用 stiffness 350 damping 30 呈现细腻手感。",
          }),
        ],
      }),
      makeFixturePage({
        id: "page-rag",
        spaceId: "space-work",
        folderId: null,
        title: "SQLite Vector RAG Architecture",
        subtitle: "Hybrid FTS5 and 256-dim local embeddings",
        blocks: [
          makeFixtureBlock({
            id: "blk-rrf",
            parentId: "page-rag",
            type: "callout",
            text: "Reciprocal Rank Fusion combines lexical precision with semantic vector recall.",
          }),
        ],
      }),
      makeFixturePage({
        id: "page-trashed",
        spaceId: "space-main",
        trashed: true,
        title: "毛玻璃废弃草稿",
        subtitle: "不应出现在任何搜索结果中",
      }),
    ];

    // Semantic query that doesn't match all exact tokens in FTS still recalls page-vibrancy
    const semRes = localVector.runLocalHybridSearch({
      query: "毛玻璃材质与视觉",
      mode: "semantic",
      documents: docs,
      spaces,
      folders,
    });
    assert.ok(semRes.hits.length > 0);
    assert.equal(semRes.hits[0].pageId, "page-vibrancy");
    assert.equal(semRes.hits[0].matchSource, "semantic");
    assert.ok(
      semRes.hits.every((h) => h.pageId !== "page-trashed"),
      "trashed pages must be excluded"
    );

    // Hybrid search ranks dual-hit page first and returns vector index counts
    const hybridRes = localVector.runLocalHybridSearch({
      query: "Vector RAG",
      mode: "hybrid",
      documents: docs,
      spaces,
      folders,
    });
    assert.equal(hybridRes.mode, "hybrid");
    assert.ok(hybridRes.indexedVectors > 0);
    assert.equal(hybridRes.hits[0].pageId, "page-rag");
    assert.equal(hybridRes.hits[0].matchSource, "hybrid");

    // Space-scoped FTS search filters out other spaces
    const scopedFts = localVector.runLocalHybridSearch({
      query: "Vector",
      spaceId: "space-main",
      mode: "fts",
      documents: docs,
      spaces,
      folders,
    });
    assert.equal(scopedFts.hits.length, 0);

    // Vector index status reflects active non-trashed blocks
    const status = localVector.computeVectorIndexStatusFromDocuments(docs, true);
    assert.equal(status.dimensions, 256);
    assert.equal(status.modelName, "xt-local-hash-v1");
    assert.equal(status.totalActiveBlocks, 4);
    assert.equal(status.indexedVectors, 4);
    assert.equal(status.coveragePercent, 100);
  });
});

describe("persistence.ts pure Markdown helpers", () => {
  it("serializes structured DocumentPage blocks into clean Markdown", () => {
    const doc = makeFixturePage({
      id: "page-md",
      title: "产品架构笔记",
      subtitle: "本地优先与 Agent-Native",
      blocks: [
        makeFixtureBlock({
          id: "b1",
          parentId: "page-md",
          type: "heading",
          rank: "a1",
          text: "核心模块",
          style: { hierarchy: "subtitle" },
        }),
        makeFixtureBlock({
          id: "b2",
          parentId: "page-md",
          type: "todo",
          rank: "a2",
          text: "完成向量检索",
          content: { checked: true },
        }),
        makeFixtureBlock({
          id: "b3",
          parentId: "page-md",
          type: "todo",
          rank: "a3",
          text: "打包 macOS 应用",
          content: { checked: false },
        }),
        makeFixtureBlock({
          id: "b4",
          parentId: "page-md",
          type: "numbered",
          rank: "a4",
          text: "第一步",
        }),
        makeFixtureBlock({
          id: "b5",
          parentId: "page-md",
          type: "numbered",
          rank: "a5",
          text: "第二步",
        }),
        makeFixtureBlock({
          id: "b6",
          parentId: "page-md",
          type: "code",
          rank: "a6",
          text: "const x = 42;",
          content: { language: "ts" },
        }),
        makeFixtureBlock({
          id: "b7",
          parentId: "page-md",
          type: "divider",
          rank: "a7",
          text: "",
        }),
        makeFixtureBlock({
          id: "b8",
          parentId: "page-md",
          type: "image",
          rank: "a8",
          text: "",
          content: {
            imageAlt: "架构图",
            imageSrc: "https://example.com/arch.png",
          },
        }),
      ],
    });

    const md = persistence.serializeDocumentToMarkdown(doc);
    assert.ok(md.startsWith("# 产品架构笔记\n\n> 本地优先与 Agent-Native"));
    assert.ok(md.includes("## 核心模块"));
    assert.ok(md.includes("- [x] 完成向量检索"));
    assert.ok(md.includes("- [ ] 打包 macOS 应用"));
    assert.ok(md.includes("1. 第一步\n2. 第二步"));
    assert.ok(md.includes("```ts\nconst x = 42;\n```"));
    assert.ok(md.includes("\n---\n"));
    assert.ok(md.includes("![架构图](https://example.com/arch.png)"));
  });

  it("parses Markdown into ordered local Blocks and round-trips key structures", () => {
    const sampleMd = [
      "# 一级标题",
      "## 二级标题",
      "### 三级标题",
      "",
      "- [x] 已完成任务",
      "- [ ] 待办任务",
      "- 普通列表项",
      "1. 编号条目 A",
      "2. 编号条目 B",
      "> 关键引用说明",
      "---",
      "```rust",
      "fn main() {",
      '    println!("hello");',
      "}",
      "```",
      "![封面](https://example.com/cover.png)",
      "最后一段正文说明。",
    ].join("\n");

    const blocks = persistence.parseMarkdownToLocalBlocks("page-import", sampleMd);

    assert.equal(blocks.length, 13);
    assert.equal(blocks[0].type, "heading");
    assert.equal(blocks[0].style.hierarchy, "title");
    assert.equal(blocks[1].type, "heading");
    assert.equal(blocks[1].style.hierarchy, "subtitle");
    assert.equal(blocks[2].type, "heading");
    assert.equal(blocks[2].style.hierarchy, "heading");

    assert.equal(blocks[3].type, "todo");
    assert.equal(blocks[3].content.checked, true);
    assert.equal(blocks[4].type, "todo");
    assert.equal(blocks[4].content.checked, false);

    assert.equal(blocks[5].type, "bullet");
    assert.equal(blocks[6].type, "numbered");
    assert.equal(blocks[7].type, "numbered");
    assert.equal(blocks[8].type, "quote");
    assert.equal(blocks[9].type, "divider");

    assert.equal(blocks[10].type, "code");
    assert.equal(blocks[10].content.language, "rust");
    assert.ok(blocks[10].content.text.includes('println!("hello");'));

    assert.equal(blocks[11].type, "image");
    assert.equal(blocks[11].content.imageSrc, "https://example.com/cover.png");
    assert.equal(blocks[12].type, "text");
    assert.equal(blocks[12].content.text, "最后一段正文说明。");

    // Verify all parsed blocks belong to the target page and have strictly increasing ranks
    for (let i = 0; i < blocks.length; i += 1) {
      assert.equal(blocks[i].parentId, "page-import");
      if (i > 0) {
        assert.ok(blocks[i - 1].rank < blocks[i].rank);
      }
    }

    // Empty Markdown falls back to a single empty text block
    const emptyBlocks = persistence.parseMarkdownToLocalBlocks("page-empty", "   \n\n  ");
    assert.equal(emptyBlocks.length, 1);
    assert.equal(emptyBlocks[0].type, "text");
    assert.equal(emptyBlocks[0].content.text, "");
  });

  it("round-trips extended M2 Markdown blocks, inline marks, HTML XSS escaping, and hydration style preservation", () => {
    const richMd = [
      "+ Toggle header item",
      "- Bullet item",
      "- [-] Cancelled task",
      "",
      "| Col A | Col B |",
      "| :--- | ---: |",
      "| One | 42 |",
      "",
      "```mermaid",
      "graph TD",
      "  A-->B",
      "```",
      "",
      "$$",
      "a^2 + b^2 = c^2",
      "$$",
      "",
      "===",
      "..-",
      "[📎 spec.pdf](asset://asset-99)",
      "Text with <u>underline</u>, ==highlight==, <span style=\"color:#0087FF\">blue</span>",
    ].join("\n");

    const parsed = persistence.parseMarkdownToLocalBlocks("page-rich", richMd);
    assert.equal(parsed[0].type, "toggle");
    assert.equal(parsed[0].style.toggleOpen, true);
    assert.equal(parsed[1].type, "bullet");
    assert.equal(parsed[2].type, "todo");
    assert.equal(parsed[2].style.todoState, "cancelled");
    assert.equal(parsed[2].content.checked, false);

    assert.equal(parsed[3].type, "table");
    assert.equal(parsed[3].style.tableData.hasHeaderRow, true);
    assert.equal(parsed[3].style.tableData.alternatingRows, true);
    assert.equal(parsed[3].style.tableData.rows[1][1].align, "right");

    assert.equal(parsed[4].type, "mermaid");
    assert.equal(parsed[5].type, "equation");
    assert.equal(parsed[5].content.text, "a^2 + b^2 = c^2");
    assert.equal(parsed[6].type, "pagebreak");
    assert.equal(parsed[7].type, "divider");
    assert.equal(parsed[7].style.lineWeight, "extralight");
    assert.equal(parsed[8].type, "file");
    assert.equal(parsed[8].style.assetId, "asset-99");
    assert.equal(parsed[8].style.fileName, "spec.pdf");

    const serialized = persistence.serializeDocumentToMarkdown(
      makeFixturePage({
        id: "page-rich",
        title: "Rich Export",
        blocks: parsed,
      })
    );
    assert.ok(serialized.includes("+ Toggle header item"));
    assert.ok(serialized.includes("- [-] Cancelled task"));
    assert.ok(serialized.includes("| One | 42 |"));
    assert.ok(serialized.includes("```mermaid"));
    assert.ok(serialized.includes("$$\na^2 + b^2 = c^2\n$$"));
    assert.ok(serialized.includes("==="));
    assert.ok(serialized.includes("..-"));
    assert.ok(serialized.includes("[📎 spec.pdf](asset://asset-99)"));
    assert.ok(serialized.includes("<u>underline</u>"));
    assert.ok(serialized.includes("==highlight=="));
    assert.ok(serialized.includes("<span style=\"color:#0087FF\">blue</span>"));

    // HTML export escapes dangerous scripts/URLs
    const xssDoc = makeFixturePage({
      id: "page-xss",
      title: "Title <script>alert(1)</script>",
      blocks: [
        makeFixtureBlock({
          id: "bx1",
          type: "text",
          text: "xss",
          content: {
            text: "xss",
            inlineContent: [
              {
                type: "text",
                text: "xss",
                marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
              },
            ],
          },
        }),
      ],
    });
    const htmlExport = persistence.serializeDocumentToHtml(xssDoc);
    assert.ok(!htmlExport.content.includes("<script>"));
    assert.ok(!htmlExport.content.includes("javascript:alert(1)"));
    assert.ok(htmlExport.content.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

    // Hydration preserves extended BlockStyleConfig & PageStyleConfig fields
    const hydrated = persistence.hydrateWorkspaceDocuments({
      dbPath: ":memory:",
      spaces: [],
      folders: [],
      blocks: [
        {
          id: "pg-1",
          parentId: null,
          spaceId: "space-personal",
          folderId: null,
          type: "page",
          rank: "a1",
          createdAt: 1,
          updatedAt: 2,
          isDeleted: false,
          content: { title: "Hydrated", text: "Hydrated" },
          style: {
            hierarchy: "title",
            decoration: "none",
            align: "left",
            listStyle: "none",
            color: "default",
            pageStyle: {
              fontFamily: "rounded",
              backdrop: "default",
              pageWidth: "wide",
              showCoverBand: true,
              showSubtitleMeta: true,
              blockSpacing: "dynamic",
            },
          },
        },
        {
          id: "blk-h1",
          parentId: "pg-1",
          spaceId: "space-personal",
          folderId: null,
          type: "todo",
          rank: "a1",
          createdAt: 1,
          updatedAt: 2,
          isDeleted: false,
          content: { text: "Schedule check", checked: false },
          style: {
            hierarchy: "body",
            decoration: "none",
            align: "left",
            listStyle: "todo",
            color: "default",
            todoState: "cancelled",
            scheduleDate: "2026-11-27",
            deadlineDate: "2026-11-30",
            lineWeight: "strong",
            cardLayout: "wide",
            blockSpacing: "dynamic",
            toggleOpen: false,
            tableData: {
              rows: [[{ text: "A", align: "left" }]],
              hasHeaderRow: true,
              hasHeaderColumn: false,
              stripedRows: true,
            },
          },
        },
      ],
    });
    assert.equal(hydrated[0].pageStyle.fontFamily, "rounded");
    assert.equal(hydrated[0].pageStyle.blockSpacing, "dynamic");
    assert.equal(hydrated[0].blocks[0].style.todoState, "cancelled");
    assert.equal(hydrated[0].blocks[0].style.scheduleDate, "2026-11-27");
    assert.equal(hydrated[0].blocks[0].style.deadlineDate, "2026-11-30");
    assert.equal(hydrated[0].blocks[0].style.cardLayout, "wide");
    assert.equal(hydrated[0].blocks[0].style.tableData.alternatingRows, true);
  });
});

describe("persistence.ts local TagRules, Tasks & Backlinks queries", () => {
  it("enforces Craft TagRules and excludes trashed documents/ancestors in Tasks, Tags, and Backlinks", () => {
    const tagsFromText = persistence.extractValidTagsFromText(
      "Plan #work/design and #roadmap but ignore #fff #0087FF #123 #a/b/c `ignore #codeTag` https://example.com/#section"
    );
    assert.deepEqual(tagsFromText, ["work/design", "roadmap"]);

    const docs = [
      makeFixturePage({
        id: "pg-active",
        spaceId: "space-personal",
        folderId: "folder-arch",
        title: "Active Spec",
        blocks: [
          makeFixtureBlock({
            id: "blk-todo-1",
            parentId: "pg-active",
            type: "todo",
            text: "Ship M2 #work/design",
            content: { checked: false },
            style: {
              listStyle: "todo",
              todoState: "cancelled",
              scheduleDate: "2026-11-27",
              deadlineDate: "2026-11-28",
            },
          }),
          makeFixtureBlock({
            id: "blk-ref-1",
            parentId: "pg-active",
            type: "text",
            text: "See [[pg-target]] and craft://block/blk-target",
          }),
        ],
      }),
      makeFixturePage({
        id: "pg-target",
        spaceId: "space-personal",
        title: "Target Page",
        blocks: [
          makeFixtureBlock({
            id: "blk-target",
            parentId: "pg-target",
            type: "text",
            text: "Target detail",
          }),
        ],
      }),
      makeFixturePage({
        id: "pg-trashed-root",
        spaceId: "space-personal",
        trashed: true,
        title: "Trashed Root",
        blocks: [
          makeFixtureBlock({
            id: "blk-trashed-todo",
            parentId: "pg-trashed-root",
            type: "todo",
            text: "Hidden todo #secret",
          }),
        ],
      }),
      makeFixturePage({
        id: "card-under-trashed",
        parentId: "pg-trashed-root",
        isCardSubpage: true,
        spaceId: "space-personal",
        trashed: false,
        title: "Nested Card Under Trashed Parent",
        blocks: [
          makeFixtureBlock({
            id: "blk-nested-trashed-todo",
            parentId: "card-under-trashed",
            type: "todo",
            text: "Ancestor-trashed todo #hiddenTag [[pg-target]]",
          }),
        ],
      }),
    ];

    const tasks = persistence.queryLocalTasks(docs, "space-personal");
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].blockId, "blk-todo-1");
    assert.equal(tasks[0].todoState, "cancelled");
    assert.equal(tasks[0].folderId, "folder-arch");
    assert.equal(tasks[0].scheduleDate, "2026-11-27");

    const tags = persistence.queryLocalTags(docs, "space-personal");
    assert.equal(tags.length, 1);
    assert.equal(tags[0].tag, "work/design");
    assert.equal(tags[0].parentTag, "work");

    const pageBacklinks = persistence.queryLocalBacklinks(docs, "pg-target");
    assert.equal(pageBacklinks.length, 1);
    assert.equal(pageBacklinks[0].sourceBlockId, "blk-ref-1");

    const blockBacklinks = persistence.queryLocalBacklinks(docs, "blk-target");
    assert.equal(blockBacklinks.length, 1);
    assert.equal(blockBacklinks[0].linkType, "deeplink");
  });
});

describe("useAppStore.ts M2 state, settings, tabs, unsorted & Trash guards", () => {
  it("hydrates & updates settings, inherits defaults on new docs, manages tabs/focus/sidebarSection, and filters Unsorted docs", async () => {
    const store = appStoreModule.useAppStore;
    assert.ok(seedData.INITIAL_TEMPLATES.length >= 7);

    await store.getState().updateAppSettings({
      theme: "dark",
      defaultFont: "rounded",
      defaultPageWidth: "wide",
      blockSpacing: "dynamic",
    });
    assert.equal(store.getState().theme, "dark");
    assert.equal(store.getState().appSettings.defaultFont, "rounded");

    // createNewDocument inherits defaultFont, defaultPageWidth, blockSpacing
    const prevCount = store.getState().documents.length;
    store.getState().createNewDocument();
    const createdDoc = store.getState().documents[0];
    assert.equal(store.getState().documents.length, prevCount + 1);
    assert.equal(createdDoc.pageStyle.fontFamily, "rounded");
    assert.equal(createdDoc.pageStyle.pageWidth, "wide");
    assert.equal(createdDoc.pageStyle.blockSpacing, "dynamic");

    // Tabs: openTab, switchTab, closeTab, reopenClosedTab
    const firstTabId = store.getState().activeTabId;
    const secondTabId = store.getState().openTab({
      docId: "doc-craft-architecture",
      title: "Arch Tab",
    });
    assert.notEqual(secondTabId, firstTabId);
    assert.equal(store.getState().activeTabId, secondTabId);
    assert.equal(store.getState().activeDocumentId, "doc-craft-architecture");

    store.getState().switchTab(firstTabId);
    assert.equal(store.getState().activeTabId, firstTabId);

    store.getState().closeTab(secondTabId);
    assert.equal(
      store.getState().tabs.some((t) => t.id === secondTabId),
      false
    );
    assert.equal(store.getState().closedTabs[0].id, secondTabId);

    store.getState().reopenClosedTab();
    assert.equal(store.getState().activeTabId, secondTabId);

    // focusMode & activeSidebarSection <-> sidebarSelection sync
    store.getState().toggleFocusMode();
    assert.equal(store.getState().focusMode, true);
    store.getState().setFocusMode(false);
    assert.equal(store.getState().focusMode, false);

    store.getState().setActiveSidebarSection("tasks");
    assert.equal(store.getState().activeSidebarSection, "tasks");
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "quick",
      key: "tasks",
    });

    store.getState().selectSidebarItem({ kind: "quick", key: "unsorted" });
    assert.equal(store.getState().activeSidebarSection, "unsorted");

    // selectUnsortedRootDocuments excludes filed docs, card subpages, and trashed docs
    const unsorted = appStoreModule.selectUnsortedRootDocuments(
      store.getState().documents,
      "space-personal"
    );
    assert.ok(unsorted.some((d) => d.id === "doc-unsorted-inbox"));
    assert.ok(unsorted.every((d) => d.folderId === null && !d.trashed && !d.isCardSubpage));

    // Template creation & builtin deletion guard
    const cannotDelete = await store.getState().deleteTemplate("tpl-daily-note");
    assert.equal(cannotDelete, false);
    const tplPageId = await store.getState().createPageFromTemplate("tpl-technical-spec", {
      spaceId: "space-personal",
      title: "My Spec Title",
    });
    assert.ok(tplPageId);
    const tplPage = store.getState().documents.find((d) => d.id === tplPageId);
    assert.equal(tplPage.title, "My Spec Title");
    assert.equal(tplPage.pageStyle.fontFamily, "rounded");
  });

  it("enforces Trash read-only guards on trashed docs and nested cards while allowing restore", async () => {
    const store = appStoreModule.useAppStore;
    const trashedDocId = "doc-legacy-draft";
    const nestedCardId = "card-nested-under-trashed";

    // Seed a nested Card subpage under the trashed root doc (whose own `trashed` flag may be false)
    store.setState((st) => ({
      documents: [
        ...st.documents,
        makeFixturePage({
          id: nestedCardId,
          parentId: trashedDocId,
          isCardSubpage: true,
          spaceId: "space-personal",
          trashed: false,
          title: "Nested Card",
          blocks: [
            makeFixtureBlock({
              id: "blk-nested-1",
              parentId: nestedCardId,
              type: "todo",
              text: "Original task",
              content: { checked: false },
            }),
          ],
        }),
      ],
    }));

    assert.equal(
      appStoreModule.isDocumentOrAncestorTrashed(
        store.getState().documents,
        trashedDocId
      ),
      true
    );
    assert.equal(
      appStoreModule.isDocumentOrAncestorTrashed(
        store.getState().documents,
        nestedCardId
      ),
      true
    );

    const beforeDoc = store
      .getState()
      .documents.find((d) => d.id === trashedDocId);
    const beforeTitle = beforeDoc.title;

    store.getState().updateDocumentMeta(trashedDocId, { title: "Mutated" });
    store.getState().syncDocumentBlocks(trashedDocId, []);
    store.getState().updatePageStyle(trashedDocId, { pageWidth: "wide" });
    store.getState().toggleDocumentStar(trashedDocId);
    await store
      .getState()
      .moveDocumentToFolder(trashedDocId, "folder-architecture");

    // Nested card under trashed parent is ALSO blocked
    store.getState().toggleBlockTodo(nestedCardId, "blk-nested-1");
    store
      .getState()
      .updateBlockStyle(nestedCardId, "blk-nested-1", { color: "rose" });

    const afterDoc = store
      .getState()
      .documents.find((d) => d.id === trashedDocId);
    const afterNested = store
      .getState()
      .documents.find((d) => d.id === nestedCardId);

    assert.equal(afterDoc.title, beforeTitle);
    assert.equal(afterDoc.blocks.length, beforeDoc.blocks.length);
    assert.equal(afterDoc.starred, false);
    assert.equal(afterDoc.folderId, null);
    assert.equal(afterNested.blocks[0].content.checked, false);
    assert.equal(afterNested.blocks[0].style.color, "default");

    // Restore via toggleDocumentTrash succeeds and unlocks editing
    store.getState().toggleDocumentTrash(trashedDocId);
    assert.equal(
      appStoreModule.isDocumentOrAncestorTrashed(
        store.getState().documents,
        trashedDocId
      ),
      false
    );
    assert.equal(
      appStoreModule.isDocumentOrAncestorTrashed(
        store.getState().documents,
        nestedCardId
      ),
      false
    );

    store.getState().updateDocumentMeta(trashedDocId, { title: "Restored Title" });
    assert.equal(
      store.getState().documents.find((d) => d.id === trashedDocId).title,
      "Restored Title"
    );
  });

  it("blocks HTML/CSS XSS in serializeDocumentToHtml, enforces Markdown parser parity, and validates base64/TagRules", () => {
    // 1. Escaped pipes & escaped backslashes in GFM table cells + 2-dash alignment separators
    const tblMd = [
      "| Col1 | Col2 |",
      "| :-- | --: |",
      "| a \\| b | c |",
    ].join("\n");
    const tblBlocks = persistence.parseMarkdownToLocalBlocks("pg-tbl", tblMd);
    assert.equal(tblBlocks.length, 1);
    assert.equal(tblBlocks[0].type, "table");
    assert.equal(tblBlocks[0].style.tableData.hasHeaderRow, true);
    assert.equal(tblBlocks[0].style.tableData.rows[1].length, 2);
    assert.equal(tblBlocks[0].style.tableData.rows[1][0].text, "a | b");
    assert.equal(tblBlocks[0].style.tableData.rows[1][1].text, "c");
    assert.equal(tblBlocks[0].style.tableData.rows[1][1].align, "right");

    const doubleBsTblMd = [
      "| Col1 | Col2 |",
      "| :--- | ---: |",
      "| a \\\\| b | c |",
    ].join("\n");
    const doubleBsTblBlocks = persistence.parseMarkdownToLocalBlocks(
      "pg-tbl-bs",
      doubleBsTblMd
    );
    assert.equal(doubleBsTblBlocks.length, 1);
    assert.equal(doubleBsTblBlocks[0].style.tableData.rows[1].length, 3);
    assert.equal(doubleBsTblBlocks[0].style.tableData.rows[1][0].text, "a \\");
    assert.equal(doubleBsTblBlocks[0].style.tableData.rows[1][1].text, "b");
    assert.equal(doubleBsTblBlocks[0].style.tableData.rows[1][2].text, "c");

    const twoDashTblBlocks = persistence.parseMarkdownToLocalBlocks(
      "pg-tbl-2dash",
      "| A | B |\n| -- | -- |\n| 1 | 2 |"
    );
    assert.equal(twoDashTblBlocks.length, 1);
    assert.equal(twoDashTblBlocks[0].style.tableData.hasHeaderRow, true);
    assert.equal(twoDashTblBlocks[0].style.tableData.rows.length, 2);

    // 2. ***bolditalic***, ::highlight::, std::fmt::Debug, empty tasks, and image caption
    const parityMd = [
      "***bolditalic*** and ::highlight:: and std::fmt::Debug",
      "- [ ]",
      "- [x]",
      "- [-]",
      "+ [ ]",
      "+ [x]",
      "+ [-]",
      '![alt](https://example.com/a.png "cap")',
    ].join("\n");
    const parityBlocks = persistence.parseMarkdownToLocalBlocks("pg-parity", parityMd);
    const inline = parityBlocks[0].content.inlineContent;
    assert.ok(
      inline.some(
        (n) =>
          n.text === "bolditalic" &&
          n.marks?.some((m) => m.type === "bold") &&
          n.marks?.some((m) => m.type === "italic")
      )
    );
    assert.ok(
      inline.some(
        (n) =>
          n.text === "highlight" &&
          n.marks?.some((m) => m.type === "highlight")
      )
    );
    assert.ok(parityBlocks[0].content.text.includes("std::fmt::Debug"));
    for (let idx = 1; idx <= 6; idx += 1) {
      assert.equal(parityBlocks[idx].type, "todo");
      assert.equal(parityBlocks[idx].content.text, "");
    }
    assert.equal(parityBlocks[1].style.todoState, "open");
    assert.equal(parityBlocks[2].style.todoState, "done");
    assert.equal(parityBlocks[3].style.todoState, "cancelled");
    assert.equal(parityBlocks[4].style.todoState, "open");
    assert.equal(parityBlocks[5].style.todoState, "done");
    assert.equal(parityBlocks[6].style.todoState, "cancelled");
    assert.equal(parityBlocks[7].type, "image");
    assert.equal(parityBlocks[7].content.imageSrc, "https://example.com/a.png");
    assert.equal(parityBlocks[7].content.imageCaption, "cap");

    // 3. HTML XSS guards: table align injection, CSS expression(), and data:image/svg+xml in <a>
    const xssParsed = persistence.parseMarkdownToLocalBlocks(
      "pg-css-xss",
      '<span style="color:expression(alert(1))">xss</span> <mark style="background-color:expression(alert(1))">hl</mark>'
    );
    const xssHtmlDoc = makeFixturePage({
      id: "pg-css-xss",
      title: "XSS Guards",
      blocks: [
        ...xssParsed,
        makeFixtureBlock({
          id: "b-direct-css-xss",
          type: "text",
          text: "direct",
          content: {
            text: "direct",
            inlineContent: [
              {
                type: "text",
                text: "direct",
                marks: [
                  {
                    type: "textStyle",
                    attrs: { color: "expression(alert(2))" },
                  },
                  {
                    type: "highlight",
                    attrs: { color: "url(javascript:alert(3))" },
                  },
                ],
              },
            ],
          },
        }),
        makeFixtureBlock({
          id: "b-tbl-xss",
          type: "table",
          style: {
            tableData: {
              rows: [
                [
                  {
                    text: "cell",
                    align: 'left" onclick="alert(1)',
                  },
                ],
              ],
              hasHeaderRow: true,
              hasHeaderColumn: false,
              alternatingRows: true,
            },
          },
        }),
        makeFixtureBlock({
          id: "b-svg-href",
          type: "text",
          text: "svg",
          content: {
            text: "svg",
            inlineContent: [
              {
                type: "text",
                text: "svg",
                marks: [
                  {
                    type: "link",
                    attrs: { href: "data:image/svg+xml,<svg onload=alert(1)>" },
                  },
                ],
              },
            ],
          },
        }),
        makeFixtureBlock({
          id: "b-png-img",
          type: "image",
          content: {
            text: "png",
            imageAlt: "png",
            imageSrc: "data:image/png;base64,iVBORw0KGgo=",
          },
        }),
      ],
    });
    const htmlOut = persistence.serializeDocumentToHtml(xssHtmlDoc);
    assert.ok(!htmlOut.content.includes('<span style="color:expression'));
    assert.ok(!htmlOut.content.includes("background-color:expression"));
    assert.ok(!htmlOut.content.includes("expression(alert(2))"));
    assert.ok(!htmlOut.content.includes("url(javascript:alert(3))"));
    assert.ok(
      htmlOut.content.includes(
        "&lt;span style=&quot;color:expression(alert(1))&quot;&gt;xss&lt;/span&gt;"
      )
    );
    assert.ok(!htmlOut.content.includes('onclick="alert(1)"'));
    assert.ok(htmlOut.content.includes('<th style="text-align:left">cell</th>'));
    assert.ok(!htmlOut.content.includes("data:image/svg+xml"));
    assert.ok(htmlOut.content.includes('src="data:image/png;base64,iVBORw0KGgo="'));

    // 4. saveLocalAssetFallback Data URL params + strict base64 validation
    const savedAsset = persistence.saveLocalAssetFallback({
      spaceId: "space-personal",
      filename: "hello.txt",
      mimeType: "text/plain",
      base64Data: "data:text/plain;charset=utf-8;base64,SGVsbG8=",
    });
    const readBack = persistence.readLocalAssetFallback(savedAsset.id);
    assert.equal(readBack.base64Data, "SGVsbG8=");
    assert.equal(readBack.byteSize, 5);
    assert.throws(() =>
      persistence.saveLocalAssetFallback({
        spaceId: "space-personal",
        filename: "bad.bin",
        mimeType: "application/octet-stream",
        base64Data: "!!!not_base64!!!",
      })
    );
    assert.throws(() =>
      persistence.saveLocalAssetFallback({
        spaceId: "space-personal",
        filename: "badpad.bin",
        mimeType: "application/octet-stream",
        base64Data: "AA=A",
      })
    );
    assert.throws(
      () =>
        persistence.saveLocalAssetFallback({
          spaceId: "space-personal",
          filename: "empty.bin",
          mimeType: "application/octet-stream",
          base64Data: "",
        }),
      /Invalid base64 payload/
    );
    const largeValidB64 = "A".repeat(8 * 1024 * 1024);
    const largeAsset = persistence.saveLocalAssetFallback({
      spaceId: "space-personal",
      filename: "large-6mib.bin",
      mimeType: "application/octet-stream",
      base64Data: largeValidB64,
    });
    assert.equal(largeAsset.byteSize, (8 * 1024 * 1024 * 3) / 4);
    assert.throws(
      () =>
        persistence.saveLocalAssetFallback({
          spaceId: "space-personal",
          filename: "too-big.bin",
          mimeType: "application/octet-stream",
          base64Data: "A".repeat(28 * 1024 * 1024),
        }),
      /Asset exceeds 20 MiB limit/
    );

    // 5. Craft TagRules: reject #- / #_ and allow **#boldtag**
    assert.deepEqual(persistence.extractValidTagsFromText("#- #_ #---"), []);
    assert.deepEqual(
      persistence.extractValidTagsFromText("**#boldtag** ~~#striketag~~"),
      ["boldtag", "striketag"]
    );
  });

  it("enforces strict !isTauriRuntime() localStorage gating and tab lifecycle / template invariants", async () => {
    const store = appStoreModule.useAppStore;

    // 1. Strict !isTauriRuntime() localStorage gating
    const hadWindow = "window" in globalThis;
    const prevWindow = globalThis.window;
    let storageAccesses = 0;
    const throwingSpyStorage = {
      getItem() {
        storageAccesses += 1;
        throw new Error("localStorage must not be read in Tauri runtime");
      },
      setItem() {
        storageAccesses += 1;
        throw new Error("localStorage must not be written in Tauri runtime");
      },
      removeItem() {
        storageAccesses += 1;
      },
      clear() {
        storageAccesses += 1;
      },
      key() {
        return null;
      },
      length: 0,
    };

    try {
      globalThis.window = {
        __TAURI_INTERNALS__: {},
        localStorage: throwingSpyStorage,
      };
      const loaded = persistence.loadAppSettingsFallback();
      assert.equal(loaded.theme, persistence.DEFAULT_APP_SETTINGS.theme);
      persistence.saveAppSettingsFallback(persistence.DEFAULT_APP_SETTINGS);
      store.getState().setTheme("light");
      await store.getState().updateAppSettings({ defaultFont: "sans" });
      assert.equal(storageAccesses, 0);
    } finally {
      if (hadWindow) {
        globalThis.window = prevWindow;
      } else {
        delete globalThis.window;
      }
    }

    // 2. openTab deduplication & non-document sidebarSection title derivation
    const tabA = store.getState().openTab({
      docId: "doc-craft-architecture",
      title: "Arch",
    });
    const countBeforeDup = store.getState().tabs.length;
    const tabADup = store.getState().openTab({
      docId: "doc-craft-architecture",
      title: "Arch Refreshed",
    });
    assert.equal(tabADup, tabA);
    assert.equal(store.getState().tabs.length, countBeforeDup);

    const tasksTabId = store.getState().openTab({
      viewMode: "grid",
      sidebarSection: "tasks",
      docId: null,
    });
    const tasksTab = store.getState().tabs.find((t) => t.id === tasksTabId);
    assert.equal(tasksTab.docId, null);
    assert.equal(tasksTab.title, "Tasks");

    // 3. createNewDocument creates a tab even when tabs was empty
    const currentTabIds = store.getState().tabs.map((t) => t.id);
    for (const id of currentTabIds) {
      store.getState().closeTab(id);
    }
    assert.equal(store.getState().tabs.length, 0);
    assert.equal(store.getState().activeTabId, null);

    store.getState().createNewDocument();
    assert.equal(store.getState().tabs.length, 1);
    assert.ok(store.getState().activeTabId);
    const createdDocId = store.getState().activeDocumentId;
    assert.ok(createdDocId);

    // 4. permanentlyDeleteDocument prunes open tabs and closedTabs
    const extraTabId = store.getState().openTab({ docId: "doc-unsorted-inbox" });
    store.getState().closeTab(extraTabId);
    assert.ok(
      store.getState().closedTabs.some((t) => t.docId === "doc-unsorted-inbox")
    );
    await store.getState().permanentlyDeleteDocument("doc-unsorted-inbox");
    assert.equal(
      store.getState().tabs.some((t) => t.docId === "doc-unsorted-inbox"),
      false
    );
    assert.equal(
      store.getState().closedTabs.some((t) => t.docId === "doc-unsorted-inbox"),
      false
    );

    await store.getState().permanentlyDeleteDocument(createdDocId);
    assert.equal(
      store.getState().tabs.some((t) => t.docId === createdDocId),
      false
    );

    // 5. createPageFromTemplate browser fallback strips redundant leading # title & updates tabs/history
    const historyLenBefore = store.getState().history.length;
    const tplDocId = await store.getState().createPageFromTemplate("tpl-meeting-notes", {
      spaceId: "space-personal",
      title: "Weekly Sync 42",
    });
    assert.ok(tplDocId);
    const tplDoc = store.getState().documents.find((d) => d.id === tplDocId);
    assert.equal(tplDoc.title, "Weekly Sync 42");
    assert.notEqual(tplDoc.blocks[0].content.text, "Weekly Sync 42");
    assert.ok(store.getState().tabs.some((t) => t.docId === tplDocId));
    assert.ok(store.getState().history.length >= historyLenBefore + 1);

    // 6. importMarkdownDocument, openSearchResult & ensureTodayDailyNote keep tabs synced (both with open tab & tabs: [])
    const importedOpenId = await store
      .getState()
      .importMarkdownDocument("Imported Open Tab", "# Imported Open Tab\nBody line");
    assert.ok(importedOpenId);
    let activeTabAfter = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(activeTabAfter?.docId, importedOpenId);
    assert.equal(activeTabAfter?.title, "Imported Open Tab");

    store.getState().openSearchResult("doc-craft-architecture", "blk-arch-1", "Craft");
    activeTabAfter = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(activeTabAfter?.docId, "doc-craft-architecture");

    // Clear all tabs -> verify ensureTodayDailyNote creates a new Daily Note + active tab cleanly
    for (const t of [...store.getState().tabs]) {
      store.getState().closeTab(t.id);
    }
    assert.equal(store.getState().tabs.length, 0);
    assert.equal(store.getState().activeTabId, null);

    store.getState().ensureTodayDailyNote();
    const dailyDocId = store.getState().activeDocumentId;
    assert.ok(dailyDocId);
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(
      store.getState().tabs.find((t) => t.id === store.getState().activeTabId)?.docId,
      dailyDocId
    );

    // With an open tab on another doc, ensureTodayDailyNote (existing note) updates the active tab
    store.getState().openSearchResult("doc-craft-architecture", "blk-arch-1", "Craft");
    assert.equal(
      store.getState().tabs.find((t) => t.id === store.getState().activeTabId)?.docId,
      "doc-craft-architecture"
    );
    store.getState().ensureTodayDailyNote();
    assert.equal(
      store.getState().tabs.find((t) => t.id === store.getState().activeTabId)?.docId,
      dailyDocId
    );

    // Clear all tabs -> verify importMarkdownDocument, openSearchResult & ensureTodayDailyNote (existing) create a tab
    for (const t of [...store.getState().tabs]) {
      store.getState().closeTab(t.id);
    }
    assert.equal(store.getState().tabs.length, 0);

    const importedEmptyTabsId = await store
      .getState()
      .importMarkdownDocument("Imported Empty Tabs", "# Imported Empty Tabs\nContent");
    assert.ok(importedEmptyTabsId);
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(
      store.getState().tabs.find((t) => t.id === store.getState().activeTabId)?.docId,
      importedEmptyTabsId
    );

    store.getState().closeTab(store.getState().activeTabId);
    assert.equal(store.getState().tabs.length, 0);
    store.getState().openSearchResult("doc-craft-architecture", "blk-arch-1", "Craft");
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(
      store.getState().tabs.find((t) => t.id === store.getState().activeTabId)?.docId,
      "doc-craft-architecture"
    );

    store.getState().closeTab(store.getState().activeTabId);
    assert.equal(store.getState().tabs.length, 0);
    store.getState().ensureTodayDailyNote();
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(
      store.getState().tabs.find((t) => t.id === store.getState().activeTabId)?.docId,
      dailyDocId
    );

    // 7. duplicateDocument syncs activeTab (both with open tabs + switchTab back, and with tabs: [])
    store.getState().openDocument("doc-craft-architecture");
    const tabBeforeDupId = store.getState().activeTabId;
    assert.ok(tabBeforeDupId);
    store.getState().duplicateDocument("doc-craft-architecture");
    const dupDocId = store.getState().activeDocumentId;
    assert.ok(dupDocId);
    assert.notEqual(dupDocId, "doc-craft-architecture");
    let dupActiveTab = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(dupActiveTab?.id, tabBeforeDupId);
    assert.equal(dupActiveTab?.docId, dupDocId);
    assert.equal(dupActiveTab?.viewMode, "document");

    const otherTabId = store.getState().openTab({ docId: "doc-visual-craft" });
    assert.notEqual(otherTabId, tabBeforeDupId);
    assert.equal(store.getState().activeDocumentId, "doc-visual-craft");
    store.getState().switchTab(tabBeforeDupId);
    assert.equal(store.getState().activeTabId, tabBeforeDupId);
    assert.equal(store.getState().activeDocumentId, dupDocId);
    assert.equal(store.getState().viewMode, "document");

    // duplicateDocument with tabs: [] creates & activates a tab for the copy
    for (const t of [...store.getState().tabs]) {
      store.getState().closeTab(t.id);
    }
    assert.equal(store.getState().tabs.length, 0);
    store.getState().openDocument("doc-craft-architecture");
    for (const t of [...store.getState().tabs]) {
      store.getState().closeTab(t.id);
    }
    store.setState({ viewMode: "document", activeDocumentId: "doc-craft-architecture" });
    store.getState().duplicateDocument("doc-craft-architecture");
    const dupDocEmptyTabsId = store.getState().activeDocumentId;
    assert.ok(dupDocEmptyTabsId);
    assert.notEqual(dupDocEmptyTabsId, "doc-craft-architecture");
    assert.equal(store.getState().tabs.length, 1);
    dupActiveTab = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(dupActiveTab?.docId, dupDocEmptyTabsId);
    assert.equal(dupActiveTab?.viewMode, "document");

    // 8. navigateBack & navigateForward keep activeTab.docId === activeDocumentId and activeTab.viewMode === viewMode
    store.getState().openDocument("doc-craft-architecture");
    store.getState().openDocument("doc-visual-craft");
    store.getState().selectSidebarItem({ kind: "quick", key: "tasks" });
    store.getState().openDocument(dupDocId);

    const assertTabSynced = () => {
      const st = store.getState();
      const active = st.tabs.find((t) => t.id === st.activeTabId);
      assert.ok(active, "expected an active tab");
      assert.equal(active.docId, st.activeDocumentId);
      assert.equal(active.viewMode, st.viewMode);
      assert.equal(active.sidebarSection, st.activeSidebarSection);
      assert.equal(active.spaceId, st.activeSpaceId);
    };

    assertTabSynced();
    assert.equal(store.getState().activeDocumentId, dupDocId);
    assert.equal(store.getState().viewMode, "document");

    // Back -> tasks grid view
    store.getState().navigateBack();
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().activeSidebarSection, "tasks");
    assertTabSynced();

    // Back -> doc-visual-craft document view
    store.getState().navigateBack();
    assert.equal(store.getState().viewMode, "document");
    assert.equal(store.getState().activeDocumentId, "doc-visual-craft");
    assertTabSynced();

    // Back -> doc-craft-architecture document view
    store.getState().navigateBack();
    assert.equal(store.getState().viewMode, "document");
    assert.equal(store.getState().activeDocumentId, "doc-craft-architecture");
    assertTabSynced();

    // Forward -> doc-visual-craft -> tasks grid -> dupDocId
    store.getState().navigateForward();
    assert.equal(store.getState().viewMode, "document");
    assert.equal(store.getState().activeDocumentId, "doc-visual-craft");
    assertTabSynced();

    store.getState().navigateForward();
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().activeSidebarSection, "tasks");
    assertTabSynced();

    store.getState().navigateForward();
    assert.equal(store.getState().viewMode, "document");
    assert.equal(store.getState().activeDocumentId, dupDocId);
    assertTabSynced();

    // 9. setViewMode, toggleDocumentTrash, and createSpace keep activeTab synced
    store.getState().setViewMode("grid");
    assert.equal(store.getState().viewMode, "grid");
    assertTabSynced();
    store.getState().setViewMode("document");
    assert.equal(store.getState().viewMode, "document");
    assertTabSynced();

    store.getState().toggleDocumentTrash(dupDocId);
    assert.equal(store.getState().viewMode, "grid");
    assertTabSynced();

    await store.getState().createSpace("Test Sync Space");
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().activeDocumentId, null);
    assertTabSynced();
  });

  it("handles cross-space/section delete fallbacks, grid tab preservation, empty-space viewMode guard, folder tab sync, and cross-space duplicate", async () => {
    const store = appStoreModule.useAppStore;
    const resetTabs = () => {
      for (const t of [...store.getState().tabs]) {
        store.getState().closeTab(t.id);
      }
      store.setState({ closedTabs: [] });
    };

    // 1. Empty-space setViewMode("document") guard
    await store.getState().createSpace("Empty Lab");
    const emptySpaceId = store.getState().activeSpaceId;
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().activeDocumentId, null);
    store.getState().setViewMode("document");
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().activeDocumentId, null);
    const emptySpaceActiveTab = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(emptySpaceActiveTab?.viewMode, "grid");
    assert.equal(emptySpaceActiveTab?.docId, null);

    // 2. Folder selection & tab-title consistency across setViewMode("grid"), switchTab & deleteFolder
    store.getState().switchSpace("space-personal");
    store.getState().selectSidebarItem({ kind: "folder", folderId: "folder-architecture" });
    assert.equal(store.getState().viewMode, "grid");
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "folder",
      folderId: "folder-architecture",
    });
    const folderGridTabId = store.getState().activeTabId;
    assert.ok(folderGridTabId);
    let folderGridTab = store.getState().tabs.find((t) => t.id === folderGridTabId);
    assert.equal(folderGridTab?.folderId, "folder-architecture");
    assert.equal(folderGridTab?.title, "产品与系统架构");
    assert.equal(folderGridTab?.icon, "📁");

    // Open a doc from folder, then setViewMode("grid") -> retains folder title & folderId
    store.getState().openDocument("doc-craft-architecture");
    store.getState().setViewMode("grid");
    folderGridTab = store.getState().tabs.find((t) => t.id === folderGridTabId);
    assert.equal(folderGridTab?.title, "产品与系统架构");
    assert.equal(folderGridTab?.icon, "📁");
    assert.equal(folderGridTab?.folderId, "folder-architecture");

    // Open another tab, switchTab back to folderGridTab -> restores folder sidebarSelection
    const docTab2Id = store.getState().openTab({ docId: "doc-visual-craft" });
    assert.notEqual(docTab2Id, folderGridTabId);
    assert.deepEqual(store.getState().sidebarSelection, { kind: "quick", key: "all" });
    store.getState().switchTab(folderGridTabId);
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "folder",
      folderId: "folder-architecture",
    });
    assert.equal(
      store.getState().tabs.find((t) => t.id === folderGridTabId)?.title,
      "产品与系统架构"
    );

    // 3. buildHistoryRestorePatch & deleteFolder guard against deleted folderId
    await store.getState().createFolder("Temp Ephemeral Folder");
    const tempFolder = store
      .getState()
      .folders.find((f) => f.name === "Temp Ephemeral Folder");
    assert.ok(tempFolder);
    store.getState().selectSidebarItem({ kind: "folder", folderId: tempFolder.id });
    store.getState().openDocument("doc-visual-craft");
    await store.getState().deleteFolder(tempFolder.id);
    // Deleted folderId is cleared from tabs
    assert.equal(
      store.getState().tabs.some((t) => t.folderId === tempFolder.id),
      false
    );
    // navigateBack into the snapshot referencing the deleted folder falls back cleanly
    store.getState().navigateBack();
    assert.equal(store.getState().viewMode, "grid");
    assert.deepEqual(store.getState().sidebarSelection, { kind: "quick", key: "all" });

    // 4. Preserve Trash/grid tabs in permanentlyDeleteDocument & emptyTrash
    resetTabs();
    store.getState().openDocument("doc-craft-architecture");
    assert.equal(store.getState().tabs.length, 1);
    store.getState().toggleDocumentTrash("doc-craft-architecture");
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().activeDocumentId, null);
    store.getState().setActiveSidebarSection("trash");
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(store.getState().tabs[0].docId, null);
    await store.getState().emptyTrash();
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(store.getState().tabs[0].viewMode, "grid");
    assert.equal(store.getState().tabs[0].sidebarSection, "trash");
    assert.equal(store.getState().tabs[0].docId, null);

    // Also preserve a grid tab whose docId came from setViewMode("grid") when that doc is permanently deleted
    const purgeGridDocId = await store
      .getState()
      .importMarkdownDocument("Grid Purge Target", "# Grid Purge Target\nBody");
    assert.ok(purgeGridDocId);
    store.getState().setViewMode("grid");
    assert.equal(store.getState().tabs[0].viewMode, "grid");
    assert.equal(store.getState().tabs[0].docId, purgeGridDocId);
    await store.getState().permanentlyDeleteDocument(purgeGridDocId);
    assert.equal(store.getState().tabs.length, 1);
    assert.equal(store.getState().tabs[0].viewMode, "grid");
    assert.equal(store.getState().tabs[0].docId, null);
    assert.equal(store.getState().activeDocumentId, null);

    // 5. permanentlyDeleteDocument & emptyTrash activeTabRemoved sync (spaceId, sidebarSection, sidebarSelection)
    resetTabs();
    store.getState().switchSpace(emptySpaceId);
    store.getState().createNewDocument();
    const spaceDocToPermDelete = store.getState().activeDocumentId;
    assert.ok(spaceDocToPermDelete);
    resetTabs();
    const fallbackGridTabId = store.getState().openTab({
      viewMode: "grid",
      sidebarSection: "all",
      folderId: "folder-architecture",
      spaceId: "space-personal",
      docId: null,
    });
    const spaceDocTabId = store.getState().openTab({
      docId: spaceDocToPermDelete,
      spaceId: emptySpaceId,
      sidebarSection: "tasks",
    });
    assert.notEqual(spaceDocTabId, fallbackGridTabId);
    assert.equal(store.getState().tabs.length, 2);
    await store.getState().permanentlyDeleteDocument(spaceDocToPermDelete);
    assert.equal(store.getState().activeTabId, fallbackGridTabId);
    assert.equal(store.getState().activeSpaceId, "space-personal");
    assert.equal(store.getState().activeSidebarSection, "all");
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "folder",
      folderId: "folder-architecture",
    });

    // emptyTrash fallback across space & sidebarSection
    resetTabs();
    store.getState().switchSpace(emptySpaceId);
    store.getState().createNewDocument();
    const trashInEmptySpaceId = store.getState().activeDocumentId;
    assert.ok(trashInEmptySpaceId);
    store.getState().toggleDocumentTrash(trashInEmptySpaceId);
    resetTabs();
    const starredTabId = store.getState().openTab({
      viewMode: "grid",
      sidebarSection: "starred",
      spaceId: "space-personal",
      docId: null,
    });
    const trashedDocTabId = store.getState().openTab({
      docId: trashInEmptySpaceId,
      spaceId: emptySpaceId,
      sidebarSection: "trash",
    });
    assert.notEqual(trashedDocTabId, starredTabId);
    assert.equal(store.getState().tabs.length, 2);
    await store.getState().emptyTrash();
    assert.equal(store.getState().activeTabId, starredTabId);
    assert.equal(store.getState().activeSpaceId, "space-personal");
    assert.equal(store.getState().activeSidebarSection, "starred");
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "quick",
      key: "starred",
    });

    // 6. Cross-space duplicateDocument syncs activeSpaceId
    store.getState().switchSpace(emptySpaceId);
    store.getState().createNewDocument();
    const emptySpaceDocId = store.getState().activeDocumentId;
    assert.ok(emptySpaceDocId);
    assert.equal(store.getState().activeSpaceId, emptySpaceId);
    // Call duplicateDocument targeting a document in space-personal while activeSpaceId is emptySpaceId
    store.getState().duplicateDocument("doc-visual-craft");
    const dupCrossActiveTab = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(store.getState().activeSpaceId, "space-personal");
    assert.equal(dupCrossActiveTab?.spaceId, "space-personal");
  });

  it("isolates cross-space sidebarSelection.folderId across navigation/creation/trash and handles openTab grid+folderId deduplication", async () => {
    const store = appStoreModule.useAppStore;
    const resetTabs = () => {
      for (const t of [...store.getState().tabs]) {
        store.getState().closeTab(t.id);
      }
      store.setState({ closedTabs: [] });
    };

    // Setup Space A doc and Space B doc
    store.getState().switchSpace("space-personal");
    store.getState().selectSidebarItem({ kind: "folder", folderId: "folder-architecture" });
    store.getState().createNewDocument();
    const docInSpaceA = store.getState().activeDocumentId;
    assert.ok(docInSpaceA);

    await store.getState().createSpace("Space B Isolation");
    const spaceBId = store.getState().activeSpaceId;
    store.getState().createNewDocument();
    const docInSpaceB = store.getState().activeDocumentId;
    assert.ok(docInSpaceB);

    // 1. Same-space openDocument & duplicateDocument preserve folder selection
    store.getState().switchSpace("space-personal");
    store.getState().selectSidebarItem({ kind: "folder", folderId: "folder-architecture" });
    store.getState().openDocument(docInSpaceA);
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "folder",
      folderId: "folder-architecture",
    });
    store.getState().duplicateDocument(docInSpaceA);
    assert.equal(store.getState().activeSpaceId, "space-personal");
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "folder",
      folderId: "folder-architecture",
    });

    // 2. Cross-space openSearchResult resets foreign folder selection
    store.getState().selectSidebarItem({ kind: "folder", folderId: "folder-architecture" });
    store.getState().openSearchResult(docInSpaceB, docInSpaceB, "Space B");
    assert.equal(store.getState().activeSpaceId, spaceBId);
    assert.equal(store.getState().sidebarSelection.kind, "quick");

    // 3. Cross-space openDocument resets foreign folder selection
    store.getState().switchSpace("space-personal");
    store.getState().selectSidebarItem({ kind: "folder", folderId: "folder-architecture" });
    store.getState().openDocument(docInSpaceB);
    assert.equal(store.getState().activeSpaceId, spaceBId);
    assert.equal(store.getState().sidebarSelection.kind, "quick");

    // 4. Cross-space duplicateDocument resets foreign folder selection
    store.getState().switchSpace("space-personal");
    store.getState().selectSidebarItem({ kind: "folder", folderId: "folder-architecture" });
    store.getState().openDocument(docInSpaceA);
    assert.equal(store.getState().viewMode, "document");
    store.getState().duplicateDocument(docInSpaceB);
    assert.equal(store.getState().activeSpaceId, spaceBId);
    assert.equal(store.getState().sidebarSelection.kind, "quick");

    // 5. Defense-in-depth: stale foreign folderId in sidebarSelection never leaks into Space B docs or trash reset
    store.setState({
      activeSpaceId: spaceBId,
      sidebarSelection: { kind: "folder", folderId: "folder-architecture" },
    });
    store.getState().createNewDocument();
    const newDocInB = store
      .getState()
      .documents.find((d) => d.id === store.getState().activeDocumentId);
    assert.equal(newDocInB?.spaceId, spaceBId);
    assert.equal(newDocInB?.folderId, null);
    assert.equal(store.getState().sidebarSelection.kind, "quick");

    store.setState({
      activeSpaceId: spaceBId,
      sidebarSelection: { kind: "folder", folderId: "folder-architecture" },
    });
    const impInBId = await store
      .getState()
      .importMarkdownDocument("Imported Space B", "# Space B\nHello");
    const impInB = store.getState().documents.find((d) => d.id === impInBId);
    assert.equal(impInB?.spaceId, spaceBId);
    assert.equal(impInB?.folderId, null);
    assert.equal(store.getState().sidebarSelection.kind, "quick");

    store.setState({
      activeSpaceId: spaceBId,
      sidebarSelection: { kind: "folder", folderId: "folder-architecture" },
    });
    const tplInBId = await store
      .getState()
      .createPageFromTemplate("tpl-technical-spec", {
        spaceId: spaceBId,
        title: "Space B Tpl",
      });
    const tplInB = store.getState().documents.find((d) => d.id === tplInBId);
    assert.equal(tplInB?.spaceId, spaceBId);
    assert.equal(tplInB?.folderId, null);
    assert.equal(store.getState().sidebarSelection.kind, "quick");

    store.setState({
      activeSpaceId: spaceBId,
      viewMode: "document",
      activeDocumentId: tplInBId,
      sidebarSelection: { kind: "folder", folderId: "folder-architecture" },
    });
    store.getState().toggleDocumentTrash(tplInBId);
    assert.equal(store.getState().viewMode, "grid");
    assert.equal(store.getState().sidebarSelection.kind, "quick");
    const trashActiveTab = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(trashActiveTab?.folderId, null);

    // 6. openTab with viewMode: "grid" + folderId against an existing grid tab holding docId
    resetTabs();
    store.getState().switchSpace("space-personal");
    store.getState().openDocument(docInSpaceA);
    store.getState().setViewMode("grid");
    const residualGridTabId = store.getState().activeTabId;
    assert.equal(
      store.getState().tabs.find((t) => t.id === residualGridTabId)?.docId,
      docInSpaceA
    );

    const folderGridFromDocId = store.getState().openTab({
      docId: docInSpaceA,
      viewMode: "grid",
      folderId: "folder-architecture",
      spaceId: "space-personal",
    });
    assert.notEqual(folderGridFromDocId, residualGridTabId);
    const activeFolderTab = store
      .getState()
      .tabs.find((t) => t.id === store.getState().activeTabId);
    assert.equal(activeFolderTab?.viewMode, "grid");
    assert.equal(activeFolderTab?.folderId, "folder-architecture");
    assert.equal(activeFolderTab?.title, "产品与系统架构");
    assert.equal(activeFolderTab?.icon, "📁");
    assert.deepEqual(store.getState().sidebarSelection, {
      kind: "folder",
      folderId: "folder-architecture",
    });

    // Opening a document tab for docInSpaceA does not hijack grid tabs, and deduplicates onto document tabs
    const docTab1 = store.getState().openTab({
      docId: docInSpaceA,
    });
    assert.notEqual(docTab1, residualGridTabId);
    assert.notEqual(docTab1, folderGridFromDocId);
    const docTab2 = store.getState().openTab({
      docId: docInSpaceA,
    });
    assert.equal(docTab2, docTab1);
  });

  it("extracts #tags with CJK punctuation & split-mark boundaries, serializes inlineEquation/dateBadge, and makes ensureTodayDailyNote year-aware", () => {
    // 1. #tag CJK punctuation, plain-text inline code adjacency & split-mark parity
    assert.deepEqual(
      persistence.extractValidTagsFromText("#标签1，#标签2。#work!"),
      ["标签1", "标签2", "work"]
    );
    assert.deepEqual(
      persistence.extractValidTagsFromText("`code`#bar"),
      []
    );
    assert.deepEqual(
      persistence.extractValidTagsFromText("`code` #bar #foo`code`"),
      ["bar", "foo"]
    );
    assert.deepEqual(
      persistence.extractValidTagsFromBlockContent({
        text: "foo#bar and #okcode#nope (#paren)",
        inlineContent: [
          { type: "text", text: "foo" },
          { type: "text", text: "#bar", marks: [{ type: "bold" }] },
          { type: "text", text: " and " },
          { type: "text", text: "#ok", marks: [{ type: "bold" }] },
          { type: "text", text: "code", marks: [{ type: "code" }] },
          { type: "text", text: "#nope" },
          { type: "text", text: " (#paren)" },
        ],
      }),
      ["ok", "paren"]
    );

    // 1b. Browser-mode Markdown import parses standalone @YYYY-MM-DD as dateBadge without misparsing emails
    const importedDateBlocks = persistence.parseMarkdownToLocalBlocks(
      "pg-date-rt",
      "Meet @2026-11-26 and ignore user@2026-01-01.com"
    );
    assert.equal(
      importedDateBlocks[0].content.text,
      "Meet @2026-11-26 and ignore user@2026-01-01.com"
    );
    assert.deepEqual(
      importedDateBlocks[0].content.inlineContent?.filter(
        (n) => n.type === "dateBadge"
      ),
      [
        {
          type: "dateBadge",
          attrs: { date: "2026-11-26", label: "2026-11-26" },
        },
      ]
    );

    // 2. inlineEquation & dateBadge export parity (Markdown & HTML)
    const inlineRichDoc = {
      id: "doc-inline-rich-test",
      parentId: null,
      spaceId: "space-personal",
      folderId: null,
      title: "Inline Rich Test",
      subtitle: "",
      icon: "🧮",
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
          id: "blk-inline-rich-1",
          parentId: "doc-inline-rich-test",
          type: "text",
          rank: "a1",
          content: {
            text: "Due @Today $E=mc^2$",
            inlineContent: [
              { type: "text", text: "Due " },
              {
                type: "dateBadge",
                attrs: { date: "2026-11-27", label: "Today" },
              },
              { type: "text", text: " " },
              { type: "inlineEquation", attrs: { latex: "E=mc^2" } },
            ],
          },
          style: {
            hierarchy: "body",
            decoration: "none",
            align: "left",
            listStyle: "none",
            color: "default",
          },
        },
      ],
    };
    const exportedMd = persistence.serializeDocumentToMarkdown(inlineRichDoc, []);
    assert.ok(exportedMd.includes("@2026-11-27"));
    assert.ok(exportedMd.includes("$E=mc^2$"));
    const exportedHtml = persistence.serializeDocumentToHtml(inlineRichDoc);
    assert.ok(
      exportedHtml.content.includes(
        '<span class="craft-date-badge" data-date="2026-11-27">Today</span>'
      )
    );
    assert.ok(
      exportedHtml.content.includes(
        '<code class="craft-inline-equation">E=mc^2</code>'
      )
    );

    // 3. ensureTodayDailyNote must NOT match a prior-year Daily Note with same M月D日
    const store = appStoreModule.useAppStore;
    const now = new Date();
    const todayLabel = `${now.getMonth() + 1}月${now.getDate()}日`;
    const priorYear = now.getFullYear() - 1;
    const priorIso = `${priorYear}-${String(now.getMonth() + 1).padStart(
      2,
      "0"
    )}-${String(now.getDate()).padStart(2, "0")}`;
    const priorDocId = `doc-daily-${priorIso}`;

    store.setState((st) => ({
      documents: [
        {
          id: priorDocId,
          parentId: null,
          spaceId: "space-personal",
          folderId: null,
          title: `${priorYear}年${todayLabel} · Daily Note`,
          subtitle: `${priorYear}年${todayLabel}`,
          icon: "📅",
          rank: "a0",
          updatedAt: "去年",
          updatedAtMs: new Date(priorYear, now.getMonth(), now.getDate()).getTime(),
          dailyDate: todayLabel,
          starred: false,
          trashed: false,
          pageStyle: {
            fontFamily: "sans",
            backdrop: "morning",
            pageWidth: "standard",
            showCoverBand: true,
            showSubtitleMeta: true,
          },
          blocks: [],
        },
        ...st.documents.filter(
          (d) =>
            !(
              d.spaceId === "space-personal" &&
              (d.dailyDate === todayLabel || d.id.startsWith("doc-daily-"))
            )
        ),
      ],
      activeSpaceId: "space-personal",
    }));

    store.getState().ensureTodayDailyNote();
    const activeDoc = store
      .getState()
      .documents.find((d) => d.id === store.getState().activeDocumentId);
    assert.ok(activeDoc);
    assert.notEqual(activeDoc.id, priorDocId);
    assert.ok(activeDoc.title.startsWith(`${now.getFullYear()}年${todayLabel}`));
  });

  it("T5-03/T5-04/T5-05: trashed doc body hydration, toggle secondaryText export/import, and debounce flush/cancel races", async () => {
    // 1. T5-03: hydrateWorkspaceDocuments retains isDeleted child blocks for trashed containers while hiding them on active containers
    const hydrated = persistence.hydrateWorkspaceDocuments({
      dbPath: ":memory:",
      spaces: [
        {
          id: "space-personal",
          name: "Personal",
          badge: "P",
          accentGradient: "",
          roleLabel: "Personal",
          rank: "a0",
        },
      ],
      folders: [],
      blocks: [
        {
          id: "p-active-t5",
          parentId: null,
          spaceId: "space-personal",
          folderId: null,
          type: "page",
          content: { title: "Active Page" },
          style: {},
          rank: "a0",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: false,
        },
        {
          id: "b-active-child",
          parentId: "p-active-t5",
          spaceId: "space-personal",
          folderId: null,
          type: "text",
          content: { text: "Visible active child" },
          style: {},
          rank: "a1",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: false,
        },
        {
          id: "b-deleted-in-active",
          parentId: "p-active-t5",
          spaceId: "space-personal",
          folderId: null,
          type: "text",
          content: { text: "Should remain hidden" },
          style: {},
          rank: "a2",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: true,
        },
        {
          id: "p-trashed-t5",
          parentId: null,
          spaceId: "space-personal",
          folderId: null,
          type: "page",
          content: { title: "Trashed Page" },
          style: {},
          rank: "a1",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: true,
        },
        {
          id: "b-trashed-child",
          parentId: "p-trashed-t5",
          spaceId: "space-personal",
          folderId: null,
          type: "text",
          content: { text: "Retained trashed body" },
          style: {},
          rank: "a1",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: true,
        },
        {
          id: "c-trashed-card",
          parentId: "p-trashed-t5",
          spaceId: "space-personal",
          folderId: null,
          type: "card",
          content: { title: "Trashed Card" },
          style: {},
          rank: "a2",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: true,
        },
        {
          id: "b-trashed-grandchild",
          parentId: "c-trashed-card",
          spaceId: "space-personal",
          folderId: null,
          type: "text",
          content: { text: "Retained trashed card grandchild" },
          style: {},
          rank: "a1",
          createdAt: 1,
          updatedAt: 1,
          isDeleted: true,
        },
      ],
    });
    const activeHydrated = hydrated.find((d) => d.id === "p-active-t5");
    const trashedHydrated = hydrated.find((d) => d.id === "p-trashed-t5");
    const trashedCardHydrated = hydrated.find((d) => d.id === "c-trashed-card");
    assert.deepEqual(
      activeHydrated.blocks.map((b) => b.id),
      ["b-active-child"]
    );
    assert.deepEqual(
      trashedHydrated.blocks.map((b) => b.id),
      ["b-trashed-child", "c-trashed-card"]
    );
    assert.deepEqual(
      trashedCardHydrated.blocks.map((b) => b.id),
      ["b-trashed-grandchild"]
    );

    // 2. T5-05: JS fallback Markdown & HTML export + re-import preserve toggle secondaryText and escape HTML
    const toggleDoc = makeFixturePage({
      id: "doc-toggle-t5-js",
      title: "JS Toggle Parity",
      blocks: [
        {
          id: "blk-tog-js-1",
          parentId: "doc-toggle-t5-js",
          type: "toggle",
          rank: "a1",
          content: {
            text: "JS Toggle Heading",
            secondaryText: JSON.stringify([
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "HiddenToggleChildLine <img src=x onerror=alert(1)>",
                  },
                ],
              },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Sub bullet" }],
                      },
                    ],
                  },
                ],
              },
            ]),
          },
          style: {
            hierarchy: "body",
            decoration: "none",
            align: "left",
            listStyle: "toggle",
            color: "default",
            toggleOpen: true,
          },
        },
      ],
    });
    const jsMd = persistence.serializeDocumentToMarkdown(toggleDoc);
    assert.ok(jsMd.includes("+ JS Toggle Heading\n  HiddenToggleChildLine"));
    assert.ok(jsMd.includes("  - Sub bullet"));

    const jsHtml = persistence.serializeDocumentToHtml(toggleDoc);
    assert.ok(
      jsHtml.content.includes(
        "HiddenToggleChildLine &lt;img src=x onerror=alert(1)&gt;"
      )
    );
    assert.ok(!jsHtml.content.includes("<img src=x"));
    assert.ok(jsHtml.content.includes("<ul><li>Sub bullet</li></ul>"));

    const reparsedJs = persistence.parseMarkdownToLocalBlocks(
      "doc-toggle-t5-js",
      jsMd
    );
    const reparsedTog = reparsedJs.find((b) => b.type === "toggle");
    assert.ok(reparsedTog?.content?.secondaryText?.includes("HiddenToggleChildLine"));

    // 3. T5-04: clearPersistedSnapshotsForIds + edit->trash race + edit->export/query flush ordering
    const prevWindow = globalThis.window;
    const prevInvoke = globalThis.__TEST_TAURI_INVOKE__;
    const ipcLog = [];
    const trashedIds = new Set();

    globalThis.window = {
      ...(prevWindow ?? {}),
      __TAURI_INTERNALS__: {
        invoke: async () => null,
      },
    };
    globalThis.__TEST_TAURI_INVOKE__ = async (cmd, args) => {
      const id = args?.input?.id ?? args?.pageId ?? args?.blockId ?? args?.spaceId ?? "";
      ipcLog.push(`${cmd}:${id}`);
      if (cmd === "delete_block" && args?.input?.isDeleted) {
        trashedIds.add(args.input.id);
        return 1;
      }
      if (cmd === "upsert_block") {
        const targetId = args?.input?.id;
        const targetPid = args?.input?.parentId;
        if (trashedIds.has(targetId) || trashedIds.has(targetPid)) {
          throw new Error("Trash is read-only");
        }
        return {
          ...args.input,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      }
      if (cmd === "export_page_markdown") {
        return { pageId: args.pageId, title: "T", markdown: "# T" };
      }
      if (cmd === "export_page_html") {
        return {
          pageId: args.pageId,
          title: "T",
          filename: "T.html",
          mimeType: "text/html",
          content: "<html></html>",
        };
      }
      if (cmd === "export_page_textbundle") {
        return "/tmp/T.textbundle";
      }
      return [];
    };

    try {
      await persistence.flushAllPendingSaves();
      ipcLog.length = 0;

      // 3a. clearPersistedSnapshotsForIds clears pendingPageMetaFlushes
      const metaLeakDoc = makeFixturePage({ id: "doc-meta-leak-t5", title: "Leak" });
      persistence.scheduleDebouncedPageMetaSave(metaLeakDoc);
      persistence.clearPersistedSnapshotsForIds(["doc-meta-leak-t5"]);
      await persistence.flushPendingPageMetaSave("doc-meta-leak-t5");
      assert.deepEqual(ipcLog, []);

      // 3b. Edit block + meta -> immediate toggleDocumentTrash must cancel timers & avoid saveStatus: "error"
      const store = appStoreModule.useAppStore;
      const raceDoc = makeFixturePage({
        id: "doc-trash-race-t5",
        spaceId: "space-personal",
        title: "Race Doc",
        blocks: [
          {
            id: "blk-race-1",
            parentId: "doc-trash-race-t5",
            type: "text",
            rank: "a1",
            content: { text: "Initial" },
            style: {
              hierarchy: "body",
              decoration: "none",
              align: "left",
              listStyle: "none",
              color: "default",
            },
          },
        ],
      });
      store.setState((st) => ({
        documents: [
          raceDoc,
          ...st.documents.filter((d) => d.id !== "doc-trash-race-t5"),
        ],
        activeDocumentId: "doc-trash-race-t5",
        saveStatus: "saved",
      }));

      store.getState().updateDocumentMeta("doc-trash-race-t5", {
        title: "Edited Race Title",
      });
      store.getState().syncDocumentBlocks("doc-trash-race-t5", [
        {
          ...raceDoc.blocks[0],
          content: { text: "Edited Race Body" },
        },
      ]);
      store.getState().toggleDocumentTrash("doc-trash-race-t5");

      await new Promise((r) => setTimeout(r, 450));
      assert.notEqual(store.getState().saveStatus, "error");
      assert.ok(ipcLog.includes("delete_block:doc-trash-race-t5"));
      assert.ok(
        !ipcLog.some(
          (entry) =>
            entry === "upsert_block:doc-trash-race-t5" ||
            entry === "upsert_block:blk-race-1"
        ),
        `Expected cancelled timers not to fire upsert_block after trash, got: ${ipcLog.join(", ")}`
      );

      // 3c. Edit -> immediate export / backlinks / tasks / tags flushes upsert_block BEFORE querying SQLite
      ipcLog.length = 0;
      const exportDoc = makeFixturePage({
        id: "doc-export-flush-t5",
        spaceId: "space-personal",
        title: "Flush Export Doc",
        blocks: [
          {
            id: "blk-exp-1",
            parentId: "doc-export-flush-t5",
            type: "text",
            rank: "a1",
            content: { text: "Initial" },
            style: {
              hierarchy: "body",
              decoration: "none",
              align: "left",
              listStyle: "none",
              color: "default",
            },
          },
        ],
      });
      store.setState((st) => ({
        documents: [
          exportDoc,
          ...st.documents.filter((d) => d.id !== "doc-export-flush-t5"),
        ],
        activeSpaceId: "space-personal",
      }));

      const verifyFlushBefore = async (actionFn, expectedQueryPrefix) => {
        ipcLog.length = 0;
        store.getState().syncDocumentBlocks("doc-export-flush-t5", [
          {
            ...exportDoc.blocks[0],
            content: { text: `Edit-${expectedQueryPrefix}` },
          },
        ]);
        await actionFn();
        const upsertIdx = ipcLog.findIndex((e) => e === "upsert_block:blk-exp-1");
        const queryIdx = ipcLog.findIndex((e) => e.startsWith(expectedQueryPrefix));
        assert.ok(upsertIdx !== -1, `Expected upsert_block flush before ${expectedQueryPrefix}, log=${ipcLog}`);
        assert.ok(queryIdx !== -1, `Expected ${expectedQueryPrefix}, log=${ipcLog}`);
        assert.ok(upsertIdx < queryIdx, `Expected upsert_block before ${expectedQueryPrefix}, log=${ipcLog}`);
      };

      await verifyFlushBefore(
        () => store.getState().exportDocumentMarkdown("doc-export-flush-t5"),
        "export_page_markdown:"
      );
      await verifyFlushBefore(
        () => store.getState().exportDocumentHtml("doc-export-flush-t5"),
        "export_page_html:"
      );
      await verifyFlushBefore(
        () => store.getState().exportDocumentTextBundle("doc-export-flush-t5", "/tmp"),
        "export_page_textbundle:"
      );
      await verifyFlushBefore(
        () => store.getState().getBacklinks("doc-export-flush-t5"),
        "get_backlinks:"
      );
      await verifyFlushBefore(
        () => store.getState().listWorkspaceTasks("space-personal"),
        "list_all_tasks:"
      );
      await verifyFlushBefore(
        () => store.getState().listWorkspaceTags("space-personal"),
        "list_all_tags:"
      );
    } finally {
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
      if (prevInvoke === undefined) {
        delete globalThis.__TEST_TAURI_INVOKE__;
      } else {
        globalThis.__TEST_TAURI_INVOKE__ = prevInvoke;
      }
    }
  });

  it("T5-11: re-primes persistedSnapshots on Trash restore so subsequent block deletion invokes delete_block and never resurrects", async () => {
    const prevWindow = globalThis.window;
    const prevInvoke = globalThis.__TEST_TAURI_INVOKE__;
    const deletedBlockIds = [];
    const dbRows = new Map([
      [
        "p-t5-11",
        {
          id: "p-t5-11",
          parentId: null,
          spaceId: "space-personal",
          folderId: null,
          type: "page",
          rank: "a1",
          createdAt: 1000,
          updatedAt: 1000,
          isDeleted: false,
          content: { title: "Restore Delete Test", text: "Restore Delete Test" },
          style: { hierarchy: "title", decoration: "none", align: "left", listStyle: "none", color: "default" },
        },
      ],
      [
        "b-t5-11-1",
        {
          id: "b-t5-11-1",
          parentId: "p-t5-11",
          spaceId: "space-personal",
          folderId: null,
          type: "text",
          rank: "a1",
          createdAt: 1000,
          updatedAt: 1000,
          isDeleted: false,
          content: { text: "Keep block 1" },
          style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "none", color: "default" },
        },
      ],
      [
        "b-t5-11-2",
        {
          id: "b-t5-11-2",
          parentId: "p-t5-11",
          spaceId: "space-personal",
          folderId: null,
          type: "text",
          rank: "a2",
          createdAt: 1000,
          updatedAt: 1000,
          isDeleted: false,
          content: { text: "Delete block 2 after restore" },
          style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "none", color: "default" },
        },
      ],
    ]);

    globalThis.window = {
      ...(prevWindow ?? {}),
      __TAURI_INTERNALS__: {
        invoke: async () => null,
      },
    };
    globalThis.__TEST_TAURI_INVOKE__ = async (cmd, args) => {
      if (cmd === "delete_block") {
        const id = args?.input?.id;
        const nextDeleted = Boolean(args?.input?.isDeleted ?? true);
        if (nextDeleted) deletedBlockIds.push(id);
        const row = dbRows.get(id);
        if (row) {
          row.isDeleted = nextDeleted;
        }
        return 1;
      }
      if (cmd === "upsert_block") {
        const inp = args?.input;
        const row = {
          id: inp.id,
          parentId: inp.parentId ?? null,
          spaceId: inp.spaceId ?? "space-personal",
          folderId: inp.folderId ?? null,
          type: inp.type,
          rank: inp.rank ?? "a1",
          createdAt: 1000,
          updatedAt: Date.now(),
          isDeleted: Boolean(inp.isDeleted),
          content: inp.content,
          style: inp.style,
        };
        dbRows.set(inp.id, row);
        return row;
      }
      if (cmd === "get_app_settings") {
        return null;
      }
      if (cmd === "list_templates") {
        return [];
      }
      if (cmd === "get_workspace_tree") {
        return {
          spaces: [
            {
              id: "space-personal",
              name: "Personal",
              badge: "P",
              accentGradient: "",
              roleLabel: "Personal",
              rank: "a1",
            },
          ],
          folders: [],
          blocks: Array.from(dbRows.values()).filter(
            (r) => !r.isDeleted || r.id === "p-t5-11"
          ),
          dbPath: ":memory:",
        };
      }
      return [];
    };

    try {
      const store = appStoreModule.useAppStore;
      await store.getState().hydrateFromSqlite();

      // 1. Trash page
      store.getState().toggleDocumentTrash("p-t5-11");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(dbRows.get("p-t5-11")?.isDeleted, true);

      // 2. Restore page
      store.getState().toggleDocumentTrash("p-t5-11");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(dbRows.get("p-t5-11")?.isDeleted, false);

      // 3. Delete b-t5-11-2 after restore and wait for 300ms debounce flush
      const restoredPage = store.getState().documents.find((d) => d.id === "p-t5-11");
      assert.ok(restoredPage);
      store
        .getState()
        .syncDocumentBlocks(
          "p-t5-11",
          restoredPage.blocks.filter((b) => b.id !== "b-t5-11-2")
        );
      await new Promise((r) => setTimeout(r, 450));

      assert.ok(
        deletedBlockIds.includes("b-t5-11-2"),
        `Expected delete_block for b-t5-11-2, got: ${deletedBlockIds.join(", ")}`
      );
      assert.equal(dbRows.get("b-t5-11-2")?.isDeleted, true);

      // 4. Re-hydrate from SQLite mock -> b-t5-11-2 must not resurrect
      await store.getState().hydrateFromSqlite();
      const reloadedPage = store
        .getState()
        .documents.find((d) => d.id === "p-t5-11");
      assert.deepEqual(
        reloadedPage?.blocks.map((b) => b.id),
        ["b-t5-11-1"]
      );
    } finally {
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
      if (prevInvoke === undefined) {
        delete globalThis.__TEST_TAURI_INVOKE__;
      } else {
        globalThis.__TEST_TAURI_INVOKE__ = prevInvoke;
      }
    }
  });
});

describe("Blog-Notes v3 Workspace Bridge", () => {
  it("enforces zone-tiered edit policies across creation, protected, and system zones", () => {
    const thought = vaultBridge.getVaultZoneEditPolicy({
      id: "30_Me/thoughts/2026-12-04-观点.md",
      zone: "30_Me",
      subZone: "thoughts",
    });
    assert.equal(thought.role, "creation");
    assert.equal(thought.editableByDefault, true);
    assert.equal(thought.canUnlock, true);

    const idea = vaultBridge.getVaultZoneEditPolicy({
      id: "40_Content/ideas/2026-12-04-选题.md",
      zone: "40_Content",
      subZone: "ideas",
    });
    assert.equal(idea.editableByDefault, true);

    const draft = vaultBridge.getVaultZoneEditPolicy({
      id: "40_Content/drafts/2026-12-04-选题/wechat.md",
      zone: "40_Content",
      subZone: "drafts",
    });
    assert.equal(draft.editableByDefault, true);

    const knowledge = vaultBridge.getVaultZoneEditPolicy({
      id: "20_Knowledge/playbooks/SOP.md",
      zone: "20_Knowledge",
      subZone: "playbooks",
    });
    assert.equal(knowledge.role, "protected");
    assert.equal(knowledge.editableByDefault, false);
    assert.equal(knowledge.canUnlock, true);

    const published = vaultBridge.getVaultZoneEditPolicy({
      id: "40_Content/published/2026-12-01-文章/wechat.md",
      zone: "40_Content",
      subZone: "published",
    });
    assert.equal(published.role, "protected");
    assert.equal(published.editableByDefault, false);

    const catalog = vaultBridge.getVaultZoneEditPolicy({
      id: "90_System/catalog.md",
      zone: "90_System",
      subZone: "",
    });
    assert.equal(catalog.role, "readonly");
    assert.equal(catalog.editableByDefault, false);
    assert.equal(catalog.canUnlock, false);
  });

  it("projects vault snapshot into calendar buckets, queues tasks, and standard templates", () => {
    const snapshot = {
      vault: { id: "vault-blog-notes", name: "Blog-Notes", rootPath: "/tmp/bn", obsidianVaultName: "Blog-Notes", staleDays: 14 },
      notes: [
        {
          id: "90_System/catalog.md",
          stem: "catalog",
          zone: "90_System",
          subZone: "",
          role: "context",
          title: "Catalog",
          noteType: "moc",
          status: "evergreen",
          tags: [],
          summary: "",
          summaryIsFallback: false,
          created: "2026-12-01",
          updated: "2026-12-04",
          outgoing: [],
          incoming: [],
          platforms: [],
          angle: null,
          publishedAt: null,
          publishedUrl: null,
          packageKey: null,
          charCount: 100,
          isUntappedGoldmine: false,
          contentHash: "h0",
          mtimeMs: 1,
        },
        {
          id: "00_Inbox/2026-12-04-新素材.md",
          stem: "2026-12-04-新素材",
          zone: "00_Inbox",
          subZone: "",
          role: "content",
          title: "新素材",
          noteType: "inbox",
          status: "inbox",
          tags: ["待整理"],
          summary: "待精读内容",
          summaryIsFallback: false,
          created: "2026-12-04",
          updated: "2026-12-04",
          outgoing: [],
          incoming: [],
          platforms: [],
          angle: null,
          publishedAt: null,
          publishedUrl: null,
          packageKey: null,
          charCount: 500,
          isUntappedGoldmine: false,
          contentHash: "h1",
          mtimeMs: 2,
        },
        {
          id: "40_Content/published/2026-12-03-测试/wechat.md",
          stem: "wechat",
          zone: "40_Content",
          subZone: "published",
          role: "content",
          title: "已发布测试",
          noteType: "published",
          status: "evergreen",
          tags: ["创作/公众号"],
          summary: "已发布摘要",
          summaryIsFallback: false,
          created: "2026-12-02",
          updated: "2026-12-03",
          outgoing: [],
          incoming: [],
          platforms: ["wechat"],
          angle: null,
          publishedAt: "2026-12-04",
          publishedUrl: "https://example.com",
          packageKey: "40_Content/published/2026-12-03-测试",
          charCount: 1200,
          isUntappedGoldmine: false,
          contentHash: "h2",
          mtimeMs: 3,
        },
      ],
      folderPaths: ["00_Inbox", "40_Content/published"],
      packages: [],
      edges: [],
      zoneCounts: {},
      tagTree: {},
      queues: {
        inboxPending: [{ noteId: "00_Inbox/2026-12-04-新素材.md", days: 1, prompt: null, packageKey: null }],
        untappedGoldmines: [],
        ideasToDraft: [],
        packagesToPublish: [],
        staleSeeds: [],
      },
      health: { ok: true, errorCount: 0, warningCount: 0, issues: [], ranAt: 1, validatorAvailable: true, reason: null },
      generatedAt: 1,
      trend: [],
    };

    const projected = vaultBridge.projectVaultSnapshotToWorkspace(snapshot);
    assert.equal(projected.contentNotes.length, 2);
    assert.equal(projected.calendarByDate.get("2026-12-04")?.created.length, 1);
    assert.equal(projected.calendarByDate.get("2026-12-04")?.published.length, 1);
    assert.equal(projected.tasks.length, 1);
    assert.equal(projected.tasks[0].category, "inbox");
    assert.ok(projected.templates.some((t) => t.id === "tpl-draft-package"));
  });
});
