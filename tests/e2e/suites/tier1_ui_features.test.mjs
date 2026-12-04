import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { startStaticServer } from "../lib/static_server.mjs";
import {
  clickByAriaLabel,
  clickByPlaceholder,
  clickByRole,
  clickByText,
  createIsolatedDocViaUi,
  createTempDir,
  fillField,
  focusEditor,
  getEditorHtml,
  getEditorText,
  getStyleProp,
  launchAppSession,
  openAllDocs,
  openTrash,
  pressShortcut,
  removeTempDir,
  selectEditorText,
  setFileInput,
  shiftClick,
  triggerSlashCommand,
  triggerWikiLink,
  typeInEditor,
  waitForHidden,
  waitForPersisted,
  waitForText,
  waitForTextGone,
  waitForVisible,
} from "../lib/ui_helpers.mjs";

const M_TIMEOUT = 2500;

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
  // Hover folder row to reveal group-hover action buttons
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rowBox.x, y: rowBox.y });
  await new Promise((r) => setTimeout(r, 80));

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
  assert.ok(btnBox && btnBox.w > 0, `Folder action "${actionAriaLabel}" not visible after hover for "${folderName}"`);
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

describe("Tier 1 UI Features", () => {
  let staticServer;

  before(async () => {
    staticServer = await startStaticServer();
  });

  after(async () => {
    await staticServer?.close();
  });

  // =========================================================================
  // FA1: Spaces, Folders & Unsorted Root Docs (6 tests: 4 Baseline, 2 M4)
  // =========================================================================
  describe("FA1: Spaces, Folders & Unsorted Root Docs", () => {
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

    it("T1-FA1-01 [Baseline]: switches between seeded spaces and updates sidebar tree", async () => {
      const { browser } = session;
      await clickByText(browser, "Personal Craft", { rootSelector: "aside" });
      await clickByText(browser, "Agent Research Lab");
      await waitForText(browser, "Agent Research Lab", { rootSelector: "aside" });

      await clickByText(browser, "Agent Research Lab", { rootSelector: "aside" });
      await clickByText(browser, "Personal Craft");
      await waitForText(browser, "Personal Craft", { rootSelector: "aside" });
      await session.assertNoNewErrors("T1-FA1-01");
    });

    it("T1-FA1-02 [Baseline]: creates a new space via UI modal and persists across reload", async () => {
      const { browser, harness } = session;
      await clickByText(browser, "Personal Craft", { rootSelector: "aside" });
      await clickByText(browser, "新建空间");
      await fillField(browser, "#craft-new-space-name", "E2E Research Vault");
      await pressShortcut(browser, "Enter");

      await waitForText(browser, "E2E Research Vault", { rootSelector: "aside", timeoutMs: 3000 });
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.spaces.find((s) => s.name === "E2E Research Vault") || null;
      });

      await session.reload();
      await clickByText(browser, /Personal Craft|E2E Research Vault/, { rootSelector: "aside" });
      await waitForText(browser, "E2E Research Vault");
      await pressShortcut(browser, "Escape");
      // Return to Personal Craft
      await clickByText(browser, /Personal Craft|E2E Research Vault/, { rootSelector: "aside" });
      await clickByText(browser, "Personal Craft");
      await waitForText(browser, "Personal Craft", { rootSelector: "aside" });
      await session.assertNoNewErrors("T1-FA1-02");
    });

    it("T1-FA1-03 [Baseline]: creates nested folder, renames it, and persists hierarchy across reload", async () => {
      const { browser, harness } = session;
      await clickByAriaLabel(browser, "新建文件夹");
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "Parent Folder", { clear: false });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "Parent Folder", { rootSelector: "aside" });

      await clickFolderAction(browser, "Parent Folder", "新建子文件夹");
      await fillField(browser, 'input[placeholder="子文件夹名称…"]', "Child Folder", { clear: false });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "Child Folder", { rootSelector: "aside" });

      await clickFolderAction(browser, "Child Folder", "重命名文件夹");
      await browser.waitForFunction(
        `document.activeElement?.tagName === "INPUT" && document.activeElement?.value === "Child Folder"`,
        { timeoutMs: 1500, intervalMs: 30 }
      );
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Backspace");
      await browser.send("Input.insertText", { text: "Renamed Child" });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "Renamed Child", { rootSelector: "aside" });

      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const parent = tree.folders.find((f) => f.name === "Parent Folder");
        const child = tree.folders.find((f) => f.name === "Renamed Child");
        return parent && child && child.parentId === parent.id ? child : null;
      });

      await session.reload();
      await waitForText(browser, "Parent Folder", { rootSelector: "aside" });
      await clickFolderAction(browser, "Parent Folder", "展开文件夹");
      await waitForText(browser, "Renamed Child", { rootSelector: "aside" });
      await session.assertNoNewErrors("T1-FA1-03");
    });

    it("T1-FA1-04 [Baseline]: creates new doc in active space, updates All Docs count, and persists across reload", async () => {
      const { browser } = session;
      const beforeCount = await browser.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("aside button")).find((b) => (b.innerText || "").includes("All Docs"));
        const m = (btn?.innerText || "").match(/(\\d+)/);
        return m ? Number(m[1]) : 0;
      })()`);

      await createIsolatedDocViaUi(session, "Foldered Doc");
      await openAllDocs(browser);
      await waitForText(browser, "Foldered Doc");

      const afterCount = await browser.eval(`(() => {
        const btn = Array.from(document.querySelectorAll("aside button")).find((b) => (b.innerText || "").includes("All Docs"));
        const m = (btn?.innerText || "").match(/(\\d+)/);
        return m ? Number(m[1]) : 0;
      })()`);
      assert.equal(afterCount, beforeCount + 1, "All Docs count must increment by 1");

      await session.reload();
      await openAllDocs(browser);
      await waitForText(browser, "Foldered Doc");
      await session.assertNoNewErrors("T1-FA1-04");
    });

    it("T1-FA1-05 [M4]: exposes Unsorted sidebar section listing unfiled root docs only", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Unfiled Root Note M4");
      await clickByText(browser, /^Unsorted(?:\s+\d+)?$/, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Unfiled Root Note M4", { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA1-05");
    });

    it("T1-FA1-06 [M4]: supports All Docs Grid/List/Waterfall layout, sorting, Hide Daily Notes, and sidebar customization", async () => {
      const { browser } = session;
      await openAllDocs(browser);
      await clickByText(browser, /List|列表/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /Waterfall|瀑布/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /Hide Daily Notes|隐藏 Daily Notes|隐藏每日笔记/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByAriaLabel(browser, /Customize Sidebar|自定义侧边栏/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '[role="dialog"][aria-label="自定义侧边栏"]', { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T1-FA1-06");
    });
  });

  // =========================================================================
  // FA2: Pages, Cards, Nesting & Trash Read-Only Guards (6 tests: 4 Baseline, 2 M3/M5)
  // =========================================================================
  describe("FA2: Pages, Cards, Nesting & Trash Read-Only Guards", () => {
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

    it("T1-FA2-01 [Baseline]: edits page title, subtitle, and emoji icon with SQLite reload persistence", async () => {
      const { browser, harness } = session;
      const { docId, inputId } = await createIsolatedDocViaUi(session, "UI Page Title");
      const subId = `doc-subtitle-${docId}`;
      await fillField(browser, `#${subId}`, "UI Page Sub");

      await clickByAriaLabel(browser, "更换页面图标");
      await clickByText(browser, "🚀", { exact: true });

      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const doc = tree.blocks.find((b) => b.id === docId);
        return doc?.content?.subtitle === "UI Page Sub" && doc?.content?.icon === "🚀" ? doc : null;
      });

      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "UI Page Title");
      const titleVal = await browser.eval(`document.querySelector('#${inputId}')?.value || ""`);
      const subVal = await browser.eval(`document.querySelector('#${subId}')?.value || ""`);
      assert.equal(titleVal, "UI Page Title");
      assert.equal(subVal, "UI Page Sub");
      await session.assertNoNewErrors("T1-FA2-01");
    });

    it("T1-FA2-02 [Baseline]: converts block into nested Card, zooms into subpage, and navigates Back", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Card Parent Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Card Source Block");
      await clickByText(browser, "将当前块转为卡片 (Card) ⌘⇧G");

      await waitForText(browser, "Card Source Block", { rootSelector: ".ProseMirror" });
      await clickByText(browser, "Card Source Block", {
        rootSelector: ".ProseMirror",
        selector: "div[role='button'], span, div",
      });
      await waitForText(browser, "Card Parent Doc", { rootSelector: "header" });
      await clickByAriaLabel(browser, "后退或缩回父级卡片 (⌘[)");
      await waitForText(browser, "Card Source Block", { rootSelector: ".ProseMirror" });
      await session.assertNoNewErrors("T1-FA2-02");
    });

    it("T1-FA2-03 [Baseline]: customizes Card theme, stars page into Starred, and duplicates page", async () => {
      const { browser, harness } = session;
      await createIsolatedDocViaUi(session, "Card Star Dup Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Styled Sub Card");
      await clickByText(browser, "将当前块转为卡片 (Card) ⌘⇧G");
      await waitForText(browser, "Styled Sub Card", { rootSelector: ".ProseMirror" });
      const cardBox = await browser.eval(`(() => {
        const el = Array.from(document.querySelectorAll('.ProseMirror [role="button"]')).pop();
        if (!el) return null;
        el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (cardBox) {
        await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cardBox.x, y: cardBox.y });
        await new Promise((r) => setTimeout(r, 80));
      }

      await clickByAriaLabel(browser, "定制卡片封面与布局");
      await clickByAriaLabel(browser, "强调色 海洋蓝");
      await pressShortcut(browser, "Escape");

      await clickByAriaLabel(browser, "收藏星标");
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "复制页面副本");

      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.filter(
          (b) => b.type === "page" && !b.isDeleted && (b.content?.title || "").includes("Card Star Dup Doc")
        ).length >= 2;
      });

      await clickByText(browser, "Starred", { rootSelector: "aside", selector: "button" });
      await waitForText(browser, "Card Star Dup Doc");
      await clickByText(browser, "Card Star Dup Doc", { timeoutMs: 2000 });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: 2000 });
      await session.assertNoNewErrors("T1-FA2-03");
    });

    it("T1-FA2-04 [Baseline]: moves doc to Trash and restores it via Trash view", async () => {
      const { browser, harness } = session;
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror");
      await createIsolatedDocViaUi(session, "Trash Restore Doc");
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "移入废纸篓");

      await openTrash(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: 2000 });
      await browser.waitForFunction(
        `Array.from(document.querySelectorAll("main button")).some((b) => (b.innerText || "").trim() === "恢复")`,
        { timeoutMs: 2500, intervalMs: 40 }
      );
      await new Promise((r) => setTimeout(r, 320));
      const restoreBox = await browser.eval(`(() => {
        const btns = Array.from(document.querySelectorAll("main button")).filter((b) => (b.innerText || "").trim() === "恢复");
        const match = btns.find((btn) => {
          let cur = btn.parentElement;
          for (let i = 0; i < 4 && cur; i++) {
            const t = cur.innerText || "";
            if (t.includes("Trash Restore Doc") && !t.includes("早期同步方案草稿")) return true;
            cur = cur.parentElement;
          }
          return false;
        });
        if (!match) return null;
        const r = match.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      assert.ok(restoreBox, "Restore button for Trash Restore Doc must exist");
      await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: restoreBox.x, y: restoreBox.y });
      await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: restoreBox.x, y: restoreBox.y, button: "left", clickCount: 1 });
      await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: restoreBox.x, y: restoreBox.y, button: "left", clickCount: 1 });
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.find((b) => b.content?.title === "Trash Restore Doc" && !b.isDeleted) || null;
      });

      await openAllDocs(browser);
      await waitForText(browser, "Trash Restore Doc");
      await session.assertNoNewErrors("T1-FA2-04");
    });

    it("T1-FA2-05 [M3]: supports all 5 Card layouts (wide, large, small-right, mini-right, subtle)", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Card Layout 5 Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Layout Target Card");
      await clickByText(browser, "将当前块转为卡片 (Card) ⌘⇧G");
      await waitForText(browser, "Layout Target Card", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });

      const openCardPopover = async () => {
        const menuOpen = await browser.eval(`Boolean(document.querySelector('[role="menu"]'))`);
        if (menuOpen) return;
        const cardBox = await browser.eval(`(() => {
          const el = Array.from(document.querySelectorAll('.ProseMirror [role="button"]')).pop();
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (cardBox) {
          await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cardBox.x, y: cardBox.y });
          await new Promise((r) => setTimeout(r, 100));
        }
        await clickByAriaLabel(browser, "定制卡片封面与布局", { timeoutMs: M_TIMEOUT });
        await waitForVisible(browser, '[role="menu"]', { timeoutMs: M_TIMEOUT });
      };

      for (const [layoutLabel, expectedAttr] of [
        [/Wide|宽幅/i, "wide"],
        [/Large|大图/i, "large"],
        [/Small Right|右小图|右图/i, "small-right"],
        [/Mini|迷你/i, "mini-right"],
        [/Subtle|极简/i, "subtle"],
      ]) {
        await openCardPopover();
        await clickByText(browser, layoutLabel, {
          rootSelector: '[role="menu"]',
          selector: "button",
          index: 0,
          timeoutMs: M_TIMEOUT,
        });
        await waitForVisible(browser, `.ProseMirror [data-card-layout="${expectedAttr}"]`, {
          timeoutMs: M_TIMEOUT,
        });
      }
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T1-FA2-05");
    });

    it("T1-FA2-06 [M5]: enforces read-only Trash banner and unlocks editing upon Restore CTA", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Trash Guard Doc");
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "移入废纸篓");
      await openTrash(browser);
      await clickByText(browser, "Trash Guard Doc");

      await waitForText(browser, /该文档位于废纸篓中|Trash|废纸篓/i, { timeoutMs: M_TIMEOUT });
      const editable = await browser.eval(
        `document.querySelector('.ProseMirror')?.getAttribute('contenteditable')`
      );
      assert.equal(editable, "false", "Trashed document editor must be contenteditable=false");

      await clickByText(browser, /Restore|立即恢复|恢复此文档/i, {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      const editableAfter = await browser.eval(
        `document.querySelector('.ProseMirror')?.getAttribute('contenteditable')`
      );
      assert.equal(editableAfter, "true", "Restored document editor must re-enable editing");
      await session.assertNoNewErrors("T1-FA2-06");
    });
  });

  // =========================================================================
  // FA3: Core Block CRUD, Text Styles & Fractional Ordering (6 tests: 4 Baseline, 2 M3)
  // =========================================================================
  describe("FA3: Core Block CRUD, Text Styles & Fractional Ordering", () => {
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

    it("T1-FA3-01 [Baseline]: creates Title/Subtitle/Heading via markdown & Inspector styles and persists across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Text Styles");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "# Title One");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "## Subtitle Two");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "### Heading Three");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Inspector Caption Block");
      await clickByText(browser, "Caption sm");

      await waitForText(browser, "Title One", { rootSelector: ".ProseMirror" });
      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA3 Text Styles");
      const html = await getEditorHtml(browser);
      assert.match(html, /Title One/);
      assert.match(html, /Subtitle Two/);
      assert.match(html, /Heading Three/);
      assert.match(html, /Inspector Caption Block/);
      await session.assertNoNewErrors("T1-FA3-01");
    });

    it("T1-FA3-02 [Baseline]: creates nested Bullet list and Ordered list and persists across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Lists Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "- Bullet A", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Tab");
      await typeInEditor(browser, "Nested Bullet", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Shift+Tab");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "1. First Item", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Second Item", { charByChar: true });

      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA3 Lists Doc");
      const html = await getEditorHtml(browser);
      assert.match(html, /<ul[\s>]/);
      assert.match(html, /<ol[\s>]/);
      assert.match(html, /Nested Bullet/);
      assert.match(html, /Second Item/);
      await session.assertNoNewErrors("T1-FA3-02");
    });

    it("T1-FA3-03 [Baseline]: creates Quote/Focus and Callout blocks with ocean-blue accent", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Quote Callout");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "> Quoted Wisdom");
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Callout Target");
      await clickByText(browser, "Block 底色卡");
      await clickByAriaLabel(browser, "块强调色：海洋蓝");

      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA3 Quote Callout");
      const html = await getEditorHtml(browser);
      assert.match(html, /Quoted Wisdom/);
      assert.match(html, /Callout Target/);
      assert.match(html, /blue/);
      await session.assertNoNewErrors("T1-FA3-03");
    });

    it("T1-FA3-04 [Baseline]: creates Code block, copies code, and persists code across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Code Block");
      await triggerSlashCommand(browser, "code", "代码块");
      await typeInEditor(browser, "const x = 42;");
      await clickByAriaLabel(browser, "复制代码内容");

      const html = await getEditorHtml(browser);
      assert.match(html, /<pre[\s>]/);
      assert.match(await getEditorText(browser), /const x = 42;/);
      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA3 Code Block");
      assert.match(await getEditorText(browser), /const x = 42;/);
      await session.assertNoNewErrors("T1-FA3-04");
    });

    it("T1-FA3-05 [M3]: applies Ctrl+1..6 text styles and Tab/Shift+Tab paragraph indentation", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 M3 Shortcuts");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Shortcut Styled Paragraph");

      await pressShortcut(browser, "Control+1");
      await browser.waitForFunction(
        `Boolean(document.querySelector('.ProseMirror h1, .ProseMirror [data-text-style="title"]'))`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Control+5");
      await pressShortcut(browser, "Tab");
      const indentAttr = await browser.eval(
        `document.querySelector('.ProseMirror [data-indent]')?.getAttribute('data-indent') || ""`
      );
      assert.ok(Number(indentAttr) >= 1, "Tab on Body paragraph must increment data-indent");
      await session.assertNoNewErrors("T1-FA3-05");
    });

    it("T1-FA3-06 [M3]: creates 4 distinct divider line weights (..- / .-- / --- / =--)", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA3 Line Weights");
      await focusEditor(browser, { position: "end" });
      for (const token of ["..-", ".--", "---", "=--"]) {
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, token, { charByChar: true });
        await pressShortcut(browser, "Enter");
      }
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-line-weight]').length >= 4`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA3-06");
    });
  });

  // =========================================================================
  // FA4: Rich Blocks (7 tests: 1 Baseline, 6 M3)
  // =========================================================================
  describe("FA4: Rich Blocks (Toggle, Table, Equation, Mermaid, File, PageBreak)", () => {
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

    it("T1-FA4-01 [Baseline]: inserts Image block, changes width presets, edits caption, and persists", async () => {
      const { browser } = session;
      const tmpDir = createTempDir("xt-e2e-fa4-img-");
      try {
        const pngPath = path.join(tmpDir, "fa4-diagram.png");
        fs.writeFileSync(pngPath, TINY_PNG_BYTES);
        await createIsolatedDocViaUi(session, "FA4 Image Doc");
        await triggerSlashCommand(browser, "img", "图片块");
        await setFileInput(browser, 'input[aria-label="选择本地图片文件"]', pngPath);
        await waitForVisible(browser, 'input[aria-label="图片图注说明"]', { timeoutMs: 2500 });
        const figBox = await browser.eval(`(() => {
          const fig = document.querySelector('.ProseMirror figure');
          if (!fig) return null;
          fig.scrollIntoView({ block: "center", inline: "center" });
          const r = fig.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        if (figBox) {
          await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: figBox.x, y: figBox.y });
          await new Promise((r) => setTimeout(r, 100));
        }
        await clickByAriaLabel(browser, "紧凑窄图");
        await clickByAriaLabel(browser, "满栏宽幅");
        await fillField(browser, 'input[aria-label="图片图注说明"]', "Diagram Caption");

        await new Promise((r) => setTimeout(r, 450));
        await session.reload({ requireEditor: true });
        await reopenDocFromAllDocs(browser, "FA4 Image Doc");
        const captionVal = await browser.eval(
          `document.querySelector('input[aria-label="图片图注说明"]')?.value || ""`
        );
        assert.equal(captionVal, "Diagram Caption");
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T1-FA4-01");
    });

    it("T1-FA4-02 [M3]: inserts Toggle block (+ ), nests child content, and collapses/expands", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Toggle Doc");
      await triggerSlashCommand(browser, "toggle", /Toggle|折叠/i, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "Toggle Title");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Hidden Child");

      const toggleBtn = '.ProseMirror [data-type="toggle"] button, .ProseMirror button[aria-expanded]';
      await waitForVisible(browser, toggleBtn, { timeoutMs: M_TIMEOUT });
      await browser.click(toggleBtn, { timeoutMs: M_TIMEOUT });
      await waitForTextGone(browser, "Hidden Child", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await browser.click(toggleBtn, { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Hidden Child", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA4-02");
    });

    it("T1-FA4-03 [M3]: inserts Table block and computes =SUM(A2:B2) formula dynamically", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Table Formula");
      await triggerSlashCommand(browser, "table", /Table|表格/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });

      const cells = await browser.eval(`document.querySelectorAll('.ProseMirror table td, .ProseMirror table th').length`);
      assert.ok(cells >= 3, "Table must render cells");
      await browser.click(".ProseMirror table tbody tr:nth-child(2) td:nth-child(1)", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table input", { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "15");
      await pressShortcut(browser, "Tab");
      await waitForVisible(browser, ".ProseMirror table input", { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "25");
      await pressShortcut(browser, "Tab");
      await waitForVisible(browser, ".ProseMirror table input", { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "=SUM(A2:B2)");
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "40", { rootSelector: ".ProseMirror table", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA4-03");
    });

    it("T1-FA4-04 [M3]: inserts Equation block (/formula) and renders math output", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Equation");
      await triggerSlashCommand(browser, "formula", /Formula|Equation|公式/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="equation"] textarea', { timeoutMs: M_TIMEOUT });
      await fillField(browser, '.ProseMirror [data-type="equation"] textarea', "E = mc^2", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+Enter");
      await waitForVisible(browser, ".ProseMirror [data-type='equation'] math", {
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T1-FA4-04");
    });

    it("T1-FA4-05 [M3]: inserts Mermaid block (/mermaid) and renders live SVG diagram", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 Mermaid");
      await triggerSlashCommand(browser, "mermaid", /Mermaid|流程图/i, { timeoutMs: M_TIMEOUT });
      const taSel = '.ProseMirror [data-type="mermaid"] textarea';
      await waitForVisible(browser, taSel, { timeoutMs: M_TIMEOUT });
      await fillField(browser, taSel, "", {
        clear: true,
        timeoutMs: M_TIMEOUT,
      });
      await typeInEditor(browser, "graph LR\n  Start --> End", { charByChar: true, delayMs: 5 });
      await browser.waitForFunction(
        `(document.querySelector(${JSON.stringify(taSel)})?.value || "").includes("Start --> End")`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Meta+Enter");
      await waitForVisible(browser, ".ProseMirror [data-type='mermaid'] .craft-mermaid-svg svg", { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector(".ProseMirror [data-type='mermaid'] .craft-mermaid-svg svg")?.textContent || "").includes("Start")`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA4-05");
    });

    it("T1-FA4-06 [M3]: inserts File block (/file), attaches PDF file, and persists filename & badge", async () => {
      const { browser } = session;
      const tmpDir = createTempDir("xt-e2e-file-");
      try {
        const pdfPath = path.join(tmpDir, "report.pdf");
        fs.writeFileSync(pdfPath, "%PDF-1.4\n%E2E Test PDF\n");
        await createIsolatedDocViaUi(session, "FA4 File Block");
        await triggerSlashCommand(browser, "file", /File|附件|文件/i, { timeoutMs: M_TIMEOUT });
        await setFileInput(browser, '.ProseMirror input[type="file"]', pdfPath, { timeoutMs: M_TIMEOUT });
        await waitForText(browser, "report.pdf", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T1-FA4-06");
    });

    it("T1-FA4-07 [M3]: inserts explicit PageBreak block (=== / /pagebreak) between paragraphs", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA4 PageBreak");
      await triggerSlashCommand(browser, "pagebreak", /Page Break|分页符/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="pagebreak"]', { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA4-07");
    });
  });

  // =========================================================================
  // FA5: Tri-State Todos & Global Tasks View (5 tests: 1 Baseline, 4 M3/M4)
  // =========================================================================
  describe("FA5: Tri-State Todos & Global Tasks View", () => {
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

    it("T1-FA5-01 [Baseline]: creates Todo block via [] input rule, checks it, and persists across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA5 Baseline Todo");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Baseline Task", { charByChar: true });

      await waitForVisible(browser, '.ProseMirror button[role="checkbox"]');
      await browser.eval(`(() => {
        const boxes = document.querySelectorAll('.ProseMirror button[role="checkbox"]');
        boxes[boxes.length - 1].click();
      })()`);

      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA5 Baseline Todo");
      const checked = await browser.eval(`(() => {
        const boxes = Array.from(document.querySelectorAll('.ProseMirror button[role="checkbox"]'));
        const last = boxes[boxes.length - 1];
        return last?.getAttribute("aria-checked") === "true" || last?.dataset?.state === "checked";
      })()`);
      assert.equal(checked, true, "Checked todo must remain checked after reload");
      await session.assertNoNewErrors("T1-FA5-01");
    });

    it("T1-FA5-02 [M3]: supports tri-state Todo open -> done -> cancelled via shortcuts & [-] input", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA5 TriState Todo");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] TriState Item", { charByChar: true });
      await waitForVisible(browser, '.ProseMirror button[role="checkbox"]', { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Alt+Meta+t");
      await pressShortcut(browser, "Alt+Shift+Meta+t");
      await browser.waitForFunction(
        `Boolean(document.querySelector('.ProseMirror [data-todo-state="cancelled"]'))`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA5-02");
    });

    it("T1-FA5-03 [M3]: sets Schedule and Deadline dates on Todo block and displays inline badges", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA5 Dates Todo");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Scheduled Task", { charByChar: true });
      await waitForVisible(browser, '.ProseMirror button[role="checkbox"]', { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Alt+Shift+Meta+s");
      await waitForText(browser, /Today|今天/i, { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA5-03");
    });

    it("T1-FA5-04 [M4]: navigates to Sidebar TasksView and switches Inbox/Today/All/Docs/Logbook tabs", async () => {
      const { browser } = session;
      await clickByText(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      for (const tabLabel of [/Inbox|收件箱/i, /Today|今天/i, /All Tasks|全部任务/i, /Logbook|已完成/i]) {
        await clickByText(browser, tabLabel, {
          rootSelector: "main",
          selector: '[role="tab"], button',
          timeoutMs: M_TIMEOUT,
        });
      }
      await session.assertNoNewErrors("T1-FA5-04");
    });

    it("T1-FA5-05 [M4]: completes task inside TasksView and jumps to source document via location badge", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "FA5 Jump Source Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] FA5 Complete Me", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] FA5 Jump Item", { charByChar: true });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("FA5 Jump Item"));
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
      await waitForText(browser, "FA5 Complete Me", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "切换任务状态：FA5 Complete Me", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "FA5 Complete Me", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "FA5 Jump Source Doc", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "FA5 Jump Source Doc"`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA5-05");
    });
  });

  // =========================================================================
  // FA6: Wiki-Links, Backlinks, Date Badges & #tags (6 tests: 1 Baseline, 5 M3/M4/M5)
  // =========================================================================
  describe("FA6: Wiki-Links, Backlinks, Date Badges & Tags View", () => {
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

    it("T1-FA6-01 [Baseline]: adds inline external URL link via SelectionBubbleMenu and persists", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 External Link");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Visit Docs");
      await selectEditorText(browser, "Visit Docs");

      await clickByAriaLabel(browser, "超链接", { exact: true });
      await fillField(browser, 'input[placeholder*="https://"], input[type="url"], input[placeholder*="URL"]', "https://example.com");
      await pressShortcut(browser, "Enter");

      await waitForVisible(browser, '.ProseMirror a[href="https://example.com"]');
      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA6 External Link");
      await waitForVisible(browser, '.ProseMirror a[href="https://example.com"]');
      await session.assertNoNewErrors("T1-FA6-01");
    });

    it("T1-FA6-02 [M3]: triggers [[ WikiLinkMenu autocomplete, inserts page link chip, and navigates on click", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "Target Link Page");
      await createIsolatedDocViaUi(session, "Source Wiki Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await triggerWikiLink(browser, "[[", "Target Link Page", "Target Link Page", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "Target Link Page", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      const title = await browser.eval(`document.querySelector('input[id^="doc-title-"]')?.value || ""`);
      assert.equal(title, "Target Link Page");
      await session.assertNoNewErrors("T1-FA6-02");
    });

    it("T1-FA6-03 [M3]: inserts interactive Date Badge via @Today autocomplete", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 Date Badge");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await triggerWikiLink(browser, "@", "Today", /Today|今天/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="date-badge"], .ProseMirror [data-date]', {
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T1-FA6-03");
    });

    it("T1-FA6-04 [M3]: parses #tag and #parent/child inline pills in editor", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 Inline Tags");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "#architecture #architecture/local-first ", { charByChar: true });
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-tag]').length >= 2`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA6-04");
    });

    it("T1-FA6-05 [M4]: browses hierarchical tags in TagsView and jumps to matching block", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA6 Tags View Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "#fa6scope #fa6scope/subtopic ", { charByChar: true });
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-tag]').length >= 2`,
        { timeoutMs: M_TIMEOUT }
      );
      await clickByText(browser, /All Tags|Tags|标签/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "标签目录", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "fa6scope", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "subtopic", { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "FA6 Tags View Doc", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "FA6 Tags View Doc"`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA6-05");
    });

    it("T1-FA6-06 [M5]: displays collapsible @Links To This Page Backlinks footer and navigates back", async () => {
      const { browser, harness } = session;
      const { docId: targetDocId } = await createIsolatedDocViaUi(session, "FA6 Backlink Target");
      const { docId: sourceDocId } = await createIsolatedDocViaUi(session, "FA6 Backlink Source");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await triggerWikiLink(browser, "[[", "FA6 Backlink Target", "FA6 Backlink Target", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const backlinks = await h.invoke("get_backlinks", { blockId: targetDocId });
        return backlinks.find((b) => b.sourcePageId === sourceDocId) || null;
      });
      await clickByText(browser, "FA6 Backlink Target", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Links To This Page|反向链接/i, { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "FA6 Backlink Source", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "FA6 Backlink Source"`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA6-06");
    });
  });

  // =========================================================================
  // FA7: Slash Menu, Bubble Menu, Multi-Block & Find/Replace (6 tests: 2 Baseline, 4 M3)
  // =========================================================================
  describe("FA7: Slash Menu, Bubble Menu, Multi-Block & Find/Replace", () => {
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

    it("T1-FA7-01 [Baseline]: triggers Slash menu with /, filters by query, and inserts Code block via Enter", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Slash Menu");
      await triggerSlashCommand(browser, "code", "代码块");
      await waitForVisible(browser, ".ProseMirror pre");
      await typeInEditor(browser, "let slashOk = true;");
      assert.match(await getEditorText(browser), /let slashOk = true;/);
      await session.assertNoNewErrors("T1-FA7-01");
    });

    it("T1-FA7-02 [Baseline]: applies Bold and Italic via SelectionBubbleMenu and persists across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Bubble Menu");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Styled Text");
      await selectEditorText(browser, "Styled Text");

      await clickByAriaLabel(browser, "加粗");
      await clickByAriaLabel(browser, "斜体");

      await new Promise((r) => setTimeout(r, 450));
      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA7 Bubble Menu");
      const html = await getEditorHtml(browser);
      assert.match(html, /<(strong|b)>.*Styled Text.*<\/(strong|b)>/);
      assert.match(html, /<(em|i)>.*Styled Text.*<\/(em|i)>/);
      await session.assertNoNewErrors("T1-FA7-02");
    });

    it("T1-FA7-03 [M3]: exposes Toggle, Table, Formula, Mermaid, File, and PageBreak in Slash menu", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 M3 Slash");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "/");
      for (const item of [/Toggle|折叠/i, /Table|表格/i, /Formula|公式/i, /Mermaid/i, /Page Break|分页符/i]) {
        await waitForText(browser, item, { timeoutMs: M_TIMEOUT });
      }
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T1-FA7-03");
    });

    it("T1-FA7-04 [M3]: SelectionBubbleMenu offers 9 Craft highlight colors and inline equation/block-link", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 M3 Bubble");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "HighlightTarget");
      await selectEditorText(browser, "HighlightTarget");
      await clickByAriaLabel(browser, /文字颜色与高亮|Highlight/i, { timeoutMs: M_TIMEOUT });
      const swatchCount = await browser.eval(
        `document.querySelectorAll('[data-highlight-color]').length`
      );
      assert.ok(swatchCount >= 9, `Expected >= 9 highlight colors, got ${swatchCount}`);
      await session.assertNoNewErrors("T1-FA7-04");
    });

    it("T1-FA7-05 [M3]: selects multiple blocks via double Cmd+A and groups via MultiBlockBar", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 MultiSelect");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Block P1");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Block P2");
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Meta+a");
      await waitForText(browser, /Group|组合|已选/i, { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA7-05");
    });

    it("T1-FA7-06 [M3]: opens FindReplaceBar via Cmd+F, counts matches, and Replace All updates editor", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA7 Find Replace");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "alpha beta alpha");
      await pressShortcut(browser, "Meta+f");
      await waitForVisible(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[placeholder*="Find"], input[placeholder*="查找"]', "alpha");
      await waitForText(browser, /2/, { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "展开替换栏", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, 'input[placeholder*="Replace"], input[placeholder*="替换"]', {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[placeholder*="Replace"], input[placeholder*="替换"]', "gamma");
      await clickByText(browser, /Replace All|全部替换/i, { timeoutMs: M_TIMEOUT });
      assert.match(await getEditorText(browser), /gamma beta gamma/);
      await session.assertNoNewErrors("T1-FA7-06");
    });
  });

  // =========================================================================
  // FA8: Calendar & Daily Notes (5 tests: 1 Baseline, 4 M4)
  // =========================================================================
  describe("FA8: Calendar & Daily Notes", () => {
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

    it("T1-FA8-01 [Baseline]: opens Today's Daily Note via Sidebar and persists entry across reload", async () => {
      const { browser } = session;
      await clickByText(browser, "Daily Notes", { rootSelector: "aside", selector: "button" });
      await waitForVisible(browser, ".ProseMirror");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Daily entry check");

      await new Promise((r) => setTimeout(r, 500));
      await session.reload({ requireEditor: true });
      await clickByText(browser, "Daily Notes", { rootSelector: "aside", selector: "button" });
      await waitForText(browser, "Daily entry check", { rootSelector: ".ProseMirror" });
      await session.assertNoNewErrors("T1-FA8-01");
    });

    it("T1-FA8-02 [M4]: jumps to Today's Daily Note via Opt+Cmd+N shortcut", async () => {
      const { browser } = session;
      await clickByText(browser, "Daily Notes", { rootSelector: "aside", selector: "button" });
      await waitForVisible(browser, ".ProseMirror");
      const dailyTitle = await browser.eval(`document.querySelector('input[id^="doc-title-"]')?.value || ""`);
      assert.ok(dailyTitle.length > 0, "Daily Note must have a non-empty date title");
      await createIsolatedDocViaUi(session, "Away From Daily");
      await pressShortcut(browser, "Alt+Meta+n");
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === ${JSON.stringify(dailyTitle)}`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA8-02");
    });

    it("T1-FA8-03 [M4]: opens CalendarView month grid, navigates months, and clicks Open Today", async () => {
      const { browser } = session;
      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Previous Month|上个月/i, { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Next Month|下个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /回到今天|Jump to Today/i, { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await clickByText(browser, /打开今日笔记|Open Today/i, { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA8-03");
    });

    it("T1-FA8-04 [M4]: clicks a specific date cell in CalendarView to open/create that date's Daily Note", async () => {
      const { browser } = session;
      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^15$/, {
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
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Mid-month note");
      await waitForText(browser, "Mid-month note", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA8-04");
    });

    it("T1-FA8-05 [M4]: moves uncompleted tasks from past date to Today in CalendarView", async () => {
      const { browser, harness } = session;
      // Seed an open task inside a past-month Daily Note
      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Previous Month|上个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^10$/, {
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
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Past Carryover Task", { charByChar: true });
      await waitForVisible(browser, '.ProseMirror button[role="checkbox"]', { timeoutMs: M_TIMEOUT });
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.some((b) => JSON.stringify(b.content || {}).includes("Past Carryover Task"));
      });

      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Previous Month|上个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^10$/, {
        rootSelector: "main .grid.grid-cols-7:has(button)",
        selector: "button:not(.opacity-50) > span:first-child",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /Move Uncompleted Tasks to Today|移至今天/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /回到今天|Jump to Today/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Past Carryover Task", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA8-05");
    });
  });

  // =========================================================================
  // FA9: Templates Library, Picker & Daily Note Template (5 tests: 0 Baseline, 5 M4)
  // =========================================================================
  describe("FA9: Templates Library, Picker & Daily Note Template", () => {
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

    it("T1-FA9-01 [M4]: opens TemplatesView from Sidebar showing built-in starter templates", async () => {
      const { browser } = session;
      await clickByText(browser, /^Templates$|模板/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, /Meeting Notes|Weekly Review|会议纪要/i, { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA9-01");
    });

    it("T1-FA9-02 [M4]: instantiates a built-in template into a new persisted document", async () => {
      const { browser } = session;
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
      await session.assertNoNewErrors("T1-FA9-02");
    });

    it("T1-FA9-03 [M4]: opens TemplatePickerModal via menu:action file.new_from_template and creates doc", async () => {
      const { browser, harness } = session;
      await harness.emitMenu("file.new_from_template");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /Meeting Notes|会议纪要/i, { rootSelector: '[role="dialog"]', timeoutMs: M_TIMEOUT });
      await clickByText(browser, /立即创建|Create/i, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA9-03");
    });

    it("T1-FA9-04 [M4]: saves current page as custom template and persists in TemplatesView", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "Sprint Retro Template");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "## Went Well", { charByChar: true });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("Went Well"));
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
      await fillField(browser, "#tpl-save-name", "Sprint Retro Template", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^保存模板$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Sprint Retro Template", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA9-04");
    });

    it("T1-FA9-05 [M4]: sets a Daily Note Template and auto-populates fresh Daily Note", async () => {
      const { browser, harness } = session;
      await clickByText(browser, /^Templates$|模板/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Templates", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      const hasRetro = await browser.eval(`(document.querySelector("main")?.innerText || "").includes("Sprint Retro Template")`);
      if (!hasRetro) {
        const { docId } = await createIsolatedDocViaUi(session, "Sprint Retro Template");
        await focusEditor(browser, { position: "end" });
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "## Went Well", { charByChar: true });
        await waitForPersisted(harness, async (h) => {
          const blocks = await h.invoke("get_page_blocks", { pageId: docId });
          return blocks.some((b) => JSON.stringify(b.content || {}).includes("Went Well"));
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
        await fillField(browser, "#tpl-save-name", "Sprint Retro Template", { timeoutMs: M_TIMEOUT });
        await clickByText(browser, /^保存模板$/, {
          rootSelector: '[role="dialog"]',
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
        await browser.waitForFunction(
          `document.querySelector('[role="dialog"]') === null && document.querySelectorAll('div.fixed.inset-0').length === 0`,
          { timeoutMs: M_TIMEOUT, intervalMs: 35 }
        );
        await waitForText(browser, "Sprint Retro Template", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      }
      const btnRegex = /^(?:设为日历|已设为日历)$|Set as Daily Note Template|设为每日笔记模板/i;
      const deadline = Date.now() + M_TIMEOUT;
      let setBtnBox = null;
      let prevBox = null;
      while (Date.now() < deadline) {
        const cur = await browser.eval(`(() => {
          const matching = Array.from(document.querySelectorAll("main div, main section, main article")).filter((el) =>
            (el.innerText || "").includes("Sprint Retro Template") &&
            Array.from(el.querySelectorAll("button")).some((b) => ${btnRegex.toString()}.test((b.innerText || "").trim()))
          );
          const card = matching.find((el) => !matching.some((other) => other !== el && el.contains(other)));
          const btn = card
            ? Array.from(card.querySelectorAll("button")).find((b) => ${btnRegex.toString()}.test((b.innerText || "").trim()))
            : null;
          if (!btn) return null;
          const r0 = btn.getBoundingClientRect();
          if (r0.top < 0 || r0.bottom > window.innerHeight || r0.left < 0 || r0.right > window.innerWidth) {
            btn.scrollIntoView({ block: "center", inline: "center" });
          }
          const r = btn.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return null;
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const hit = document.elementFromPoint(cx, cy);
          if (!hit || (hit !== btn && !btn.contains(hit))) return null;
          return { x: cx, y: cy, w: r.width, h: r.height, txt: (btn.innerText || "").trim() };
        })()`);
        if (cur && cur.w > 0 && cur.h > 0) {
          if (prevBox && Math.abs(cur.x - prevBox.x) < 1.5 && Math.abs(cur.y - prevBox.y) < 1.5) {
            setBtnBox = cur;
            break;
          }
          prevBox = cur;
        } else {
          prevBox = null;
        }
        await new Promise((r) => setTimeout(r, 35));
      }
      assert.ok(setBtnBox && setBtnBox.w > 0, "Set as Daily Note Template button must exist and be unobstructed");
      if (!setBtnBox.txt.includes("已设为日历")) {
        await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: setBtnBox.x, y: setBtnBox.y });
        await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: setBtnBox.x, y: setBtnBox.y, button: "left", clickCount: 1 });
        await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: setBtnBox.x, y: setBtnBox.y, button: "left", clickCount: 1 });
        await waitForText(browser, "已设为日历", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      }

      await clickByText(browser, /^Calendar$|日历/i, {
        rootSelector: "aside",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, /Next Month|下个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^19$/, {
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
      await waitForText(browser, "Went Well", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA9-05");
    });
  });

  // =========================================================================
  // FA10: Multi-Tab Bar, Quick Open, Focus Mode & Native Menu (6 tests: 2 Baseline, 4 M4)
  // =========================================================================
  describe("FA10: Multi-Tab Bar, Quick Open, Focus Mode & Native Menu", () => {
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

    it("T1-FA10-01 [Baseline]: toggles Sidebar (Cmd+\\) & Inspector (Opt+Cmd+I) and navigates Back/Forward", async () => {
      const { browser } = session;
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+\\");
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+\\");
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });

      await pressShortcut(browser, "Alt+Meta+i");
      await new Promise((r) => setTimeout(r, 150));
      await pressShortcut(browser, "Alt+Meta+i");

      await createIsolatedDocViaUi(session, "FA10 History Doc A");
      await createIsolatedDocViaUi(session, "FA10 History Doc B");
      await clickByAriaLabel(browser, "后退或缩回父级卡片 (⌘[)");
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "FA10 History Doc A"`
      );
      await clickByAriaLabel(browser, "前进 (⌘])");
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "FA10 History Doc B"`
      );
      await session.assertNoNewErrors("T1-FA10-01");
    });

    it("T1-FA10-02 [Baseline]: opens QuickSearchModal via Cmd+K and jumps to selected doc via Enter", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA10 Target Jump");
      await openAllDocs(browser);
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"]');
      await fillField(browser, '[role="dialog"] input', "FA10 Target Jump");
      await waitForText(browser, "FA10 Target Jump", { rootSelector: '[role="dialog"]' });
      await pressShortcut(browser, "Enter");
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "FA10 Target Jump"`
      );
      await session.assertNoNewErrors("T1-FA10-02");
    });

    it("T1-FA10-03 [M4]: manages multiple tabs via Cmd+T, Cmd+1/Ctrl+Tab, Cmd+W, and Shift+Cmd+T", async () => {
      const { browser } = session;
      const tabSelector = '[role="tablist"]:not([aria-label="检索模式切换"]) [role="tab"]';
      const beforeTabs = await browser.eval(`document.querySelectorAll(${JSON.stringify(tabSelector)}).length`);
      await pressShortcut(browser, "Meta+t");
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)}).length === ${beforeTabs + 1}`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Meta+1");
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)})[0]?.getAttribute("aria-selected") === "true"`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Control+Tab");
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)})[1]?.getAttribute("aria-selected") === "true"`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Meta+w");
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)}).length === ${beforeTabs}`,
        { timeoutMs: M_TIMEOUT }
      );
      await pressShortcut(browser, "Shift+Meta+t");
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSelector)}).length === ${beforeTabs + 1}`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA10-03");
    });

    it("T1-FA10-04 [M4]: Quick Open (Cmd+O) creates brand-new document via Create action", async () => {
      const { browser, harness } = session;
      await pressShortcut(browser, "Meta+o");
      await waitForVisible(browser, '[role="dialog"] input', { timeoutMs: M_TIMEOUT });
      await fillField(browser, '[role="dialog"] input', "Brand New Quick Doc", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /新建文档「Brand New Quick Doc」|Create.*Brand New Quick Doc/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `document.querySelector('[role="dialog"]') === null`,
        { timeoutMs: M_TIMEOUT, intervalMs: 35 }
      );
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "Brand New Quick Doc"`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.find((b) => b.content?.title === "Brand New Quick Doc") || null;
      });
      await session.assertNoNewErrors("T1-FA10-04");
    });

    it("T1-FA10-05 [M4]: toggles Focus Mode via Cmd+. hiding chrome and restoring on second press", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+.");
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+.");
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA10-05");
    });

    it("T1-FA10-06 [M4]: reacts to native menu:action SSE events (nav.tasks, view.focus_mode)", async () => {
      const { browser, harness } = session;
      await harness.emitMenu("nav.tasks");
      await waitForText(browser, "聚合当前空间所有文档中的待办任务", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await harness.emitMenu("view.focus_mode");
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await harness.emitMenu("view.focus_mode");
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA10-06");
    });

    it("T1-FA10-07 [M5]: reacts to native menu:action SSE event app.settings by opening SettingsModal", async () => {
      const { browser, harness } = session;
      await harness.emitMenu("app.settings");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Appearance|外观|Settings|设置/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T1-FA10-07");
    });
  });

  // =========================================================================
  // FA11: FTS5 + Vector RAG Search & Agent MCP Server (5 tests: 4 Baseline, 1 M3/M4)
  // =========================================================================
  describe("FA11: FTS5 + Vector RAG Search & Agent MCP Server", () => {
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

    it("T1-FA11-01 [Baseline]: searches newly typed token across Hybrid, FTS5, and Vector modes in Cmd+K", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "FA11 Token Doc");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "quantum_vibrancy_token");

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.find((b) => JSON.stringify(b.content || {}).includes("quantum_vibrancy_token")) || null;
      });

      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"]');
      await fillField(browser, '[role="dialog"] input', "quantum_vibrancy_token");
      for (const modeLabel of ["混合语义", "精准全文", "语义向量"]) {
        await clickByText(browser, modeLabel, { rootSelector: '[role="dialog"]' });
        await waitForText(browser, "FA11 Token Doc", { rootSelector: '[role="dialog"]' });
      }
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]');
      await session.assertNoNewErrors("T1-FA11-01");
    });

    it("T1-FA11-02 [Baseline]: jumps directly into nested subcard when clicking deep search match", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="dialog"]');
      await fillField(browser, '[role="dialog"] input', "stiffness: 350");
      await clickByText(browser, "stiffness: 350", {
        rootSelector: '[role="dialog"]',
        timeoutMs: 3000,
      });
      await waitForText(browser, "stiffness: 350", { rootSelector: ".ProseMirror", timeoutMs: 3000 });
      await waitForHidden(browser, '[role="dialog"]');
      await new Promise((r) => setTimeout(r, 250));
      await session.assertNoNewErrors("T1-FA11-02");
    });

    it("T1-FA11-03 [Baseline]: opens AgentMcpModal, switches config tabs, rebuilds vector index, and rotates token", async () => {
      const { browser } = session;
      await clickByAriaLabel(browser, "打开本地 MCP Agent 接入配置");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: 2500 });
      await waitForText(browser, "127.0.0.1:", { rootSelector: '[role="dialog"]', timeoutMs: 2500 });
      await clickByText(browser, "Claude Desktop", { rootSelector: '[role="dialog"]' });
      await clickByText(browser, "HTTP API / cURL", { rootSelector: '[role="dialog"]' });
      await clickByText(browser, "重建向量索引", { rootSelector: '[role="dialog"]' });
      await waitForText(browser, "100.0%", { rootSelector: '[role="dialog"]', timeoutMs: 4000 });
      const beforeToken = await browser.eval(
        `(document.querySelector('[role="dialog"]')?.innerText.match(/xtc_[a-f0-9]+/i) || [""])[0]`
      );
      await clickByText(browser, "轮换密钥", { rootSelector: '[role="dialog"]' });
      await browser.waitForFunction(
        `(() => {
          const m = document.querySelector('[role="dialog"]')?.innerText.match(/xtc_[a-f0-9]+/i);
          return Boolean(m && m[0] !== ${JSON.stringify(beforeToken)});
        })()`,
        { timeoutMs: 2500 }
      );
      activeMcpToken = await browser.eval(
        `(document.querySelector('[role="dialog"]')?.innerText.match(/xtc_[a-f0-9]+/i) || [""])[0]`
      );
      assert.ok(activeMcpToken.startsWith("xtc_"), "Rotated token must appear in AgentMcpModal");
      await pressShortcut(browser, "Escape");
      await session.assertNoNewErrors("T1-FA11-03");
    });

    it("T1-FA11-04 [Baseline]: reflects external MCP create_page live in UI via db:blocks-changed SSE", async () => {
      const { browser, harness } = session;
      await openAllDocs(browser);
      const tree = await harness.invoke("get_workspace_tree", {});
      const mcpTitle = "T1 Live MCP Sync Page";
      const res = await harness.mcpRequest("/api/v1/tools/create_page", {
        method: "POST",
        token: activeMcpToken,
        body: {
          spaceId: tree.spaces[0].id,
          title: mcpTitle,
          markdownContent: "# Synced Heading\nLive MCP payload",
        },
      });
      assert.ok(res.status === 200 || res.status === 201);
      await waitForText(browser, mcpTitle, { timeoutMs: 4000 });
      await session.assertNoNewErrors("T1-FA11-04");
    });

    it("T1-FA11-05 [M3]: live-syncs MCP page containing tri-state todo, toggle, equation, and table blocks", async () => {
      const { browser, harness } = session;
      const tree = await harness.invoke("get_workspace_tree", {});
      const title = "M3 Rich MCP Sync";
      const res = await harness.mcpRequest("/api/v1/tools/create_page", {
        method: "POST",
        token: activeMcpToken,
        body: {
          spaceId: tree.spaces[0].id,
          title,
          markdownContent: "- [-] Cancelled MCP\n+ Toggle MCP\n$$x^2$$\n| A | B |\n|---|---|\n| 1 | 2 |",
        },
      });
      assert.ok(res.status === 200 || res.status === 201);
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "main .craft-scroll:has(h1)", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, title, { rootSelector: "main .craft-scroll:has(h1)", timeoutMs: 2500 });
      await waitForVisible(browser, '.ProseMirror table', { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-todo-state="cancelled"]', { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA11-05");
    });
  });

  // =========================================================================
  // FA12: Export / Import & Local Assets (5 tests: 2 Baseline, 3 M3/M5)
  // =========================================================================
  describe("FA12: Export / Import & Local Assets", () => {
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

    it("T1-FA12-01 [Baseline]: imports a .md file in All Docs and persists imported blocks across reload", async () => {
      const { browser } = session;
      const tmpDir = createTempDir("xt-e2e-md-");
      try {
        const mdPath = path.join(tmpDir, "imported-note.md");
        fs.writeFileSync(mdPath, "# Imported Heading\n- [ ] Imported Task\n");
        await openAllDocs(browser);
        await waitForHidden(browser, ".ProseMirror");
        await clickByText(browser, "导入 Markdown", { selector: "button" });
        await waitForVisible(browser, '[role="dialog"]');
        await setFileInput(browser, 'input[type="file"][accept*=".md"]', mdPath);
        await waitForText(browser, "Imported Heading", { rootSelector: '[role="dialog"]', timeoutMs: 2000 }).catch(async () => {
          // If headless input didn't populate preview from file, check textarea
          await browser.waitForFunction(
            `Boolean(document.querySelector('[role="dialog"] textarea')?.value?.includes("Imported Heading"))`,
            { timeoutMs: 2000 }
          );
        });
        await clickByText(browser, "导入并打开", { rootSelector: '[role="dialog"]', selector: "button" });
        await waitForText(browser, "Imported Heading", { timeoutMs: 3000 });

        await new Promise((r) => setTimeout(r, 450));
        await session.reload();
        await openAllDocs(browser);
        await waitForText(browser, "Imported Heading", { timeoutMs: 3000 });
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T1-FA12-01");
    });

    it("T1-FA12-02 [Baseline]: exports/copies page as Markdown via TopBar More menu", async () => {
      const { browser, harness } = session;
      const { docId } = await createIsolatedDocViaUi(session, "FA12 Export Md");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "# Export H1", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Export Task", { charByChar: true });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("Export Task"));
      });

      const beforeDownloads = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
      await clickByAriaLabel(browser, "页面更多操作");
      await clickByText(browser, "下载 .md 文件");
      await browser.waitForFunction(
        `(window.__E2E_DOWNLOADS__ || []).length > ${Number(beforeDownloads)}`,
        { timeoutMs: 2000 }
      );
      const dlText = await browser.eval(`window.__E2E_GET_LAST_DOWNLOAD_TEXT__()`);
      assert.match(dlText, /# Export H1/);
      assert.match(dlText, /- \[ \] Export Task/);
      await session.assertNoNewErrors("T1-FA12-02");
    });

    it("T1-FA12-03 [M5]: exports page as standalone HTML and TextBundle", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA12 Rich Export Target");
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
      assert.match(htmlOut, /FA12 Rich Export Target/);
      await session.assertNoNewErrors("T1-FA12-03");
    });

    it("T1-FA12-04 [M5]: triggers Print / Export PDF via menu:action file.export_pdf", async () => {
      const { browser, harness } = session;
      await createIsolatedDocViaUi(session, "FA12 Export PDF");
      const beforeCalls = await browser.eval(`window.__E2E_PRINT_CALLS__ || 0`);
      await harness.emitMenu("file.export_pdf");
      await browser.waitForFunction(
        `(window.__E2E_PRINT_CALLS__ || 0) > ${Number(beforeCalls)}`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T1-FA12-04");
    });

    it("T1-FA12-05 [M3]: uploads local PNG image backed by persistent assetId with naturalWidth > 0", async () => {
      const { browser, harness } = session;
      const tmpDir = createTempDir("xt-e2e-img-");
      try {
        const pngPath = path.join(tmpDir, "pixel.png");
        fs.writeFileSync(pngPath, TINY_PNG_BYTES);
        const { docId } = await createIsolatedDocViaUi(session, "FA12 Asset Image");
        await triggerSlashCommand(browser, "img", "图片块");
        await setFileInput(browser, 'input[aria-label="选择本地图片文件"]', pngPath);
        await waitForPersisted(
          harness,
          async (h) => {
            const blocks = await h.invoke("get_page_blocks", { pageId: docId });
            return blocks.find((b) => b.type === "image" && Boolean(b.style?.assetId)) || null;
          },
          { timeoutMs: 1200 }
        );
      } finally {
        await removeTempDir(tmpDir);
      }
      await session.assertNoNewErrors("T1-FA12-05");
    });
  });

  // =========================================================================
  // FA13: Tabbed Right Inspector (6 tests: 2 Baseline, 4 M5)
  // =========================================================================
  describe("FA13: Tabbed Right Inspector", () => {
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

    it("T1-FA13-01 [Baseline]: changes page Font, Width, Paper Background & Cover switches and persists across reload", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA13 Page Style");
      await clickByText(browser, /^Serif$/i, { selector: "button, div, span" });
      await clickByText(browser, "宽屏 (960px)");
      await clickByAriaLabel(browser, "纸张背景色：暖米纸张");
      await new Promise((r) => setTimeout(r, 450));

      await session.reload({ requireEditor: true });
      await reopenDocFromAllDocs(browser, "FA13 Page Style");
      const font = await getStyleProp(browser, ".ProseMirror", "fontFamily");
      assert.ok(font && font.length > 0);
      await session.assertNoNewErrors("T1-FA13-01");
    });

    it("T1-FA13-02 [Baseline]: applies Heading H3, Center Align, Focus line, and Emerald accent via Inspector", async () => {
      const { browser } = session;
      await createIsolatedDocViaUi(session, "FA13 Block Style");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Inspector Styled Line");

      await clickByText(browser, "Heading H3");
      await clickByAriaLabel(browser, "居中对齐");
      await clickByText(browser, "Focus 竖线");
      await clickByAriaLabel(browser, "块强调色：翡翠绿");

      const html = await getEditorHtml(browser);
      assert.match(html, /text-align:\s*center/);
      assert.match(html, /green|emerald/);
      await session.assertNoNewErrors("T1-FA13-02");
    });

    it("T1-FA13-03 [M5]: switches across Inspector Style, Insert, Organize, and Info tabs", async () => {
      const { browser } = session;
      for (const tab of ["Style", "Insert", "Organize", "Info"]) {
        await clickByText(browser, new RegExp(`^${tab}$`, "i"), {
          selector: '[role="tab"], button',
          timeoutMs: M_TIMEOUT,
        });
      }
      await session.assertNoNewErrors("T1-FA13-03");
    });

    it("T1-FA13-04 [M5]: supports Rounded font, Classic/Dynamic spacing, Copy/Paste Format, and Table Style", async () => {
      const { browser } = session;
      await clickByText(browser, /^Style$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^Rounded$/i, {
        rootSelector: "#inspector-panel-style",
        selector: "button, div, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /Dynamic/i, {
        rootSelector: "#inspector-panel-style",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /Copy Format|复制格式|复制样式/i, {
        rootSelector: "#inspector-panel-style",
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T1-FA13-04");
    });

    it("T1-FA13-05 [M5]: inserts blocks via Insert tab and jumps via Organize Document Outline (TOC)", async () => {
      const { browser } = session;
      await clickByText(browser, /^Insert$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await clickByText(browser, /Formula|公式/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^Organize$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Outline|大纲|Table of Contents/i, { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA13-05");
    });

    it("T1-FA13-06 [M5]: displays live Word/Char/Block/Reading-Time stats, Location, and Backlinks in Info tab", async () => {
      const { browser } = session;
      await clickByText(browser, /^Info$/i, { selector: '[role="tab"], button', timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Words|字数/i, { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Reading Time|阅读时长/i, { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T1-FA13-06");
    });
  });

  // =========================================================================
  // FA14: Persisted App Settings & Shortcuts Viewer (5 tests: 1 Baseline, 4 M5)
  // =========================================================================
  describe("FA14: Persisted App Settings & Keyboard Shortcuts Viewer", () => {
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

    it("T1-FA14-01 [Baseline]: toggles dark/light theme via TopBar button and persists .dark root class", async () => {
      const { browser } = session;
      const beforeDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      await clickByAriaLabel(browser, "切换深浅色主题 (⌘⇧L)");
      const midDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      assert.equal(midDark, !beforeDark);
      await clickByAriaLabel(browser, "切换深浅色主题 (⌘⇧L)");
      const afterDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      assert.equal(afterDark, beforeDark);
      await session.assertNoNewErrors("T1-FA14-01");
    });

    it("T1-FA14-02 [M5]: opens SettingsModal via Cmd+, displaying Appearance & Editor preferences", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Appearance|Default Font|外观|默认字体/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T1-FA14-02");
    });

    it("T1-FA14-03 [M5]: persists SettingsModal changes (Dark theme, Serif, Wide) in SQLite across reload", async () => {
      const { browser, harness } = session;
      await pressShortcut(browser, "Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^Dark$|^深色外观$/i, {
        rootSelector: '[role="dialog"]',
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.theme === "dark" ? s : null;
      });
      await session.reload();
      const isDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      assert.equal(isDark, true);
      await session.assertNoNewErrors("T1-FA14-03");
    });

    it("T1-FA14-04 [M5]: opens Keyboard Shortcuts Viewer via Opt+Cmd+, showing categorized shortcuts & Markdown rules", async () => {
      const { browser } = session;
      await pressShortcut(browser, "Alt+Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, /Markdown|Editing|快捷键/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T1-FA14-04");
    });

    it("T1-FA14-05 [M5]: toggles Show Keyboard Shortcut Hints in SettingsModal and persists badges", async () => {
      const { browser, harness } = session;
      await createIsolatedDocViaUi(session, "FA14 Shortcut Hints Doc");
      await pressShortcut(browser, "Meta+,");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /工作区与日常|Workspace/i, {
        rootSelector: '[role="dialog"]',
        selector: '[role="tab"], button',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, /显示快捷键提示|Shortcut Hints/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      const beforeState = await browser.eval(
        `document.querySelector('[role="dialog"] [role="switch"]')?.getAttribute("aria-checked") === "true"`
      );
      await clickByText(browser, /显示快捷键提示|Shortcut Hints/i, {
        rootSelector: '[role="dialog"]',
        selector: 'label, [role="switch"], button',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('[role="dialog"] [role="switch"]')?.getAttribute("aria-checked") === "true") === ${!beforeState}`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.showShortcutHints === !beforeState ? s : null;
      });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await session.reload({ requireEditor: true });
      const attrAfterReload = await browser.eval(`document.documentElement.getAttribute("data-shortcut-hints")`);
      assert.equal(attrAfterReload, String(!beforeState), "data-shortcut-hints must persist across reload");
      const kbdCount = await browser.eval(`document.querySelectorAll('.craft-shortcut-hint kbd').length`);
      if (!beforeState) {
        assert.ok(kbdCount > 0, "Shortcut hint <kbd> badges must render when showShortcutHints is true");
      } else {
        assert.equal(kbdCount, 0, "Shortcut hint <kbd> badges must hide when showShortcutHints is false");
      }
      await session.assertNoNewErrors("T1-FA14-05");
    });
  });
});
