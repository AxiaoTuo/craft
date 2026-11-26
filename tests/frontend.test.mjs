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

/**
 * Compiles the pure TypeScript modules under test to ESM in a temp directory
 * using the workspace's existing `esbuild` (bundled with Vite), resolving `@/*`
 * and stubbing `@tauri-apps/api/*` cleanly for Node execution.
 */
async function loadCompiledModules() {
  tempOutDir = await mkdtemp(path.join(tmpdir(), "xt-craft-unit-"));

  const aliasAndStubPlugin = {
    name: "xt-craft-test-resolver",
    setup(buildCtx) {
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
    },
  };

  await build({
    entryPoints: [
      path.join(projectRoot, "src/lib/fractionalRank.ts"),
      path.join(projectRoot, "src/lib/localVector.ts"),
      path.join(projectRoot, "src/lib/persistence.ts"),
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
    pathToFileURL(path.join(tempOutDir, "fractionalRank.js")).href
  );
  localVector = await import(
    pathToFileURL(path.join(tempOutDir, "localVector.js")).href
  );
  persistence = await import(
    pathToFileURL(path.join(tempOutDir, "persistence.js")).href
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
});
