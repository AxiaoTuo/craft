import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { CdpBrowser } from "./lib/cdp.mjs";

test("Desktop Vault mounts, navigates, edits, saves, and captures through IPC", async () => {
  let browser;
  try {
    browser = await CdpBrowser.launch();
    const url = await browser.serveBuild();
    const boot = await readFile(new URL("./lib/tauri_bridge_init.js", import.meta.url), "utf8");
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.__E2E_TAURI_CONFIG__ = { windowLabel: "main", platform: "macos" };
      ${boot}
      (() => {
        const tauri = window.__TAURI_INTERNALS__;
        const realInvoke = tauri.invoke;
        const vault = { id: "vault-blog-notes", name: "Blog-Notes", rootPath: "/fixture", obsidianVaultName: "Fixture", staleDays: 14 };
        const id = "20_Knowledge/playbooks/测试流程.md";
        let prefs = { theme: "light", isSidebarOpen: true, isInspectorOpen: true };
        let mounted = !location.search.includes("firstRun");
        const note = { id, title: "测试流程", stem: "测试流程", zone: "20_Knowledge", subZone: "playbooks", role: "content", noteType: "playbook",
          status: "evergreen", tags: ["测试/条目"], summary: "样本摘要", summaryIsFallback: false, created: "2026-12-03", updated: "2026-12-03",
          outgoing: [id], incoming: [], platforms: [], angle: null, publishedAt: null, publishedUrl: null, packageKey: null,
          charCount: 5, isUntappedGoldmine: true, contentHash: "fixture-hash", mtimeMs: 0 };
        const rootNote = { ...note, id: "00_Home.md", title: "知识库首页", zone: "root", subZone: "" };
        const caseNote = { ...note, id: "20_Knowledge/cases/测试案例.md", title: "测试案例", subZone: "cases" };
        const writable = { ...note, id: "30_Me/thoughts/可编辑.md", stem: "可编辑", title: "可编辑", zone: "30_Me", subZone: "thoughts" };
        const fallbackWritable = { ...note, id: "30_Me/thoughts/源码回退.md", stem: "源码回退", title: "源码回退", zone: "30_Me", subZone: "thoughts", contentHash: "fallback-hash" };
        const snapshot = { vault, notes: [rootNote, note, caseNote, writable, fallbackWritable], packages: [], edges: [],
          folderPaths: ["00_Inbox", "10_Sources", "20_Knowledge", "20_Knowledge/cases", "20_Knowledge/concepts",
            "20_Knowledge/playbooks", "30_Me", "40_Content", "90_System"],
          zoneCounts: { "20_Knowledge": 2, root: 1 }, tagTree: { "测试/条目": 1 },
          queues: { inboxPending: [], untappedGoldmines: [{ noteId: id, days: 0 }], ideasToDraft: [], packagesToPublish: [], staleSeeds: [] },
          health: { ok: true, errorCount: 0, warningCount: 0, issues: [], ranAt: Date.now(), validatorAvailable: true }, generatedAt: Date.now(), trend: [] };
        let detail = { note, body: "## 隔离样本\\n\\n只读正文 [[#隔离样本|页内定位]]",
          outline: [{index: 0, title:"隔离样本", level: 2}], contentHash: note.contentHash, references: [{raw:"[[#隔离样本|页内定位]]",name:"页内定位", noteId:id, heading:"隔离样本",asset:null}], backlinks: [], package: null
        };
        let writableDetail = { ...detail, note: writable, body: "## 初稿\\n\\n可视化正文", references: [] };
        let fallbackDetail = { ...detail, note: fallbackWritable, contentHash: fallbackWritable.contentHash, body: "> [!NOTE]", references: [] };
        window.testVault = { saveCount: 0, savedBody: "" };
        tauri.invoke = async (cmd, args, opts) => {
          switch (cmd) {
            case "load_ui_prefs": return prefs;
            case "save_ui_prefs": prefs = args.prefs; return null;
            case "get_agent_server_status": return "http://127.0.0.1:27124/mcp";
            case "get_mounted_vaults": return mounted ? [vault] : [];
            case "mount_local_vault": mounted = true; return snapshot;
            case "unmount_local_vault": mounted = false; return null;
            case "get_vault_snapshot": return snapshot;
            case "get_vault_note_detail":
              if (args.noteId === id || args.noteId === caseNote.id) return detail;
              if (args.noteId === writable.id) return writableDetail;
              if (args.noteId === fallbackWritable.id) return fallbackDetail;
              if (args.noteId === "00_Inbox/快采.md") return { ...writableDetail, note: snapshot.notes.at(-1), references: [] };
              if (args.noteId === rootNote.id) return { ...detail, note: rootNote, references: [] };
              throw new Error("Unexpected note id");
            case "update_vault_note_body": {
              const target = args.noteId === fallbackWritable.id ? fallbackWritable : writable;
              if (args.expectedHash !== target.contentHash) throw { code: "STALE", message: "请保留草稿" };
              window.testVault.saveCount++;
              window.testVault.savedBody = args.body;
              target.contentHash = "edited-" + window.testVault.saveCount;
              const next = { ...(target === fallbackWritable ? fallbackDetail : writableDetail), body: args.body, contentHash: target.contentHash };
              if (target === fallbackWritable) fallbackDetail = next;
              else writableDetail = next;
              return next;
            }
            case "quick_capture_to_inbox":
              snapshot.notes = [...snapshot.notes, { ...note, id: "00_Inbox/快采.md", title: "快采", zone: "00_Inbox" }];
              setTimeout(() => realInvoke("plugin:event|emit", { event: "vault:capture-finished", payload: { jobId: "test-job", result: { kind: "CREATED", noteId: "00_Inbox/快采.md" } } }), 50);
              return { jobId: "test-job" };
            case "list_external_editors": return [{id:"finder",name:"Finder"}];
            case "search_vault": return args.query.includes("只读") ? [{ note, snippet: "只读正文" }] : [];
            default: return realInvoke(cmd, args, opts);
          }
        };
      })();
    ` });
    await browser.goto(url);
    await browser.waitForFunction('document.querySelector(".vault-queue-grid")?.textContent.includes("待转化金矿")');
    const folders = 'nav[aria-label="文件夹"]';
    const knowledge = `${folders} .vault-folder-link[title="知识卡片"]`;
    assert.equal(await browser.eval(`document.querySelector('${knowledge} .vault-folder-count').textContent`), "2");
    assert.equal(await browser.eval(`document.querySelector('${folders} .vault-folder-heading').textContent.trim()`), "未归档页面1");
    await browser.waitForSelector(`${folders} .vault-folder-note[title="知识库首页"]`, { visible: true });
    await browser.activate(`${folders} button[aria-label="展开知识卡片"]`);
    await browser.waitForSelector(`${folders} .vault-folder-link[title="概念与原理"]`, { visible: true });
    assert.equal(await browser.eval(`document.querySelector('${folders} .vault-folder-link[title="概念与原理"] .vault-folder-count').textContent`), "0");
    await browser.activate(`${folders} button[aria-label="折叠知识卡片"]`);
    await browser.waitForFunction(`!document.querySelector('${folders} .vault-folder-link[title="概念与原理"]')`);
    await browser.activate(knowledge);
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "知识卡片"');
    await browser.activate(`${folders} .vault-folder-link[title="方法与流程"]`);
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "方法与流程"');
    assert.deepEqual(await browser.eval('Array.from(document.querySelectorAll(".vault-note-card strong"), title => title.textContent)'), ["测试流程"]);
    await browser.waitForSelector('[role="tab"][aria-selected="true"]', { visible: true });
    assert.match(await browser.eval('document.querySelector(\'[role="tab"][aria-selected="true"]\').textContent'), /方法与流程/);
    await browser.activate(`${folders} .vault-folder-note[title="测试流程"]`);
    await browser.waitForSelector(".vault-reader .vault-prose", { visible: true });
    assert.equal(await browser.eval('document.querySelector(".vault-reader h1").textContent'), "测试流程");
    assert.equal(await browser.eval('Boolean(document.querySelector(".vault-reader [contenteditable=true]"))'), false);
    assert.equal(await browser.eval('document.querySelectorAll(".vault-link-chip").length'), 1);
    await browser.click('button[aria-label="后退"]');
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "方法与流程"');
    await browser.activate(`${folders} .vault-folder-note[title="知识库首页"]`);
    await browser.waitForFunction('document.querySelector(".vault-reader h1")?.textContent === "知识库首页"');

    await browser.click(".vault-toolbar button:has(kbd)");
    await browser.type("只读", { selector: '.vault-dialog input[aria-label="搜索笔记"]' });
    await browser.click(".vault-search-hits button");
    await browser.waitForSelector(".vault-reader h1", { visible: true });
    assert.equal(await browser.eval('document.querySelector(".vault-reader h1").textContent'), "测试流程");
    await browser.click('[role="tablist"][aria-label="笔记检查器"] button:nth-child(3)');
    await browser.waitForFunction('document.querySelector(".vault-reader-inspector [role=tabpanel]:not([hidden])").textContent.includes("反向链接")');
    await browser.click('[role="tablist"][aria-label="笔记检查器"] button:nth-child(4)');
    await browser.waitForFunction('document.querySelector(".vault-reader-inspector [role=tabpanel]:not([hidden])").textContent.includes("当前笔记无校验问题")');
    await browser.click('button[aria-label="知识库 MCP"]');
    await browser.waitForFunction('document.querySelector("[role=dialog]")?.textContent.includes("127.0.0.1:27124/mcp")');
    await browser.pressKey("Escape");

    await browser.activate(`${folders} .vault-folder-link[title="我的空间"]`);
    await browser.activate(`${folders} .vault-folder-link[title="观点与随笔"]`);
    await browser.activate(`${folders} .vault-folder-note[title="可编辑"]`);
    await browser.waitForSelector('[aria-label="可视化正文编辑器"]', { visible: true });
    assert.equal(await browser.eval("window.testVault.saveCount"), 0);
    await browser.type("修改内容 ", { selector: '[aria-label="可视化正文编辑器"] p' });
    await browser.click('.vault-reader header button.vault-primary:has(svg.lucide-save)');
    await browser.waitForFunction('window.testVault.saveCount === 1');
    assert.match(await browser.eval("window.testVault.savedBody"), /修改内容/);
    await browser.click('.vault-editor-pane button:nth-child(2)');
    await browser.waitForSelector('[aria-label="笔记正文编辑器"]', { visible: true });

    await browser.activate(`${folders} .vault-folder-note[title="源码回退"]`);
    await browser.waitForSelector('[aria-label="笔记正文编辑器"]', { visible: true });
    assert.equal(await browser.eval('document.querySelector(\'[aria-label="可视化正文编辑器"]\')'), null);
    assert.equal(await browser.eval('document.querySelector(".vault-editor-pane button")?.disabled'), true);
    await browser.type("\n> 补充源码", { selector: '[aria-label="笔记正文编辑器"]' });
    await browser.click('.vault-reader header button.vault-primary:has(svg.lucide-save)');
    await browser.waitForFunction('window.testVault.saveCount === 2');
    assert.match(await browser.eval("window.testVault.savedBody"), /补充源码/);

    await browser.goto(url + "?firstRun");
    await browser.waitForFunction('document.body.textContent.includes("选择知识库目录")');
    await browser.click('section.vault-center button');
    await browser.type("/fixture", { selector: '.vault-dialog input[placeholder="/Users/…/Blog-Notes"]' });
    await browser.click('.vault-dialog form button[type="submit"]');
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "主编台"');
    await browser.type("桌面采集验收", { selector: ".vault-capture-form textarea" });
    await browser.click('.vault-capture-form button[type="submit"]');
    await browser.waitForFunction('document.querySelector(".vault-reader h1")?.textContent === "快采"');
    assert.deepEqual(browser.pageErrors, []);
  } catch (error) {
    if (browser) console.error(await browser.snapshotDom().catch(() => null));
    throw error;
  } finally {
    await browser?.close();
  }
});
