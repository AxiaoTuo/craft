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
  getEditorHtml,
  getEditorText,
  launchAppSession,
  openAllDocs,
  openTrash,
  pressShortcut,
  removeTempDir,
  rightClick,
  selectEditorText,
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

function formatTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function withWorkflowSession(staticServer, name, fn) {
  const session = await launchAppSession({
    staticServer,
    windowSize: "1340,850",
    requireEditor: true,
  });
  session.markErrorCheckpoint();
  try {
    await fn(session);
    await session.assertNoNewErrors(name);
  } finally {
    await session.close();
  }
}

async function openSidebarSection(browser, labelPattern, { timeoutMs = M_TIMEOUT } = {}) {
  await clickByText(browser, labelPattern, {
    rootSelector: "aside",
    selector: "button, [role='button']",
    timeoutMs,
  });
}

async function openDocFromAllDocs(browser, docTitle, { timeoutMs = 3000 } = {}) {
  await openAllDocs(browser, { timeoutMs });
  await waitForHidden(browser, ".ProseMirror", { timeoutMs });
  await waitForText(browser, "All Documents", {
    rootSelector: "main .craft-scroll:has(h1)",
    timeoutMs,
  });
  await clickByText(browser, docTitle, {
    rootSelector: "main .craft-scroll:has(h1)",
    timeoutMs,
  });
  await browser.waitForFunction(
    `(() => {
      const el = document.querySelector('input[id^="doc-title-"]');
      return Boolean(el && (el.value || "").includes(${JSON.stringify(docTitle)}));
    })()`,
    { timeoutMs, intervalMs: 40 }
  );
  await waitForVisible(browser, ".ProseMirror", { timeoutMs });
}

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

async function hoverAndClickTagPin(browser, tagText, pinAriaLabel) {
  const rowBox = await browser.eval(`(() => {
    const main = document.querySelector("main");
    if (!main) return null;
    const rows = Array.from(main.querySelectorAll("div.group")).filter((el) =>
      Boolean(el.querySelector(\`button[aria-label="\${${JSON.stringify(pinAriaLabel)}}"]\`))
    );
    const row = rows[rows.length - 1];
    if (!row) return null;
    row.scrollIntoView({ block: "center", inline: "center" });
    const r = row.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  })()`);
  assert.ok(rowBox && rowBox.w > 0, `Tag row for "${tagText}" / "${pinAriaLabel}" not found`);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rowBox.x, y: rowBox.y });
  await new Promise((r) => setTimeout(r, 80));
  await clickByAriaLabel(browser, pinAriaLabel, { rootSelector: "main", timeoutMs: M_TIMEOUT });
}

async function rightClickInMain(browser, text, { timeoutMs = M_TIMEOUT } = {}) {
  const deadline = Date.now() + timeoutMs;
  let box = null;
  let prev = null;
  while (Date.now() < deadline) {
    const cur = await browser.eval(`(() => {
      const main = document.querySelector("main");
      if (!main) return null;
      const cards = Array.from(main.querySelectorAll('[role="button"]')).filter((el) => {
        const st = window.getComputedStyle(el);
        if (!st || st.display === "none" || st.visibility === "hidden" || Number.parseFloat(st.opacity || "1") === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (el.innerText || "").includes(${JSON.stringify(text)});
      });
      const target = cards[0];
      if (!target) return null;
      target.scrollIntoView({ block: "center", inline: "center" });
      const r = target.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (cur && cur.w > 0 && cur.h > 0) {
      if (prev && Math.abs(cur.x - prev.x) < 1.5 && Math.abs(cur.y - prev.y) < 1.5) {
        box = cur;
        break;
      }
      prev = cur;
    } else {
      prev = null;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  assert.ok(box && box.w > 0, `Card "${text}" not found in main`);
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

// [M5] Helper: ensures Inspector panel is open and switches to the disambiguated Inspector tab
async function toggleInspectorTab(browser, tabKey, { timeoutMs = M_TIMEOUT } = {}) {
  const tablistSel = '[role="tablist"][aria-label="右侧检查器面板"]';
  const isTablistAlreadyVisible = await browser.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(tablistSel)});
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  })()`);
  if (!isTablistAlreadyVisible) {
    const hasInspectorAside = await browser.eval(`(() => {
      const asides = Array.from(document.querySelectorAll("aside"));
      return asides.length >= 2 && asides[1].getBoundingClientRect().width > 100;
    })()`);
    if (!hasInspectorAside) {
      await clickByAriaLabel(browser, "展开或收起样式检查器 (⌘⌥I)", { timeoutMs }).catch(() => {});
    }
  }
  await waitForVisible(browser, tablistSel, { timeoutMs });
  await browser.click(`${tablistSel} #inspector-tab-${tabKey}`, { timeoutMs });
  await waitForVisible(browser, `#inspector-panel-${tabKey}`, { timeoutMs });
}

// [M5] Helper: opens SettingsModal via native menu `app.settings` and switches to a tab
async function openSettingsTab(browser, harness, tabKey, { timeoutMs = M_TIMEOUT } = {}) {
  await harness.emitMenu("app.settings");
  const tablistSel = '[role="tablist"][aria-label="设置分类"]';
  await waitForVisible(browser, tablistSel, { timeoutMs });
  await browser.click(`${tablistSel} #settings-tab-${tabKey}`, { timeoutMs });
  await waitForVisible(browser, `#settings-panel-${tabKey}`, { timeoutMs });
}

async function assertEditorReadOnly(browser, expectedReadOnly) {
  const expectedAttr = expectedReadOnly ? "false" : "true";
  await browser.waitForFunction(
    `document.querySelector('.ProseMirror')?.getAttribute('contenteditable') === ${JSON.stringify(expectedAttr)}`,
    { timeoutMs: M_TIMEOUT, intervalMs: 40 }
  );
  const actual = await browser.eval(
    `document.querySelector('.ProseMirror')?.getAttribute('contenteditable')`
  );
  assert.equal(
    actual,
    expectedAttr,
    `Expected .ProseMirror contenteditable="${expectedAttr}", got "${actual}"`
  );
}

describe("Tier 4 Real-World Application Workflows", () => {
  let staticServer;

  before(async () => {
    staticServer = await startStaticServer();
  });

  after(async () => {
    await staticServer?.close();
  });

  // =========================================================================
  // Scenario 1: Daily Knowledge Capture & Backlink Graph (FA1, FA2, FA6, FA8, FA10)
  // =========================================================================
  it("Scenario 1: Daily Knowledge Capture & Backlink Graph", async () => {
    await withWorkflowSession(staticServer, "Scenario 1", async (session) => {
      const { browser, harness } = session;

      // 1. [M2-M4] Create target concept page + inline #graph-hub tag
      const { docId: targetDocId } = await createIsolatedDocViaUi(session, "E2E Graph Target");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Concept hub summary #graph-hub ", { charByChar: true });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: targetDocId });
        return blocks.find((b) => JSON.stringify(b.content || {}).includes("graph-hub")) || null;
      });

      // 2. [M2-M4] Open Calendar, open Today's Daily Note, capture insight + [[link]]
      await openSidebarSection(browser, /^Calendar$|日历/i);
      await waitForVisible(browser, "main .grid.grid-cols-7", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /打开今日笔记|Open Today/i, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      const dailyTitle = await browser.eval(
        `document.querySelector('input[id^="doc-title-"]')?.value || ""`
      );
      assert.ok(dailyTitle.length > 0, "Today's Daily Note must open with a title");

      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Daily insight #graph-hub/daily linked to ", { charByChar: true });
      await triggerWikiLink(browser, "[[", "E2E Graph Target", "E2E Graph Target", {
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const backlinks = await h.invoke("get_backlinks", { blockId: targetDocId });
        return backlinks.find((b) => b.sourcePageTitle === dailyTitle) || null;
      });

      // 3. [M2-M4] Browse hierarchical tags in TagsView, pin #graph-hub, and jump
      await openSidebarSection(browser, /^(?:Tags|All Tags|标签)$/i);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "标签目录", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await fillField(browser, "筛选标签…", "graph-hub", { isPlaceholder: true, timeoutMs: M_TIMEOUT });
      await waitForText(browser, "graph-hub", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "daily", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await hoverAndClickTagPin(browser, "graph-hub", "置顶 graph-hub");
      await waitForVisible(browser, 'button[aria-label="取消置顶 graph-hub"]', { timeoutMs: M_TIMEOUT });

      await clickByText(browser, "E2E Graph Target", {
        rootSelector: "main",
        selector: "button span",
        exact: true,
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "E2E Graph Target"`,
        { timeoutMs: M_TIMEOUT }
      );

      // 4. [M5] Verify @Links To This Page collapsible backlink footer & navigation
      await waitForVisible(browser, 'section[aria-label="页面反向链接"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "@Links To This Page", {
        rootSelector: 'section[aria-label="页面反向链接"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, dailyTitle, {
        rootSelector: 'section[aria-label="页面反向链接"]',
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, dailyTitle, {
        rootSelector: 'section[aria-label="页面反向链接"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === ${JSON.stringify(dailyTitle)}`,
        { timeoutMs: M_TIMEOUT }
      );

      // 5. [M5] Navigate back to target doc and inspect Backlinks & Stats in Inspector Info tab
      await clickByAriaLabel(browser, "后退或缩回父级卡片 (⌘[)", { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "E2E Graph Target"`,
        { timeoutMs: M_TIMEOUT }
      );
      await toggleInspectorTab(browser, "info");
      await waitForText(browser, "反向链接 (Backlinks)", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, dailyTitle, {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "This Page", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Full Doc", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });

      // 6. [M2-M4] Reload and verify persisted blocks & backlinks in SQLite
      await session.reload({ requireEditor: true });
      const persistedBlocks = await harness.invoke("get_page_blocks", { pageId: targetDocId });
      assert.ok(
        persistedBlocks.some((b) => JSON.stringify(b.content || {}).includes("graph-hub")),
        "Target doc blocks must persist after reload"
      );
      const persistedBacklinks = await harness.invoke("get_backlinks", { blockId: targetDocId });
      assert.ok(
        persistedBacklinks.some((b) => b.sourcePageTitle === dailyTitle),
        "Backlinks from Daily Note must persist after reload"
      );
    });
  });

  // =========================================================================
  // Scenario 2: Project Sprint Task & Deadline Lifecycle (FA3, FA5, FA8, FA13)
  // =========================================================================
  it("Scenario 2: Project Sprint Task & Deadline Lifecycle", async () => {
    await withWorkflowSession(staticServer, "Scenario 2", async (session) => {
      const { browser, harness } = session;
      const todayIso = formatTodayIso();

      // 1. [M2-M4] Create Sprint Plan doc with 3 todo items
      const { docId } = await createIsolatedDocViaUi(session, "E2E Sprint Plan");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Sprint Task Alpha", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Sprint Task Beta", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Sprint Task Gamma", { charByChar: true });

      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const tasks = await h.invoke("list_all_tasks", { spaceId: tree.spaces[0].id });
        const mine = tasks.filter((t) => t.pageId === docId && t.todoState === "open");
        return mine.length >= 3 ? mine : null;
      });

      // 2. [M2-M4] Open TasksView, verify tabs, schedule/deadline dates, complete/cancel/reopen
      await openSidebarSection(browser, /^(?:Tasks|任务)(?:\s+\d+)?$/i);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      const tasksTablist = '[role="tablist"][aria-label="任务视图分类"]';
      await waitForVisible(browser, tasksTablist, { timeoutMs: M_TIMEOUT });

      await clickByText(browser, /All Tasks/i, {
        rootSelector: tasksTablist,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, 'main input[aria-label="排期日期"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Sprint Task Alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Sprint Task Beta", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Sprint Task Gamma", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // Set schedule & deadline dates on Sprint Task Alpha row
      await browser.eval(`(() => {
        const rows = Array.from(document.querySelectorAll("main div")).filter((el) =>
          (el.innerText || "").includes("Sprint Task Alpha") &&
          el.querySelector('input[aria-label="排期日期"]') &&
          el.querySelector('input[aria-label="截止日期"]')
        );
        const row = rows[rows.length - 1];
        if (!row) throw new Error("Sprint Task Alpha row not found in TasksView");
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        for (const label of ["排期日期", "截止日期"]) {
          const input = row.querySelector(\`input[aria-label="\${label}"]\`);
          if (!input) throw new Error("Missing date input: " + label);
          if (setter) setter.call(input, ${JSON.stringify(todayIso)});
          else input.value = ${JSON.stringify(todayIso)};
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })()`);

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docId });
        return blocks.find(
          (b) =>
            b.content?.text === "Sprint Task Alpha" &&
            b.style?.scheduleDate === todayIso &&
            b.style?.deadlineDate === todayIso
        ) || null;
      });

      // Verify Alpha appears in Today & Upcoming
      await clickByText(browser, /Today & Upcoming/i, {
        rootSelector: tasksTablist,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Sprint Task Alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // Complete Alpha, switch to All Tasks and cancel Beta
      await clickByAriaLabel(browser, "切换任务状态：Sprint Task Alpha", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "Sprint Task Alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      await clickByText(browser, /All Tasks/i, {
        rootSelector: tasksTablist,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await clickByAriaLabel(browser, "取消任务：Sprint Task Beta", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });

      // Verify Docs With Tasks & Logbook, then reopen Alpha from Logbook
      await clickByText(browser, /Docs With Tasks/i, {
        rootSelector: tasksTablist,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "E2E Sprint Plan", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      await clickByText(browser, /Logbook/i, {
        rootSelector: tasksTablist,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Sprint Task Alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "重开任务：Sprint Task Alpha", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "Sprint Task Alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // 3. [M2-M4] Verify scheduled Alpha appears in CalendarView today's task list & toggle
      await openSidebarSection(browser, /^Calendar$|日历/i);
      await waitForVisible(browser, "main .grid.grid-cols-7", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "Sprint Task Alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "切换任务状态：Sprint Task Alpha", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });

      // 4. [M5] Reopen E2E Sprint Plan & inspect 本页待办 inside Inspector Organize tab
      await openDocFromAllDocs(browser, "E2E Sprint Plan");
      await toggleInspectorTab(browser, "organize");
      await waitForText(browser, "本页待办", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Sprint Task Gamma", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });

      // 5. [M2-M4] Multi-block select tasks & mark Done via MultiBlockBar, then reload & verify
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Meta+a");
      const toolbarSel = '[role="toolbar"][aria-label="多块批量操作工具栏"]';
      await waitForVisible(browser, toolbarSel, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "完成", {
        rootSelector: toolbarSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });

      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const tasks = await h.invoke("list_all_tasks", { spaceId: tree.spaces[0].id });
        const gamma = tasks.find((t) => t.pageId === docId && t.text === "Sprint Task Gamma");
        return gamma && gamma.todoState === "done" ? gamma : null;
      });

      await session.reload({ requireEditor: true });
      const treeAfter = await harness.invoke("get_workspace_tree", {});
      const tasksAfter = await harness.invoke("list_all_tasks", { spaceId: treeAfter.spaces[0].id });
      const gammaAfter = tasksAfter.find((t) => t.pageId === docId && t.text === "Sprint Task Gamma");
      assert.equal(gammaAfter?.todoState, "done", "Gamma must remain done after reload");
    });
  });

  // =========================================================================
  // Scenario 3: Technical Spec Authoring & Lossless Export/Re-Import (FA3, FA4, FA12, FA13)
  // =========================================================================
  it("Scenario 3: Technical Spec Authoring & Lossless Export/Re-Import", async () => {
    await withWorkflowSession(staticServer, "Scenario 3", async (session) => {
      const { browser, harness } = session;
      const tbDir = createTempDir("xt-e2e-s3-tb-");

      try {
        // 1. [M2-M4] Create spec doc and author rich blocks
        const { docId } = await createIsolatedDocViaUi(session, "E2E Tech Spec");
        await focusEditor(browser, { position: "end" });
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "# Architecture Overview");
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "Critical spec highlighted clause");

        // Insert Code block first, exit via ArrowDown at end of last line into plain paragraph
        await triggerSlashCommand(browser, "code", "代码块", { timeoutMs: M_TIMEOUT });
        await waitForHidden(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', {
          timeoutMs: M_TIMEOUT,
        });
        await typeInEditor(browser, "const specReady = true;");
        await pressShortcut(browser, "ArrowDown");
        await typeInEditor(browser, "Toggle section:");

        // Insert Toggle, exit via double Enter into plain paragraph
        await triggerSlashCommand(browser, "toggle", "折叠列表 (Toggle)", { timeoutMs: M_TIMEOUT });
        await waitForHidden(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', {
          timeoutMs: M_TIMEOUT,
        });
        await typeInEditor(browser, "Toggle Section");
        await pressShortcut(browser, "Enter");
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "Formula section: ");

        // Insert Equation
        await triggerSlashCommand(browser, "formula", "TeX 公式块 (Formula)", {
          timeoutMs: M_TIMEOUT,
        });
        await waitForHidden(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', {
          timeoutMs: M_TIMEOUT,
        });
        await waitForVisible(browser, '.ProseMirror [data-type="equation"] textarea', {
          timeoutMs: M_TIMEOUT,
        });
        await fillField(browser, '.ProseMirror [data-type="equation"] textarea', "E = mc^2", {
          timeoutMs: M_TIMEOUT,
        });
        await pressShortcut(browser, "Meta+Enter");
        await waitForVisible(browser, '.ProseMirror [data-type="equation"] math', {
          timeoutMs: M_TIMEOUT,
        });

        // Insert Mermaid diagram, then advance into a trailing paragraph before Table
        await triggerSlashCommand(browser, "mermaid", "Mermaid 图表", { timeoutMs: M_TIMEOUT });
        await waitForHidden(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', {
          timeoutMs: M_TIMEOUT,
        });
        await waitForVisible(browser, '.ProseMirror [data-type="mermaid"] .craft-mermaid-svg svg', {
          timeoutMs: M_TIMEOUT,
        });
        await pressShortcut(browser, "ArrowDown");
        await pressShortcut(browser, "Enter");
        await typeInEditor(browser, "Table section:");

        // Insert Table LAST & fill numeric cells in row 2
        await triggerSlashCommand(browser, "table", "数据表格 (Table)", { timeoutMs: M_TIMEOUT });
        await waitForHidden(browser, '[role="listbox"][aria-label="斜杠插入块命令菜单"]', {
          timeoutMs: M_TIMEOUT,
        });
        await waitForVisible(browser, ".ProseMirror table", { timeoutMs: M_TIMEOUT });
        await browser.eval(`document.querySelector(".ProseMirror table tbody tr:nth-child(2) td:nth-child(1)")?.scrollIntoView({ block: "center", inline: "center" })`);
        await new Promise((r) => setTimeout(r, 120));
        await browser.click(".ProseMirror table tbody tr:nth-child(2) td:nth-child(1)", {
          timeoutMs: M_TIMEOUT,
        });
        await waitForVisible(browser, ".ProseMirror table input", { timeoutMs: M_TIMEOUT });
        await typeInEditor(browser, "10");
        await pressShortcut(browser, "Tab");
        await waitForVisible(browser, ".ProseMirror table input", { timeoutMs: M_TIMEOUT });
        await typeInEditor(browser, "20");
        await pressShortcut(browser, "Enter");

        // Apply inline underline + yellow highlight via SelectionBubbleMenu after block authoring
        await selectEditorText(browser, "highlighted");
        await clickByAriaLabel(browser, "下划线", { timeoutMs: M_TIMEOUT });
        await clickByAriaLabel(browser, "文字颜色与高亮", { timeoutMs: M_TIMEOUT });
        await waitForVisible(browser, '[data-highlight-color="yellow"]', { timeoutMs: M_TIMEOUT });
        await browser.click('[data-highlight-color="yellow"]', { timeoutMs: M_TIMEOUT });

        let lastBlockTypes = [];
        await waitForPersisted(harness, async (h) => {
          const blocks = await h.invoke("get_page_blocks", { pageId: docId });
          lastBlockTypes = blocks.map((b) => b.type);
          return blocks.some((b) => b.type === "table") &&
            blocks.some((b) => b.type === "equation") &&
            blocks.some((b) => b.type === "mermaid") &&
            blocks.some((b) => b.type === "toggle") &&
            blocks.some((b) => b.type === "code")
            ? blocks
            : null;
        }).catch((err) => {
          throw new Error(`${err.message} (lastBlockTypes=${JSON.stringify(lastBlockTypes)})`);
        });

        // 2. [M5] Select table & configure table style + formula via Inspector Style tab
        await browser.click('.ProseMirror [data-craft-table-block="true"] table tbody tr:nth-child(2) td:nth-child(1)', {
          timeoutMs: M_TIMEOUT,
        });
        await toggleInspectorTab(browser, "style");
        await waitForText(browser, "表格样式与公式", {
          rootSelector: "#inspector-panel-style",
          timeoutMs: M_TIMEOUT,
        });
        await clickByText(browser, /隔行斑马纹/i, {
          rootSelector: "#inspector-panel-style",
          timeoutMs: M_TIMEOUT,
        });
        await browser.eval(`(() => {
          const sel = document.querySelector('#inspector-panel-style select[aria-label="选择单元格"]');
          if (!sel) throw new Error("Cell picker select missing");
          sel.value = "1:2";
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
        await fillField(browser, '#inspector-panel-style input[aria-label="单元格值或公式"]', "=SUM(A2:B2)", {
          timeoutMs: M_TIMEOUT,
        });
        await clickByText(browser, /^应用$/, {
          rootSelector: "#inspector-panel-style",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, "30", { rootSelector: ".ProseMirror table", timeoutMs: M_TIMEOUT });

        // 3. [M2-M4] Lossless Markdown export & UI re-import
        const mdExport = await harness.invoke("export_page_markdown", { pageId: docId });
        assert.match(mdExport.markdown, /\| /);
        assert.match(mdExport.markdown, /\$\$/);
        assert.match(mdExport.markdown, /```mermaid/);
        assert.match(mdExport.markdown, /\+ Toggle Section/);
        assert.match(mdExport.markdown, /<u>/);
        assert.match(mdExport.markdown, /==|<mark/);

        await harness.emitMenu("file.import_md");
        await waitForVisible(browser, "#craft-import-md-title", { timeoutMs: M_TIMEOUT });
        await fillField(browser, "#craft-import-md-title", "E2E Tech Spec Reimport", {
          timeoutMs: M_TIMEOUT,
        });
        await fillField(browser, "#craft-import-md-content", mdExport.markdown, {
          timeoutMs: M_TIMEOUT,
        });
        await clickByText(browser, "导入并打开", {
          rootSelector: '[role="dialog"]',
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
        await waitForVisible(browser, ".ProseMirror table", { timeoutMs: 3000 });
        await waitForVisible(browser, '.ProseMirror [data-type="equation"] math', {
          timeoutMs: 3000,
        });
        await waitForVisible(browser, '.ProseMirror [data-type="mermaid"] .craft-mermaid-svg svg', {
          timeoutMs: 3000,
        });

        // 4. [M2-M4] TextBundle & HTML export via backend IPC
        const bundlePath = await harness.invoke("export_page_textbundle", {
          pageId: docId,
          targetDir: tbDir,
        });
        assert.ok(typeof bundlePath === "string" && bundlePath.endsWith(".textbundle"));
        assert.equal(fs.existsSync(path.join(bundlePath, "info.json")), true);
        assert.equal(fs.existsSync(path.join(bundlePath, "text.markdown")), true);
        const tbText = fs.readFileSync(path.join(bundlePath, "text.markdown"), "utf8");
        assert.ok(tbText.includes("Architecture Overview"));

        const htmlExport = await harness.invoke("export_page_html", { pageId: docId });
        assert.ok(htmlExport.content.includes("Architecture Overview"));

        // 5. [M5] Return to original spec doc & trigger Inspector Info Export + Print buttons
        await openDocFromAllDocs(browser, "E2E Tech Spec");
        await toggleInspectorTab(browser, "info");
        const downloadsBefore = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
        await clickByText(browser, /^Markdown$/, {
          rootSelector: "#inspector-panel-info",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await browser.waitForFunction(
          `(window.__E2E_DOWNLOADS__ || []).length > ${Number(downloadsBefore)}`,
          { timeoutMs: M_TIMEOUT }
        );
        const downloadsMid = await browser.eval(`(window.__E2E_DOWNLOADS__ || []).length`);
        await clickByText(browser, /^HTML 网页$/, {
          rootSelector: "#inspector-panel-info",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await browser.waitForFunction(
          `(window.__E2E_DOWNLOADS__ || []).length > ${Number(downloadsMid)}`,
          { timeoutMs: M_TIMEOUT }
        );
        const printBefore = await browser.eval(`window.__E2E_PRINT_CALLS__ || 0`);
        await clickByText(browser, "导出 PDF / 打印", {
          rootSelector: "#inspector-panel-info",
          selector: "button",
          timeoutMs: M_TIMEOUT,
        });
        await browser.waitForFunction(
          `(window.__E2E_PRINT_CALLS__ || 0) > ${Number(printBefore)}`,
          { timeoutMs: M_TIMEOUT }
        );

        // 6. [M2-M4] Reload & verify spec blocks persist in SQLite
        await session.reload({ requireEditor: true });
        const finalBlocks = await harness.invoke("get_page_blocks", { pageId: docId });
        assert.ok(finalBlocks.some((b) => b.type === "table"));
        assert.ok(finalBlocks.some((b) => b.type === "equation"));
        assert.ok(finalBlocks.some((b) => b.type === "mermaid"));
      } finally {
        await removeTempDir(tbDir);
      }
    });
  });

  // =========================================================================
  // Scenario 4: External AI Agent MCP Research & Real-Time UI Live Sync (FA2, FA11, FA13)
  // =========================================================================
  it("Scenario 4: External AI Agent MCP Research & Real-Time UI Live Sync", async () => {
    await withWorkflowSession(staticServer, "Scenario 4", async (session) => {
      const { browser, harness } = session;

      // 1. [M2-M4] Verify AgentMcpModal UI & close
      await clickByAriaLabel(browser, "打开本地 MCP Agent 接入配置", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "127.0.0.1:", { rootSelector: '[role="dialog"]', timeoutMs: M_TIMEOUT });
      await waitForText(browser, harness.mcpToken, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      // 2. [M2-M4] MCP JSON-RPC handshake (`initialize` & `tools/list`)
      const initRes = await harness.mcpRequest("/mcp", {
        method: "POST",
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "tier4-agent", version: "1.0.0" },
          },
        },
      });
      assert.equal(initRes.status, 200);
      assert.ok(initRes.json?.result?.serverInfo);

      const listRes = await harness.mcpRequest("/mcp", {
        method: "POST",
        body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      });
      assert.equal(listRes.status, 200);
      const toolNames = (listRes.json?.result?.tools || []).map((t) => t.name);
      assert.ok(toolNames.includes("create_page"));
      assert.ok(toolNames.includes("create_folder"));

      const tree = await harness.invoke("get_workspace_tree", {});
      const spaceId = tree.spaces[0].id;

      // 3. [M2-M4] Create folder + page + append via REST MCP tools & verify SSE live sync
      let evIdx = harness.getEventCount();
      const folderRes = await harness.mcpRequest("/api/v1/tools/create_folder", {
        method: "POST",
        body: { spaceId, name: "MCP Agent Folder" },
      });
      assert.equal(folderRes.status, 201);
      const folderId = folderRes.json.data.id;
      await harness.waitForEvent("db:blocks-changed", () => true, 4000, { fromIndex: evIdx });
      await waitForText(browser, "MCP Agent Folder", { rootSelector: "aside", timeoutMs: 4000 });

      evIdx = harness.getEventCount();
      const pageRes = await harness.mcpRequest("/api/v1/tools/create_page", {
        method: "POST",
        body: {
          spaceId,
          folderId,
          title: "MCP Live Spec",
          markdownContent: "# Heading One\nquantum-bridge-token\n- [ ] Verify Agent Sync",
        },
      });
      assert.equal(pageRes.status, 201);
      const mcpPageId = pageRes.json.data.page_id;
      await harness.waitForEvent("db:blocks-changed", () => true, 4000, { fromIndex: evIdx });

      await openSidebarSection(browser, "MCP Agent Folder", { timeoutMs: 4000 });
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "main .craft-scroll:has(h1)", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "MCP Live Spec", {
        rootSelector: "main .craft-scroll:has(h1)",
        timeoutMs: 3000,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "MCP Live Spec"`,
        { timeoutMs: 3000 }
      );
      await waitForText(browser, "quantum-bridge-token", {
        rootSelector: ".ProseMirror",
        timeoutMs: 3000,
      });

      evIdx = harness.getEventCount();
      const appendRes = await harness.mcpRequest("/api/v1/tools/append_to_page", {
        method: "POST",
        body: {
          pageId: mcpPageId,
          markdownContent: "## Heading Two\nAppended live paragraph",
        },
      });
      assert.equal(appendRes.status, 200);
      await harness.waitForEvent("db:blocks-changed", () => true, 4000, { fromIndex: evIdx });
      await waitForText(browser, "Appended live paragraph", {
        rootSelector: ".ProseMirror",
        timeoutMs: 4000,
      });

      // 4. [M2-M4] Verify agent search/read + QuickSearchModal Cmd+K
      const searchRes = await harness.mcpRequest("/api/v1/tools/search_knowledge", {
        method: "POST",
        body: { query: "quantum-bridge-token", spaceId },
      });
      assert.equal(searchRes.status, 200);
      assert.ok(searchRes.json.data.hits.some((h) => h.page_id === mcpPageId));

      const mdRes = await harness.mcpRequest("/api/v1/tools/get_page_markdown", {
        method: "POST",
        body: { pageId: mcpPageId },
      });
      assert.equal(mdRes.status, 200);
      assert.ok(mdRes.json.data.markdown.includes("Appended live paragraph"));

      await pressShortcut(browser, "Meta+k");
      await waitForVisible(browser, '[role="tablist"][aria-label="检索模式切换"]', {
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, "#craft-cmdk-search-input", "quantum-bridge-token", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "MCP Live Spec", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      // 5. [M5] Verify Inspector Organize TOC/Tasks & Info stats on live-synced doc
      await toggleInspectorTab(browser, "organize");
      await waitForText(browser, "Heading One", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Heading Two", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Verify Agent Sync", {
        rootSelector: "#inspector-panel-organize",
        timeoutMs: M_TIMEOUT,
      });
      await toggleInspectorTab(browser, "info");
      await waitForText(browser, "块数量 (Blocks)", {
        rootSelector: "#inspector-panel-info",
        timeoutMs: M_TIMEOUT,
      });

      // 6. [M2-M4] Create & delete disposable page via MCP, then reload to verify persistence
      const dispRes = await harness.mcpRequest("/api/v1/tools/create_page", {
        method: "POST",
        body: { spaceId, title: "MCP Disposable Page", markdownContent: "Temp" },
      });
      assert.equal(dispRes.status, 201);
      const dispId = dispRes.json.data.page_id;

      evIdx = harness.getEventCount();
      const delRes = await harness.mcpRequest("/api/v1/tools/delete_page_or_block", {
        method: "POST",
        body: { id: dispId },
      });
      assert.equal(delRes.status, 200);
      await harness.waitForEvent("db:blocks-changed", () => true, 4000, { fromIndex: evIdx });

      await session.reload();
      const finalTree = await harness.invoke("get_workspace_tree", {});
      assert.ok(finalTree.folders.some((f) => f.id === folderId && f.name === "MCP Agent Folder"));
      assert.ok(finalTree.blocks.some((b) => b.id === mcpPageId && !b.isDeleted));
      const dispRow = finalTree.blocks.find((b) => b.id === dispId);
      assert.ok(!dispRow || dispRow.isDeleted, "Deleted disposable page must remain trashed/deleted");
    });
  });

  // =========================================================================
  // Scenario 5: Template-Driven Meeting Workflow & Multi-Tab Focus Editing (FA7, FA9, FA10, FA13)
  // =========================================================================
  it("Scenario 5: Template-Driven Meeting Workflow & Multi-Tab Focus Editing", async () => {
    await withWorkflowSession(staticServer, "Scenario 5", async (session) => {
      const { browser, harness } = session;

      // 1. [M2-M4] Create starter doc so TemplatesView history has a non-Daily-Note source
      const { docId: bpDocId } = await createIsolatedDocViaUi(session, "E2E Custom Blueprint");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "## Agenda", { charByChar: true });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "[] Action Item", { charByChar: true });
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: bpDocId });
        return blocks.some((b) => JSON.stringify(b.content || {}).includes("Action Item")) ? blocks : null;
      });

      // 2. [M2-M4] TemplatesView preview, save custom template, delete custom template, create via TemplatePickerModal
      await openSidebarSection(browser, /^Templates$|模板/i);
      await fillField(browser, 'input[placeholder="搜索模板…"]', "Meeting Notes", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^预览$/, {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^关闭$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      await clickByText(browser, "将当前文档存为模板", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#tpl-save-name", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#tpl-save-name", "E2E Reusable Spec", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^保存模板$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await fillField(browser, 'input[placeholder="搜索模板…"]', "E2E Reusable Spec", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "E2E Reusable Spec", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "删除模板 E2E Reusable Spec", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "E2E Reusable Spec", {
        rootSelector: "main .craft-scroll:has(h1)",
        timeoutMs: M_TIMEOUT,
      });

      await harness.emitMenu("file.new_from_template");
      await waitForVisible(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /Meeting Notes|会议纪要/i, {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, 'input[placeholder="新文档标题（可选）"]', "Sprint Kickoff Meeting", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "立即创建", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "Sprint Kickoff Meeting"`,
        { timeoutMs: 3000 }
      );
      const meetingDocId = await browser.eval(
        `document.querySelector('input[id^="doc-title-"]')?.id.slice("doc-title-".length) || ""`
      );

      // 3. [M2-M4] Multi-tab workflow via disambiguated TabBar
      const tabBarSel = '[role="tablist"][aria-label="工作区标签栏"]';
      const initialTabs = await browser.eval(
        `document.querySelectorAll('${tabBarSel} [role="tab"]').length`
      );
      await clickByAriaLabel(browser, "新建标签页 (⌘T)", {
        rootSelector: tabBarSel,
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `document.querySelectorAll('${tabBarSel} [role="tab"]').length === ${initialTabs + 1}`,
        { timeoutMs: M_TIMEOUT }
      );
      await clickByText(browser, "Sprint Kickoff Meeting", {
        rootSelector: tabBarSel,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await clickByAriaLabel(browser, /关闭标签页 All Documents/i, {
        rootSelector: tabBarSel,
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `document.querySelectorAll('${tabBarSel} [role="tab"]').length === ${initialTabs}`,
        { timeoutMs: M_TIMEOUT }
      );
      await clickByAriaLabel(browser, "重新打开关闭的标签页 (⇧⌘T)", {
        rootSelector: tabBarSel,
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `document.querySelectorAll('${tabBarSel} [role="tab"]').length === ${initialTabs + 1}`,
        { timeoutMs: M_TIMEOUT }
      );
      await clickByText(browser, "Sprint Kickoff Meeting", {
        rootSelector: tabBarSel,
        selector: '[role="tab"]',
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });

      // 4. [M2-M4] Focus Mode edit & exit
      await clickByAriaLabel(browser, "进入专注模式 (⌘.)", { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, tabBarSel, { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Focus Line One");
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Focus Line Two");
      await clickByAriaLabel(browser, "退出专注模式 (⌘.)", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, tabBarSel, { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });

      // 5. [M2-M4] Group blocks into a Card via double Cmd+A -> MultiBlockBar & drill in/back
      const firstCardTitle = await browser.eval(
        `document.querySelector('.ProseMirror > *')?.innerText?.trim() || "Focus Line One"`
      );
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Meta+a");
      const mbToolbar = '[role="toolbar"][aria-label="多块批量操作工具栏"]';
      await waitForVisible(browser, mbToolbar, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "组合卡片", {
        rootSelector: mbToolbar,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror [data-card-layout]", { timeoutMs: M_TIMEOUT });

      await clickByText(browser, firstCardTitle.slice(0, 24), {
        rootSelector: ".ProseMirror",
        selector: "div[role='button'], div, span",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "Sprint Kickoff Meeting", {
        rootSelector: 'nav[aria-label="页面层级面包屑"]',
        timeoutMs: M_TIMEOUT,
      });
      await clickByAriaLabel(browser, "后退或缩回父级卡片 (⌘[)", { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "Sprint Kickoff Meeting"`,
        { timeoutMs: M_TIMEOUT }
      );

      // 6. [M5] Inspector Style presets + Card layout switch (select via Organize TOC so subpage isn't opened) + Organize fold controls
      await toggleInspectorTab(browser, "style");
      await clickByText(browser, "Kyoto Paper", {
        rootSelector: "#inspector-panel-style",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await toggleInspectorTab(browser, "organize");
      await clickByText(browser, firstCardTitle.slice(0, 24), {
        rootSelector: "#inspector-panel-organize",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await toggleInspectorTab(browser, "style");
      await clickByText(browser, /^大图$/, {
        rootSelector: "#inspector-panel-style",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, '.ProseMirror [data-card-layout="large"]', {
        timeoutMs: M_TIMEOUT,
      });
      await toggleInspectorTab(browser, "organize");
      await clickByText(browser, "展开全部折叠", {
        rootSelector: "#inspector-panel-organize",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "收起全部折叠", {
        rootSelector: "#inspector-panel-organize",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });

      // 7. [M2-M4] Wait for SQLite persistence, reload & verify meeting doc + nested card layout persist
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: meetingDocId });
        const card = blocks.find((b) => b.type === "card");
        return card && card.style?.cardLayout === "large" ? card : null;
      });
      await session.reload({ requireEditor: true });
      const blocks = await harness.invoke("get_page_blocks", { pageId: meetingDocId });
      const persistedCard = blocks.find((b) => b.type === "card");
      assert.ok(persistedCard, "Grouped card block must persist after reload");
      assert.equal(
        persistedCard.style?.cardLayout,
        "large",
        'Grouped card block must persist cardLayout === "large" after reload'
      );
    });
  });

  // =========================================================================
  // Scenario 6: Workspace Organization, Unsorted Triage, Trash Read-Only Guard & Recovery (FA1, FA2, FA10) — 100% M2–M4
  // =========================================================================
  it("Scenario 6: Workspace Organization, Unsorted Triage, Trash Read-Only Guard & Recovery", async () => {
    await withWorkflowSession(staticServer, "Scenario 6", async (session) => {
      const { browser, harness } = session;

      // 1. [M2-M4] Create folder hierarchy & rename subfolder
      await clickByAriaLabel(browser, "新建文件夹", { rootSelector: "aside", timeoutMs: M_TIMEOUT });
      await fillField(browser, 'input[placeholder="文件夹名称…"]', "E2E Triage Root", {
        clear: false,
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "E2E Triage Root", { rootSelector: "aside", timeoutMs: M_TIMEOUT });

      await clickFolderAction(browser, "E2E Triage Root", "新建子文件夹");
      await fillField(browser, 'input[placeholder="子文件夹名称…"]', "E2E Triage Sub", {
        clear: false,
        timeoutMs: M_TIMEOUT,
      });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "E2E Triage Sub", { rootSelector: "aside", timeoutMs: M_TIMEOUT });

      await clickFolderAction(browser, "E2E Triage Sub", "重命名文件夹");
      await browser.waitForFunction(
        `document.activeElement?.tagName === "INPUT" && document.activeElement?.value === "E2E Triage Sub"`,
        { timeoutMs: M_TIMEOUT, intervalMs: 30 }
      );
      await pressShortcut(browser, "Meta+a");
      await pressShortcut(browser, "Backspace");
      await browser.send("Input.insertText", { text: "E2E Triage Child" });
      await pressShortcut(browser, "Enter");
      await waitForText(browser, "E2E Triage Child", { rootSelector: "aside", timeoutMs: M_TIMEOUT });

      // 2. [M2-M4] Create unfiled root doc in Unsorted
      await openSidebarSection(browser, /^Unsorted(?:\s+\d+)?$/);
      const { docId: triageDocId } = await createIsolatedDocViaUi(session, "E2E Unsorted Note");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(browser, "Important triage payload");
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: triageDocId });
        return blocks.find((b) => JSON.stringify(b.content || {}).includes("Important triage payload")) || null;
      });

      await openSidebarSection(browser, /^Unsorted(?:\s+\d+)?$/);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "E2E Unsorted Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // 3. [M2-M4] Triage Unsorted doc into E2E Triage Child via rightClick context menu
      await rightClickInMain(browser, "E2E Unsorted Note", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, '[role="menu"]', { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "E2E Triage Child", {
        rootSelector: '[role="menu"]',
        selector: '[role="menuitem"], button, div, span',
        timeoutMs: M_TIMEOUT,
      });
      await waitForTextGone(browser, "E2E Unsorted Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      await openSidebarSection(browser, /E2E Triage Child/);
      await waitForText(browser, "E2E Unsorted Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // Verify All Docs layout switcher, Hide Daily Notes, and sort select
      await openAllDocs(browser, { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "列表", { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "瀑布流", { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "网格", { rootSelector: "main", selector: "button", timeoutMs: M_TIMEOUT });
      await clickByText(browser, "隐藏 Daily Notes", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await browser.eval(`(() => {
        const sel = document.querySelector('main select[aria-label="文档排序方式"]');
        if (!sel) throw new Error("Document sort select missing");
        sel.value = "title";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);

      // 4. [M2-M4] Star doc & verify in Starred
      await openDocFromAllDocs(browser, "E2E Unsorted Note");
      await clickByAriaLabel(browser, "收藏星标", { timeoutMs: M_TIMEOUT });
      await openSidebarSection(browser, /^Starred(?:\s+\d+)?$/);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "E2E Unsorted Note", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      // 5. [M2-M4] Move to Trash, open read-only preview, verify contenteditable=false & edits blocked
      await openDocFromAllDocs(browser, "E2E Unsorted Note");
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });

      await openTrash(browser, { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "main .craft-scroll:has(h1)", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "E2E Unsorted Note", {
        rootSelector: "main .craft-scroll:has(h1)",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "E2E Unsorted Note", {
        rootSelector: "main .craft-scroll:has(h1)",
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await assertEditorReadOnly(browser, true);

      await browser.click(".ProseMirror", { timeoutMs: M_TIMEOUT }).catch(() => {});
      await browser.send("Input.insertText", { text: "SHOULD_NOT_EDIT" });
      await new Promise((r) => setTimeout(r, 150));
      const trashedEditorText = await getEditorText(browser);
      assert.ok(
        trashedEditorText.includes("Important triage payload"),
        "Trashed doc content must remain readable"
      );
      assert.equal(
        trashedEditorText.includes("SHOULD_NOT_EDIT"),
        false,
        "Trashed doc must block editor text insertion"
      );

      // 6. [M2-M4] Return to Trash GridView and restore via Trash card "恢复" button
      await openTrash(browser, { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "恢复 E2E Unsorted Note", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.find((b) => b.id === triageDocId && !b.isDeleted) || null;
      });

      // 7. [M2-M4] Reopen restored doc, verify editing unlocked, append text
      await openDocFromAllDocs(browser, "E2E Unsorted Note");
      await assertEditorReadOnly(browser, false);
      await focusEditor(browser, { position: "end" });
      await typeInEditor(browser, " + recovered");
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: triageDocId });
        return blocks.find((b) => JSON.stringify(b.content || {}).includes("Important triage payload + recovered")) || null;
      });

      // 8. [M2-M4] Create disposable doc, trash it, permanently delete from Trash, and reload
      const { docId: dispId } = await createIsolatedDocViaUi(session, "E2E Disposable Trash");
      await clickByAriaLabel(browser, "页面更多操作", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, "移入废纸篓", {
        rootSelector: '[role="menu"]',
        timeoutMs: M_TIMEOUT,
      });
      await openTrash(browser, { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "彻底删除 E2E Disposable Trash", {
        rootSelector: "main",
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return !tree.blocks.some((b) => b.id === dispId);
      });

      await session.reload();
      const finalTree = await harness.invoke("get_workspace_tree", {});
      assert.equal(
        finalTree.blocks.some((b) => b.id === dispId),
        false,
        "Permanently deleted doc must stay removed after reload"
      );
      const triageBlocks = await harness.invoke("get_page_blocks", { pageId: triageDocId });
      assert.ok(
        triageBlocks.some((b) => JSON.stringify(b.content || {}).includes("Important triage payload + recovered")),
        "Restored and edited content must persist after reload"
      );
    });
  });

  // =========================================================================
  // Scenario 7: Preferences Persistence, Theme/Layout Reload & Shortcuts Discovery (FA10, FA13, FA14)
  // =========================================================================
  it("Scenario 7: Preferences Persistence, Theme/Layout Reload & Shortcuts Discovery", async () => {
    await withWorkflowSession(staticServer, "Scenario 7", async (session) => {
      const { browser, harness } = session;

      // 1. [M2-M4] Non-focus view: TopBar theme toggle & sidebar collapse/expand
      await createIsolatedDocViaUi(session, "E2E Preferences Target");
      const beforeDark = await browser.eval(`document.documentElement.classList.contains("dark")`);
      await clickByAriaLabel(browser, "切换深浅色主题 (⌘⇧L)", { timeoutMs: M_TIMEOUT });
      assert.equal(
        await browser.eval(`document.documentElement.classList.contains("dark")`),
        !beforeDark
      );
      await clickByAriaLabel(browser, "切换深浅色主题 (⌘⇧L)", { timeoutMs: M_TIMEOUT });

      await clickByAriaLabel(browser, "收起侧边栏 (⌘\\)", { timeoutMs: M_TIMEOUT });
      await waitForHidden(browser, "aside", { timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "展开侧边栏 (⌘\\)", { timeoutMs: M_TIMEOUT });
      await waitForVisible(browser, "aside", { timeoutMs: M_TIMEOUT });

      // 2. [M5] Open SettingsModal via `app.settings`, configure Appearance, Editor & Workspace tabs
      await openSettingsTab(browser, harness, "appearance");
      await clickByText(browser, /^深色外观$/, {
        rootSelector: "#settings-panel-appearance",
        selector: "button, span",
        timeoutMs: M_TIMEOUT,
      });
      await fillField(browser, '#settings-panel-appearance input[aria-label="自定义强调色 HEX"]', "#2563EB", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "应用自定义色值", {
        rootSelector: "#settings-panel-appearance",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `document.documentElement.classList.contains("dark")`,
        { timeoutMs: M_TIMEOUT }
      );

      await browser.click('[role="tablist"][aria-label="设置分类"] #settings-tab-editor', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#settings-panel-editor", { timeoutMs: M_TIMEOUT });
      await clickByText(browser, /^Serif$/, {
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

      await browser.click('[role="tablist"][aria-label="设置分类"] #settings-tab-workspace', {
        timeoutMs: M_TIMEOUT,
      });
      await waitForVisible(browser, "#settings-panel-workspace", { timeoutMs: M_TIMEOUT });
      await browser.eval(`(() => {
        const sel = document.querySelector('#settings-panel-workspace select[aria-label="Daily Notes 默认模板"]');
        if (!sel) throw new Error("Daily Note template select missing");
        sel.value = "tpl-meeting-notes";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);

      // 3. [M5] Transition to ShortcutsModal, filter & toggle shortcut hints
      await clickByText(browser, "快捷键速查", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "快捷键与 Markdown 速查 · Shortcuts", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await fillField(
        browser,
        '[role="dialog"] input[aria-label="搜索快捷键或 Markdown 语法"]',
        "Toggle",
        { timeoutMs: M_TIMEOUT }
      );
      await clickByText(browser, "Markdown 语法", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "折叠列表 (Toggle Block)", {
        rootSelector: '[role="dialog"]',
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^全部$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });

      const hintsBefore = await browser.eval(
        `document.querySelector('[role="dialog"] [role="switch"]')?.getAttribute("aria-checked") === "true"`
      );
      await clickByText(browser, "在页面与检查器显示快捷键提示", {
        rootSelector: '[role="dialog"]',
        selector: 'label, [role="switch"], span',
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.theme === "dark" &&
          s.accentColor === "#2563EB" &&
          s.defaultFont === "serif" &&
          s.defaultPageWidth === "wide" &&
          s.blockSpacing === "dynamic" &&
          s.completedTaskStyle === "faded" &&
          s.dailyNoteTemplateId === "tpl-meeting-notes" &&
          s.showShortcutHints === !hintsBefore
          ? s
          : null;
      });

      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });

      // 4. [M2-M4] Reload & verify persisted SQLite settings + DOM CSS/attributes
      await session.reload({ requireEditor: true });
      const persisted = await harness.invoke("get_app_settings", {});
      assert.equal(persisted.theme, "dark");
      assert.equal(persisted.accentColor, "#2563EB");
      assert.equal(persisted.defaultFont, "serif");
      assert.equal(persisted.defaultPageWidth, "wide");
      assert.equal(persisted.blockSpacing, "dynamic");
      assert.equal(persisted.showShortcutHints, !hintsBefore);
      assert.equal(
        await browser.eval(`document.documentElement.classList.contains("dark")`),
        true
      );
      assert.equal(
        await browser.eval(`document.documentElement.getAttribute("data-shortcut-hints")`),
        String(!hintsBefore)
      );

      // 5. [M5] Reopen SettingsModal, reset defaults, reload & verify reset
      await openSettingsTab(browser, harness, "workspace");
      await clickByText(browser, "恢复默认设置", {
        rootSelector: "#settings-panel-workspace",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForPersisted(harness, async (h) => {
        const s = await h.invoke("get_app_settings", {});
        return s.theme === "light" && s.defaultFont === "sans" && s.blockSpacing === "classic" ? s : null;
      });
      await clickByText(browser, /^完成$/, {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await session.reload();
      const resetSettings = await harness.invoke("get_app_settings", {});
      assert.equal(resetSettings.theme, "light");
      assert.equal(resetSettings.defaultFont, "sans");
      assert.equal(resetSettings.blockSpacing, "classic");
    });
  });

  // =========================================================================
  // Scenario 8: Tag Taxonomy Refactor, Deep Search (Cmd+K) & In-Doc Find/Replace (Cmd+F) (FA6, FA7, FA11) — 100% M2–M4
  // =========================================================================
  it("Scenario 8: Tag Taxonomy Refactor, Deep Search (Cmd+K) & In-Doc Find/Replace (Cmd+F)", async () => {
    await withWorkflowSession(staticServer, "Scenario 8", async (session) => {
      const { browser, harness } = session;

      // 1. [M2-M4] Create two docs with hierarchical tags and legacy tokens
      const { docId: docAId } = await createIsolatedDocViaUi(session, "E2E Taxonomy Doc A");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(
        browser,
        "LegacyTokenAlpha appears twice: LegacyTokenAlpha #e2e-tax/alpha #e2e-tax/shared ",
        { charByChar: true, delayMs: 6 }
      );
      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docAId });
        return blocks.find((b) => JSON.stringify(b.content || {}).includes("LegacyTokenAlpha")) || null;
      });

      const { docId: docBId } = await createIsolatedDocViaUi(session, "E2E Taxonomy Doc B");
      await focusEditor(browser, { position: "end" });
      await pressShortcut(browser, "Enter");
      await typeInEditor(
        browser,
        "LegacyTokenBeta reference #e2e-tax/beta #e2e-tax/shared ",
        { charByChar: true, delayMs: 6 }
      );
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        const tags = await h.invoke("list_all_tags", { spaceId: tree.spaces[0].id });
        const hasAlpha = tags.some((t) => t.tag === "e2e-tax/alpha");
        const hasBeta = tags.some((t) => t.tag === "e2e-tax/beta");
        const hasShared = tags.some((t) => t.tag === "e2e-tax/shared");
        return hasAlpha && hasBeta && hasShared ? tags : null;
      });

      // 2. [M2-M4] TagsView hierarchical browse, pin child tag, and jump to Doc A
      await openSidebarSection(browser, /^(?:Tags|All Tags|标签)$/i);
      await waitForHidden(browser, ".ProseMirror", { timeoutMs: M_TIMEOUT });
      await waitForText(browser, "标签目录", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await fillField(browser, "筛选标签…", "e2e-tax", {
        isPlaceholder: true,
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "e2e-tax", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "alpha", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "beta", { rootSelector: "main", timeoutMs: M_TIMEOUT });
      await waitForText(browser, "shared", { rootSelector: "main", timeoutMs: M_TIMEOUT });

      await hoverAndClickTagPin(browser, "shared", "置顶 e2e-tax/shared");
      await waitForVisible(browser, 'button[aria-label="取消置顶 e2e-tax/shared"]', {
        timeoutMs: M_TIMEOUT,
      });

      await clickByText(browser, "shared", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "E2E Taxonomy Doc A", {
        rootSelector: "main",
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "E2E Taxonomy Doc A"`,
        { timeoutMs: M_TIMEOUT }
      );

      // 3. [M2-M4] FindReplaceBar (Cmd+F): case-insensitive -> case-sensitive -> single replace -> Replace All -> Escape
      await pressShortcut(browser, "Meta+f");
      const findDialogSel = '[role="dialog"][aria-label="文档内查找与替换"]';
      await waitForVisible(browser, findDialogSel, { timeoutMs: M_TIMEOUT });
      await fillField(browser, `${findDialogSel} input[aria-label="查找文本"]`, "legacytokenalpha", {
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, /\/\s*2/, { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });

      await clickByAriaLabel(browser, "区分大小写", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });
      await waitForText(browser, "0 / 0", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });
      await clickByAriaLabel(browser, "区分大小写", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });
      await waitForText(browser, /\/\s*2/, { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });

      await clickByAriaLabel(browser, "展开替换栏", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });
      await fillField(browser, `${findDialogSel} input[aria-label="替换为文本"]`, "ModernTokenOmega", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, /^替换$/, {
        rootSelector: findDialogSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForText(browser, "1 / 1", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });
      await clickByText(browser, "全部替换", {
        rootSelector: findDialogSel,
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await browser.waitForFunction(
        `(() => {
          const ed = document.querySelector('.ProseMirror');
          const txt = ed?.innerText || "";
          return !txt.includes("LegacyTokenAlpha") && (txt.split("ModernTokenOmega").length - 1) >= 2;
        })()`,
        { timeoutMs: M_TIMEOUT, intervalMs: 40 }
      );
      await waitForText(browser, "0 / 0", { rootSelector: findDialogSel, timeoutMs: M_TIMEOUT });

      await pressShortcut(browser, "Escape");
      await waitForHidden(browser, findDialogSel, { timeoutMs: M_TIMEOUT });

      const updatedDocAText = await getEditorText(browser);
      assert.equal(updatedDocAText.includes("LegacyTokenAlpha"), false);
      assert.equal(updatedDocAText.split("ModernTokenOmega").length - 1, 2);

      await waitForPersisted(harness, async (h) => {
        const blocks = await h.invoke("get_page_blocks", { pageId: docAId });
        return blocks.find((b) => JSON.stringify(b.content || {}).includes("ModernTokenOmega")) || null;
      });

      // 4. [M2-M4] QuickSearchModal Cmd+K across modes + Cmd+O Create doc
      await pressShortcut(browser, "Meta+k");
      const searchModeTablist = '[role="tablist"][aria-label="检索模式切换"]';
      await waitForVisible(browser, searchModeTablist, { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-cmdk-search-input", "ModernTokenOmega", {
        timeoutMs: M_TIMEOUT,
      });
      for (const modeLabel of ["精准全文", "语义向量", "混合语义"]) {
        await clickByText(browser, modeLabel, {
          rootSelector: searchModeTablist,
          selector: '[role="tab"]',
          timeoutMs: M_TIMEOUT,
        });
        await waitForText(browser, "E2E Taxonomy Doc A", {
          rootSelector: '[role="dialog"]',
          timeoutMs: M_TIMEOUT,
        });
      }
      await pressShortcut(browser, "Enter");
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `document.querySelector('[role="dialog"]') === null`,
        { timeoutMs: M_TIMEOUT, intervalMs: 35 }
      );

      await pressShortcut(browser, "Meta+o");
      await waitForVisible(browser, "#craft-cmdk-search-input", { timeoutMs: M_TIMEOUT });
      await fillField(browser, "#craft-cmdk-search-input", "E2E QuickCreate From Search", {
        timeoutMs: M_TIMEOUT,
      });
      await clickByText(browser, "新建文档「E2E QuickCreate From Search」", {
        rootSelector: '[role="dialog"]',
        selector: "button",
        timeoutMs: M_TIMEOUT,
      });
      await waitForHidden(browser, '[role="dialog"]', { timeoutMs: M_TIMEOUT });
      await browser.waitForFunction(
        `(document.querySelector('input[id^="doc-title-"]')?.value || "") === "E2E QuickCreate From Search"`,
        { timeoutMs: M_TIMEOUT }
      );
      await waitForPersisted(harness, async (h) => {
        const tree = await h.invoke("get_workspace_tree", {});
        return tree.blocks.find((b) => b.content?.title === "E2E QuickCreate From Search") || null;
      });

      // 5. [M2-M4] Reload and verify refactored token & tag hierarchy persist in SQLite
      await session.reload();
      const docABlocks = await harness.invoke("get_page_blocks", { pageId: docAId });
      assert.ok(
        docABlocks.some((b) => JSON.stringify(b.content || {}).includes("ModernTokenOmega")),
        "Refactored token must persist in Doc A after reload"
      );
      const docBBlocks = await harness.invoke("get_page_blocks", { pageId: docBId });
      assert.ok(
        docBBlocks.some((b) => JSON.stringify(b.content || {}).includes("LegacyTokenBeta")),
        "Doc B must remain intact after reload"
      );
      const finalTree = await harness.invoke("get_workspace_tree", {});
      const finalTags = await harness.invoke("list_all_tags", { spaceId: finalTree.spaces[0].id });
      assert.ok(finalTags.some((t) => t.tag === "e2e-tax/alpha"));
      assert.ok(finalTags.some((t) => t.tag === "e2e-tax/beta"));
      assert.ok(finalTags.some((t) => t.tag === "e2e-tax/shared"));
    });
  });
});
