import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { CdpBrowser } from "../lib/cdp.mjs";
import { HarnessClient } from "../lib/harness_client.mjs";
import { startStaticServer } from "../lib/static_server.mjs";

test("E2E-M1 smoke: HarnessClient boots isolated SQLite, MCP, IPC bridge, and SSE", async () => {
  const harness = await HarnessClient.start();
  try {
    assert.ok(harness.bridgeUrl.startsWith("http://127.0.0.1:"));
    assert.ok(harness.mcpUrl.startsWith("http://127.0.0.1:"));
    assert.ok(harness.mcpToken.startsWith("xtc_"));
    assert.ok(fs.existsSync(harness.dbPath), "isolated SQLite file must exist");
    assert.ok(fs.existsSync(harness.assetsDir), "isolated assets directory must exist");

    // 1. Seeded workspace & blocks via real SQLite IPC
    const tree = await harness.invoke("get_workspace_tree", {});
    assert.ok(Array.isArray(tree.spaces) && tree.spaces.length > 0, "seeded spaces present");
    assert.ok(Array.isArray(tree.blocks) && tree.blocks.length > 0, "seeded blocks present");

    const seededPage = tree.blocks.find((b) => b.type === "page" && !b.isDeleted);
    assert.ok(seededPage, "seeded root page present");

    const pageBlocks = await harness.invoke("get_page_blocks", { pageId: seededPage.id });
    assert.ok(Array.isArray(pageBlocks) && pageBlocks.length > 0, "seeded page has blocks");

    // 2. M2 command: returns HTTP 501 when unimplemented, or real AppSettingsDto once M2 lands
    let m2Error = null;
    let m2Settings = null;
    try {
      m2Settings = await harness.invoke("get_app_settings", {});
    } catch (err) {
      m2Error = err;
    }
    if (m2Error) {
      assert.equal(m2Error.status, 501);
      assert.match(m2Error.message, /not implemented in backend yet: get_app_settings/);
    } else {
      assert.ok(m2Settings && typeof m2Settings.theme === "string", "get_app_settings must return valid AppSettingsDto");
    }

    // 3. Unknown IPC command returns HTTP 404
    await assert.rejects(
      () => harness.invoke("does_not_exist_cmd", {}),
      (err) => err.status === 404
    );

    // 4. MCP /health and authenticated create_page -> SQLite persistence + db:blocks-changed SSE
    const healthRes = await harness.mcpRequest("/health", { useAuth: false });
    assert.equal(healthRes.status, 200);

    const beforeMcpIdx = harness.getEventCount();
    const mcpTitle = "Smoke MCP Created Page";
    const createRes = await harness.mcpRequest("/api/v1/tools/create_page", {
      method: "POST",
      body: {
        spaceId: tree.spaces[0].id,
        title: mcpTitle,
        markdownContent: "# Smoke MCP\n- [ ] Check live sync",
      },
    });
    assert.ok(
      createRes.status === 200 || createRes.status === 201,
      `Unexpected MCP create_page response (${createRes.status}): ${createRes.text}`
    );

    const blocksChangedEvt = await harness.waitForEvent(
      "db:blocks-changed",
      (payload) => Array.isArray(payload?.affectedPageIds) && payload.affectedPageIds.length > 0,
      5000,
      { fromIndex: beforeMcpIdx }
    );
    assert.equal(blocksChangedEvt.event, "db:blocks-changed");

    const treeAfterMcp = await harness.invoke("get_workspace_tree", {});
    const foundMcpPage = treeAfterMcp.blocks.find(
      (b) => b.type === "page" && b.content?.title === mcpTitle
    );
    assert.ok(foundMcpPage, "MCP created page must persist in SQLite");

    // 5. emitMenu triggers menu:action SSE envelope
    const beforeMenuIdx = harness.getEventCount();
    const menuAck = await harness.emitMenu("file.new_doc");
    assert.equal(menuAck.ok, true);
    assert.equal(menuAck.action, "file.new_doc");

    const menuEvt = await harness.waitForEvent(
      "menu:action",
      (payload) => payload?.action === "file.new_doc",
      5000,
      { fromIndex: beforeMenuIdx }
    );
    assert.deepEqual(menuEvt.payload, { action: "file.new_doc" });
  } finally {
    await harness.close();
  }
});

test("E2E-M1 smoke: Static server + CdpBrowser loads React app, persists UI edits to SQLite across reload, and receives live MCP sync", async () => {
  const harness = await HarnessClient.start();
  const staticServer = await startStaticServer();
  const browser = await CdpBrowser.launch({ bridgeUrl: harness.bridgeUrl });

  try {
    await browser.goto(staticServer.url);

    // Wait for Tauri runtime hydration from SQLite
    await browser.waitForSelector('button[aria-label="新建文档 (⌘N)"]', { visible: true });
    await browser.waitForSelector('input[id^="doc-title-"]', { visible: true });
    await browser.waitForSelector(".ProseMirror", { visible: true });

    const initialTauriCheck = await browser.eval(`({
      isTauri: window.isTauri === true,
      hasInternals: Boolean(window.__TAURI_INTERNALS__),
      bridgeReady: window.__E2E_BRIDGE_READY__ === true,
      sseState: window.__E2E_SSE_STATE__,
      titleValue: document.querySelector('input[id^="doc-title-"]')?.value || ""
    })`);
    assert.equal(initialTauriCheck.isTauri, true);
    assert.equal(initialTauriCheck.hasInternals, true);
    assert.equal(initialTauriCheck.bridgeReady, true);
    assert.ok(initialTauriCheck.titleValue.length > 0, "Hydrated document should have a non-empty title");

    // Create a brand new document via UI button and edit its title
    await browser.click('button[aria-label="新建文档 (⌘N)"]');
    await browser.waitForFunction(
      `(document.querySelector('input[id^="doc-title-"]')?.value || "") !== ${JSON.stringify(
        initialTauriCheck.titleValue
      )}`
    );

    const newTitleInputId = await browser.eval(
      `document.querySelector('input[id^="doc-title-"]')?.id || ""`
    );
    assert.ok(newTitleInputId.startsWith("doc-title-"));
    const newDocId = newTitleInputId.slice("doc-title-".length);

    // Clear title input and type a unique smoke test title
    await browser.click(`#${newTitleInputId}`);
    await browser.pressKey("a", ["Meta"]);
    await browser.pressKey("Backspace");
    const smokeUiTitle = "E2E Smoke Persistent Doc";
    await browser.type(smokeUiTitle, { selector: `#${newTitleInputId}` });

    // Wait for 300ms debounced persistence + SQLite upsert
    await new Promise((r) => setTimeout(r, 650));

    const treeAfterUiEdit = await harness.invoke("get_workspace_tree", {});
    const persistedDoc = treeAfterUiEdit.blocks.find((b) => b.id === newDocId);
    assert.ok(persistedDoc, "Newly created UI document must exist in SQLite");
    assert.equal(
      persistedDoc.content?.title,
      smokeUiTitle,
      "Edited document title must persist to SQLite via Tauri bridge"
    );

    // Reload the browser cleanly and verify SQLite state re-hydrates into All Docs grid
    await browser.reload();
    await browser.waitForSelector('aside button', { visible: true });
    await browser.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('aside button'))
        .find((el) => (el.textContent || "").includes("All Docs"));
      if (!btn) throw new Error("All Docs nav button not found");
      btn.click();
    })()`);

    await browser.waitForFunction(
      `(document.body?.innerText || "").includes(${JSON.stringify(smokeUiTitle)})`,
      { timeoutMs: 8000 }
    );

    // Verify live MCP sync into open browser via SSE -> db:blocks-changed
    const liveSyncTitle = "Live Sync From MCP Smoke";
    const mcpRes = await harness.mcpRequest("/api/v1/tools/create_page", {
      method: "POST",
      body: {
        spaceId: treeAfterUiEdit.spaces[0].id,
        title: liveSyncTitle,
        markdownContent: "# Live Synced\nContent from external MCP",
      },
    });
    assert.ok(
      mcpRes.status === 200 || mcpRes.status === 201,
      `Unexpected MCP create_page response (${mcpRes.status}): ${mcpRes.text}`
    );

    await browser.waitForFunction(
      `(document.body?.innerText || "").includes(${JSON.stringify(liveSyncTitle)})`,
      { timeoutMs: 8000 }
    );

    const snap = await browser.snapshotDom();
    assert.equal(snap.consoleErrors.length, 0, `Unexpected console errors: ${snap.consoleErrors.join("; ")}`);
    assert.equal(snap.pageErrors.length, 0, `Unexpected page errors: ${snap.pageErrors.join("; ")}`);
  } finally {
    await browser.close();
    await staticServer.close();
    await harness.close();
  }
});
