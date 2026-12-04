import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { HarnessClient } from "../lib/harness_client.mjs";
import { startStaticServer } from "../lib/static_server.mjs";
import {
  clickByAriaLabel,
  clickByText,
  createIsolatedDocViaUi,
  createTempDir,
  focusEditor,
  getEditorText,
  launchAppSession,
  openAllDocs,
  openTrash,
  removeTempDir,
  typeInEditor,
  waitForPersisted,
  waitForText,
  waitForVisible,
} from "../lib/ui_helpers.mjs";

const M_TIMEOUT = 3000;

async function mcpRpc(harness, method, params = {}, id = 1) {
  const res = await harness.mcpRequest("/mcp", {
    method: "POST",
    body: {
      jsonrpc: "2.0",
      id,
      method,
      params,
    },
  });
  assert.equal(res.status, 200, `Expected 200 from /mcp ${method}, got ${res.status}: ${res.text}`);
  return res.json;
}

describe("Tier 5 Adversarial Hardening (Backend, MCP & UI)", () => {
  let staticServer;

  before(async () => {
    staticServer = await startStaticServer();
  });

  after(async () => {
    await staticServer?.close();
  });

  // =========================================================================
  // T5-01: Nested search & resolve_target_container across toggle / callout
  // =========================================================================
  it("T5-01 [BACKEND+MCP]: resolves search hits & append_to_page nested inside toggle -> callout and suppresses when trashed", async () => {
    const harness = await HarnessClient.start();
    try {
      const folder = await harness.invoke("create_folder", {
        input: { spaceId: "space-personal", name: "T5 Nested Folder" },
      });

      await harness.invoke("upsert_block", {
        input: {
          id: "t5-outer-page",
          spaceId: "space-personal",
          folderId: folder.id,
          type: "page",
          rank: "z1",
          content: { title: "Outer Real Page", text: "Outer Real Page", icon: "📘" },
          style: { hierarchy: "title", decoration: "none", align: "left", listStyle: "none", color: "default" },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-toggle-1",
          parentId: "t5-outer-page",
          spaceId: "space-personal",
          type: "toggle",
          rank: "a1",
          content: { text: "Outer Toggle" },
          style: { listStyle: "toggle", toggleOpen: true },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-callout-1",
          parentId: "t5-toggle-1",
          spaceId: "space-personal",
          type: "callout",
          rank: "a1",
          content: { text: "Inner Callout", calloutIcon: "💡" },
          style: { decoration: "block", color: "blue" },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-leaf-in-callout",
          parentId: "t5-callout-1",
          spaceId: "space-personal",
          type: "text",
          rank: "a1",
          content: { text: "T5NestedLeafTokenZeta" },
          style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "none", color: "default" },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-card-in-toggle",
          parentId: "t5-toggle-1",
          spaceId: "space-personal",
          type: "card",
          rank: "a2",
          content: { title: "Card Inside Toggle", text: "Card Inside Toggle" },
          style: { hierarchy: "strong", decoration: "block", align: "left", listStyle: "none", color: "blue" },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-leaf-in-card",
          parentId: "t5-card-in-toggle",
          spaceId: "space-personal",
          type: "text",
          rank: "a1",
          content: { text: "T5CardInToggleTokenOmega" },
          style: { hierarchy: "body", decoration: "none", align: "left", listStyle: "none", color: "default" },
        },
      });

      const ftsLeaf = await harness.invoke("search_blocks", {
        input: { query: "T5NestedLeafTokenZeta", limit: 10 },
      });
      assert.equal(ftsLeaf.hits.length, 1);
      assert.equal(ftsLeaf.hits[0].pageId, "t5-outer-page");
      assert.equal(ftsLeaf.hits[0].pageTitle, "Outer Real Page");
      assert.ok(ftsLeaf.hits[0].breadcrumb.includes("T5 Nested Folder"));
      assert.ok(ftsLeaf.hits[0].breadcrumb.includes("Outer Real Page"));

      const hybridLeaf = await harness.invoke("semantic_search_blocks", {
        input: { query: "T5NestedLeafTokenZeta", limit: 10, mode: "hybrid" },
      });
      const hHit = hybridLeaf.hits.find((h) => h.blockId === "t5-leaf-in-callout");
      assert.ok(hHit);
      assert.equal(hHit.pageId, "t5-outer-page");
      assert.equal(hHit.pageTitle, "Outer Real Page");

      const mcpCardSearch = await mcpRpc(harness, "tools/call", {
        name: "search_knowledge",
        arguments: { query: "T5CardInToggleTokenOmega" },
      });
      assert.ok(!mcpCardSearch.result.isError);
      const cardData = JSON.parse(mcpCardSearch.result.content[0].text);
      assert.equal(cardData.hits[0].page_id, "t5-card-in-toggle");
      assert.equal(cardData.hits[0].page_title, "Card Inside Toggle");
      assert.ok(cardData.hits[0].breadcrumb.includes("Outer Real Page"));

      const mcpAppend = await mcpRpc(harness, "tools/call", {
        name: "append_to_page",
        arguments: { page_id: "t5-leaf-in-callout", markdown_content: "Appended via nested callout leaf" },
      });
      assert.ok(!mcpAppend.result.isError);
      const appendPayload = JSON.parse(mcpAppend.result.content[0].text);
      assert.equal(appendPayload.page_id, "t5-outer-page");

      // Trash outer page -> all nested search hits & append_to_page must be blocked
      await harness.invoke("delete_block", {
        input: { id: "t5-outer-page", isDeleted: true, permanent: false },
      });
      const afterTrashFts = await harness.invoke("search_blocks", {
        input: { query: "T5NestedLeafTokenZeta", limit: 10 },
      });
      assert.equal(afterTrashFts.hits.length, 0);

      const afterTrashAppend = await mcpRpc(harness, "tools/call", {
        name: "append_to_page",
        arguments: { page_id: "t5-leaf-in-callout", markdown_content: "Should fail" },
      });
      assert.equal(afterTrashAppend.result.isError, true);
    } finally {
      await harness.close();
    }
  });

  // =========================================================================
  // T5-02: Reject restoring child card/block while ancestor remains trashed
  // =========================================================================
  it("T5-02 [BACKEND+MCP]: blocks restoring child card/block while ancestor page is in Trash", async () => {
    const harness = await HarnessClient.start();
    try {
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-z-parent",
          spaceId: "space-personal",
          type: "page",
          rank: "z2",
          content: { title: "T5 Zombie Parent" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-z-card",
          parentId: "t5-z-parent",
          spaceId: "space-personal",
          type: "card",
          rank: "a1",
          content: { title: "T5 Zombie Card" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-z-todo",
          parentId: "t5-z-card",
          spaceId: "space-personal",
          type: "todo",
          rank: "a1",
          content: { text: "Zombie task #t5-zombie" },
          style: { listStyle: "todo", todoState: "open" },
        },
      });

      await harness.invoke("delete_block", {
        input: { id: "t5-z-parent", isDeleted: true, permanent: false },
      });

      await assert.rejects(
        () =>
          harness.invoke("delete_block", {
            input: { id: "t5-z-card", isDeleted: false, permanent: false },
          }),
        /ancestor|Trash/i
      );

      const mcpRestore = await mcpRpc(harness, "tools/call", {
        name: "delete_page_or_block",
        arguments: { id: "t5-z-card", restore: true },
      });
      assert.equal(mcpRestore.result.isError, true);

      const structRes = await mcpRpc(harness, "tools/call", {
        name: "list_workspace_structure",
        arguments: {},
      });
      const structText = structRes.result.content[0].text;
      assert.ok(!structText.includes("t5-z-card"));
    } finally {
      await harness.close();
    }
  });

  // =========================================================================
  // T5-03 (Backend CTE + UI Reload Read-Only Trash Retention)
  // =========================================================================
  it("T5-03 [BACKEND+UI]: preserves trashed page body blocks & multi-level card descendants across reload in read-only Trash preview", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // Backend check: multi-level trashed subtree vs deleted block in active page
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-cte-page",
          spaceId: "space-personal",
          type: "page",
          rank: "z3",
          content: { title: "T5 CTE Trashed" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-cte-card",
          parentId: "t5-cte-page",
          spaceId: "space-personal",
          type: "card",
          rank: "a1",
          content: { title: "T5 CTE Card" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-cte-grandchild",
          parentId: "t5-cte-card",
          spaceId: "space-personal",
          type: "text",
          rank: "a1",
          content: { text: "CTE Grandchild Body" },
          style: {},
        },
      });
      await harness.invoke("delete_block", {
        input: { id: "t5-cte-page", isDeleted: true, permanent: false },
      });

      await harness.invoke("upsert_block", {
        input: {
          id: "t5-active-host",
          spaceId: "space-personal",
          type: "page",
          rank: "z4",
          content: { title: "T5 Active Host" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-deleted-in-active",
          parentId: "t5-active-host",
          spaceId: "space-personal",
          type: "text",
          rank: "a1",
          content: { text: "Hidden deleted child" },
          style: {},
        },
      });
      await harness.invoke("delete_block", {
        input: { id: "t5-deleted-in-active", isDeleted: true, permanent: false },
      });

      const tree = await harness.invoke("get_workspace_tree");
      assert.ok(tree.blocks.some((b) => b.id === "t5-cte-grandchild" && b.isDeleted));
      assert.ok(!tree.blocks.some((b) => b.id === "t5-deleted-in-active"));

      // UI check: create a doc, type body text, wait persisted, trash it, reload, open in Trash -> body still renders read-only
      const { docId } = await createIsolatedDocViaUi(session, "T5 Trash Body UI");
      await focusEditor(browser);
      await typeInEditor(browser, "PreservedTrashedBodyToken77");
      await waitForPersisted(harness, async (h) => {
        const blks = await h.invoke("get_page_blocks", { pageId: docId });
        return blks.some((b) => (b.content?.text || "").includes("PreservedTrashedBodyToken77"))
          ? blks
          : null;
      });

      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", { rootSelector: '[role="menu"]', timeoutMs: M_TIMEOUT });
      await waitForPersisted(harness, async (h) => {
        const ws = await h.invoke("get_workspace_tree");
        const row = ws.blocks.find((b) => b.id === docId);
        return row && row.isDeleted ? row : null;
      });

      await session.reload({ requireEditor: false });
      await openTrash(browser);
      await clickByText(browser, "T5 Trash Body UI", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "该文档位于废纸篓中（只读预览）", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror[contenteditable="false"]', { timeoutMs: M_TIMEOUT });
      const editorText = await getEditorText(browser);
      assert.ok(
        editorText.includes("PreservedTrashedBodyToken77"),
        `Expected trashed body text after reload, got: ${editorText}`
      );
      await session.assertNoNewErrors("T5-03");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T5-04 (UI): Edit -> immediate Trash race & Edit -> immediate Export flush
  // =========================================================================
  it("T5-04 [UI]: edit then immediate Trash cancels pending 300ms save without error, and edit then immediate Export flushes SQLite first", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Edit -> immediate Trash within <100ms
      const { docId } = await createIsolatedDocViaUi(session, "T5 Race Trash UI");
      await focusEditor(browser);
      await typeInEditor(browser, "RaceEditBeforeTrash");
      // Immediately trash via TopBar menu before 300ms debounce fires
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", { rootSelector: '[role="menu"]', timeoutMs: M_TIMEOUT });

      // Wait past 300ms debounce window to confirm no delayed upsert_block error fires
      await new Promise((r) => setTimeout(r, 500));
      await waitForPersisted(harness, async (h) => {
        const ws = await h.invoke("get_workspace_tree");
        const row = ws.blocks.find((b) => b.id === docId);
        return row && row.isDeleted ? row : null;
      });
      const hasErrorDot = await browser.eval(
        `Boolean(document.querySelector('aside span.bg-rose-500'))`
      );
      assert.equal(hasErrorDot, false, "Sidebar save status must not enter error state");
      await session.assertNoNewErrors("T5-04-trash-race");

      // 2. Edit -> immediate Export flushes pending save before export_page_markdown
      await openAllDocs(browser);
      const { docId: expDocId } = await createIsolatedDocViaUi(session, "T5 Immediate Export UI");
      await focusEditor(browser);
      await typeInEditor(browser, "ImmediateExportFlushToken99");

      // Trigger Export immediately via Inspector Info -> 复制 Markdown (or TopBar)
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "复制为 Markdown", { rootSelector: '[role="menu"]', timeoutMs: M_TIMEOUT });
      await waitForText(browser, "已复制 Markdown 到剪贴板", { timeoutMs: M_TIMEOUT });

      // SQLite now already contains ImmediateExportFlushToken99
      const exported = await harness.invoke("export_page_markdown", { pageId: expDocId });
      assert.ok(
        exported.markdown.includes("ImmediateExportFlushToken99"),
        `Expected flushed token in SQLite Markdown export, got: ${exported.markdown}`
      );
      await session.assertNoNewErrors("T5-04-export-flush");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T5-05 & T5-06 & T5-07 & T5-09 (Backend / MCP Adversarial Matrix)
  // =========================================================================
  it("T5-05/06/07/09 [BACKEND+MCP]: toggle body export/import, markdown code fence, space/folder/daily validation, and accentColor guard", async () => {
    const harness = await HarnessClient.start();
    const tmpOut = createTempDir("xt-t5-tb-");
    try {
      // T5-05 & T5-06
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-exp-page",
          spaceId: "space-personal",
          type: "page",
          rank: "z5",
          content: { title: "T5 Export Parity", text: "T5 Export Parity" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-tog-blk",
          parentId: "t5-exp-page",
          spaceId: "space-personal",
          type: "toggle",
          rank: "a1",
          content: {
            text: "Toggle Header E2E",
            secondaryText: JSON.stringify([
              {
                type: "paragraph",
                content: [{ type: "text", text: "ToggleBodyE2E <script>alert(1)</script>" }],
              },
            ]),
          },
          style: { listStyle: "toggle", toggleOpen: true },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-tog-db-child",
          parentId: "t5-tog-blk",
          spaceId: "space-personal",
          type: "text",
          rank: "a1",
          content: { text: "ToggleDbChildE2E" },
          style: {},
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-md-pipe-code",
          parentId: "t5-exp-page",
          spaceId: "space-personal",
          type: "code",
          rank: "a2",
          content: {
            language: "markdown",
            text: "| ColA | ColB |\n| --- | --- |\n| 1 | 2 |",
          },
          style: {},
        },
      });

      const mdExport = await harness.invoke("export_page_markdown", { pageId: "t5-exp-page" });
      assert.ok(mdExport.markdown.includes("+ Toggle Header E2E"));
      assert.ok(mdExport.markdown.includes("  ToggleBodyE2E"));
      assert.ok(mdExport.markdown.includes("  ToggleDbChildE2E"));
      assert.ok(
        mdExport.markdown.includes("```markdown\n| ColA | ColB |\n| --- | --- |\n| 1 | 2 |\n```")
      );

      const htmlExport = await harness.invoke("export_page_html", { pageId: "t5-exp-page" });
      assert.ok(htmlExport.content.includes("ToggleBodyE2E &lt;script&gt;alert(1)&lt;/script&gt;"));
      assert.ok(!htmlExport.content.includes("<script>alert(1)</script>"));
      assert.ok(htmlExport.content.includes("ToggleDbChildE2E"));

      const tbDir = await harness.invoke("export_page_textbundle", {
        pageId: "t5-exp-page",
        targetDir: tmpOut,
      });
      const tbMd = fs.readFileSync(path.join(tbDir, "text.markdown"), "utf8");
      assert.ok(tbMd.includes("ToggleBodyE2E"));
      assert.ok(tbMd.includes("```markdown\n| ColA | ColB |"));

      const reimported = await harness.invoke("import_markdown_page", {
        input: {
          title: "T5 Reimported Toggle",
          spaceId: "space-personal",
          markdownContent: mdExport.markdown,
        },
      });
      const reimportedBlks = await harness.invoke("get_page_blocks", { pageId: reimported.pageId });
      const reTog = reimportedBlks.find((b) => b.type === "toggle");
      const reCode = reimportedBlks.find((b) => b.type === "code");
      assert.ok(reTog?.content?.secondaryText?.includes("ToggleBodyE2E"));
      assert.equal(reCode?.content?.language, "markdown");
      assert.ok(reCode?.content?.text?.startsWith("| ColA | ColB |"));

      // T5-07: MCP create_page validation & today collision isolation
      const badSpace = await mcpRpc(harness, "tools/call", {
        name: "create_page",
        arguments: {
          space_id: "nonexistent-space-t5",
          title: "Bad Space",
          markdown_content: "Body",
        },
      });
      assert.equal(badSpace.result.isError, true);

      const badFolder = await mcpRpc(harness, "tools/call", {
        name: "create_page",
        arguments: {
          space_id: "space-personal",
          folder_id: "nonexistent-folder-t5",
          title: "Bad Folder",
          markdown_content: "Body",
        },
      });
      assert.equal(badFolder.result.isError, true);

      const secondSpace = await harness.invoke("create_space", {
        input: { name: "T5 Second Space" },
      });
      const secondFolder = await harness.invoke("create_folder", {
        input: { spaceId: secondSpace.id, name: "Second Space Folder" },
      });
      const crossFolder = await mcpRpc(harness, "tools/call", {
        name: "create_page",
        arguments: {
          space_id: "space-personal",
          folder_id: secondFolder.id,
          title: "Cross Space Folder",
          markdown_content: "Body",
        },
      });
      assert.equal(crossFolder.result.isError, true);

      const now = new Date();
      const cnToday = `${now.getMonth() + 1}月${now.getDate()}日`;
      await harness.invoke("upsert_block", {
        input: {
          id: "t5-other-space-daily",
          spaceId: secondSpace.id,
          type: "page",
          rank: "z8",
          content: { title: `Other Space ${cnToday}`, dailyDate: cnToday },
          style: {},
        },
      });
      const todayAppend = await mcpRpc(harness, "tools/call", {
        name: "append_to_page",
        arguments: { page_id: "today", markdown_content: "T5 Personal Today Entry" },
      });
      assert.ok(!todayAppend.result.isError);
      const todayOut = JSON.parse(todayAppend.result.content[0].text);
      assert.notEqual(todayOut.page_id, "t5-other-space-daily");

      // T5-09: settings accentColor validation
      const currentSettings = await harness.invoke("get_app_settings");
      await assert.rejects(
        () =>
          harness.invoke("update_app_settings", {
            settings: {
              ...currentSettings,
              accentColor: "red; background: url(javascript:alert(1))",
            },
          }),
        /Invalid accentColor/i
      );
      const savedSettings = await harness.invoke("update_app_settings", {
        settings: { ...currentSettings, accentColor: "rgb(16, 185, 129)" },
      });
      assert.equal(savedSettings.accentColor, "rgb(16, 185, 129)");
    } finally {
      removeTempDir(tmpOut);
      await harness.close();
    }
  });

  // =========================================================================
  // T5-08 (UI): CraftTableBlock % vs decimal sort & formula row remapping
  // =========================================================================
  it("T5-08 [UI]: CraftTableBlock sorts percentages numerically against decimals and remaps row-relative formulas", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const pageId = `t5-table-sort-${Date.now()}`;
      await harness.invoke("upsert_block", {
        input: {
          id: pageId,
          spaceId: "space-personal",
          type: "page",
          rank: "z9",
          content: { title: "T5 Table Sort UI", text: "T5 Table Sort UI", icon: "📊" },
          style: {
            hierarchy: "title",
            decoration: "none",
            align: "left",
            listStyle: "none",
            color: "default",
            pageStyle: {
              fontFamily: "sans",
              backdrop: "default",
              pageWidth: "standard",
              showCoverBand: false,
              showSubtitleMeta: true,
            },
          },
        },
      });
      await harness.invoke("upsert_block", {
        input: {
          id: `${pageId}-tbl`,
          parentId: pageId,
          spaceId: "space-personal",
          type: "table",
          rank: "a1",
          content: { text: "" },
          style: {
            hierarchy: "body",
            decoration: "block",
            align: "left",
            listStyle: "none",
            color: "default",
            tableData: {
              hasHeaderRow: true,
              hasHeaderColumn: false,
              alternatingRows: true,
              rows: [
                [
                  { text: "Name", align: "left" },
                  { text: "Rate", align: "right" },
                  { text: "Double", align: "right" },
                ],
                [
                  { text: "Fifty", align: "left" },
                  { text: "50%", align: "right", format: "percent" },
                  { text: "1", align: "right", formula: "=B2*2" },
                ],
                [
                  { text: "Decimal", align: "left" },
                  { text: "0.6", align: "right", format: "number" },
                  { text: "1.2", align: "right", formula: "=B3*2" },
                ],
                [
                  { text: "Five", align: "left" },
                  { text: "5%", align: "right", format: "percent" },
                  { text: "0.1", align: "right", formula: "=B4*2" },
                ],
              ],
            },
          },
        },
      });

      await session.reload({ requireEditor: false });
      await openAllDocs(browser);
      await clickByText(browser, "T5 Table Sort UI", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-craft-table-block="true"] table', {
        timeoutMs: M_TIMEOUT,
      });

      // Hover column 2 ("Rate") header cell to reveal sort button, then click sort
      const headerBox = await browser.eval(`(() => {
        const th = document.querySelector('.ProseMirror [data-craft-table-block="true"] table tr:first-child th:nth-child(2)');
        if (!th) return null;
        th.scrollIntoView({ block: "center", inline: "center" });
        const r = th.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      assert.ok(headerBox, "Expected Rate header cell");
      await browser.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: headerBox.x,
        y: headerBox.y,
      });
      await clickByAriaLabel(browser, "按第 2 列排序", {
        rootSelector: '.ProseMirror [data-craft-table-block="true"]',
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const blks = await h.invoke("get_page_blocks", { pageId });
        const tbl = blks.find((b) => b.type === "table");
        const rows = tbl?.style?.tableData?.rows;
        return rows && rows[1]?.[1]?.text === "5%" ? rows : null;
      });

      const domRows = await browser.eval(`(() => {
        const trs = Array.from(document.querySelectorAll('.ProseMirror [data-craft-table-block="true"] table tr'));
        return trs.slice(1).map((tr) =>
          Array.from(tr.querySelectorAll('td, th')).map((cell) => (cell.innerText || '').trim())
        );
      })()`);

      assert.deepEqual(domRows, [
        ["Five", "5%", "0.1"],
        ["Fifty", "50%", "1"],
        ["Decimal", "0.6", "1.2"],
      ]);

      await session.assertNoNewErrors("T5-08");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T5-10 (Backend + MCP): Daily Note alias isolation & no seeded overwrite
  // =========================================================================
  it("T5-10 [BACKEND+MCP]: isolates today/daily:YYYY-MM-DD aliases from seeded doc-daily-today", async () => {
    const harness = await HarnessClient.start();
    try {
      const beforeSeeded = await mcpRpc(harness, "tools/call", {
        name: "get_page_markdown",
        arguments: { page_id: "doc-daily-today" },
      });
      assert.ok(!beforeSeeded.result.isError);
      const beforePayload = beforeSeeded.result.structuredContent;

      // Missing explicit date must fail cleanly (never fall back to doc-daily-today)
      const missingExplicitGet = await mcpRpc(harness, "tools/call", {
        name: "get_page_markdown",
        arguments: { page_id: "daily:2099-01-01" },
      });
      assert.equal(missingExplicitGet.result.isError, true);

      const missingExplicitUpdate = await mcpRpc(harness, "tools/call", {
        name: "update_page_markdown",
        arguments: {
          page_id: "daily:2099-01-01",
          markdown_content: "Must not overwrite seeded daily",
        },
      });
      assert.equal(missingExplicitUpdate.result.isError, true);

      // Updating "today" must create/update today's Daily Note without overwriting doc-daily-today (11月25日)
      const updateToday = await mcpRpc(harness, "tools/call", {
        name: "update_page_markdown",
        arguments: {
          page_id: "today",
          markdown_content: "## T5-10 Today Note\n- T510IsolatedDailyEntry",
        },
      });
      assert.ok(!updateToday.result.isError);
      const updatedOut = JSON.parse(updateToday.result.content[0].text);
      const now = new Date();
      const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
      assert.equal(updatedOut.page_id, `doc-daily-${todayIso}`);

      const afterSeeded = await mcpRpc(harness, "tools/call", {
        name: "get_page_markdown",
        arguments: { page_id: "doc-daily-today" },
      });
      assert.ok(!afterSeeded.result.isError);
      const afterPayload = afterSeeded.result.structuredContent;
      if (todayIso !== "2026-11-25") {
        assert.equal(afterPayload.markdown, beforePayload.markdown);
        assert.ok(!afterPayload.markdown.includes("T510IsolatedDailyEntry"));
      }
    } finally {
      await harness.close();
    }
  });

  // =========================================================================
  // T5-11 (UI): Trash -> Restore -> Delete Block persists across reload
  // =========================================================================
  it("T5-11 [UI]: Trash -> Restore -> Delete Block persists deletion across reload without resurrection", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T5 Restore Delete Doc");
      await focusEditor(browser);
      await typeInEditor(browser, "T5RestoreKeepAlpha");
      await browser.pressKey("Enter");
      await typeInEditor(browser, "T5RestoreDeleteBeta");

      await waitForPersisted(harness, async (h) => {
        const blks = await h.invoke("get_page_blocks", { pageId: docId });
        const hasKeep = blks.some((b) => (b.content?.text || "").includes("T5RestoreKeepAlpha"));
        const hasDel = blks.some((b) => (b.content?.text || "").includes("T5RestoreDeleteBeta"));
        return hasKeep && hasDel ? blks : null;
      });

      // Trash the document
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", { rootSelector: '[role="menu"]', timeoutMs: M_TIMEOUT });
      await waitForPersisted(harness, async (h) => {
        const ws = await h.invoke("get_workspace_tree");
        const row = ws.blocks.find((b) => b.id === docId);
        return row && row.isDeleted ? row : null;
      });

      // Open Trash, preview trashed doc, and click "立即恢复"
      await openTrash(browser);
      await clickByText(browser, "T5 Restore Delete Doc", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "立即恢复", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "立即恢复", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror[contenteditable="true"]', { timeoutMs: M_TIMEOUT });
      await waitForPersisted(harness, async (h) => {
        const ws = await h.invoke("get_workspace_tree");
        const row = ws.blocks.find((b) => b.id === docId);
        return row && !row.isDeleted ? row : null;
      });

      // Delete the second paragraph ("T5RestoreDeleteBeta") from the restored editor
      const deletedInUi = await browser.eval(`(() => {
        const paras = Array.from(document.querySelectorAll('.ProseMirror p'));
        const target = paras.find((p) => (p.textContent || '').includes('T5RestoreDeleteBeta'));
        if (!target) return false;
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return true;
      })()`);
      assert.equal(deletedInUi, true, "Expected to select T5RestoreDeleteBeta paragraph");
      await browser.pressKey("Backspace");
      await browser.pressKey("Backspace");

      await waitForPersisted(harness, async (h) => {
        const blks = await h.invoke("get_page_blocks", { pageId: docId });
        const hasKeep = blks.some((b) => (b.content?.text || "").includes("T5RestoreKeepAlpha"));
        const hasDel = blks.some((b) => (b.content?.text || "").includes("T5RestoreDeleteBeta"));
        return hasKeep && !hasDel ? blks : null;
      });

      // Reload app and reopen restored doc -> deleted block must remain absent
      await session.reload({ requireEditor: false });
      await openAllDocs(browser);
      await clickByText(browser, "T5 Restore Delete Doc", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror[contenteditable="true"]', { timeoutMs: M_TIMEOUT });
      const editorText = await getEditorText(browser);
      assert.ok(
        editorText.includes("T5RestoreKeepAlpha"),
        `Expected T5RestoreKeepAlpha after reload, got: ${editorText}`
      );
      assert.ok(
        !editorText.includes("T5RestoreDeleteBeta"),
        `Deleted block resurrected after restore+reload: ${editorText}`
      );

      await session.assertNoNewErrors("T5-11");
    } finally {
      await session.close();
    }
  });
});
