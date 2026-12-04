import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { startStaticServer } from "../lib/static_server.mjs";
import {
  clickByAriaLabel,
  clickByText,
  createIsolatedDocViaUi,
  createTempDir,
  fillField,
  focusEditor,
  getEditorText,
  launchAppSession,
  openAllDocs,
  openTrash,
  pressShortcut,
  removeTempDir,
  selectEditorText,
  setFileInput,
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

async function openDocFromAllDocs(browser, docTitle) {
  await openAllDocs(browser);
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: 3000 });
  await clickByText(browser, docTitle, {
    rootSelector: "main",
    selector: "h3, h2, div, span",
    exact: true,
    timeoutMs: 3000,
  });
  await browser.waitForFunction(
    `(() => {
      const el = document.querySelector('input[id^="doc-title-"]');
      return Boolean(el && el.value.includes(${JSON.stringify(docTitle)}));
    })()`,
    { timeoutMs: 3000, intervalMs: 40 }
  );
  await waitForVisible(browser, ".ProseMirror", { timeoutMs: 3000 });
}

async function rightClickCardInMain(browser, docTitle, { timeoutMs = M_TIMEOUT } = {}) {
  const deadline = Date.now() + timeoutMs;
  let prevBox = null;
  let box = null;
  while (Date.now() < deadline) {
    const cur = await browser.eval(`(() => {
      const animHost = document.querySelector('main > div.relative.flex-1');
      if (animHost && animHost.children.length > 1) return null;
      const main = document.querySelector("main");
      if (!main) return null;
      const cards = Array.from(main.querySelectorAll('[role="button"]'));
      const card = cards.find((c) => {
        const titleEls = Array.from(c.querySelectorAll("h3, h2, div, span"));
        return titleEls.some((el) => el.children.length === 0 && (el.innerText || "").trim() === ${JSON.stringify(docTitle)});
      });
      if (!card) return null;
      card.scrollIntoView({ block: "center", inline: "center" });
      const r = card.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (cur && cur.w > 0) {
      if (
        prevBox &&
        Math.abs(cur.x - prevBox.x) < 1.5 &&
        Math.abs(cur.y - prevBox.y) < 1.5 &&
        Math.abs(cur.w - prevBox.w) < 1.5 &&
        Math.abs(cur.h - prevBox.h) < 1.5
      ) {
        box = cur;
        break;
      }
      prevBox = cur;
      await new Promise((r) => setTimeout(r, 40));
      continue;
    }
    prevBox = null;
    await new Promise((r) => setTimeout(r, 40));
  }
  if (!box && prevBox && prevBox.w > 0) box = prevBox;
  assert.ok(box && box.w > 0, `Card "${docTitle}" not found in main`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x,
    y: box.y,
    button: "right",
    clickCount: 1,
  });
  await browser.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x,
    y: box.y,
    button: "right",
    clickCount: 1,
  });
}

async function ensureTrailingEmptyParagraph(browser, { timeoutMs = M_TIMEOUT } = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const status = await browser.eval(`(() => {
      const pm = Array.from(document.querySelectorAll('.ProseMirror[contenteditable="true"]')).pop();
      if (!pm) return { ok: false, reason: "no-pm" };
      const sel = window.getSelection();
      const anchor = sel?.anchorNode || null;
      const anchorEl = anchor ? (anchor.nodeType === 1 ? anchor : anchor.parentElement) : null;
      const anchorTopP = anchorEl?.closest?.("p");
      const last = pm.lastElementChild;
      const lastIsEmptyP = Boolean(
        last &&
        last.tagName === "P" &&
        (last.innerText || "").trim() === "" &&
        !last.querySelector("[data-type], table, img")
      );
      if (lastIsEmptyP) {
        if (anchorTopP === last && pm.contains(last)) {
          return { ok: true, inLastP: true };
        }
        last.scrollIntoView({ block: "center", inline: "center" });
        const r = last.getBoundingClientRect();
        return { ok: true, inLastP: false, x: r.left + 8, y: r.top + Math.max(6, r.height / 2) };
      }
      return { ok: false, lastTag: last?.tagName || "", lastIsEmptyP: false };
    })()`);

    if (status?.ok) {
      if (!status.inLastP) {
        await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: status.x, y: status.y });
        await browser.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: status.x,
          y: status.y,
          button: "left",
          clickCount: 1,
        });
        await browser.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: status.x,
          y: status.y,
          button: "left",
          clickCount: 1,
        });
        await browser.eval(`(() => {
          const pm = Array.from(document.querySelectorAll('.ProseMirror[contenteditable="true"]')).pop();
          const last = pm?.lastElementChild;
          if (!pm || !last) return;
          pm.focus();
          const range = document.createRange();
          range.selectNodeContents(last);
          range.collapse(false);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        })()`);
      }
      return;
    }

    await focusEditor(browser, { position: "end", timeoutMs });
    await pressShortcut(browser, "Enter");
    await new Promise((r) => setTimeout(r, 40));
  }
}

async function runSlashOnTrailingParagraph(
  browser,
  commandQuery,
  expectedLabel,
  { timeoutMs = M_TIMEOUT } = {}
) {
  await ensureTrailingEmptyParagraph(browser, { timeoutMs });
  await pressShortcut(browser, "/");
  await waitForVisible(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', { timeoutMs });
  if (commandQuery) {
    await typeInEditor(browser, commandQuery, { charByChar: true, delayMs: 8 });
  }
  await waitForText(browser, expectedLabel, {
    rootSelector: '[role="listbox"][aria-label="斜杠插入块命令菜单"]',
    timeoutMs,
  });
  await pressShortcut(browser, "Enter");
}

async function waitForMainTransitionSettled(browser, { timeoutMs = M_TIMEOUT } = {}) {
  await browser
    .waitForFunction(
      `(() => {
        const host = document.querySelector('main > div.relative.flex-1');
        return !host || host.children.length <= 1;
      })()`,
      { timeoutMs, intervalMs: 35 }
    )
    .catch(() => {});
}

async function openUnsortedSection(browser) {
  await clickByText(browser, /^Unsorted(?:\s+\d+)?$/, {
    rootSelector: "aside",
    selector: "button",
    timeoutMs: M_TIMEOUT,
  });
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT }).catch(() => {});
  await waitForMainTransitionSettled(browser);
}

async function openCalendarSection(browser) {
  await clickByText(browser, /^Calendar$|日历/i, {
    rootSelector: "aside",
    selector: "button",
    timeoutMs: M_TIMEOUT,
  });
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT }).catch(() => {});
  await waitForMainTransitionSettled(browser);
  await waitForVisible(browser, "main .grid.grid-cols-7:has(button)", { timeoutMs: M_TIMEOUT });
}

async function openTasksSection(browser) {
  await clickByText(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i, {
    rootSelector: "aside",
    selector: "button",
    timeoutMs: M_TIMEOUT,
  });
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT }).catch(() => {});
  await waitForMainTransitionSettled(browser);
  await waitForVisible(browser, '[role="tablist"][aria-label="任务视图分类"]', {
    timeoutMs: M_TIMEOUT,
  });
}

async function openTagsSection(browser) {
  await clickByText(browser, /^(?:Tags|All Tags|标签)(?:\s+\d+)?$/i, {
    rootSelector: "aside",
    selector: "button",
    timeoutMs: M_TIMEOUT,
  });
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
  await waitForMainTransitionSettled(browser);
  await waitForText(browser, "标签目录", { rootSelector: "main", timeoutMs: M_TIMEOUT });
}

async function openTemplatesSection(browser) {
  await clickByText(browser, /^Templates$|模板/i, {
    rootSelector: "aside",
    selector: "button",
    timeoutMs: M_TIMEOUT,
  });
  await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT }).catch(() => {});
  await waitForMainTransitionSettled(browser);
  await waitForText(browser, "Templates", {
    rootSelector: "main > div.relative.flex-1 .craft-scroll",
    timeoutMs: M_TIMEOUT,
  });
}

async function clickSpaceSwitcher(browser, currentSpaceLabel, targetSpaceLabel) {
  await clickByText(browser, currentSpaceLabel, { rootSelector: "aside", timeoutMs: M_TIMEOUT });
  await clickByText(browser, targetSpaceLabel, { timeoutMs: M_TIMEOUT });
  await waitForText(browser, targetSpaceLabel, { rootSelector: "aside", timeoutMs: M_TIMEOUT });
}

describe("Tier 3 Cross-Feature Pairwise Integration (T3-01..T3-18)", () => {
  let staticServer;

  before(async () => {
    staticServer = await startStaticServer();
  });

  after(async () => {
    await staticServer?.close();
  });

  // =========================================================================
  // T3-01 [M2/M3/M4-READY] — FA1 + FA2 + FA10
  // =========================================================================
  it("T3-01 [M2/M3/M4-READY]: Folder <-> Unsorted filing, multi-tab sync, and Trash read-only/restore guard", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create folder & unfiled doc
      await clickByAriaLabel(browser, "新建文件夹", { timeoutMs: M_TIMEOUT });
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "T3 Filing Folder", {
        clear: false,
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "T3 Filing Folder", { rootSelector: "aside", timeoutMs: M_TIMEOUT });

      const folder = await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.folders.find((f) => f.name === "T3 Filing Folder") || null;
      });

      const { docId } = await createIsolatedDocViaUi(session, "T3 Movable Note");

      // Open a second tab via Unsorted card context menu -> 在新标签页中打开
      await openUnsortedSection(browser);
      await waitForText(browser, "T3 Movable Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await rightClickCardInMain(browser, "T3 Movable Note");
      await clickByText(browser, "在新标签页中打开", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      const tabSel = '[role="tablist"][aria-label="工作区标签栏"] [role="tab"]';
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSel)}).length >= 2`,
        { timeoutMs: M_TIMEOUT }
      );

      // 2. Switch back to Tab 1 (Unsorted) without overwriting Tab 2 (T3 Movable Note), then move into T3 Filing Folder
      await pressShortcut(browser, "Meta+1");
      await waitForText(browser, "T3 Movable Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await rightClickCardInMain(browser, "T3 Movable Note");
      await clickByText(browser, "T3 Filing Folder", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      // 3. Disappears from Unsorted (main > div.relative.flex-1 .craft-scroll excludes TabBar/TopBar), appears in T3 Filing Folder, SQLite folderId updated
      await waitForTextGone(browser, "T3 Movable Note", {
        rootSelector: "main > div.relative.flex-1 .craft-scroll",
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const doc = tree.blocks.find((b) => b.id === docId);
        return doc && doc.folderId === folder.id ? doc : null;
      });

      await clickByText(browser, "T3 Filing Folder", {
        rootSelector: "aside",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Movable Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // 4. Switch to the doc tab and verify breadcrumb shows T3 Filing Folder
      await clickByText(browser, "T3 Movable Note", {
        rootSelector: '[role="tablist"][aria-label="工作区标签栏"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Filing Folder", {
        rootSelector: 'nav[aria-label="页面层级面包屑"]',
        timeoutMs: M_TIMEOUT,
      });

      // 5. Trash via TopBar More -> preview from Trash -> verify read-only guard
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await openTrash(browser);
      await waitForText(browser, "T3 Movable Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await rightClickCardInMain(browser, "T3 Movable Note");
      await clickByText(browser, "打开预览", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      await waitForVisible(browser, '.ProseMirror[contenteditable="false"]', {
        timeoutMs: M_TIMEOUT,
      });
      await browser.eval(`document.querySelector('.ProseMirror')?.focus()`);
      await typeInEditor(browser, "ShouldNotEditTrashed");
      const trashedText = await getEditorText(browser);
      assert.ok(
        !trashedText.includes("ShouldNotEditTrashed"),
        "Trashed document editor must block edits"
      );

      // 6. Restore from Trash -> verify doc returns to T3 Filing Folder and editing unlocks
      await openTrash(browser);
      await waitForText(browser, "T3 Movable Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await rightClickCardInMain(browser, "T3 Movable Note");
      await clickByText(browser, "恢复文档", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const doc = tree.blocks.find((b) => b.id === docId);
        return doc && !doc.isDeleted && doc.folderId === folder.id ? doc : null;
      });

      await clickByText(browser, "T3 Filing Folder", {
        rootSelector: "aside",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "T3 Movable Note", {
        rootSelector: "main",
        selector: "h3, h2, div, span",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror[contenteditable="true"]', {
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T3-01");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-02 [M2/M3/M4-READY] — FA4 + FA12
  // =========================================================================
  it("T3-02 [M2/M3/M4-READY]: Rich M3 blocks (Toggle, Table+Formula, Equation, Mermaid, PageBreak) -> MD Export & Re-Import", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T3 Rich Export Source");

      // 1. Insert Toggle
      await runSlashOnTrailingParagraph(browser, "toggle", /Toggle|折叠/i, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "Toggle Header");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Toggle Child Body");
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");

      // 2. Insert Table with formula =SUM(A2:B2)
      await runSlashOnTrailingParagraph(browser, "table", /数据表格|Table/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });
      await browser.click(".ProseMirror table tbody tr:nth-child(2) td:nth-child(1)", {
        timeoutMs: M_TIMEOUT,
      });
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

      // 3. Insert Equation block
      await runSlashOnTrailingParagraph(browser, "formula", /TeX 公式块|Formula/i, {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-type="equation"] textarea', {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, '.ProseMirror [data-type="equation"] textarea', "a^2 + b^2 = c^2", {
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Meta+Enter");
      await waitForVisible(browser, '.ProseMirror [data-type="equation"] math', {
        timeoutMs: M_TIMEOUT,
      });

      // 4. Insert Mermaid block
      await runSlashOnTrailingParagraph(browser, "mermaid", /Mermaid/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="mermaid"] .craft-mermaid-svg svg', {
        timeoutMs: M_TIMEOUT,
      });

      // 5. Insert PageBreak block
      await runSlashOnTrailingParagraph(browser, "pagebreak", /分页符|Page Break/i, {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-type="pagebreak"]', {
        timeoutMs: M_TIMEOUT,
      });

      // Wait for all 5 rich block types in SQLite
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        const types = new Set(blocks.map((b) => b.type));
        const hasToggleChild = blocks.some((b) =>
          JSON.stringify(b.content || {}).includes("Toggle Child Body")
        );
        return (
          types.has("toggle") &&
          types.has("table") &&
          types.has("equation") &&
          types.has("mermaid") &&
          types.has("pagebreak") &&
          hasToggleChild
        );
      });

      // 6. Export Markdown via TopBar More -> 下载 .md 文件
      const beforeDl = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "下载 .md 文件", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(window.__E2E_DOWNLOADS__ || []).length > ${Number(beforeDl)}`,
        { timeoutMs: M_TIMEOUT }
      );
      const exportedMd = await browser.eval(`window.__E2E_GET_LAST_DOWNLOAD_TEXT__()`);
      assert.match(exportedMd, /\+\s+Toggle Header/);
      assert.match(exportedMd, /\|\s*40\s*\|/);
      assert.match(exportedMd, /\$\$/);
      assert.match(exportedMd, /```mermaid/);
      assert.match(exportedMd, /===/);

      // 7. Re-import exported Markdown via All Docs -> 导入 Markdown
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "导入 Markdown", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#craft-import-md-content", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-import-md-title", "T3 Rich Reimported", {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, "#craft-import-md-content", exportedMd, {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "导入并打开", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });

      // 8. Verify re-imported blocks render and survive reload
      await waitForVisible(browser, '.ProseMirror [data-type="toggle"]', { timeoutMs: 3500 });
      await waitForText(browser, "40", { rootSelector: ".ProseMirror table", timeoutMs: 3500 });
      await waitForVisible(browser, '.ProseMirror [data-type="equation"] math', {
        timeoutMs: 3500,
      });
      await waitForVisible(browser, '.ProseMirror [data-type="mermaid"] .craft-mermaid-svg svg', {
        timeoutMs: 3500,
      });
      await waitForVisible(browser, '.ProseMirror [data-type="pagebreak"]', {
        timeoutMs: 3500,
      });

      await session.reload({ requireEditor: true });
      await openDocFromAllDocs(browser, "T3 Rich Reimported");
      await waitForVisible(browser, '.ProseMirror [data-type="toggle"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "40", { rootSelector: ".ProseMirror table", timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="equation"] math', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-type="mermaid"] .craft-mermaid-svg svg', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-type="pagebreak"]', {
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T3-02");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-03 [M2/M3/M4-READY] — FA5 + FA8
  // =========================================================================
  it("T3-03 [M2/M3/M4-READY]: Tri-state Todos + past Daily Note carryover + global TasksView", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Open Calendar -> Previous Month -> day 12 -> Create Daily Note
      await openCalendarSection(browser);
      await clickByAriaLabel(browser, /Previous Month|上个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^12$/, {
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

      const pastDailyDocId = await browser.eval(
        `document.querySelector('input[id^="doc-title-"]')?.id?.slice("doc-title-".length) || ""`
      );
      assert.ok(pastDailyDocId.startsWith("doc-daily-"), "Expected past Daily Note docId");

      // 2. Add 3 tasks (open, done, cancelled) on fresh paragraphs (exit taskList via double Enter)
      await ensureTrailingEmptyParagraph(browser, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "[] T3 Carry Open", { charByChar: true, delayMs: 6 });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[x] T3 Past Done", { charByChar: true, delayMs: 6 });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[-] T3 Past Cancelled", { charByChar: true, delayMs: 6 });

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: pastDailyDocId });
        const byText = new Map(blocks.map((b) => [b.content?.text, b]));
        return (
          byText.get("T3 Carry Open")?.style?.todoState === "open" &&
          byText.get("T3 Past Done")?.style?.todoState === "done" &&
          byText.get("T3 Past Cancelled")?.style?.todoState === "cancelled"
        );
      });

      // 3. Return to Calendar -> Previous Month -> day 12 -> verify 4 tasks (1 seeded + 3 added) & 2 open carryover
      await openCalendarSection(browser);
      await clickByAriaLabel(browser, /Previous Month|上个月/i, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^12$/, {
        rootSelector: "main .grid.grid-cols-7:has(button)",
        selector: "button:not(.opacity-50) > span:first-child",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "当日任务 (4)", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, /将 2 项未完成移至今天/, {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });

      // 4. Carryover uncompleted to Today & verify only open task moves (done/cancelled do NOT)
      await clickByText(browser, /将 2 项未完成移至今天/, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /回到今天/, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "今天", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForTextGone(browser, "T3 Past Done", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "T3 Carry Open", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      const todayPanelText = await browser.eval(`document.querySelector("main")?.innerText || ""`);
      assert.ok(!todayPanelText.includes("T3 Past Done"), "Done task must not carry over to today");
      assert.ok(
        !todayPanelText.includes("T3 Past Cancelled"),
        "Cancelled task must not carry over to today"
      );

      // 5. Open TasksView -> Today & Upcoming -> complete T3 Carry Open -> check Logbook & SQLite
      await openTasksSection(browser);
      await clickByText(browser, "Today & Upcoming", {
        rootSelector: '[role="tablist"][aria-label="任务视图分类"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Carry Open", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "切换任务状态：T3 Carry Open", {
        rootSelector: "main > div.relative.flex-1 .craft-scroll",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "T3 Carry Open", {
        rootSelector: "main > div.relative.flex-1 .craft-scroll",
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "Logbook", {
        rootSelector: '[role="tablist"][aria-label="任务视图分类"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Carry Open", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "T3 Past Done", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "T3 Past Cancelled", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      await waitForPersisted(harness, async (h) => {
        const tasks = await h.invoke("list_all_tasks", { spaceId: "space-personal" });
        const carried = tasks.find((t) => t.text === "T3 Carry Open");
        return carried && carried.todoState === "done" ? carried : null;
      });
      await session.assertNoNewErrors("T3-03");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-04 [M2/M3/M4-READY] — FA2 + FA6
  // =========================================================================
  it("T3-04 [M2/M3/M4-READY]: [[ Wiki-Links + SQLite block_links backlinks IPC + Trash/Restore guard", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create target and source docs
      const { docId: targetDocId } = await createIsolatedDocViaUi(session, "T3 Link Target");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Target Body");

      const { docId: sourceDocId } = await createIsolatedDocViaUi(session, "T3 Link Source");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await triggerWikiLink(browser, "[[", "T3 Link Target", "T3 Link Target", {
        timeoutMs: M_TIMEOUT,
      });

      // 2. Verify SQLite block_links backlink extraction
      await waitForPersisted(harness, async (h) => {
        const bl = await h.invoke("get_backlinks", { blockId: targetDocId });
        return bl.find((item) => item.sourcePageId === sourceDocId) || null;
      });

      // 3. Click wiki-link chip -> opens T3 Link Target
      await clickByText(browser, "T3 Link Target", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "T3 Link Target"`,
        { timeoutMs: M_TIMEOUT }
      );

      // 4. Trash target -> go back to source -> click wiki-link chip -> guard toast & no navigation
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await openDocFromAllDocs(browser, "T3 Link Source");
      await clickByText(browser, "T3 Link Target", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, /未找到目标「T3 Link Target」/, { timeoutMs: M_TIMEOUT });
      const currentTitle = await browser.eval(
        `document.querySelector('input[id^="doc-title-"]')?.value || ""`
      );
      assert.equal(
        currentTitle,
        "T3 Link Source",
        "WikiLink click must NOT navigate into a trashed target"
      );

      // 5. Restore target from Trash -> re-click wiki-link chip -> navigation succeeds & backlinks intact
      await openTrash(browser);
      await waitForText(browser, "T3 Link Target", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await rightClickCardInMain(browser, "T3 Link Target");
      await clickByText(browser, "恢复文档", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      await openDocFromAllDocs(browser, "T3 Link Source");
      await clickByText(browser, "T3 Link Target", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "T3 Link Target"`,
        { timeoutMs: M_TIMEOUT }
      );
      const backlinksAfter = await harness.invoke("get_backlinks", { blockId: targetDocId });
      assert.ok(
        backlinksAfter.some((b) => b.sourcePageId === sourceDocId),
        "Backlinks in SQLite must remain intact after Trash/Restore"
      );
      await session.assertNoNewErrors("T3-04");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-05 [M2/M3/M4-READY] — FA6 + FA11
  // =========================================================================
  it("T3-05 [M2/M3/M4-READY]: #parent/child tags + TagsView hierarchy + QuickSearchModal FTS5/Hybrid jump", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T3 Tagged Architecture");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Design #t3scope #t3scope/kernel unique_tag_token ", {
        charByChar: true,
        delayMs: 8,
      });
      await browser.waitForFunction(
        `document.querySelectorAll('.ProseMirror [data-tag]').length >= 2`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("unique_tag_token"));
      });

      // 2. TagsView filter & child tag selection -> jump to occurrence
      await openTagsSection(browser);
      await fillField(browser, 'input[placeholder="筛选标签…"]', "t3scope", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "kernel", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "kernel", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "T3 Tagged Architecture", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "T3 Tagged Architecture"`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForText(browser, "unique_tag_token", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });

      // 3. Open All Docs, then Cmd+K FTS5 & Hybrid search -> Enter jumps back
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, "#craft-cmdk-search-input", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-cmdk-search-input", "unique_tag_token", {
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "精准全文", {
        rootSelector: '[role="tablist"][aria-label="检索模式切换"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Tagged Architecture", {
        rootSelector: '[role="listbox"][aria-label="混合语义搜索结果"]',
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "混合语义", {
        rootSelector: '[role="tablist"][aria-label="检索模式切换"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Tagged Architecture", {
        rootSelector: '[role="listbox"][aria-label="混合语义搜索结果"]',
        timeoutMs: M_TIMEOUT,
      });

      await pressShortcut(browser, "Enter");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "unique_tag_token", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T3-05");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-06 [M2/M3/M4-READY] — FA8 + FA9
  // =========================================================================
  it("T3-06 [M2/M3/M4-READY]: Custom template -> Daily Note Template auto-apply -> deletion cleanup", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create source blueprint doc
      const { docId } = await createIsolatedDocViaUi(session, "T3 Daily Blueprint");
      await ensureTrailingEmptyParagraph(browser, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "[] Standup check", { charByChar: true, delayMs: 6 });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await runSlashOnTrailingParagraph(browser, "toggle", /Toggle|折叠/i, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "Morning Toggle");
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Notes body");

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        const s = JSON.stringify(blocks);
        return s.includes("Standup check") && s.includes("Morning Toggle") && s.includes("Notes body");
      });

      // 2. Save as template in TemplatesView
      await openTemplatesSection(browser);
      await clickByText(browser, "将当前文档存为模板", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#tpl-save-name", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#tpl-save-name", "T3 Daily Tpl", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^保存模板$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `document.querySelector('[role="dialog"]') === null && document.querySelectorAll('div.fixed.inset-0').length === 0`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForText(browser, "T3 Daily Tpl", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // 3. Set T3 Daily Tpl as Daily Note Template
      const setBtnBox = await browser.eval(`(() => {
        const cards = Array.from(document.querySelectorAll("main div, main section, main article")).filter((el) =>
          (el.innerText || "").includes("T3 Daily Tpl") &&
          Array.from(el.querySelectorAll("button")).some((b) => (b.innerText || "").trim() === "设为日历")
        );
        const card = cards.find((el) => !cards.some((other) => other !== el && el.contains(other)));
        const btn = card ? Array.from(card.querySelectorAll("button")).find((b) => (b.innerText || "").trim() === "设为日历") : null;
        if (!btn) return null;
        btn.scrollIntoView({ block: "center", inline: "center" });
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      })()`);
      assert.ok(setBtnBox && setBtnBox.w > 0, "设为日历 button for T3 Daily Tpl must exist");
      await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: setBtnBox.x, y: setBtnBox.y });
      await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", x: setBtnBox.x, y: setBtnBox.y, button: "left", clickCount: 1 });
      await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: setBtnBox.x, y: setBtnBox.y, button: "left", clickCount: 1 });

      await waitForText(browser, "已设为日历", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.dailyNoteTemplateId !== null ? s : null;
      });

      // 4. Open Calendar -> Next Month twice -> day 22 -> Create Daily Note
      await openCalendarSection(browser);
      await clickByAriaLabel(browser, /Next Month|下个月/i, { timeoutMs: M_TIMEOUT });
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
      await waitForText(browser, "Standup check", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-type="toggle"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Morning Toggle", {
        rootSelector: '.ProseMirror [data-type="toggle"]',
        timeoutMs: M_TIMEOUT,
      });

      // 5. Return to Templates -> delete T3 Daily Tpl -> verify dailyNoteTemplateId resets to null
      await openTemplatesSection(browser);
      await clickByAriaLabel(browser, "删除模板 T3 Daily Tpl", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, 'button[aria-label="删除模板 T3 Daily Tpl"]', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.dailyNoteTemplateId === null ? s : null;
      });
      await session.assertNoNewErrors("T3-06");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-07 [M2/M3/M4-READY] — FA7 + FA10
  // =========================================================================
  it("T3-07 [M2/M3/M4-READY]: Multi-Tab + Focus Mode (Cmd+.) + native menu:action (edit.find / insert.toggle)", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create Alpha and Beta in separate tabs
      const { docId: alphaId } = await createIsolatedDocViaUi(session, "T3 Tab Alpha");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "find_me_alpha find_me_alpha");

      await pressShortcut(browser, "Meta+t");
      await createIsolatedDocViaUi(session, "T3 Tab Beta");

      const tabSel = '[role="tablist"][aria-label="工作区标签栏"] [role="tab"]';
      await browser.waitForFunction(
        `document.querySelectorAll(${JSON.stringify(tabSel)}).length >= 2`,
        { timeoutMs: M_TIMEOUT }
      );

      // 2. Switch to Alpha tab and enter Focus Mode
      await clickByText(browser, "T3 Tab Alpha", {
        rootSelector: '[role="tablist"][aria-label="工作区标签栏"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "T3 Tab Alpha"`,
        { timeoutMs: M_TIMEOUT }
      );

      await pressShortcut(browser, "Meta+.");
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, '[role="tablist"][aria-label="工作区标签栏"]', {
        timeoutMs: M_TIMEOUT,
      });

      // 3. In Focus Mode, trigger menu:action edit.find -> Replace All
      await harness.emitMenu("edit.find");
      const findDialogSel = '[role="dialog"][aria-label="文档内查找与替换"]';
      await waitForVisible(browser, findDialogSel, { timeoutMs: M_TIMEOUT });
      await fillField(browser, 'input[aria-label="查找文本"]', "find_me_alpha", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "1 / 2", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "展开替换栏", {
        rootSelector: findDialogSel,
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[aria-label="替换为文本"]', "replaced_alpha", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "全部替换", {
        rootSelector: findDialogSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, findDialogSel, { timeoutMs: M_TIMEOUT });

      // 4. In Focus Mode, emit insert.toggle & type text, then exit Focus Mode
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await harness.emitMenu("insert.toggle");
      await waitForVisible(browser, '.ProseMirror [data-type="toggle"]', { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "Focused Toggle");

      await pressShortcut(browser, "Meta+.");
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '[role="tablist"][aria-label="工作区标签栏"]', {
        timeoutMs: M_TIMEOUT,
      });

      // Verify active tab is still Alpha and edits persisted
      const alphaSelected = await browser.eval(`(() => {
        const tabs = Array.from(document.querySelectorAll(${JSON.stringify(tabSel)}));
        const active = tabs.find((t) => t.getAttribute("aria-selected") === "true");
        return (active?.innerText || "").includes("T3 Tab Alpha");
      })()`);
      assert.equal(alphaSelected, true, "Active tab must still be T3 Tab Alpha");

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: alphaId });
        const s = JSON.stringify(blocks);
        return s.includes("replaced_alpha") && s.includes("Focused Toggle");
      });
      await session.assertNoNewErrors("T3-07");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-08 [M5-ONLY] — FA11 + FA13 + FA3
  // =========================================================================
  it("T3-08 [M5-ONLY]: External MCP append_to_page live sync -> Editor + Inspector Organize TOC & Info stats", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      await createIsolatedDocViaUi(session, "T3 MCP Sync Target");
      const { docId: liveDocId } = await createIsolatedDocViaUi(session, "T3 MCP Live Doc");

      // 2. Append via MCP REST endpoint
      const res = await harness.mcpRequest("/api/v1/tools/append_to_page", {
        method: "POST",
        body: {
          pageId: liveDocId,
          markdownContent:
            "## Agent Synced Section\n- [ ] Agent Synced Task\nSee [[T3 MCP Sync Target]]",
        },
      });
      assert.ok(res.status === 200 || res.status === 201, `Expected 200/201 from MCP, got ${res.status}`);

      // 3. Assert live UI update without reload
      await waitForText(browser, "Agent Synced Section", {
        rootSelector: ".ProseMirror",
        timeoutMs: 4000,
      });
      await waitForText(browser, "Agent Synced Task", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });

      // 4. [M5-ONLY] Inspector Organize tab TOC & Tasks
      await clickByText(browser, /^Organize$/i, {
        selector: '#inspector-tab-organize, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-organize", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "页面大纲 (TOC)", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "本页待办", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Agent Synced Task", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "Agent Synced Section", {
        rootSelector: "#inspector-panel-organize",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-craft-search-pulse="true"]', {
        timeoutMs: M_TIMEOUT,
      });

      // 5. [M5-ONLY] Inspector Info tab stats
      await clickByText(browser, /^Info$/i, {
        selector: '#inspector-tab-info, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-info", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "词数 (Words)", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "块数量 (Blocks)", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T3-08");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-09 [M5-ONLY] — FA14 + FA5 + FA3
  // =========================================================================
  it("T3-09 [M5-ONLY]: SettingsModal preferences persist across reload -> new doc Font/Width/Spacing & completedTaskStyle", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Open M5 SettingsModal via Cmd+,
      await pressShortcut(browser, "Meta+,");
      await waitForVisible(browser, "#settings-tab-editor", { timeoutMs: M_TIMEOUT });
      await browser.click("#settings-tab-editor", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "#settings-panel-editor", { timeoutMs: M_TIMEOUT });

      // 2. Choose Serif (selector: "button, span" to avoid matching full "Ag Serif 人文衬线"), Wide, Dynamic, Faded
      await clickByText(browser, /^Serif$/i, {
        rootSelector: "#settings-panel-editor",
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "宽屏 (960px)", {
        rootSelector: "#settings-panel-editor",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "Dynamic 舒展", {
        rootSelector: "#settings-panel-editor",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "仅柔化弱显", {
        rootSelector: "#settings-panel-editor",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return (
          s.defaultFont === "serif" &&
          s.defaultPageWidth === "wide" &&
          s.blockSpacing === "dynamic" &&
          s.completedTaskStyle === "faded"
        );
      });

      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      // 3. Reload & create a new document -> verify applied styles
      await session.reload({ requireEditor: true });
      await createIsolatedDocViaUi(session, "T3 Settings Applied");
      await ensureTrailingEmptyParagraph(browser, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "[x] Faded Done Task", { charByChar: true, delayMs: 6 });

      await waitForVisible(browser, 'article.font-craft-serif[data-block-spacing="dynamic"]', {
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(() => {
          const art = document.querySelector('article.font-craft-serif[data-block-spacing="dynamic"]');
          return Boolean(art && window.getComputedStyle(art).maxWidth === "960px");
        })()`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForVisible(
        browser,
        '.ProseMirror [data-todo-state="done"][data-completed-style="faded"]',
        { timeoutMs: M_TIMEOUT }
      );
      const hasLineThrough = await browser.eval(`(() => {
        const el = document.querySelector('.ProseMirror [data-todo-state="done"][data-completed-style="faded"] .craft-task-content');
        return el ? window.getComputedStyle(el).textDecorationLine.includes("line-through") : false;
      })()`);
      assert.equal(hasLineThrough, false, "Faded completed task style must not apply line-through");
      await session.assertNoNewErrors("T3-09");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-10 [M2/M3/M4-READY] — FA4 + FA7
  // =========================================================================
  it("T3-10 [M2/M3/M4-READY]: FindReplaceBar (Cmd+F) across Toggle child blocks alongside Table and Card", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T3 Find Rich Blocks");
      await ensureTrailingEmptyParagraph(browser, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "token_x top");
      await pressShortcut(browser, "Enter");

      await runSlashOnTrailingParagraph(browser, "toggle", /Toggle|折叠/i, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "Toggle Header");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "token_x nested");
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");

      await runSlashOnTrailingParagraph(browser, "table", /数据表格|Table/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });

      await runSlashOnTrailingParagraph(browser, "card", /嵌套子页面卡片|Card/i, {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-craft-card-block="true"]', {
        timeoutMs: M_TIMEOUT,
      });

      // 2. Open FindReplaceBar -> search token_x -> assert 1 / 2
      await pressShortcut(browser, "Meta+f");
      const findDialogSel = '[role="dialog"][aria-label="文档内查找与替换"]';
      await waitForVisible(browser, findDialogSel, { timeoutMs: M_TIMEOUT });
      await fillField(browser, 'input[aria-label="查找文本"]', "token_x", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "1 / 2", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });

      // 3. Replace All with token_y -> verify Toggle child & top paragraph updated, Table & Card intact
      await clickByAriaLabel(browser, "展开替换栏", {
        rootSelector: findDialogSel,
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[aria-label="替换为文本"]', "token_y", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "全部替换", {
        rootSelector: findDialogSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });

      await waitForText(browser, "token_y top", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "token_y nested", {
        rootSelector: ".ProseMirror",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-craft-card-block="true"]', {
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        const s = JSON.stringify(blocks);
        return (
          s.includes("token_y top") &&
          s.includes("token_y nested") &&
          blocks.some((b) => b.type === "table") &&
          blocks.some((b) => b.type === "card")
        );
      });
      await session.assertNoNewErrors("T3-10");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-11 [M2/M3/M4-READY] — FA4 + FA12
  // =========================================================================
  it("T3-11 [M2/M3/M4-READY]: Local Image & File assets (save_local_asset) + HTML & TextBundle export", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    const tmpDir = createTempDir("xt-e2e-t3-bundle-");
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const pngPath = path.join(tmpDir, "sample.png");
      const specPath = path.join(tmpDir, "spec.txt");
      fs.writeFileSync(pngPath, TINY_PNG_BYTES);
      fs.writeFileSync(specPath, "Asset Payload");

      const { docId } = await createIsolatedDocViaUi(session, "T3 Asset Bundle Doc");

      // 1. Insert Image and upload PNG
      await runSlashOnTrailingParagraph(browser, "img", "图片块", { timeoutMs: M_TIMEOUT });
      await setFileInput(browser, 'input[aria-label="选择本地图片文件"]', pngPath, {
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.find((b) => b.type === "image" && Boolean(b.style?.assetId)) || null;
      });

      // 2. Insert File on trailing paragraph and upload spec.txt
      await runSlashOnTrailingParagraph(browser, "file", /本地文件附件|File/i, {
        timeoutMs: M_TIMEOUT,
      });
      await setFileInput(browser, 'input[aria-label="选择本地附件文件"]', specPath, {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "spec.txt", { rootSelector: ".ProseMirror", timeoutMs: M_TIMEOUT });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.find((b) => b.type === "file" && Boolean(b.style?.assetId)) || null;
      });

      // 3. Export HTML via TopBar More
      const beforeDl = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "导出 HTML (.html)", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(window.__E2E_DOWNLOADS__ || []).length > ${Number(beforeDl)}`,
        { timeoutMs: M_TIMEOUT }
      );
      const htmlOut = await browser.eval(`window.__E2E_GET_LAST_DOWNLOAD_TEXT__()`);
      assert.match(htmlOut, /T3 Asset Bundle Doc/);
      assert.match(htmlOut, /spec\.txt/);

      // 4. Export TextBundle via TopBar More modal
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "导出 TextBundle…", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#craft-textbundle-dir", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-textbundle-dir", tmpDir, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "确认导出", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      // 5. Verify .textbundle output on disk (info.json, text.markdown, assets/)
      const bundleDir = path.join(tmpDir, "T3 Asset Bundle Doc.textbundle");
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && !fs.existsSync(path.join(bundleDir, "info.json"))) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(fs.existsSync(path.join(bundleDir, "info.json")), true, "info.json must exist");
      assert.equal(
        fs.existsSync(path.join(bundleDir, "text.markdown")),
        true,
        "text.markdown must exist"
      );
      const bundleMd = fs.readFileSync(path.join(bundleDir, "text.markdown"), "utf8");
      assert.match(bundleMd, /assets\//, "text.markdown should reference bundled assets/");
      const bundledAssets = fs.readdirSync(path.join(bundleDir, "assets"));
      assert.ok(bundledAssets.length >= 2, `Expected >= 2 bundled assets, got ${bundledAssets.length}`);
      for (const fname of bundledAssets) {
        const st = fs.statSync(path.join(bundleDir, "assets", fname));
        assert.ok(st.size > 0, `Bundled asset ${fname} must be non-empty`);
      }
      await session.assertNoNewErrors("T3-11");
    } finally {
      await removeTempDir(tmpDir);
      await session.close();
    }
  });

  // =========================================================================
  // T3-12 [M2/M3/M4-READY] — FA2 + FA3 + FA7
  // =========================================================================
  it("T3-12 [M2/M3/M4-READY]: MultiBlockBar -> Group Into Card (Cmd+G) -> subpage block ordering & reload", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T3 Group Card Host");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "First Block");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Second Block");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Third Block");

      // Double Cmd+A -> MultiBlockBar
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Meta+a");
      const toolbarSel = '[role="toolbar"][aria-label="多块批量操作工具栏"]';
      await waitForVisible(browser, toolbarSel, { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "已选", { rootSelector: toolbarSel, timeoutMs: M_TIMEOUT });

      // Click 组合卡片
      await clickByText(browser, "组合卡片", {
        rootSelector: toolbarSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-craft-card-block="true"]', {
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        const card = blocks.find((b) => b.type === "card");
        if (!card) return null;
        const kids = await h.invoke("get_page_blocks", { pageId: card.id });
        return kids.length >= 3 ? card : null;
      });

      // Open the grouped card subpage and verify ordering + breadcrumb
      await browser.click('.ProseMirror [data-craft-card-block="true"] [role="button"]', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "嵌套卡片子页面 · L1", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "T3 Group Card Host", {
        rootSelector: 'nav[aria-label="页面层级面包屑"]',
        timeoutMs: M_TIMEOUT,
      });

      const assertOrder = async () => {
        const edText = await getEditorText(browser);
        const i1 = edText.indexOf("First Block");
        const i2 = edText.indexOf("Second Block");
        const i3 = edText.indexOf("Third Block");
        assert.ok(i1 !== -1 && i2 !== -1 && i3 !== -1, "All 3 grouped blocks must appear in subpage");
        assert.ok(i1 < i2 && i2 < i3, `Expected First < Second < Third, got ${i1}, ${i2}, ${i3}`);
      };
      await assertOrder();

      // Reload & reopen host -> click card -> verify order persists
      await session.reload({ requireEditor: true });
      await openDocFromAllDocs(browser, "T3 Group Card Host");
      await browser.click('.ProseMirror [data-craft-card-block="true"] [role="button"]', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "嵌套卡片子页面 · L1", { timeoutMs: M_TIMEOUT });
      await assertOrder();
      await session.assertNoNewErrors("T3-12");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-13 [M2/M3/M4-READY] — FA1 + FA9 + FA10
  // =========================================================================
  it("T3-13 [M2/M3/M4-READY]: Folder-scoped TemplatePickerModal (Opt+Shift+Cmd+N) + Quick Open (Cmd+O)", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create folder & select it in Sidebar
      await clickByAriaLabel(browser, "新建文件夹", { timeoutMs: M_TIMEOUT });
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "T3 Project Specs", {
        clear: false,
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "T3 Project Specs", { rootSelector: "aside", timeoutMs: M_TIMEOUT });

      const specsFolder = await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.folders.find((f) => f.name === "T3 Project Specs") || null;
      });

      await clickByText(browser, "T3 Project Specs", {
        rootSelector: "aside",
        timeoutMs: M_TIMEOUT,
      });

      // 2. Open TemplatePickerModal via Opt+Shift+Cmd+N
      await pressShortcut(browser, "Alt+Shift+Meta+n");
      await waitForVisible(browser, 'select[aria-label="目标文件夹"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "从模板新建文档", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });

      // 3. Assert target folder defaults to T3 Project Specs
      const selectedFolderVal = await browser.eval(
        `document.querySelector('select[aria-label="目标文件夹"]')?.value || ""`
      );
      assert.equal(
        selectedFolderVal,
        specsFolder.id,
        "TemplatePickerModal target folder must default to active Sidebar folder"
      );

      await fillField(browser, 'input[placeholder="新文档标题（可选）"]', "T3 Folder Template Doc", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "立即创建", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      // 4. Verify folderId in SQLite
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return (
          tree.blocks.find(
            (b) =>
              b.content?.title === "T3 Folder Template Doc" &&
              b.folderId === specsFolder.id &&
              !b.isDeleted
          ) || null
        );
      });

      // 5. Switch to All Docs, Quick Open (Cmd+O), jump to T3 Folder Template Doc
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+o");
      await waitForVisible(browser, "#craft-cmdk-search-input", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-cmdk-search-input", "T3 Folder Template Doc", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Folder Template Doc", {
        rootSelector: '[role="listbox"][aria-label="混合语义搜索结果"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "T3 Folder Template Doc"`,
        { timeoutMs: M_TIMEOUT }
      );
      await session.assertNoNewErrors("T3-13");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-14 [M5-ONLY] — FA6 + FA13 + FA2
  // =========================================================================
  it("T3-14 [M5-ONLY]: @Links To This Page footer + Inspector Info Backlinks + Trash banner Restore", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create Target and two Sources linking via [[
      const { docId: targetDocId } = await createIsolatedDocViaUi(session, "T3 M5 Backlink Target");

      const { docId: srcAId } = await createIsolatedDocViaUi(session, "T3 M5 Source A");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await triggerWikiLink(browser, "[[", "T3 M5 Backlink Target", "T3 M5 Backlink Target", {
        timeoutMs: M_TIMEOUT,
      });

      const { docId: srcBId } = await createIsolatedDocViaUi(session, "T3 M5 Source B");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await triggerWikiLink(browser, "[[", "T3 M5 Backlink Target", "T3 M5 Backlink Target", {
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const bl = await h.invoke("get_backlinks", { blockId: targetDocId });
        const pages = new Set(bl.map((x) => x.sourcePageId));
        return pages.has(srcAId) && pages.has(srcBId) ? bl : null;
      });

      // 2. [M5-ONLY] Open Target -> assert @Links To This Page footer shows 2 backlinks & sort toggle
      await openDocFromAllDocs(browser, "T3 M5 Backlink Target");
      const footerSel = 'section[aria-label="页面反向链接"]';
      await waitForVisible(browser, footerSel, { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "@Links To This Page", {
        rootSelector: footerSel,
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 M5 Source A", {
        rootSelector: footerSel,
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 M5 Source B", {
        rootSelector: footerSel,
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "最近引用", {
        rootSelector: footerSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "按页面名", { rootSelector: footerSel, timeoutMs: M_TIMEOUT });

      // 3. [M5-ONLY] Inspector Info tab shows Backlinks count 2
      await clickByText(browser, /^Info$/i, {
        selector: '#inspector-tab-info, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-info", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "反向链接 (Backlinks)", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 M5 Source A", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });

      // 4. [M5-ONLY] Trash target -> reopen preview -> assert Page + Inspector Trash banners -> Restore CTA
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await openTrash(browser);
      await waitForText(browser, "T3 M5 Backlink Target", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await rightClickCardInMain(browser, "T3 M5 Backlink Target");
      await clickByText(browser, "打开预览", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      await waitForText(browser, "该文档位于废纸篓中（只读预览）", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "废纸篓只读保护：已锁定样式修改与插入", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror[contenteditable="false"]', {
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "立即恢复", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "该文档位于废纸篓中（只读预览）", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror[contenteditable="true"]', {
        timeoutMs: M_TIMEOUT,
      });
      await session.assertNoNewErrors("T3-14");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-15 [M5-ONLY] — FA3 + FA4 + FA13
  // =========================================================================
  it("T3-15 [M5-ONLY]: Inspector Insert & Style tabs (Copy/Paste Format + 5 Card Layouts + Table Striped/Formula)", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T3 M5 Inspector Workbench");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Format Source");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Format Target");

      // 2. [M5-ONLY] Copy/Paste Format via Inspector Style tab
      await clickByText(browser, "Format Source", {
        rootSelector: ".ProseMirror",
        selector: "p, li, div, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^Style$/i, {
        selector: '#inspector-tab-style, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-style", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "Heading", {
        rootSelector: "#inspector-panel-style",
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByAriaLabel(browser, "居中对齐", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "Block 底色卡", {
        rootSelector: "#inspector-panel-style",
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByAriaLabel(browser, "块强调色：翡翠绿", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "复制格式", {
        rootSelector: "#inspector-panel-style",
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "Format Target", {
        rootSelector: ".ProseMirror",
        selector: "p, li, div, span",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "粘贴格式", {
        rootSelector: "#inspector-panel-style",
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(() => {
          const nodes = Array.from(document.querySelectorAll('.ProseMirror h3'));
          const target = nodes.find((n) => (n.innerText || "").trim() === "Format Target");
          return Boolean(
            target &&
              target.getAttribute("data-craft-color") === "emerald" &&
              target.getAttribute("data-craft-decoration") === "block" &&
              target.style.textAlign === "center"
          );
        })()`,
        { timeoutMs: M_TIMEOUT }
      );
      const targetFormatAttrs = await browser.eval(`(() => {
        const nodes = Array.from(document.querySelectorAll('.ProseMirror h3'));
        const target = nodes.find((n) => (n.innerText || "").trim() === "Format Target");
        if (!target) return null;
        return {
          tag: target.tagName,
          color: target.getAttribute("data-craft-color"),
          decoration: target.getAttribute("data-craft-decoration"),
          textAlign: target.style.textAlign,
        };
      })()`);
      assert.deepEqual(targetFormatAttrs, {
        tag: "H3",
        color: "emerald",
        decoration: "block",
        textAlign: "center",
      });

      // 3. [M5-ONLY] Insert Table and Card from Inspector Insert tab
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^Insert$/i, {
        selector: '#inspector-tab-insert, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-insert", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "数据表格", {
        rootSelector: "#inspector-panel-insert",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });

      await clickByText(browser, "嵌套子页面卡片", {
        rootSelector: "#inspector-panel-insert",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-craft-card-block="true"]', {
        timeoutMs: M_TIMEOUT,
      });

      // 4. [M5-ONLY] Select Card via Organize TOC (clicking the card body opens its subpage) -> Style tab -> 右图 -> 极简
      await clickByText(browser, /^Organize$/i, {
        selector: '#inspector-tab-organize, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-organize", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "新建灵感子卡片", {
        rootSelector: "#inspector-panel-organize",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^Style$/i, {
        selector: '#inspector-tab-style, [role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#inspector-panel-style", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "右图", {
        rootSelector: "#inspector-panel-style",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-card-layout="small-right"]', {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "极简", {
        rootSelector: "#inspector-panel-style",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-card-layout="subtle"]', {
        timeoutMs: M_TIMEOUT,
      });

      // 5. [M5-ONLY] Click table cell -> Style tab -> Striped toggle & cell B2=99 -> persists reload
      await browser.click(".ProseMirror table tbody tr:nth-child(2) td:nth-child(2)", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, 'select[aria-label="选择单元格"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "隔行斑马纹 (Striped)", {
        rootSelector: "#inspector-panel-style",
        selector: 'label, [role="switch"], button, span',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(() => {
          const labels = Array.from(document.querySelectorAll('#inspector-panel-style label'));
          const stripedLabel = labels.find((el) => (el.innerText || "").includes("隔行斑马纹 (Striped)"));
          const sw = stripedLabel?.querySelector('[role="switch"]');
          const row3 = document.querySelector(".ProseMirror table tbody tr:nth-child(3)");
          return Boolean(
            sw &&
              sw.getAttribute("aria-checked") === "false" &&
              row3 &&
              !row3.className.includes("bg-black/[0.015]")
          );
        })()`,
        { timeoutMs: M_TIMEOUT }
      );
      await browser.eval(`(() => {
        const sel = document.querySelector('select[aria-label="选择单元格"]');
        if (sel) {
          sel.value = "1:1";
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })()`);
      await fillField(browser, 'input[aria-label="单元格值或公式"]', "99", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^应用$/, {
        rootSelector: "#inspector-panel-style",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "99", { rootSelector: ".ProseMirror table", timeoutMs: M_TIMEOUT });

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        const targetBlk = blocks.find((b) => b.content?.text === "Format Target");
        const tableBlk = blocks.find((b) => b.type === "table");
        const cardBlk = blocks.find((b) => b.type === "card");
        const tableData = tableBlk?.style?.tableData ?? tableBlk?.content?.tableData;
        return targetBlk?.type === "heading" &&
          targetBlk.style?.hierarchy === "heading" &&
          targetBlk.style?.align === "center" &&
          targetBlk.style?.decoration === "block" &&
          targetBlk.style?.color === "emerald" &&
          tableData?.alternatingRows === false &&
          tableData?.rows?.[1]?.[1]?.text === "99" &&
          cardBlk?.style?.cardLayout === "subtle"
          ? { targetBlk, tableBlk, cardBlk }
          : null;
      });
      await session.reload({ requireEditor: true });
      await openDocFromAllDocs(browser, "T3 M5 Inspector Workbench");
      await waitForText(browser, "99", { rootSelector: ".ProseMirror table", timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-card-layout="subtle"]', {
        timeoutMs: M_TIMEOUT,
      });
      const reloadedBlocks = await harness.invoke("get_page_blocks", { pageId: docId });
      const reloadedTable = reloadedBlocks.find((b) => b.type === "table");
      const reloadedTableData =
        reloadedTable?.style?.tableData ?? reloadedTable?.content?.tableData;
      assert.equal(
        reloadedTableData?.alternatingRows,
        false,
        "Table alternatingRows === false must persist after reload"
      );
      await session.assertNoNewErrors("T3-15");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-16 [M5-ONLY] — FA10 + FA14 + FA1
  // =========================================================================
  it("T3-16 [M5-ONLY]: Native menu help.shortcuts -> ShortcutsModal -> SettingsModal transition + shortcut hints + dark mode across spaces", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. [M5-ONLY] Open ShortcutsModal via native menu help.shortcuts & search "=--"
      await harness.emitMenu("help.shortcuts");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "快捷键与 Markdown 速查 · Shortcuts", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[aria-label="搜索快捷键或 Markdown 语法"]', "=--", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "4 种分割线粗细", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });

      // 2. [M5-ONLY] Coordinated transition ShortcutsModal -> SettingsModal
      await clickByText(browser, "偏好设置", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "偏好设置 · Preferences", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      const dialogCount = await browser.eval(`document.querySelectorAll('[role="dialog"]').length`);
      assert.equal(dialogCount, 1, "Coordinated modal host must keep only 1 open dialog");

      // 3. [M5-ONLY] Workspace tab -> toggle showShortcutHints -> verify DOM attr
      await browser.click("#settings-tab-workspace", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "#settings-panel-workspace", { timeoutMs: M_TIMEOUT });
      const beforeHints = await browser.eval(
        `document.querySelector('#settings-panel-workspace [role="switch"]')?.getAttribute("aria-checked") === "true"`
      );
      await browser.click('#settings-panel-workspace [role="switch"]', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.showShortcutHints === !beforeHints ? s : null;
      });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      const attrVal = await browser.eval(`document.documentElement.getAttribute("data-shortcut-hints")`);
      assert.equal(attrVal, String(!beforeHints));

      // 4. Toggle dark mode, switch spaces, reload, verify dark & data-shortcut-hints persist
      await pressShortcut(browser, "Shift+Meta+l");
      await browser.waitForFunction(
        `document.documentElement.classList.contains("dark")`,
        { timeoutMs: M_TIMEOUT }
      );
      await clickSpaceSwitcher(browser, "Personal Craft", "Agent Research Lab");
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.theme === "dark" && s.showShortcutHints === !beforeHints ? s : null;
      });

      await session.reload({ requireEditor: true });
      const isDarkAfter = await browser.eval(`document.documentElement.classList.contains("dark")`);
      const attrAfter = await browser.eval(`document.documentElement.getAttribute("data-shortcut-hints")`);
      assert.equal(isDarkAfter, true, "Dark theme must persist across reload");
      assert.equal(attrAfter, String(!beforeHints), "data-shortcut-hints must persist across reload");
      await session.assertNoNewErrors("T3-16");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-17 [M2/M3/M4-READY] — FA3 + FA7 + FA11
  // =========================================================================
  it("T3-17 [M2/M3/M4-READY]: SelectionBubbleMenu 9-color highlight & inline equation + Tab indent + Cmd+K hybrid search", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      const { docId } = await createIsolatedDocViaUi(session, "T3 Inline Rich Search");
      await focusEditor(browser, { position: "end", timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "quantum_bubble_phrase and x^2+1");

      // 2. Highlight quantum_bubble_phrase via SelectionBubbleMenu
      await selectEditorText(browser, "quantum_bubble_phrase");
      await clickByAriaLabel(browser, /文字颜色与高亮|Highlight/i, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '[data-highlight-color="yellow"]', { timeoutMs: M_TIMEOUT });
      await browser.click('[data-highlight-color="yellow"]', { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, ".ProseMirror mark", { timeoutMs: M_TIMEOUT });

      // 3. Convert x^2+1 to inline equation via SelectionBubbleMenu
      await selectEditorText(browser, "x^2+1");
      await clickByAriaLabel(browser, "行内 TeX 公式", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '.ProseMirror [data-craft-inline-equation="true"] math', {
        timeoutMs: M_TIMEOUT,
      });

      // 4. Indent paragraph via Tab (click inside quantum_bubble_phrase paragraph, not trailing inlineEquation atom)
      await clickByText(browser, "quantum_bubble_phrase", {
        rootSelector: ".ProseMirror",
        selector: "mark, p, span",
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Tab");
      await waitForVisible(browser, '.ProseMirror [data-indent="1"]', { timeoutMs: M_TIMEOUT });

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        const blk = blocks.find((b) =>
          JSON.stringify(b.content || {}).includes("quantum_bubble_phrase")
        );
        return blk && blk.style?.indent === 1 ? blk : null;
      });

      // 5. Cmd+K Hybrid Search jump back
      await openAllDocs(browser);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, "#craft-cmdk-search-input", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-cmdk-search-input", "quantum_bubble_phrase", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "混合语义", {
        rootSelector: '[role="tablist"][aria-label="检索模式切换"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "T3 Inline Rich Search", {
        rootSelector: '[role="listbox"][aria-label="混合语义搜索结果"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "T3 Inline Rich Search"`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForVisible(browser, ".ProseMirror mark", { timeoutMs: M_TIMEOUT });
      await session.assertNoNewErrors("T3-17");
    } finally {
      await session.close();
    }
  });

  // =========================================================================
  // T3-18 [M2/M3/M4-READY] — FA1 + FA5 + FA8 + FA12
  // =========================================================================
  it("T3-18 [M2/M3/M4-READY]: Multi-space isolation across TasksView, CalendarView, Unsorted & Plain-Text export", async () => {
    const session = await launchAppSession({ staticServer, requireEditor: true });
    try {
      const { browser, harness } = session;
      session.markErrorCheckpoint();

      // 1. Create isolated space T3 Isolated Beta
      await clickByText(browser, "Personal Craft", { rootSelector: "aside", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "新建空间", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-new-space-name", "T3 Isolated Beta", {
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `document.querySelector('[role="dialog"]') === null && document.querySelectorAll('div.fixed.inset-0').length === 0`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForText(browser, "T3 Isolated Beta", { rootSelector: "aside", timeoutMs: M_TIMEOUT });

      const betaSpace = await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.spaces.find((s) => s.name === "T3 Isolated Beta") || null;
      });

      // 2. Create T3 Beta Doc with task and line
      const { docId: betaDocId } = await createIsolatedDocViaUi(session, "T3 Beta Doc");
      await ensureTrailingEmptyParagraph(browser, { timeoutMs: M_TIMEOUT });
      await typeInEditor(browser, "[] Beta Exclusive Task", { charByChar: true, delayMs: 6 });
      await pressShortcut(browser, "Enter");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Beta Export Line");

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: betaDocId });
        const s = JSON.stringify(blocks);
        return s.includes("Beta Exclusive Task") && s.includes("Beta Export Line");
      });

      // 3. In Beta: check TasksView & CalendarView Daily Note isolation
      await openTasksSection(browser);
      await clickByText(browser, "All Tasks", {
        rootSelector: '[role="tablist"][aria-label="任务视图分类"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Beta Exclusive Task", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });

      await openCalendarSection(browser);
      await clickByText(browser, /打开今日笔记/, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      const betaDailyId = await browser.eval(
        `document.querySelector('input[id^="doc-title-"]')?.id?.slice("doc-title-".length) || ""`
      );
      assert.ok(
        betaDailyId.includes(betaSpace.id),
        `Beta Daily Note ID "${betaDailyId}" must be scoped to ${betaSpace.id}`
      );

      // 4. Switch to Personal Craft -> verify Beta task & doc are absent
      await clickSpaceSwitcher(browser, "T3 Isolated Beta", "Personal Craft");
      await openTasksSection(browser);
      await clickByText(browser, "All Tasks", {
        rootSelector: '[role="tablist"][aria-label="任务视图分类"]',
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      const personalTasksText = await browser.eval(`document.querySelector("main")?.innerText || ""`);
      assert.ok(
        !personalTasksText.includes("Beta Exclusive Task"),
        "Personal Craft TasksView must not show Beta Exclusive Task"
      );
      await openUnsortedSection(browser);
      const personalUnsortedText = await browser.eval(`document.querySelector("main")?.innerText || ""`);
      assert.ok(
        !personalUnsortedText.includes("T3 Beta Doc"),
        "Personal Craft Unsorted must not show T3 Beta Doc"
      );

      // 5. Switch back to Beta -> open T3 Beta Doc -> 复制为纯文本 -> verify clean clipboard payload
      await clickSpaceSwitcher(browser, "Personal Craft", "T3 Isolated Beta");
      await openDocFromAllDocs(browser, "T3 Beta Doc");

      const beforeClipCount = await browser.eval(`(window.__E2E_CLIPBOARD_WRITES__ || []).length`);
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "复制为纯文本", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(window.__E2E_CLIPBOARD_WRITES__ || []).length > ${Number(beforeClipCount)}`,
        { timeoutMs: M_TIMEOUT }
      );
      const plainExport = await browser.eval(
        `window.__E2E_CLIPBOARD_WRITES__[window.__E2E_CLIPBOARD_WRITES__.length - 1] || ""`
      );
      assert.match(plainExport, /Beta Export Line/);
      assert.match(plainExport, /\[ \]\s*Beta Exclusive Task/);
      assert.ok(!plainExport.includes("Personal Craft"), "Plain-text export must not leak Personal Craft data");
      await session.assertNoNewErrors("T3-18");
    } finally {
      await session.close();
    }
  });
});
