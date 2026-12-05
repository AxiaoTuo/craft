import assert from "node:assert/strict";
import { test } from "node:test";
import { importTypeScript } from "./load_typescript.mjs";

const { useShellStore, subscribeUiPrefs } = await importTypeScript("src/store/useShellStore.ts");

test("late preference loads preserve local edits and write the most recent values through IPC", async () => {
  const calls = [];
  let finishLoad;
  globalThis.window = { __TAURI_INTERNALS__: { invoke(command, args) {
    if (command === "load_ui_prefs") return new Promise((resolve) => { finishLoad = resolve; });
    assert.equal(command, "save_ui_prefs");
    calls.push(args.prefs);
    return Promise.resolve();
  } } };
  const stop = subscribeUiPrefs();
  try {
    useShellStore.getState().toggleTheme();
    finishLoad({ theme: "light", isSidebarOpen: false, isInspectorOpen: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(useShellStore.getState().theme, "dark");
    assert.equal(useShellStore.getState().isSidebarOpen, false);
    assert.deepEqual(calls.at(-1), { theme: "dark", isSidebarOpen: false, isInspectorOpen: true });
  } finally {
    stop();
    delete globalThis.window;
  }
});
