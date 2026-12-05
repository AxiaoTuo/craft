import assert from "node:assert/strict";
import { test } from "node:test";
import { importTypeScript } from "./load_typescript.mjs";

const { useShellStore } = await importTypeScript("src/store/useShellStore.ts");
const { vaultViewTitle } = await importTypeScript("src/lib/vaultNavigation.ts");

test("keeps Vault tabs, back/forward history, and published paths in one shell", () => {
  const shell = useShellStore.getState();
  shell.openVaultTab("vault", { type: "view", view: "desk" }, "主编台");
  const desk = useShellStore.getState().activeTabId;
  shell.openVaultTab("vault", { type: "note", noteId: "40_Content/drafts/post/wechat.md" }, "文章");
  const note = useShellStore.getState().activeTabId;
  assert.notEqual(desk, note);
  shell.navigateBack();
  assert.equal(useShellStore.getState().activeTabId, desk);
  shell.navigateForward();
  assert.equal(useShellStore.getState().activeTabId, note);
  shell.closeTab();
  assert.equal(useShellStore.getState().activeTabId, desk);
  shell.reopenClosedTab();
  assert.equal(useShellStore.getState().activeTabId, note);
  shell.relocateNotes("vault", { "40_Content/drafts/post/wechat.md": "40_Content/published/post/wechat.md" });
  assert.equal(useShellStore.getState().tabs.at(-1).vault.target.noteId, "40_Content/published/post/wechat.md");
  shell.clearVaultTabs("vault");
  assert.equal(useShellStore.getState().activeTabId, null);
  assert.deepEqual(useShellStore.getState().history, []);
});

test("uses a Chinese alias without changing the original folder path", () => {
  const folder = "20_Knowledge/playbooks";
  assert.equal(vaultViewTitle("all-notes", folder), "方法与流程");
  assert.equal(folder, "20_Knowledge/playbooks");
});

test("does not push duplicate history entries when reopening the same view or note", () => {
  const shell = useShellStore.getState();
  shell.clearVaultTabs("vault");
  shell.openVaultTab("vault", { type: "view", view: "desk" }, "主编台");
  const desk = useShellStore.getState().activeTabId;
  shell.openVaultTab("vault", { type: "note", noteId: "30_Me/thoughts/a.md" }, "笔记 A");
  const note = useShellStore.getState().activeTabId;
  const historyLen = useShellStore.getState().history.length;

  shell.openVaultTab("vault", { type: "note", noteId: "30_Me/thoughts/a.md" }, "笔记 A");
  shell.openVaultTab("vault", { type: "note", noteId: "30_Me/thoughts/a.md" }, "笔记 A");
  assert.equal(useShellStore.getState().history.length, historyLen);

  shell.navigateBack();
  assert.equal(useShellStore.getState().activeTabId, desk);
  shell.openVaultTab("vault", { type: "view", view: "desk" }, "主编台");
  assert.equal(useShellStore.getState().history.length, historyLen);
  shell.navigateForward();
  assert.equal(useShellStore.getState().activeTabId, note);
  shell.clearVaultTabs("vault");
});
