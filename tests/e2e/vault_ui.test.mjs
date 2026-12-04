import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { CdpBrowser } from "./lib/cdp.mjs";
import { startStaticServer } from "./lib/static_server.mjs";
import { HarnessClient } from "./lib/harness_client.mjs";

test("Vault folder navigation displays aliases and opens read-only notes by their original paths", async () => {
  const server = await startStaticServer();
  let harness;
  let browser;
  try {
    harness = await HarnessClient.start();
    browser = await CdpBrowser.launch({ bridgeUrl: harness.bridgeUrl });
    const boot = await readFile(new URL("./lib/tauri_bridge_init.js", import.meta.url), "utf8");
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.__E2E_TAURI_CONFIG__ = { bridgeUrl: ${JSON.stringify(harness.bridgeUrl)}, windowLabel: "main", platform: "macos" };
      ${boot}
      (() => {
        const tauri = window.__TAURI_INTERNALS__;
        const realInvoke = tauri.invoke;
        const vault = { id: "vault-blog-notes", name: "Blog-Notes", rootPath: "/fixture", obsidianVaultName: "Fixture", staleDays: 14 };
        const id = "20_Knowledge/playbooks/测试流程.md";
        const note = { id, title: "测试流程", stem: "测试流程", zone: "20_Knowledge", subZone: "playbooks", role: "content", noteType: "playbook",
          status: "evergreen", tags: ["测试/条目"], summary: "样本摘要", summaryIsFallback: false, created: "2026-12-03", updated: "2026-12-03",
          outgoing: [id], incoming: [], platforms: [], angle: null, publishedAt: null, publishedUrl: null, packageKey: null,
          charCount: 5, isUntappedGoldmine: true, contentHash: "fixture-hash", mtimeMs: 0 };
        const rootNote = { ...note, id: "00_Home.md", title: "知识库首页", zone: "root", subZone: "" };
        const caseNote = { ...note, id: "20_Knowledge/cases/测试案例.md", title: "测试案例", subZone: "cases" };
        const snapshot = { vault, notes: [rootNote, note, caseNote], packages: [], edges: [],
          folderPaths: ["00_Inbox", "10_Sources", "20_Knowledge", "20_Knowledge/cases", "20_Knowledge/concepts",
            "20_Knowledge/playbooks", "30_Me", "40_Content", "90_System"],
          zoneCounts: { "20_Knowledge": 2, root: 1 }, tagTree: { "测试/条目": 1 },
          queues: { inboxPending: [], untappedGoldmines: [{ noteId: id, days: 0 }], ideasToDraft: [], packagesToPublish: [], staleSeeds: [] },
          health: { ok: true, errorCount: 0, warningCount: 0, issues: [], ranAt: Date.now(), validatorAvailable: true }, generatedAt: Date.now(), trend: [] };
        let detail = { note, body: "## 隔离样本\\n\\n只读正文 [[#隔离样本|页内定位]]",
          blocks: [
            { type: "heading", style: { hierarchy: "subtitle", align: "left", listStyle: "none", decoration: "none", color: "default" }, content: { text: "隔离样本" }, children: [] },
            { type: "text", style: { hierarchy: "body", align: "left", listStyle: "none", decoration: "none", color: "default" },
              content: { text: "只读正文 [[#隔离样本|页内定位]]", inlineContent:[{type:"text",text:"只读正文 [[#隔离样本|页内定位]]"}] }, children: [] }
          ],
          outline: [{index: 0, title:"隔离样本", level: 2}], contentHash: note.contentHash, references: [{raw:"[[#隔离样本|页内定位]]",name:"页内定位", noteId:id, heading:"隔离样本",asset:null}], backlinks: [], package: null
        };
        tauri.invoke = async (cmd, args, opts) => {
          switch (cmd) {
            case "get_mounted_vaults": return [vault];
            case "get_vault_snapshot": return snapshot;
            case "get_vault_note_detail":
              if (args.noteId === id) return detail;
              if (args.noteId === rootNote.id) return { ...detail, note: rootNote, references: [] };
              throw new Error("Unexpected note id");
            case "list_external_editors": return [{id:"finder",name:"Finder"}];
            case "search_vault": return args.query.includes("只读") ? [{ note, snippet: "只读正文" }] : [];
            default: return realInvoke(cmd, args, opts);
          }
        };
      })();
    ` });
    await browser.goto(server.url);
    await browser.click(".vault-entry button");
    await browser.waitForFunction('document.querySelector(".vault-queue-grid")?.textContent.includes("待转化金矿")');
    const folders = 'nav[aria-label="文件夹"]';
    const knowledge = `${folders} .vault-folder-link[title="知识卡片"]`;
    assert.equal(await browser.eval(`document.querySelector('${knowledge} .vault-folder-count').textContent`), "2");
    assert.equal(await browser.eval(`document.querySelector('${folders} .vault-folder-heading').textContent.trim()`), "未归档页面1");
    await browser.waitForSelector(`${folders} .vault-folder-note[title="知识库首页"]`, { visible: true });
    await browser.click(`${folders} button[aria-label="展开知识卡片"]`);
    await browser.waitForSelector(`${folders} .vault-folder-link[title="概念与原理"]`, { visible: true });
    assert.equal(await browser.eval(`document.querySelector('${folders} .vault-folder-link[title="概念与原理"] .vault-folder-count').textContent`), "0");
    await browser.click(`${folders} button[aria-label="折叠知识卡片"]`);
    await browser.waitForFunction(`!document.querySelector('${folders} .vault-folder-link[title="概念与原理"]')`);
    await browser.click(knowledge);
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "知识卡片"');
    await browser.click(`${folders} .vault-folder-link[title="方法与流程"]`);
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "方法与流程"');
    assert.deepEqual(await browser.eval('Array.from(document.querySelectorAll(".vault-note-card strong"), title => title.textContent)'), ["测试流程"]);
    await browser.waitForSelector('[role="tab"][aria-selected="true"]', { visible: true });
    assert.match(await browser.eval('document.querySelector(\'[role="tab"][aria-selected="true"]\').textContent'), /方法与流程/);
    await browser.click(`${folders} .vault-folder-note[title="测试流程"]`);
    await browser.waitForSelector(".vault-reader .tiptap", { visible: true });
    assert.equal(await browser.eval('document.querySelector(".vault-reader h1").textContent'), "测试流程");
    assert.equal(await browser.eval('document.querySelector(".vault-reader .tiptap").getAttribute("contenteditable")'), "false");
    assert.equal(await browser.eval('document.querySelectorAll(".vault-link-chip").length'), 1);
    await browser.click('button[aria-label="后退"]');
    await browser.waitForFunction('document.querySelector(".vault-toolbar strong")?.textContent === "方法与流程"');
    await browser.click(`${folders} .vault-folder-note[title="知识库首页"]`);
    await browser.waitForFunction('document.querySelector(".vault-reader h1")?.textContent === "知识库首页"');

    const craftTab = '[role="tab"]:not(:has(svg[aria-label="只读"]))';
    await browser.click(craftTab);
    await browser.waitForSelector(".vault-entry", { visible: true });
    await browser.click('[role="tab"]:has(svg[aria-label="只读"])');
    await browser.waitForSelector(".vault-toolbar", { visible: true });
    await browser.click(".vault-toolbar button:has(kbd)");
    await browser.type("只读", { selector: '.vault-dialog input[aria-label="搜索笔记"]' });
    await browser.click(".vault-search-hits button");
    await browser.waitForSelector(".vault-reader h1", { visible: true });
    assert.equal(await browser.eval('document.querySelector(".vault-reader h1").textContent'), "测试流程");
    assert.deepEqual(browser.pageErrors, []);
  } finally {
    await browser?.close();
    await harness?.close();
    await server.close();
  }
});
