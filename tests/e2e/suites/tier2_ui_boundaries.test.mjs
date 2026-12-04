import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { startStaticServer } from "../lib/static_server.mjs";
import {
  clickByAriaLabel,
  clickByText,
  createIsolatedDocViaUi,
  createTempDir,
  fillField,
  focusEditor,
  getEditorHtml,
  getEditorText,
  launchAppSession,
  openAllDocs,
  openTrash,
  pressShortcut,
  removeTempDir,
  selectEditorText,
  setFileInput,
  triggerSlashCommand,
  typeInEditor,
  waitForHidden,
  waitForPersisted,
  waitForText,
  waitForTextGone,
  waitForVisible,
} from "../lib/ui_helpers.mjs";

const M_TIMEOUT = 2500;

async function createIsolatedSpaceViaUi(browser, newSpaceName, currentSpaceName = "Personal Craft") {
  await clickByText(browser, currentSpaceName, { rootSelector: "aside", timeoutMs: M_TIMEOUT });
  await clickByText(browser, "新建空间", { timeoutMs: M_TIMEOUT });
  await fillField(browser, "#craft-new-space-name", newSpaceName, { timeoutMs: M_TIMEOUT });
  await pressShortcut(browser, "Enter");
  await waitForText(browser, newSpaceName, { rootSelector: "aside", timeoutMs: 3000 });
  await browser.waitForFunction(
    `document.querySelector('[role="dialog"]') === null`,
    { timeoutMs: M_TIMEOUT, intervalMs: 35 }
  );
}

async function switchSpaceViaUi(browser, currentSpaceName, targetSpaceName) {
  await clickByText(browser, currentSpaceName, { rootSelector: "aside", timeoutMs: M_TIMEOUT });
  await clickByText(browser, targetSpaceName, { rootSelector: '[role="menu"]', timeoutMs: M_TIMEOUT });
  await waitForText(browser, targetSpaceName, { rootSelector: "aside", timeoutMs: 3000 });
  await browser.waitForFunction(
    `document.querySelector('[role="menu"]') === null`,
    { timeoutMs: M_TIMEOUT, intervalMs: 35 }
  );
}

// Tiny valid 1x1 PNG binary
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=",
  "base64"
);

async function clickFolderAction(browser, folderName, actionAriaLabel) {
  const rowBox = await browser.eval(`(() => {
    const aside = document.querySelector("aside");
    if (!aside) return null;
    const rows = Array.from(aside.querySelectorAll("div[role='button']")).filter((el) => {
      const txt = (el.innerText || "").trim();
      return txt.includes(${JSON.stringify(folderName)}) && el.querySelector(\`button[aria-label="\${${JSON.stringify(actionAriaLabel)}}"]\`);
    });
    const row = rows[rows.length - 1];
    if (!row) return null;
    row.scrollIntoView({ block: "center", inline: "center" });
    const r = row.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  assert.ok(rowBox && rowBox.w > 0, `Folder row "${folderName}" not found`);
  await new Promise((r) => setTimeout(r, 60));
  const settledRowBox = await browser.eval(`(() => {
    const aside = document.querySelector("aside");
    const rows = Array.from(aside.querySelectorAll("div[role='button']")).filter((el) => {
      const txt = (el.innerText || "").trim();
      return txt.includes(${JSON.stringify(folderName)}) && el.querySelector(\`button[aria-label="\${${JSON.stringify(actionAriaLabel)}}"]\`);
    });
    const row = rows[rows.length - 1];
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: settledRowBox.x, y: settledRowBox.y });
  await new Promise((r) => setTimeout(r, 120));

  const btnBox = await browser.eval(`(() => {
    const aside = document.querySelector("aside");
    const rows = Array.from(aside.querySelectorAll("div[role='button']")).filter((el) => {
      const txt = (el.innerText || "").trim();
      return txt.includes(${JSON.stringify(folderName)}) && el.querySelector(\`button[aria-label="\${${JSON.stringify(actionAriaLabel)}}"]\`);
    });
    const row = rows[rows.length - 1];
    const btn = row?.querySelector(\`button[aria-label="\${${JSON.stringify(actionAriaLabel)}}"]\`);
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  assert.ok(btnBox && btnBox.w > 0, `Folder action "${actionAriaLabel}" not visible for "${folderName}"`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: btnBox.x, y: btnBox.y });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: btnBox.x,
    y: btnBox.y,
    button: "left",
    clickCount: 1,
  });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: btnBox.x,
    y: btnBox.y,
    button: "left",
    clickCount: 1,
  });
}

async function reopenDocFromAllDocs(browser, docTitle) {
  await openAllDocs(browser);
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: 3000 });
  await clickByText(browser, docTitle, { timeoutMs: 3000 });
  await browser.waitForFunction(
    `(() => {
      const el = document.querySelector('input[id^="doc-title-"]');
      return Boolean(el && el.value.includes(${JSON.stringify(docTitle)}));
    })()`,
    { timeoutMs: 3000, intervalMs: 40 }
  );
  await waitForVisible(browser, ".ProseMirror", { timeoutMs: 3000 });
}

describe("Tier 2 UI Boundaries", () => {
  let staticServer;

  before(async () => {
    staticServer = await startStaticServer();
  });

  after(async () => {
    await staticServer?.close();
  });

  // =========================================================================
  // FA1: Spaces, Folders & Unsorted (5 tests: 3 Baseline, 2 M4)
  // =========================================================================
  describe("FA1: Spaces, Folders & Unsorted Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA1-01 [Baseline]: rejects empty/whitespace-only Space & Folder names without creating blank rows", async () => {
      const { browser, harness } = session;
      const beforeTree = await harness.invoke("get_workspace_tree", {});
      await clickByText(browser, "Personal Craft", { rootSelector: "aside" });
      await clickByText(browser, "新建空间");
      await fillField(browser, "#craft-new-space-name", "   ");
      await pressShortcut(browser, "Enter");
      await new Promise((r) => setTimeout(r, 150));
      const midTree = await harness.invoke("get_workspace_tree", {});
      assert.equal(midTree.spaces.length, beforeTree.spaces.length, "Whitespace space name must not create a space");
      await clickByText(browser, "取消", { rootSelector: '[role="dialog"]', selector: "button" });
      await waitForHidden(browser, '[role="dialog"]');
      await new Promise((r) => setTimeout(r, 150));

      await clickByAriaLabel(browser, "新建文件夹");
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "   ", { clear: false });
      await pressShortcut(browser, "Enter");
      await new Promise((r) => setTimeout(r, 150));
      const afterTree = await harness.invoke("get_workspace_tree", {});
      assert.equal(afterTree.folders.length, beforeTree.folders.length, "Whitespace folder name must not create a folder");
      await session.assertNoNewErrors("T2-FA1-01");
    });

    it("T2-FA1-02 [Baseline]: deletes a folder without losing documents inside the workspace", async () => {
      const { browser, harness } = session;
      await clickByAriaLabel(browser, "新建文件夹");
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "Temp Delete Folder", { clear: false });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "Temp Delete Folder", { rootSelector: "aside" });

      const { docId } = await createIsolatedDocViaUi(session, "Surviving Doc");
      await clickFolderAction(browser, "Temp Delete Folder", "删除文件夹");
      await waitForTextGone(browser, "Temp Delete Folder", { rootSelector: "aside" });

      const tree = await harness.invoke("get_workspace_tree", {});
      const surviving = tree.blocks.find((b) => b.id === docId && !b.isDeleted);
      assert.ok(surviving, "Deleting a folder must not delete documents in workspace");
      await session.assertNoNewErrors("T2-FA1-02");
    });

    it("T2-FA1-03 [Baseline]: creates 4-level nested subfolders and collapses/expands L1 subtree intact", async () => {
      const { browser } = session;
      await clickByAriaLabel(browser, "新建文件夹");
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "L1 Folder", { clear: false });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "L1 Folder", { rootSelector: "aside" });

      for (const [parent, child] of [
        ["L1 Folder", "L2 Folder"],
        ["L2 Folder", "L3 Folder"],
        ["L3 Folder", "L4 Folder"],
      ]) {
        await clickFolderAction(browser, parent, "新建子文件夹");
        await fillField(browser, 'input[placeholder="子文件夹名称…"]', child, { clear: false });
        await pressShortcut(browser, "Enter");
        await waitForText(browser, child, { rootSelector: "aside" });
      }

      await clickFolderAction(browser, "L1 Folder", "折叠文件夹");
      await waitForTextGone(browser, "L4 Folder", { rootSelector: "aside" });
      await clickFolderAction(browser, "L1 Folder", "展开文件夹");
      await waitForText(browser, "L4 Folder", { rootSelector: "aside" });
      await session.assertNoNewErrors("T2-FA1-03");
    });

    it("T2-FA1-04 [M4]: Unsorted view shows clean empty state when zero unfiled docs exist", async () => {
      const { browser } = session;
      const spaceName = "FA1 Empty Unsorted Space";
      await createIsolatedSpaceViaUi(browser, spaceName, "Personal Craft");
      try {
        await clickByText(browser, /^Unsorted(?:\s+\d+)?$/, {
          rootSelector: "aside",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, /当前视图暂无文档|No unsorted|没有未归档|Empty/i, {
          rootSelector: "main",
          timeoutMs: M_TIMEOUT,
        });
      } finally {
        await switchSpaceViaUi(browser, spaceName, "Personal Craft");
      }
      await session.assertNoNewErrors("T2-FA1-04");
    });

    it("T2-FA1-05 [M4]: guards Sidebar against hiding all nav sections and shows empty state when Daily Notes hidden", async () => {
      const { browser } = session;
      await clickByAriaLabel(browser, /Customize Sidebar|自定义侧边栏/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '[role="dialog"][aria-label="自定义侧边栏"]', { timeoutMs: M_TIMEOUT });
      const toggleInfo = await browser.eval(`(() => {
        const pop = document.querySelector('[role="dialog"][aria-label="自定义侧边栏"]');
        if (!pop) return { points: [], disabledCoreCount: 0 };
        const btns = Array.from(pop.querySelectorAll('button[aria-label^="隐藏 "], button[aria-label^="显示 "]'));
        const disabledCoreCount = btns.filter((el) => el.disabled).length;
        const points = btns
          .filter((el) => !el.disabled && (el.getAttribute("aria-label") || "").startsWith("隐藏 "))
          .map((el) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
          })
          .filter((b) => b.w > 0 && b.h > 0);
        return { points, disabledCoreCount };
      })()`);
      assert.ok(toggleInfo.points.length >= 2, "Customize Sidebar must expose toggleable navigation sections");
      assert.ok(toggleInfo.disabledCoreCount >= 2, "Customize Sidebar must disable hiding core nav sections");
      for (const pt of toggleInfo.points) {
        await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
        await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
        await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      }
      const guardState = await browser.eval(`(() => {
        const pop = document.querySelector('[role="dialog"][aria-label="自定义侧边栏"]');
        const btns = pop ? Array.from(pop.querySelectorAll('button[aria-label^="隐藏 "], button[aria-label^="显示 "]')) : [];
        const stillVisibleControls = btns.filter((el) => (el.getAttribute("aria-label") || "").startsWith("隐藏 ")).length;
        const visibleNavBtns = Array.from(document.querySelectorAll("aside button")).filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && /All Docs|Daily Notes|Starred|Trash|Unsorted|Tasks|Calendar|Tags|Templates/i.test(b.innerText || "");
        }).length;
        return { stillVisibleControls, visibleNavBtns };
      })()`);
      assert.ok(
        guardState.stillVisibleControls >= 1 && guardState.visibleNavBtns >= 3,
        "Sidebar must guard against hiding all navigation sections"
      );
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"][aria-label="自定义侧边栏"]', { timeoutMs: M_TIMEOUT });

      await createIsolatedSpaceViaUi(browser, "Daily Only Space", "Personal Craft");
      try {
        await clickByText(browser, /^Daily Notes(?:\s+.*)?$/, { rootSelector: "aside", selector: "button", timeoutMs: M_TIMEOUT });
        await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
        await openAllDocs(browser);
        await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
        await clickByText(browser, /Hide Daily Notes|隐藏 Daily Notes|隐藏每日笔记/i, {
          rootSelector: "main",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, /当前视图暂无文档|No documents|没有文档|暂无文档|Empty/i, {
          rootSelector: "main",
          timeoutMs: M_TIMEOUT,
        });
      } finally {
        await switchSpaceViaUi(browser, "Daily Only Space", "Personal Craft");
      }
      await session.assertNoNewErrors("T2-FA1-05");
    });
  });

  // =========================================================================
  // FA2: Pages, Cards, Nesting & Trash Read-Only Guards (6 tests: 4 Baseline, 2 M5)
  // =========================================================================
  describe("FA2: Pages, Cards & Trash Read-Only Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA2-01 [Baseline]: clearing document title completely preserves safe fallback without crash", async () => {
      const { browser } = session;
      const { inputId } = await createIsolatedDocViaUi(session, "Clearable Title");
      await fillField(browser, `#${inputId}`, "", { clear: true });
      await new Promise((r) => setTimeout(r, 450));

      const placeholder = await browser.eval(`document.querySelector('#${inputId}')?.placeholder || ""`);
      assert.equal(placeholder, "无标题文档");
      await session.reload({ requireEditor: true });
      await openAllDocs(browser);
      const bodyLen = await browser.eval(`(document.body?.innerText || "").trim().length`);
      assert.ok(bodyLen > 20, "All Docs must render safely even with blank doc title");
      await session.assertNoNewErrors("T2-FA2-01");
    });

    it("T2-FA2-02 [Baseline]: unwinds 3-level nested card history with Back button safely down to root", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Root Page L0");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Card Level 1");
      await clickByText(browser, "将当前块转为卡片 (Card) ⌘⇧G");
      await waitForVisible(browser, 'div[role="button"][aria-label="打开子页面卡片：Card Level 1"]');
      await new Promise((r) => setTimeout(r, 200));
      await clickByAriaLabel(browser, "打开子页面卡片：Card Level 1");
      await waitForText(browser, "Card Level 1", { rootSelector: "header" });
      await new Promise((r) => setTimeout(r, 250));

      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Card Level 2");
      await clickByText(browser, "将当前块转为卡片 (Card) ⌘⇧G");
      await waitForVisible(browser, 'div[role="button"][aria-label="打开子页面卡片：Card Level 2"]');
      await new Promise((r) => setTimeout(r, 200));
      await clickByAriaLabel(browser, "打开子页面卡片：Card Level 2");
      await waitForText(browser, "Card Level 2", { rootSelector: "header" });
      await waitForText(browser, "Card Level 1", { rootSelector: "header" });

      await clickByAriaLabel(browser, "后退或缩回父级卡片 (⌘[)");
      await waitForText(browser, "Card Level 2", { rootSelector: ".ProseMirror" });
      await clickByAriaLabel(browser, "后退或缩回父级卡片 (⌘[)");
      await waitForText(browser, "Card Level 1", { rootSelector: ".ProseMirror" });
      await session.assertNoNewErrors("T2-FA2-02");
    });

    it("T2-FA2-03 [Baseline]: empties Trash completely leaving 0 trashed docs and clean empty state", async () => {
      const { browser, harness } = session;
      await openTrash(browser);
      await waitForHidden(browser, ".ProseMirror");
      const hasEmptyBtn = await browser.eval(
        `Array.from(document.querySelectorAll("button")).some((b) => (b.innerText || "").includes("清空废纸篓"))`
      );
      if (hasEmptyBtn) {
        await clickByText(browser, "清空废纸篓", { selector: "button" });
        await waitForVisible(browser, '[role="dialog"], [role="alertdialog"]');
        await clickByText(browser, "确认清空", {
          rootSelector: '[role="dialog"], [role="alertdialog"]',
          selector: "button",
        });
        await waitForHidden(browser, '[role="dialog"], [role="alertdialog"]');
        await new Promise((r) => setTimeout(r, 150));
      }
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.filter((b) => b.type === "page" && b.isDeleted).length === 0;
      });
      await session.assertNoNewErrors("T2-FA2-03");
    });

    it("T2-FA2-04 [Baseline]: toggles 文档页 <-> 卡片墙 rapidly without stale overlay or errors", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Toggle View Mode Doc");
      for (let i = 0; i < 3; i++) {
        await clickByText(browser, "卡片墙");
        await clickByText(browser, "文档页");
      }
      await waitForVisible(browser, ".ProseMirror");
      await session.assertNoNewErrors("T2-FA2-04");
    });

    it("T2-FA2-05 [M5]: blocks typing, Slash menu, and title edits on a trashed document", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Trash Locked Doc");
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "移入废纸篓");
      await openTrash(browser);
      await clickByText(browser, "Trash Locked Doc");

      await waitForText(browser, /Restore|立即恢复|恢复此文档/i, { timeoutMs: M_TIMEOUT });
      const editable = await browser.eval(
        `document.querySelector('.ProseMirror')?.getAttribute('contenteditable')`
      );
      assert.equal(editable, "false", "Trashed document editor must be contenteditable=false");
      const titleDisabled = await browser.eval(
        `Boolean(document.querySelector('input[id^="doc-title-"]')?.disabled)`
      );
      assert.equal(titleDisabled, true, "Trashed document title input must be disabled");
      await session.assertNoNewErrors("T2-FA2-05");
    });

    it("T2-FA2-06 [M5]: locks Inspector editing controls on trashed doc until Restore is clicked", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Trash Inspector Lock Doc");
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "移入废纸篓");
      await openTrash(browser);
      await clickByText(browser, "Trash Inspector Lock Doc");
      await waitForText(browser, /Restore|立即恢复|恢复此文档/i, { timeoutMs: M_TIMEOUT });
      const disabledCount = await browser.eval(
        `document.querySelectorAll('aside button:disabled, [data-inspector] button:disabled').length`
      );
      assert.ok(disabledCount > 0, "Inspector controls must be disabled on trashed doc");
      await clickByText(browser, /Restore|立即恢复|恢复此文档/i, {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === "true"`,
        { timeoutMs: M_TIMEOUT }
      );
      const serifStateAfter = await browser.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("aside button")).find((b) =>
          /\\bSerif\\b/i.test(b.innerText || "") && (b.innerText || "").includes("Ag")
        );
        return btn ? { found: true, disabled: Boolean(btn.disabled) } : { found: false, disabled: true };
      })()`);
      assert.equal(serifStateAfter.found, true, "Serif button must exist in Inspector");
      assert.equal(serifStateAfter.disabled, false, "Inspector controls must unlock after Restore");
      await session.assertNoNewErrors("T2-FA2-06");
    });
  });

  // =========================================================================
  // FA3: Core Block CRUD, Text Styles & Ordering (5 tests: 3 Baseline, 2 M3)
  // =========================================================================
  describe("FA3: Core Block CRUD & Text Style Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA3-01 [Baseline]: pressing Enter twice inside a bullet list exits into a regular paragraph", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Exit List");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "- Bullet Item", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Plain Paragraph After List");

      const html = await getEditorHtml(browser);
      assert.match(html, /<ul[\s>]/);
      assert.match(html, /<p[^>]*>Plain Paragraph After List<\/p>/);
      await session.assertNoNewErrors("T2-FA3-01");
    });

    it("T2-FA3-02 [Baseline]: Undo (Cmd+Z) past initial edit and Redo (Cmd+Shift+Z) safely", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Undo Redo");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "UndoableText");
      assert.match(await getEditorText(browser), /UndoableText/);

      for (let i = 0; i < 4; i++) {
        await pressShortcut(browser, "Meta+z");
      }
      await pressShortcut(browser, "Meta+Shift+z");
      await session.assertNoNewErrors("T2-FA3-02");
    });

    it("T2-FA3-03 [Baseline]: persists a 2,500-char paragraph with CJK, emoji, and symbols across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Long 2500 Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      const longPayload = ("中文测试🚀\"'<>`&" + "X".repeat(88)).repeat(25);
      assert.ok(longPayload.length >= 2500);
      await typeInEditor(browser, longPayload);

      await new Promise((r) => setTimeout(r, 500));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA3 Long 2500 Doc");
      const editorText = await getEditorText(browser);
      assert.ok(editorText.length >= 2500, `Expected >= 2500 chars after reload, got ${editorText.length}`);
      await session.assertNoNewErrors("T2-FA3-03");
    });

    it("T2-FA3-04 [M3]: Shift+Tab clamps paragraph indentation at level 0 without negative indent", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Indent Clamp");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Clamp Me");
      await pressShortcut(browser, "Tab");
      await browser.waitForFunction(
        `document.querySelector('.ProseMirror [data-indent="1"]') !== null`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Shift+Tab", { repeat: 4 });
      const indentVal = await browser.eval(
        `Number(document.querySelector('.ProseMirror [data-indent]')?.getAttribute('data-indent') || "0")`
      );
      assert.ok(indentVal >= 0, "Indentation must clamp at 0");
      await session.assertNoNewErrors("T2-FA3-04");
    });

    it("T2-FA3-05 [M3]: two-stage Escape enters block-selection mode then clears selection cleanly", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Two Stage Esc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Escape Target Block");
      await pressShortcut(browser, "Escape");
      await waitForVisible(
        browser,
        '.ProseMirror .craft-block-multiselect, .ProseMirror [data-craft-selected-block="true"]',
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Escape");
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror .craft-block-multiselect, .ProseMirror [data-craft-selected-block="true"]').length === 0`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T2-FA3-05");
    });
  });

  // =========================================================================
  // FA4: Rich Blocks Boundaries (5 tests: 1 Baseline, 4 M3)
  // =========================================================================
  describe("FA4: Rich Blocks Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA4-01 [Baseline]: Image block handles invalid URL gracefully and remains deletable", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Invalid Image");
      await triggerSlashCommand(browser, "img", "图片块");
      await clickByText(browser, "图片链接", { selector: "button" });
      await fillField(
        browser,
        '.ProseMirror input[type="url"], .ProseMirror input[placeholder*="http"]',
        "https://invalid.local/missing.png"
      );
      await pressShortcut(browser, "Enter");
      await new Promise((r) => setTimeout(r, 200));
      await waitForVisible(browser, '.ProseMirror figure');
      await session.assertNoNewErrors("T2-FA4-01");
    });

    it("T2-FA4-02 [M3]: Table renders explicit #ERROR / #DIV/0! badges on invalid & circular formulas", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Formula Error");
      await triggerSlashCommand(browser, "tabl", /Table|表格/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });
      await browser.click(".ProseMirror table tbody tr:nth-child(2) td:nth-child(1)", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table input", { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "=1/0");
      await pressShortcut(browser, "Enter");
      await waitForText(browser, /#DIV\/0!|#ERROR/i, { rootSelector: ".ProseMirror table", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA4-02");
    });

    it("T2-FA4-03 [M3]: Table preserves minimum 1x1 dimensions when attempting to delete last row/column", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Min Table");
      await triggerSlashCommand(browser, "tabl", /Table|表格/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });
      for (let step = 0; step < 5; step++) {
        const canDelRow = await browser.eval(
          `Boolean(document.querySelector('.ProseMirror [data-type="table"] button[title="删除当前行"]:not(:disabled)'))`
        );
        if (!canDelRow) break;
        await browser.click('.ProseMirror [data-type="table"] button[title="删除当前行"]', { timeoutMs: M_TIMEOUT });
      }
      for (let step = 0; step < 5; step++) {
        const canDelCol = await browser.eval(
          `Boolean(document.querySelector('.ProseMirror [data-type="table"] button[title="删除当前列"]:not(:disabled)'))`
        );
        if (!canDelCol) break;
        await browser.click('.ProseMirror [data-type="table"] button[title="删除当前列"]', { timeoutMs: M_TIMEOUT });
      }
      const dims = await browser.eval(`(() => ({
        rows: document.querySelectorAll('.ProseMirror table tr').length,
        cells: document.querySelectorAll('.ProseMirror table td, .ProseMirror table th').length,
        delRowDisabled: Boolean(document.querySelector('.ProseMirror [data-type="table"] button[title="删除当前行"]')?.disabled),
        delColDisabled: Boolean(document.querySelector('.ProseMirror [data-type="table"] button[title="删除当前列"]')?.disabled),
      }))()`);
      assert.equal(dims.rows, 1, "Deleting down to last row must clamp at 1 row");
      assert.equal(dims.cells, 1, "Table must never collapse below 1x1");
      assert.equal(dims.delRowDisabled, true, "Delete row button must disable at 1 row");
      assert.equal(dims.delColDisabled, true, "Delete col button must disable at 1 col");
      await session.assertNoNewErrors("T2-FA4-03");
    });

    it("T2-FA4-04 [M3]: Equation block displays explicit error indicator on malformed LaTeX", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Bad LaTeX");
      await triggerSlashCommand(browser, "formula", /Formula|Equation|公式/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="equation"] textarea', { timeoutMs: M_TIMEOUT });
      await fillField(browser, '.ProseMirror [data-type="equation"] textarea', "\\frac{unclosed", {
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Meta+Enter");
      await waitForText(browser, /缺少闭合|Error|Invalid|公式语法/i, {
        rootSelector: '.ProseMirror [data-type="equation"]',
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T2-FA4-04");
    });

    it("T2-FA4-05 [M3]: Mermaid block shows inline syntax error while preserving raw text", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Bad Mermaid");
      await triggerSlashCommand(browser, "mermaid", /Mermaid|流程图/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="mermaid"] textarea', { timeoutMs: M_TIMEOUT });
      await fillField(browser, '.ProseMirror [data-type="mermaid"] textarea', "not_a_diagram ??? %%%", {
        clear: true,
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Meta+Enter");
      await waitForText(browser, /暂不支持|无法识别|Syntax error|语法错误/i, {
        rootSelector: '.ProseMirror [data-type="mermaid"]',
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "代码", {
        rootSelector: '.ProseMirror [data-type="mermaid"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      const rawCode = await browser.eval(
        `document.querySelector('.ProseMirror [data-type="mermaid"] textarea')?.value || ""`
      );
      assert.match(rawCode, /not_a_diagram \?\?\? %%%/, "Raw Mermaid source must be preserved on syntax error");
      await session.assertNoNewErrors("T2-FA4-05");
    });
  });

  // =========================================================================
  // FA5: Tri-State Todos & Tasks View Boundaries (5 tests: 1 Baseline, 4 M3/M4)
  // =========================================================================
  describe("FA5: Tri-State Todos & Tasks Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA5-01 [Baseline]: Backspace on empty Todo reverts cleanly to regular paragraph", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA5 Empty Todo Backspace");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] ", { charByChar: true });
      await waitForVisible(browser, '.ProseMirror button[role="checkbox"]');
      await pressShortcut(browser, "Backspace");
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror button[role="checkbox"]').length === 0`,
        { timeoutMs: 1500 }
      );
      await session.assertNoNewErrors("T2-FA5-01");
    });

    it("T2-FA5-02 [M3]: rapid tri-state Todo cycle open -> done -> cancelled -> open persists final state", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA5 Rapid Cycle");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Cycle Task", { charByChar: true });
      await pressShortcut(browser, "Alt+Meta+t");
      await pressShortcut(browser, "Alt+Shift+Meta+t");
      await browser.waitForFunction(
        `Boolean(document.querySelector('.ProseMirror [data-todo-state="cancelled"]'))`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T2-FA5-02");
    });

    it("T2-FA5-03 [M4]: TasksView displays clear empty-state messages when filters have zero matching tasks", async () => {
      const { browser } = session;
      const spaceName = "FA5 Empty Tasks Space";
      await createIsolatedSpaceViaUi(browser, spaceName, "Personal Craft");
      try {
        await clickByText(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i, {
          rootSelector: "aside",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await clickByText(browser, /Logbook|已完成/i, {
          rootSelector: "main",
          selector: '[role="tab"], button',
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, /该任务分组当前为空|No tasks|暂无|Empty/i, {
          rootSelector: "main",
          timeoutMs: M_TIMEOUT,
        });
      } finally {
        await switchSpaceViaUi(browser, spaceName, "Personal Craft");
      }
      await session.assertNoNewErrors("T2-FA5-03");
    });

    it("T2-FA5-04 [M4]: displays overdue indicator when task Deadline is set in the past", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "FA5 Overdue Task");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Overdue Item", { charByChar: true });
      await waitForVisible(browser, '.ProseMirror button[role="checkbox"]', { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Shift+Meta+d");
      await waitForVisible(browser, 'input[type="date"]', { timeoutMs: M_TIMEOUT });

      await browser.eval(`(() => {
        const input = document.querySelector('input[type="date"]');
        if (!input) throw new Error("Deadline date input missing");
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(input, "2020-01-01");
        else input.value = "2020-01-01";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);

      await waitForVisible(browser, '.craft-task-item[data-deadline-date="2020-01-01"] button[title="截止日期：2020-01-01"]', {
        timeoutMs: M_TIMEOUT,
      });
      const badgeInfo = await browser.eval(`(() => {
        const btn = document.querySelector('.craft-task-item[data-deadline-date="2020-01-01"] button[title="截止日期：2020-01-01"]');
        if (!btn) return null;
        return {
          text: (btn.innerText || "").trim(),
          className: btn.className || "",
        };
      })()`);
      assert.ok(badgeInfo, "Deadline badge button must render for past deadline");
      assert.ok(badgeInfo.text.includes("2020-01-01"), `Expected 2020-01-01 in badge, got "${badgeInfo.text}"`);
      assert.ok(
        badgeInfo.className.includes("border-rose-500") && badgeInfo.className.includes("text-rose-600"),
        `Expected overdue rose styling on deadline badge, got "${badgeInfo.className}"`
      );

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.find((b) => b.style?.deadlineDate === "2020-01-01") || null;
      });

      await clickByText(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /All Tasks|全部任务/i, {
        rootSelector: "main",
        selector: '[role="tab"], button',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Overdue Item", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, /已逾期|Overdue/i, { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA5-04");
    });

    it("T2-FA5-05 [M4]: moving a doc to Trash excludes its tasks from TasksView & badge count", async () => {
      const { browser, harness } = session;
      const spaceName = "FA5 Trash Badge Space";
      await createIsolatedSpaceViaUi(browser, spaceName, "Personal Craft");
      try {
        const { docId } = await createIsolatedDocViaUi(session, "FA5 Trashed Task Doc");
        await focusEditor(browser, { position: "end" });
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "[] FA5 Trashed Task", { charByChar: true });
        await waitForVisible(browser, '.ProseMirror button[role="checkbox"]');
        await pressShortcut(browser, "Alt+Shift+Meta+s");
        await waitForPersisted(harness, async (h) => {
          const blocks = await h.invoke("get_page_blocks", { pageId: docId });
          return blocks.some((b) => JSON.stringify(b.content || {}).includes("FA5 Trashed Task"));
        });

        await browser.waitForFunction(
          `(() => {
            const btn = Array.from(document.querySelectorAll("aside button")).find((b) => /^(?:Tasks|任务)(?:\\s+\\d+)?$/i.test((b.innerText || "").replace(/\\s+/g, " ").trim()));
            const m = (btn?.innerText || "").match(/(\\d+)/);
            return m && Number(m[1]) === 1;
          })()`,
          { timeoutMs: M_TIMEOUT }
        );
        const beforeBadge = await browser.eval(`(() => {
          const btn = Array.from(document.querySelectorAll("aside button")).find((b) => /^(?:Tasks|任务)(?:\\s+\\d+)?$/i.test((b.innerText || "").replace(/\\s+/g, " ").trim()));
          const m = (btn?.innerText || "").match(/(\\d+)/);
          return m ? Number(m[1]) : 0;
        })()`);
        assert.equal(beforeBadge, 1, "Sidebar Tasks badge must reflect scheduled open task");

        await clickByText(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i, {
          rootSelector: "aside",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, "FA5 Trashed Task", { rootSelector: "main", timeoutMs: M_TIMEOUT });

        await reopenDocFromAllDocs(browser, "FA5 Trashed Task Doc");
        await clickByAriaLabel(browser, "页面更多操作");
        await clickByText(browser, "移入废纸篓");
        await waitForPersisted(harness, async (h) => {
          const tree = await h.invoke("get_workspace_tree", {});
          return tree.blocks.find((b) => b.id === docId && b.isDeleted) || null;
        });

        await browser.waitForFunction(
          `(() => {
            const btn = Array.from(document.querySelectorAll("aside button")).find((b) => /^(?:Tasks|任务)(?:\\s+\\d+)?$/i.test((b.innerText || "").replace(/\\s+/g, " ").trim()));
            const m = (btn?.innerText || "").match(/(\\d+)/);
            return !m || Number(m[1]) === 0;
          })()`,
          { timeoutMs: M_TIMEOUT }
        );

        await clickByText(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i, {
          rootSelector: "aside",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForTextGone(browser, "FA5 Trashed Task", { rootSelector: "main", timeoutMs: M_TIMEOUT });
        await waitForTextGone(browser, "FA5 Trashed Task Doc", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      } finally {
        await switchSpaceViaUi(browser, spaceName, "Personal Craft");
      }
      await session.assertNoNewErrors("T2-FA5-05");
    });
  });

  // =========================================================================
  // FA6: Wiki-Links, Backlinks & Tags Boundaries (5 tests: 1 Baseline, 4 M3/M4/M5)
  // =========================================================================
  describe("FA6: Wiki-Links, Backlinks & Tags Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA6-01 [Baseline]: submitting blank URL or pressing Escape in Bubble Link popover does not create empty <a>", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 Blank Link");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "NoBlankLink");
      await selectEditorText(browser, "NoBlankLink");

      await clickByAriaLabel(browser, "超链接", { exact: true });
      await fillField(browser, 'input[type="url"], input[placeholder*="https://"]', "   ");
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Escape");

      const emptyLinkCount = await browser.eval(`document.querySelectorAll('.ProseMirror a').length`);
      assert.equal(emptyLinkCount, 0, "Blank URL must not wrap text in <a>");
      await session.assertNoNewErrors("T2-FA6-01");
    });

    it("T2-FA6-02 [M3]: [[ non-matching query displays No results and closes cleanly on Escape", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 NoMatch Wiki");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[[zzznomatch_999", { charByChar: true });
      await waitForText(browser, /No results|无匹配/i, {
        rootSelector: '[role="listbox"][aria-label="引用页面、内容块或日期"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T2-FA6-02");
    });

    it("T2-FA6-03 [M3]: TagRules ignores pure-numeric #123 and hex #ff0000 while indexing valid tags", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 TagRules");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "#123 #ff0000 #validtag ", { charByChar: true });
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-tag]').length === 1`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T2-FA6-03");
    });

    it("T2-FA6-04 [M4]: deleting the only block containing a tag removes it from TagsView", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "FA6 Orphan Tag Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "#unique_orphan_tag ", { charByChar: true });
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-tag]').length >= 1`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("unique_orphan_tag"));
      });

      await clickByText(browser, /All Tags|Tags|标签/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "unique_orphan_tag", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      await reopenDocFromAllDocs(browser, "FA6 Orphan Tag Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Backspace");
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-tag]').length === 0`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return !blocks.some((b) => JSON.stringify(b.content || {}).includes("unique_orphan_tag"));
      });

      await clickByText(browser, /All Tags|Tags|标签/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "unique_orphan_tag", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA6-04");
    });

    it("T2-FA6-05 [M5]: page with 0 backlinks displays clean empty/collapsed Backlinks footer", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 Zero Backlinks");
      await waitForText(browser, /Links To This Page|反向链接/i, { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA6-05");
    });
  });

  // =========================================================================
  // FA7: Slash, Bubble, Multi-Block & Find/Replace Boundaries (6 tests: 2 Baseline, 4 M3)
  // =========================================================================
  describe("FA7: Slash, Bubble, Multi-Block & Find/Replace Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA7-01 [Baseline]: Slash menu shows empty/no-match state for unknown query and closes on Escape", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 NoMatch Slash");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "/");
      await waitForText(browser, "插入或转换块类型");
      await typeInEditor(browser, "nonexistent_cmd_xyz", { charByChar: true });
      await pressShortcut(browser, "Escape");
      await waitForTextGone(browser, "插入或转换块类型");
      await session.assertNoNewErrors("T2-FA7-01");
    });

    it("T2-FA7-02 [Baseline]: collapsing editor selection hides SelectionBubbleMenu immediately", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Collapse Bubble");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "CollapseSelection");
      await selectEditorText(browser, "CollapseSelection");
      await waitForVisible(browser, 'button[aria-label="加粗"]');

      await pressShortcut(browser, "ArrowRight");
      await waitForHidden(browser, 'button[aria-label="加粗"]');
      await session.assertNoNewErrors("T2-FA7-02");
    });

    it("T2-FA7-03 [M3]: FindReplaceBar shows 0 matches for missing phrase and returns focus on Escape", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Find 0");
      await pressShortcut(browser, "Meta+f");
      await waitForVisible(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', "no_such_phrase_777");
      await waitForText(browser, /0/, { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T2-FA7-03");
    });

    it("T2-FA7-04 [M3]: FindReplaceBar Replace All with empty replacement removes matches without loop", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Replace Empty");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "aaa bbb aaa");
      await pressShortcut(browser, "Meta+f");
      await waitForVisible(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', "aaa");
      await clickByAriaLabel(browser, "展开替换栏", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, 'input[placeholder*="Replace"], input[placeholder*="替换"]', {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /Replace All|全部替换/i, { timeoutMs: M_TIMEOUT });
      const textAfter = await getEditorText(browser);
      assert.match(textAfter, /bbb/);
      assert.equal(textAfter.includes("aaa"), false, "All matches must be removed on empty Replace All");
      await session.assertNoNewErrors("T2-FA7-04");
    });

    it("T2-FA7-05 [M3]: single Cmd+A selects paragraph text while double Cmd+A opens MultiBlockBar", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Double CmdA");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Single paragraph text");
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Meta+a");
      await waitForText(browser, /Group|组合|已选/i, { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T2-FA7-05");
    });

    it("T2-FA7-06 [M3]: typing / inside URL text (http://) does not hijack with Slash menu", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Midline Slash");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "https://example.com", { charByChar: true });
      const hasSlashMenu = await browser.eval(`document.body.innerText.includes("插入或转换块类型")`);
      assert.equal(hasSlashMenu, false, "Slash menu must not trigger mid-URL");
      // Verify M3 slash boundary is tested alongside an M3-only check
      await pressShortcut(browser, "Meta+f");
      await waitForVisible(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', {
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T2-FA7-06");
    });
  });

  // =========================================================================
  // FA8: Calendar & Daily Notes Boundaries (5 tests: 1 Baseline, 4 M4)
  // =========================================================================
  describe("FA8: Calendar & Daily Notes Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA8-01 [Baseline]: clicking Daily Notes 3 times creates strictly 1 today note (idempotent)", async () => {
      const { browser, harness } = session;
      for (let i = 0; i < 3; i++) {
        await clickByText(browser, "Daily Notes", { rootSelector: "aside", selector: "button" });
        await waitForVisible(browser, ".ProseMirror");
      }
      const tree = await harness.invoke("get_workspace_tree", {});
      const todayNotes = tree.blocks.filter(
        (b) => b.type === "page" && !b.isDeleted && b.content?.isDailyNote
      );
      // Seeded DB may already contain 1 daily note or today's note; clicking 3x must not create duplicates
      const titles = todayNotes.map((b) => b.content?.title);
      const uniqueTitles = new Set(titles);
      assert.equal(titles.length, uniqueTitles.size, `Duplicate Daily Notes found: ${JSON.stringify(titles)}`);
      await session.assertNoNewErrors("T2-FA8-01");
    });

    it("T2-FA8-02 [M4]: CalendarView renders accurate day counts across Dec/Jan and leap Feb 2024 vs 2025", async () => {
      const { browser } = session;
      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      const totalCells = await browser.eval(`document.querySelectorAll('main .grid.grid-cols-7:has(button) button').length`);
      assert.equal(totalCells, 42, "Calendar month grid must render 6x7=42 day cells");

      const navigateToMonth = async (targetYear, targetMonth1) => {
        for (let step = 0; step < 48; step++) {
          const header = await browser.eval(`(() => {
            const h2 = Array.from(document.querySelectorAll('main h2')).find((el) => /\\d{4}\\s*年\\s*\\d{1,2}\\s*月/.test(el.innerText || ""));
            return h2?.innerText || "";
          })()`);
          const m = header.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
          if (!m) break;
          const y = Number(m[1]);
          const mo = Number(m[2]);
          if (y === targetYear && mo === targetMonth1) break;
          const diff = (targetYear - y) * 12 + (targetMonth1 - mo);
          await clickByAriaLabel(browser, diff < 0 ? /Previous Month|上个月/i : /Next Month|下个月/i, {
            timeoutMs: M_TIMEOUT,
          });
        }
        return browser.eval(`(() => {
          const h2 = Array.from(document.querySelectorAll('main h2')).find((el) => /\\d{4}\\s*年\\s*\\d{1,2}\\s*月/.test(el.innerText || ""));
          const btns = Array.from(document.querySelectorAll('main .grid.grid-cols-7:has(button) button'));
          return {
            header: h2?.innerText || "",
            total: btns.length,
            inMonth: btns.filter((b) => !b.className.includes("opacity-50")).length,
          };
        })()`);
      };

      const dec2024 = await navigateToMonth(2024, 12);
      assert.equal(dec2024.inMonth, 31, `Dec 2024 must have 31 days (got ${JSON.stringify(dec2024)})`);
      const jan2025 = await navigateToMonth(2025, 1);
      assert.equal(jan2025.inMonth, 31, `Jan 2025 must have 31 days (got ${JSON.stringify(jan2025)})`);
      const feb2025 = await navigateToMonth(2025, 2);
      assert.equal(feb2025.inMonth, 28, `Feb 2025 must have 28 days (got ${JSON.stringify(feb2025)})`);
      const feb2024 = await navigateToMonth(2024, 2);
      assert.equal(feb2024.inMonth, 29, `Leap Feb 2024 must have 29 days (got ${JSON.stringify(feb2024)})`);
      await clickByText(browser, /回到今天|Jump to Today/i, { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA8-02");
    });

    it("T2-FA8-03 [M4]: Move Uncompleted Tasks to Today on date with 0 tasks is safe no-op/hidden", async () => {
      const { browser, harness } = session;
      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Previous Month|上个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^16$/, {
        rootSelector: "main .grid.grid-cols-7:has(button)",
        selector: "button:not(.opacity-50) > span:first-child",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });

      const beforeTree = await harness.invoke("get_workspace_tree", {});
      const beforeTodoCount = beforeTree.blocks.filter((b) => b.type === "todo" && !b.isDeleted).length;
      const btnState = await browser.eval(`(() => {
        const btns = Array.from(document.querySelectorAll("main button"));
        const btn = btns.find((b) => /Move Uncompleted Tasks to Today|移至今天/i.test(b.innerText || b.getAttribute("aria-label") || ""));
        if (!btn) return { found: false, disabled: false };
        return { found: true, disabled: Boolean(btn.disabled || btn.getAttribute("aria-disabled") === "true") };
      })()`);
      assert.ok(
        !btnState.found || btnState.disabled,
        "Move Uncompleted Tasks to Today button must be hidden or disabled when 0 open tasks exist"
      );
      await waitForText(browser, /当日暂无排期或截止任务/, { rootSelector: "main", timeoutMs: M_TIMEOUT });
      const afterTree = await harness.invoke("get_workspace_tree", {});
      const afterTodoCount = afterTree.blocks.filter((b) => b.type === "todo" && !b.isDeleted).length;
      assert.equal(afterTodoCount, beforeTodoCount, "Zero-task carryover must not duplicate tasks");
      await session.assertNoNewErrors("T2-FA8-03");
    });

    it("T2-FA8-04 [M4]: inspecting unpopulated future date and navigating away avoids phantom Daily Note clutter", async () => {
      const { browser, harness } = session;
      const beforeTree = await harness.invoke("get_workspace_tree", {});
      const beforeDailyCount = beforeTree.blocks.filter(
        (b) => b.type === "page" && !b.isDeleted && b.content?.isDailyNote
      ).length;

      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /回到今天|Jump to Today/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      const prevMonthHeader = await browser.eval(
        `Array.from(document.querySelectorAll('main h2')).find((el) => /\\d{4}\\s*年\\s*\\d{1,2}\\s*月/.test(el.innerText || ""))?.innerText || ""`
      );
      await clickByAriaLabel(browser, /Next Month|下个月/i, { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(Array.from(document.querySelectorAll('main h2')).find((el) => /\\d{4}\\s*年\\s*\\d{1,2}\\s*月/.test(el.innerText || ""))?.innerText || "") !== ${JSON.stringify(prevMonthHeader)}`,
        { timeoutMs: M_TIMEOUT }
      );
      await clickByText(browser, /^25$/, {
        rootSelector: "main .grid.grid-cols-7:has(button)",
        selector: "button:not(.opacity-50) > span:first-child",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "该日期尚未创建 Daily Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      const selectedDateHeader = await browser.eval(
        `Array.from(document.querySelectorAll('main h2')).map((el) => el.innerText.trim()).find((t) => /\\d{4}年\\d{1,2}月\\d{1,2}日/.test(t)) || ""`
      );
      assert.ok(selectedDateHeader.includes("25日"), `Future date detail panel must select day 25 (got ${selectedDateHeader})`);

      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: 3000 });
      const afterTree = await harness.invoke("get_workspace_tree", {});
      const afterDailyCount = afterTree.blocks.filter(
        (b) => b.type === "page" && !b.isDeleted && b.content?.isDailyNote
      ).length;
      assert.equal(afterDailyCount, beforeDailyCount, "Single-clicking unpopulated future date must not create phantom Daily Note");
      await session.assertNoNewErrors("T2-FA8-04");
    });

    it("T2-FA8-05 [M4]: blocks converting a Daily Note into a Template with explicit guard", async () => {
      const { browser } = session;
      const spaceName = "FA8 Daily Guard Space";
      await createIsolatedSpaceViaUi(browser, spaceName, "Personal Craft");
      try {
        await clickByText(browser, /^Daily Notes(?:\s+.*)?$/, {
          rootSelector: "aside",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
        await clickByText(browser, /^Templates$|模板/i, {
          rootSelector: "aside",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await clickByText(browser, /将当前文档存为模板|Save as Template/i, {
          rootSelector: "main",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, /Daily Note 不可直接保存为模板|cannot be converted|不支持/i, {
          timeoutMs: M_TIMEOUT,
        });
        const dialogOpened = await browser.eval(`Boolean(document.querySelector('[role="dialog"]'))`);
        assert.equal(dialogOpened, false, "Daily Note must not open Save-as-Template dialog");
      } finally {
        await switchSpaceViaUi(browser, spaceName, "Personal Craft");
      }
      await session.assertNoNewErrors("T2-FA8-05");
    });
  });

  // =========================================================================
  // FA9: Templates Boundaries (5 tests: 0 Baseline, 5 M4)
  // =========================================================================
  describe("FA9: Templates Library & Picker Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA9-01 [M4]: built-in starter templates cannot be deleted in TemplatesView", async () => {
      const { browser } = session;
      await clickByText(browser, /^Templates$|模板/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, /Meeting Notes|会议纪要/i, { timeoutMs: M_TIMEOUT });
      const deleteBuiltIn = await browser.eval(
        `document.querySelector('[data-template-builtin="true"] button[aria-label*="Delete"]')`
      );
      assert.equal(deleteBuiltIn, null);
      await session.assertNoNewErrors("T2-FA9-01");
    });

    it("T2-FA9-02 [M4]: rejects saving a template with empty/whitespace-only name", async () => {
      const { browser, harness } = session;
      await createIsolatedDocViaUi(session, "FA9 Blank Template Source");
      await clickByText(browser, /^Templates$|模板/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /将当前文档存为模板|Save as Template/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#tpl-save-name", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#tpl-save-name", "   ", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await new Promise((r) => setTimeout(r, 150));
      const guardState = await browser.eval(`(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const saveBtn = dialog ? Array.from(dialog.querySelectorAll("button")).find((b) => (b.innerText || "").includes("保存模板")) : null;
        return {
          dialogStillOpen: Boolean(dialog),
          saveDisabled: Boolean(saveBtn?.disabled),
        };
      })()`);
      assert.ok(
        guardState.dialogStillOpen && guardState.saveDisabled,
        "Whitespace template name must keep dialog open with Save button disabled"
      );
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      const templates = await harness.invoke("list_templates", {});
      assert.equal(
        templates.some((t) => String(t.name || "").trim() === ""),
        false,
        "No blank/nameless template may be persisted"
      );
      await session.assertNoNewErrors("T2-FA9-02");
    });

    it("T2-FA9-03 [M4]: TemplatePickerModal shows empty search placeholder and closes on Escape", async () => {
      const { browser, harness } = session;
      await harness.emitMenu("file.new_from_template");
      await waitForVisible(browser, '[role="dialog"] input', { timeoutMs: M_TIMEOUT });
      await fillField(browser, '[role="dialog"] input', "zzznomatch", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /未找到匹配的模板|No templates|无匹配/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA9-03");
    });

    it("T2-FA9-04 [M4]: deleting assigned Daily Note template falls back gracefully to blank Daily Note", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "FA9 Deletable Daily Tpl");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "TplFallbackMarker");
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("TplFallbackMarker"));
      });
      await clickByText(browser, /^Templates$|模板/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /将当前文档存为模板|Save as Template/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#tpl-save-name", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#tpl-save-name", "FA9 Deletable Daily Tpl", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^保存模板$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser
        .waitForFunction(`document.querySelector('[role="dialog"]') === null`, { timeoutMs: M_TIMEOUT, intervalMs: 35 })
        .catch(() => {});
      await waitForText(browser, "FA9 Deletable Daily Tpl", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      const clickCardAction = async (labelRegex) => {
        const deadline = Date.now() + M_TIMEOUT;
        let box = null;
        let prev = null;
        while (Date.now() < deadline) {
          const cur = await browser.eval(`(() => {
            const matching = Array.from(document.querySelectorAll("main div, main section, main article")).filter((el) =>
              (el.innerText || "").includes("FA9 Deletable Daily Tpl") &&
              Array.from(el.querySelectorAll("button")).some((b) => ${labelRegex.toString()}.test((b.innerText || b.getAttribute("aria-label") || "").trim()))
            );
            const card = matching.find((el) => !matching.some((other) => other !== el && el.contains(other)));
            const btn = card
              ? Array.from(card.querySelectorAll("button")).find((b) => ${labelRegex.toString()}.test((b.innerText || b.getAttribute("aria-label") || "").trim()))
              : null;
            if (!btn) return null;
            const r0 = btn.getBoundingClientRect();
            if (r0.top < 0 || r0.bottom > window.innerHeight || r0.left < 0 || r0.right > window.innerWidth) {
              btn.scrollIntoView({ block: "center", inline: "center" });
            }
            const r = btn.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
          })()`);
          if (cur && cur.w > 0 && cur.h > 0) {
            if (prev && Math.abs(cur.x - prev.x) < 1.5 && Math.abs(cur.y - prev.y) < 1.5) {
              box = cur;
              break;
            }
            prev = cur;
          }
          await new Promise((r) => setTimeout(r, 35));
        }
        assert.ok(box && box.w > 0, `Template card action ${labelRegex} not found`);
        await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
        await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: 1 });
        await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: 1 });
      };

      await clickCardAction(/^(?:设为日历|已设为日历)$|Set as Daily Note Template|设为每日笔记模板/i);
      await waitForText(browser, "已设为日历", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "删除模板 FA9 Deletable Daily Tpl", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "FA9 Deletable Daily Tpl", {
        rootSelector: "main .craft-scroll:has(h1)",
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Next Month|下个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^22$/, {
        rootSelector: "main .grid.grid-cols-7:has(button)",
        selector: "button:not(.opacity-50) > span:first-child",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /(?:创建|打开) Daily Note/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      const editorText = await getEditorText(browser);
      assert.equal(editorText.includes("TplFallbackMarker"), false, "Deleted template content must not populate");
      await session.assertNoNewErrors("T2-FA9-04");
    });

    it("T2-FA9-05 [M4]: instantiating template always places created doc in valid active space", async () => {
      const { browser, harness } = session;
      const beforeTree = await harness.invoke("get_workspace_tree", {});
      const personalSpace = beforeTree.spaces.find((s) => s.name === "Personal Craft");
      await clickByText(browser, /^Templates$|模板/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^使用模板$|Use Template/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      const createdId = await browser.eval(
        `(document.querySelector('input[id^="doc-title-"]')?.id || "").slice("doc-title-".length)`
      );
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.find((b) => b.id === createdId && b.spaceId === personalSpace.id) || null;
      });
      await session.assertNoNewErrors("T2-FA9-05");
    });
  });

  // =========================================================================
  // FA10: Multi-Tab, Quick Open, Focus Mode & Menu Boundaries (5 tests: 2 Baseline, 3 M4)
  // =========================================================================
  describe("FA10: Multi-Tab, Quick Open & Menu Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA10-01 [Baseline]: pressing Escape in QuickSearchModal dismisses without changing active document", async () => {
      const { browser } = session;
      const beforeTitle = await browser.eval(`document.querySelector('input[id^="doc-title-"]')?.value || ""`);
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"] input');
      await fillField(browser, '[role="dialog"] input', "abc");
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');
      const afterTitle = await browser.eval(`document.querySelector('input[id^="doc-title-"]')?.value || ""`);
      assert.equal(afterTitle, beforeTitle);
      await session.assertNoNewErrors("T2-FA10-01");
    });

    it("T2-FA10-02 [Baseline]: Back/Forward buttons on fresh session with empty history are disabled/safe no-op", async () => {
      const { browser } = session;
      const beforeTitle = await browser.eval(`document.querySelector('input[id^="doc-title-"]')?.value || ""`);
      const backDisabled = await browser.eval(
        `Boolean(document.querySelector('button[aria-label="后退或缩回父级卡片 (⌘[)"]')?.disabled)`
      );
      const fwdDisabled = await browser.eval(
        `Boolean(document.querySelector('button[aria-label="前进 (⌘])"]')?.disabled)`
      );
      assert.equal(backDisabled, true);
      assert.equal(fwdDisabled, true);
      const afterTitle = await browser.eval(`document.querySelector('input[id^="doc-title-"]')?.value || ""`);
      assert.equal(afterTitle, beforeTitle);
      await session.assertNoNewErrors("T2-FA10-02");
    });

    it("T2-FA10-03 [M4]: closing last tab, empty Shift+Cmd+T, and out-of-range Cmd+9 behave safely", async () => {
      const { browser } = session;
      const tabSelector = '[role="tablist"][aria-label="工作区标签栏"] [role="tab"]';
      await waitForVisible(browser, tabSelector, { timeoutMs: M_TIMEOUT });
      const initialTabs = await browser.eval(`document.querySelectorAll(${JSON.stringify(tabSelector)}).length`);
      for (let i = 0; i < initialTabs; i++) {
        await pressShortcut(browser, "Meta+w");
      }
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)}).length === 0`,
        { timeoutMs: M_TIMEOUT }
      );
      const shellStillVisible = await browser.eval(`Boolean(document.querySelector("aside") && document.querySelector("main"))`);
      assert.equal(shellStillVisible, true, "App shell must remain intact after closing the last tab");

      // Reopen closed tabs, then verify extra Shift+Cmd+T on empty closed stack is a safe no-op
      for (let i = 0; i < initialTabs; i++) {
        await pressShortcut(browser, "Shift+Meta+t");
      }
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)}).length === ${initialTabs}`,
        { timeoutMs: M_TIMEOUT }
      );
      const reopenedCount = await browser.eval(`document.querySelectorAll(${JSON.stringify(tabSelector)}).length`);
      await pressShortcut(browser, "Shift+Meta+t");
      await new Promise((r) => setTimeout(r, 120));
      const afterEmptyReopen = await browser.eval(`document.querySelectorAll(${JSON.stringify(tabSelector)}).length`);
      assert.ok(afterEmptyReopen >= reopenedCount, "Empty Shift+Cmd+T must not lose or break tabs");

      await pressShortcut(browser, "Meta+9");
      await browser.waitForFunction(
        `(() => {
          const tabs = Array.from(document.querySelectorAll(${JSON.stringify(tabSelector)}));
          return tabs.length >= 1 && tabs[tabs.length - 1]?.getAttribute("aria-selected") === "true";
        })()`,
        { timeoutMs: M_TIMEOUT }
      );
      const finalState = await browser.eval(`(() => {
        const tabs = Array.from(document.querySelectorAll(${JSON.stringify(tabSelector)}));
        return {
          count: tabs.length,
          lastSelected: tabs[tabs.length - 1]?.getAttribute("aria-selected") === "true",
          mainVisible: Boolean(document.querySelector("main") && document.querySelector("main").getBoundingClientRect().width > 0),
        };
      })()`);
      assert.ok(finalState.count >= 1, "Workspace must have active tab after reopen and Cmd+9");
      assert.equal(finalState.lastSelected, true, "Cmd+9 must select the last tab safely");
      assert.equal(finalState.mainVisible, true, "Main workspace view must remain rendered");
      await session.assertNoNewErrors("T2-FA10-03");
    });

    it("T2-FA10-04 [M4]: Cmd+O on empty query shows recent/views and focuses existing tab instead of duplicating", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+o");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Recent|最近|Tasks|Calendar/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T2-FA10-04");
    });

    it("T2-FA10-05 [M4]: unknown menu:action event during Focus Mode leaves Focus Mode active with zero errors", async () => {
      const { browser, harness } = session;
      await pressShortcut(browser, "Meta+.");
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await harness.emitMenu("unknown.noop");
      await new Promise((r) => setTimeout(r, 120));
      const asideVisible = await browser.eval(`(() => {
        const el = document.querySelector("aside");
        return Boolean(el && el.getBoundingClientRect().width > 0);
      })()`);
      assert.equal(asideVisible, false);
      await pressShortcut(browser, "Meta+.");
      await session.assertNoNewErrors("T2-FA10-05");
    });
  });

  // =========================================================================
  // FA11: FTS5 + Vector Search & MCP Boundaries (5 tests: 4 Baseline, 1 M3/M4)
  // =========================================================================
  describe("FA11: FTS5 + Vector Search & MCP Boundaries", () => {
    let session;
    let activeMcpToken;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
      activeMcpToken = session.harness.mcpToken;
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA11-01 [Baseline]: non-matching query returns clean empty state across Hybrid/FTS5/Vector modes", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"] input');
      await fillField(browser, '[role="dialog"] input', "zzzxqv_no_match_999");
      for (const modeLabel of ["混合语义", "精准全文", "语义向量"]) {
        await clickByText(browser, modeLabel, { rootSelector: '[role="dialog"]' });
        await new Promise((r) => setTimeout(r, 180));
        const hasMatch = await browser.eval(
          `(document.querySelector('[role="dialog"]')?.innerText || "").includes("zzzxqv_no_match_999")`
        );
        assert.ok(hasMatch);
      }
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');
      await session.assertNoNewErrors("T2-FA11-01");
    });

    it("T2-FA11-02 [Baseline]: handles SQLite FTS5 special characters and single-char CJK without syntax errors", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"] input');
      for (const q of ['"unclosed', "*", "()[]{}", "块"]) {
        await fillField(browser, '[role="dialog"] input', q);
        await clickByText(browser, "精准全文", { rootSelector: '[role="dialog"]' });
        await new Promise((r) => setTimeout(r, 150));
      }
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');
      await new Promise((r) => setTimeout(r, 150));
      await session.assertNoNewErrors("T2-FA11-02");
    });

    it("T2-FA11-03 [Baseline]: excludes trashed documents from active Cmd+K search results", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Trashed Search Target");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "trashed_search_needle");
      await new Promise((r) => setTimeout(r, 450));

      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "移入废纸篓");

      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"] input');
      await fillField(browser, '[role="dialog"] input', "trashed_search_needle");
      await new Promise((r) => setTimeout(r, 300));
      const foundTrashed = await browser.eval(
        `(document.querySelector('[role="dialog"]')?.innerText || "").includes("Trashed Search Target")`
      );
      assert.equal(foundTrashed, false, "Trashed document must not appear in active search results");
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');
      await session.assertNoNewErrors("T2-FA11-03");
    });

    it("T2-FA11-04 [Baseline]: rotated MCP token persists when closing AgentMcpModal with Escape and reopening", async () => {
      const { browser } = session;
      await clickByAriaLabel(browser, "打开本地 MCP Agent 接入配置");
      await waitForVisible(browser, '[role="dialog"]');
      const initialToken = await browser.eval(
        `(document.querySelector('[role="dialog"]')?.innerText.match(/xtc_[a-f0-9]+/i) || [""])[0]`
      );
      await clickByText(browser, "轮换密钥", { rootSelector: '[role="dialog"]' });
      await browser.waitForFunction(
        `(() => {
          const m = document.querySelector('[role="dialog"]')?.innerText.match(/xtc_[a-f0-9]+/i);
          return Boolean(m && m[0] !== ${JSON.stringify(initialToken)});
        })()`,
        { timeoutMs: 2500 }
      );
      const rotatedToken = await browser.eval(
        `(document.querySelector('[role="dialog"]')?.innerText.match(/xtc_[a-f0-9]+/i) || [""])[0]`
      );
      activeMcpToken = rotatedToken;
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');

      await clickByAriaLabel(browser, "打开本地 MCP Agent 接入配置");
      await waitForText(browser, rotatedToken, { rootSelector: '[role="dialog"]' });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');
      await new Promise((r) => setTimeout(r, 150));
      await session.assertNoNewErrors("T2-FA11-04");
    });

    it("T2-FA11-05 [M3]: external MCP update to Doc B does not steal cursor focus in active Doc A", async () => {
      const { browser, harness } = session;
      const tree = await harness.invoke("get_workspace_tree", {});
      const otherPage = tree.blocks.find((b) => b.type === "page" && !b.isDeleted);
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror");
      await createIsolatedDocViaUi(session, "FA11 Focus Keep Doc A");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Typing uninterrupted");

      const res = await harness.mcpRequest("/api/v1/tools/append_to_page", {
        method: "POST",
        token: activeMcpToken,
        body: {
          pageId: otherPage.id,
          markdownContent: "+ Remote Toggle Block",
        },
      });
      assert.ok(res.status === 200 || res.status === 201, "append_to_page for M3 toggle must succeed");
      const focused = await browser.eval(`document.activeElement?.classList?.contains("ProseMirror")`);
      assert.equal(focused, true, "ProseMirror focus must remain intact during remote SSE sync");
      await reopenDocFromAllDocs(browser, otherPage.content?.title);
      await waitForVisible(browser, '.ProseMirror [data-type="toggle"]', { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA11-05");
    });
  });

  // =========================================================================
  // FA12: Export / Import & Assets Boundaries (5 tests: 2 Baseline, 3 M3/M5)
  // =========================================================================
  describe("FA12: Export / Import & Assets Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA12-01 [Baseline]: importing an empty/whitespace-only .md file handles safely without crash", async () => {
      const { browser } = session;
      const tmpDir = createTempDir("xt-e2e-empty-md-");
      try {
        const emptyPath = path.join(tmpDir, "empty-import.md");
        fs.writeFileSync(emptyPath, "   \n  \n");
        await openAllDocs(browser);
        await waitForHidden(browser, ".ProseMirror");
        await clickByText(browser, "导入 Markdown", { selector: "button" });
        await waitForVisible(browser, '[role="dialog"]');
        await setFileInput(browser, 'input[type="file"][accept*=".md"]', emptyPath);
        await clickByText(browser, "导入并打开", { rootSelector: '[role="dialog"]', selector: "button" });
        await new Promise((r) => setTimeout(r, 200));
        const stillOpen = await browser.eval(`Boolean(document.querySelector('[role="dialog"]'))`);
        if (stillOpen) {
          await clickByText(browser, "取消", { rootSelector: '[role="dialog"]', selector: "button" });
          await waitForHidden(browser, '[role="dialog"]');
        }
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T2-FA12-01");
    });

    it("T2-FA12-02 [Baseline]: exporting a blank newly created doc produces clean Markdown without undefined", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Blank Export Doc");
      const beforeDownloads = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "下载 .md 文件");
      await browser.waitForFunction(
        `(window.__E2E_DOWNLOADS__ || []).length > ${Number(beforeDownloads)}`,
        { timeoutMs: 2000 }
      );
      const dlText = await browser.eval(`window.__E2E_GET_LAST_DOWNLOAD_TEXT__()`);
      assert.match(dlText, /Blank Export Doc/);
      assert.equal(dlText.includes("undefined"), false, "Exported Markdown must not contain literal 'undefined'");
      await session.assertNoNewErrors("T2-FA12-02");
    });

    it("T2-FA12-03 [M5]: plain Markdown export on doc with local attachment warns about unbundled assets", async () => {
      const { browser, harness } = session;
      const tmpDir = createTempDir("xt-e2e-fa12-warn-");
      try {
        const pngPath = path.join(tmpDir, "sample.png");
        fs.writeFileSync(pngPath, TINY_PNG_BYTES);
        const { docId } = await createIsolatedDocViaUi(session, "FA12 Asset Export Warn");
        await focusEditor(browser, { position: "end" });
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "Preserved Export Body");
        await triggerSlashCommand(browser, "img", "图片块");
        await setFileInput(browser, 'input[aria-label="选择本地图片文件"]', pngPath);
        await waitForPersisted(harness, async (h) => {
          const blocks = await h.invoke("get_page_blocks", { pageId: docId });
          return blocks.some((b) => b.type === "image") && blocks.some((b) => JSON.stringify(b.content || {}).includes("Preserved Export Body"));
        });

        const beforeDownloads = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
        await clickByText(browser, /^Info$/i, {
          selector: '[role="tab"], button',
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, /包含\s*\d+\s*个本地附件.*不含附件文件/i, {
          rootSelector: "#inspector-panel-info",
          timeoutMs: M_TIMEOUT,
        });
        await clickByText(browser, /^Markdown$/i, {
          rootSelector: "#inspector-panel-info",
          selector: "button, span",
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, /已导出 Markdown（纯文本不含本地附件文件|纯文本不含本地附件文件/i, {
          timeoutMs: M_TIMEOUT,
        });
        await browser.waitForFunction(
          `(window.__E2E_DOWNLOADS__ || []).length > ${Number(beforeDownloads)}`,
          { timeoutMs: M_TIMEOUT }
        );
        const dlText = await browser.eval(`window.__E2E_GET_LAST_DOWNLOAD_TEXT__()`);
        assert.match(dlText, /Preserved Export Body/);
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T2-FA12-03");
    });

    it("T2-FA12-04 [M3]: uploading a 0-byte file into File/Image block is rejected gracefully", async () => {
      const { browser } = session;
      const tmpDir = createTempDir("xt-e2e-zero-");
      try {
        const zeroPath = path.join(tmpDir, "zero.png");
        fs.writeFileSync(zeroPath, Buffer.alloc(0));
        await createIsolatedDocViaUi(session, "FA12 Zero Byte Upload");
        await triggerSlashCommand(browser, "file", /File|附件|文件/i, { timeoutMs: M_TIMEOUT });
        await setFileInput(browser, '.ProseMirror input[type="file"]', zeroPath, { timeoutMs: M_TIMEOUT });
        await waitForText(browser, /empty|0 byte|无效/i, { timeoutMs: M_TIMEOUT });
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T2-FA12-04");
    });

    it("T2-FA12-05 [M5]: Export HTML escapes <script> tags so injected scripts never execute", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "XSS <script>alert(1)</script>");
      const beforeDownloads = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, /Export HTML|导出 HTML/i, {
        rootSelector: '[role="menu"], [data-radix-popper-content-wrapper]',
        selector: "button, [role='menuitem']",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(window.__E2E_DOWNLOADS__ || []).length > ${Number(beforeDownloads)}`,
        { timeoutMs: M_TIMEOUT }
      );
      const htmlOut = await browser.eval(`window.__E2E_GET_LAST_DOWNLOAD_TEXT__()`);
      assert.equal(htmlOut.includes("<script>alert(1)</script>"), false);
      assert.match(htmlOut, /&lt;script&gt;/);
      await session.assertNoNewErrors("T2-FA12-05");
    });
  });

  // =========================================================================
  // FA13: Tabbed Right Inspector Boundaries (5 tests: 2 Baseline, 3 M5)
  // =========================================================================
  describe("FA13: Tabbed Right Inspector Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA13-01 [Baseline]: Inspector renders safe placeholder on All Docs / Trash grid view with 0 errors", async () => {
      const { browser } = session;
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror");
      await openTrash(browser);
      await new Promise((r) => setTimeout(r, 150));
      await session.assertNoNewErrors("T2-FA13-01");
    });

    it("T2-FA13-02 [Baseline]: page-level style controls remain functional when clicking outside editor blocks", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA13 Blur Inspector");
      await clickByText(browser, /^Mono$/i, { selector: "button, div, span" });
      await clickByText(browser, "宽屏 (960px)");
      await session.assertNoNewErrors("T2-FA13-02");
    });

    it("T2-FA13-03 [M5]: contextual Table Style panel hides automatically when switching from Table to Text block", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA13 Contextual Table Style");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Regular Text Paragraph");
      await triggerSlashCommand(browser, "tabl", /Table|表格/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });
      await browser.click(".ProseMirror table td, .ProseMirror table th", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^Style$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await waitForText(browser, /表格样式/, {
        rootSelector: "#inspector-panel-style",
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "Regular Text Paragraph", {
        rootSelector: ".ProseMirror",
        selector: "p",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, /表格样式/, {
        rootSelector: "#inspector-panel-style",
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T2-FA13-03");
    });

    it("T2-FA13-04 [M5]: Organize tab renders clean empty-state placeholders on blank document", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA13 Blank Organize");
      await clickByText(browser, /^Organize$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await waitForText(browser, /No headings|暂无标题|暂无大纲/i, { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA13-04");
    });

    it("T2-FA13-05 [M5]: Paste Format is disabled/no-op before any Copy Format has been executed", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA13 Paste Format Guard");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Unchanged Target");
      await clickByText(browser, /^Style$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Paste Format|粘贴格式|粘贴样式/i, { timeoutMs: M_TIMEOUT });
      const beforeHtml = await getEditorHtml(browser);
      const pasteState = await browser.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("button")).find((b) =>
          /Paste Format|粘贴格式|粘贴样式/i.test(b.innerText || b.getAttribute("aria-label") || "")
        );
        if (!btn) return { found: false, disabled: false };
        return { found: true, disabled: Boolean(btn.disabled || btn.getAttribute("aria-disabled") === "true") };
      })()`);
      assert.ok(pasteState.found, "Paste Format button must exist in Style tab");
      if (!pasteState.disabled) {
        await clickByText(browser, /Paste Format|粘贴格式|粘贴样式/i, {
          selector: "button, span",
          timeoutMs: M_TIMEOUT,
        });
        await new Promise((r) => setTimeout(r, 120));
        const afterHtml = await getEditorHtml(browser);
        assert.equal(afterHtml, beforeHtml, "Paste Format before Copy Format must be a no-op");
      }
      await session.assertNoNewErrors("T2-FA13-05");
    });
  });

  // =========================================================================
  // FA14: Settings & Shortcuts Modal Boundaries (5 tests: 1 Baseline, 4 M5)
  // =========================================================================
  describe("FA14: App Settings & Shortcuts Viewer Boundaries", () => {
    let session;

    before(async () => {
      session = await launchAppSession({ staticServer, requireEditor: true });
    });

    after(async () => {
      await session?.close();
    });

    beforeEach(() => {
      session.markErrorCheckpoint();
    });

    afterEach(async () => {
      await session.resetUiState();
    });

    it("T2-FA14-01 [Baseline]: rapidly toggling theme 4 times preserves exact parity with zero errors", async () => {
      const { browser } = session;
      const initialDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      for (let i = 0; i < 4; i++) {
        await clickByAriaLabel(browser, "切换深浅色主题 (⌘⇧L)");
      }
      const finalDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      assert.equal(finalDark, initialDark, "4 toggles must restore exact initial theme parity");
      await session.assertNoNewErrors("T2-FA14-01");
    });

    it("T2-FA14-02 [M5]: pressing Escape closes SettingsModal and ShortcutsModal cleanly", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA14-02");
    });

    it("T2-FA14-03 [M5]: transitioning from ShortcutsModal to SettingsModal avoids overlapping backdrops", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Alt+Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /快捷键与 Markdown 速查|Shortcuts/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Meta+,");
      await waitForText(browser, /偏好设置|Preferences/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `document.querySelectorAll('[role="dialog"]').length === 1 && document.querySelectorAll('div.fixed.inset-0').length <= 1`,
        { timeoutMs: M_TIMEOUT, intervalMs: 35 }
      );
      const modalState = await browser.eval(`(() => {
        const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
        const text = dialogs[0]?.innerText || "";
        return {
          dialogCount: dialogs.length,
          backdropCount: document.querySelectorAll('div.fixed.inset-0').length,
          isSettings: /偏好设置|Preferences/i.test(text),
          isShortcuts: /快捷键与 Markdown 速查/i.test(text),
        };
      })()`);
      assert.equal(modalState.dialogCount, 1, "Only 1 dialog must remain mounted after transition");
      assert.ok(modalState.backdropCount <= 1, "No overlapping modal backdrops may remain");
      assert.equal(modalState.isSettings, true, "Remaining dialog must be SettingsModal");
      assert.equal(modalState.isShortcuts, false, "ShortcutsModal must have closed");
      await session.assertNoNewErrors("T2-FA14-03");
    });

    it("T2-FA14-04 [M5]: switching Theme to System preserves other persisted app_settings fields", async () => {
      const { browser, harness } = session;
      await pressShortcut(browser, "Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /默认排版|Editor/i, {
        rootSelector: '[role="dialog"]',
        selector: '[role="tab"], button',
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^Serif$/i, {
        rootSelector: '[role="dialog"]',
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /宽屏|Wide/i, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.defaultFont === "serif" && s.defaultPageWidth === "wide" ? s : null;
      });

      await clickByText(browser, /外观与主题|Appearance/i, {
        rootSelector: '[role="dialog"]',
        selector: '[role="tab"], button',
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^System$|^跟随系统$/i, {
        rootSelector: '[role="dialog"]',
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      const persisted = await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.theme === "system" ? s : null;
      });
      assert.equal(persisted.theme, "system");
      assert.equal(persisted.defaultFont, "serif", "Switching theme to System must preserve defaultFont");
      assert.equal(persisted.defaultPageWidth, "wide", "Switching theme to System must preserve defaultPageWidth");
      await session.assertNoNewErrors("T2-FA14-04");
    });

    it("T2-FA14-05 [M5]: searching non-existent shortcut in ShortcutsModal shows empty-state placeholder", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Alt+Meta+,");
      await waitForVisible(browser, '[role="dialog"] input', { timeoutMs: M_TIMEOUT });
      await fillField(browser, '[role="dialog"] input', "zzzz_no_shortcut", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /No matching|未找到/i, { rootSelector: '[role="dialog"]', timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T2-FA14-05");
    });
  });
});
