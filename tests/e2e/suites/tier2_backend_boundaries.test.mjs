import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { HarnessClient } from "../lib/harness_client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const FIXTURES_DIR = path.resolve(__dirname, "../fixtures");
const DEFAULT_HARNESS_BIN = path.join(REPO_ROOT, "tests/e2e/rust_harness/target/debug/rust_harness");

function readFixture(relPath) {
  return fs.readFileSync(path.join(FIXTURES_DIR, relPath), "utf8");
}

function readFixtureBuffer(relPath) {
  return fs.readFileSync(path.join(FIXTURES_DIR, relPath));
}

function makeBlockInput({
  id,
  spaceId,
  parentId = null,
  folderId = null,
  type = "text",
  rank = "a1",
  content = { text: "" },
  style = { hierarchy: "body", listStyle: "none", decoration: "none", align: "left", color: "default" },
  isDeleted = false,
}) {
  return {
    input: { id, spaceId, parentId, folderId, type, rank, content, style, isDeleted },
  };
}

/**
 * Local helper (inside tier2_backend_boundaries.test.mjs only) for multi-process
 * SQLite/mcp_config reopen persistence tests against the same --data-dir.
 */
class PersistentHarness {
  constructor({ child, dataDir, banner }) {
    this._child = child;
    this._dataDir = dataDir;
    this.bridgeUrl = banner.bridgeUrl;
    this.mcpUrl = banner.mcpUrl;
    this.mcpToken = banner.mcpToken;
    this.dbPath = banner.dbPath;
    this.assetsDir = banner.assetsDir;
    this._closed = false;

    this._onExit = () => {
      try {
        this._child.kill("SIGKILL");
      } catch {
        // ignore
      }
    };
    process.once("exit", this._onExit);
  }

  static async start({ dataDir, timeoutMs = 15000 }) {
    const resolvedBin = process.env.XT_E2E_HARNESS_BIN || DEFAULT_HARNESS_BIN;
    const child = spawn(resolvedBin, ["--data-dir", dataDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderrLog = "";
    child.stderr.on("data", (chunk) => {
      stderrLog += chunk.toString("utf8");
    });

    let banner;
    try {
      banner = await new Promise((resolve, reject) => {
        const rl = readline.createInterface({ input: child.stdout });
        const timer = setTimeout(() => {
          rl.close();
          reject(new Error(`PersistentHarness banner timeout. Stderr:\n${stderrLog}`));
        }, timeoutMs);

        child.once("error", (err) => {
          clearTimeout(timer);
          rl.close();
          reject(err);
        });
        child.once("exit", (code, sig) => {
          clearTimeout(timer);
          rl.close();
          reject(new Error(`PersistentHarness exited (code=${code}, sig=${sig}). Stderr:\n${stderrLog}`));
        });

        rl.on("line", (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("{")) return;
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed.bridgeUrl && parsed.mcpUrl) {
              clearTimeout(timer);
              rl.close();
              resolve(parsed);
            }
          } catch {
            // keep reading
          }
        });
      });
    } catch (err) {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      throw err;
    }

    return new PersistentHarness({ child, dataDir, banner });
  }

  async invoke(cmd, args = {}) {
    const res = await fetch(`${this.bridgeUrl}/__e2e_invoke/${encodeURIComponent(cmd)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args ?? {}),
    });
    const text = await res.text();
    let parsed = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const detail = parsed && typeof parsed === "object" && parsed.error ? parsed.error : text || res.statusText;
      const err = new Error(`IPC ${cmd} failed (${res.status}): ${detail}`);
      err.status = res.status;
      err.body = parsed;
      throw err;
    }
    return parsed;
  }

  async mcpRequest(pathOrUrl, { method = "GET", headers = {}, body, token = this.mcpToken, useAuth = true } = {}) {
    const origin = new URL(this.mcpUrl).origin;
    const targetUrl = pathOrUrl.startsWith("http")
      ? pathOrUrl
      : `${origin}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
    const reqHeaders = { ...headers };
    if (useAuth && token && !reqHeaders.Authorization && !reqHeaders.authorization) {
      reqHeaders.Authorization = `Bearer ${token}`;
    }
    let reqBody = body;
    if (body !== undefined && typeof body !== "string" && !(body instanceof Uint8Array)) {
      reqBody = JSON.stringify(body);
      if (!reqHeaders["Content-Type"] && !reqHeaders["content-type"]) {
        reqHeaders["Content-Type"] = "application/json";
      }
    }
    const res = await fetch(targetUrl, { method, headers: reqHeaders, body: reqBody });
    const text = await res.text();
    let json = null;
    if (text.length > 0) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text, json };
  }

  async close({ removeDir = false } = {}) {
    if (!this._closed) {
      this._closed = true;
      process.removeListener("exit", this._onExit);
      if (this._child.exitCode === null && this._child.signalCode === null) {
        await new Promise((resolve) => {
          const killTimer = setTimeout(() => {
            try {
              this._child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }, 1500);
          this._child.once("exit", () => {
            clearTimeout(killTimer);
            resolve();
          });
          try {
            this._child.kill("SIGTERM");
          } catch {
            clearTimeout(killTimer);
            resolve();
          }
        });
      }
    }
    if (removeDir) {
      await fsp.rm(this._dataDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function createTestSpaceAndPage(harness, suffix = "b") {
  const space = await harness.invoke("create_space", { input: { name: `Space ${suffix}` } });
  const pageId = `page-${suffix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const page = await harness.invoke(
    "upsert_block",
    makeBlockInput({
      id: pageId,
      spaceId: space.id,
      type: "page",
      rank: "a1",
      content: { title: `Page ${suffix}`, text: `Page ${suffix}` },
      style: { hierarchy: "title" },
    })
  );
  return { space, page };
}

async function invokeWithTimeout(harness, cmd, args = {}, timeoutMs = 4000) {
  const res = await fetch(`${harness.bridgeUrl}/__e2e_invoke/${encodeURIComponent(cmd)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args ?? {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let parsed = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!res.ok) {
    const detail =
      parsed && typeof parsed === "object" && parsed.error
        ? parsed.error
        : text || res.statusText;
    const err = new Error(`IPC ${cmd} failed (${res.status}): ${detail}`);
    err.status = res.status;
    err.body = parsed;
    throw err;
  }
  return parsed;
}

describe("Tier 2 Backend Boundaries & Negative Tests", () => {
  // --------------------------------------------------------------------------
  // FA1 — Spaces, Folders & Unsorted Root Docs (6 tests)
  // --------------------------------------------------------------------------
  describe("FA1: Spaces, Folders & Unsorted Boundaries", () => {
    test("[FA1][CORE-PASS] FA1-B1: Reject empty/whitespace space name and malformed create_space args", async () => {
      const harness = await HarnessClient.start();
      try {
        const before = await harness.invoke("get_workspace_tree", {});
        await assert.rejects(
          () => harness.invoke("create_space", { input: { name: "   " } }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("create_space", {}),
          (err) => err.status === 400
        );
        const after = await harness.invoke("get_workspace_tree", {});
        assert.equal(after.spaces.length, before.spaces.length);
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] FA1-B2: Reject create_folder with nonexistent spaceId or parentId", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Valid Space" } });
        const before = await harness.invoke("get_workspace_tree", {});

        await assert.rejects(
          () => harness.invoke("create_folder", { input: { spaceId: "nonexistent-space-999", name: "Orphan" } }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () =>
            harness.invoke("create_folder", {
              input: { spaceId: space.id, name: "Bad Parent", parentId: "nonexistent-folder-999" },
            }),
          (err) => err.status === 400
        );

        const after = await harness.invoke("get_workspace_tree", {});
        assert.equal(after.folders.length, before.folders.length);
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] FA1-B3: Reject circular folder hierarchy and nonexistent folderId on update_folder", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Cycle Folder Space" } });
        const folderA = await harness.invoke("create_folder", { input: { spaceId: space.id, name: "Folder A" } });
        const folderB = await harness.invoke("create_folder", {
          input: { spaceId: space.id, name: "Folder B", parentId: folderA.id },
        });

        await assert.rejects(
          () => harness.invoke("update_folder", { input: { id: folderA.id, parentId: folderB.id } }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("update_folder", { input: { id: folderA.id, parentId: folderA.id } }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("update_folder", { input: { id: "missing-folder-999", name: "Ghost" } }),
          (err) => err.status === 400
        );

        const tree = await harness.invoke("get_workspace_tree", {});
        assert.equal(tree.folders.find((f) => f.id === folderA.id)?.parentId, null);
        assert.equal(tree.folders.find((f) => f.id === folderB.id)?.parentId, folderA.id);
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] FA1-B4: move_page_to_folder rejects missing targets and migrates spaceId across page and descendants", async () => {
      const harness = await HarnessClient.start();
      try {
        const spaceA = await harness.invoke("create_space", { input: { name: "Space A" } });
        const spaceB = await harness.invoke("create_space", { input: { name: "Space B" } });
        const folderB = await harness.invoke("create_folder", { input: { spaceId: spaceB.id, name: "Folder B" } });
        const pageA = await harness.invoke("import_markdown_page", {
          input: { spaceId: spaceA.id, title: "Page A", markdownContent: "Content A" },
        });
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "child-fa1b4-1",
            spaceId: spaceA.id,
            parentId: pageA.pageId,
            type: "toggle",
            rank: "a2",
            content: { text: "Nested toggle" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "grandchild-fa1b4-2",
            spaceId: spaceA.id,
            parentId: "child-fa1b4-1",
            type: "text",
            rank: "a1",
            content: { text: "Grandchild block" },
          })
        );

        await assert.rejects(
          () => harness.invoke("move_page_to_folder", { input: { pageId: pageA.pageId, folderId: "missing-folder" } }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("move_page_to_folder", { input: { pageId: "missing-page", folderId: folderB.id } }),
          (err) => err.status === 400
        );

        const treeBefore = await harness.invoke("get_workspace_tree", {});
        const pBefore = treeBefore.blocks.find((b) => b.id === pageA.pageId);
        assert.equal(pBefore?.spaceId, spaceA.id);
        assert.equal(pBefore?.folderId, null);

        const moved = await harness.invoke("move_page_to_folder", {
          input: { pageId: pageA.pageId, folderId: folderB.id },
        });
        assert.equal(moved.spaceId, spaceB.id);
        assert.equal(moved.folderId, folderB.id);

        const treeAfter = await harness.invoke("get_workspace_tree", {});
        const pAfter = treeAfter.blocks.find((b) => b.id === pageA.pageId);
        const childAfter = treeAfter.blocks.find((b) => b.id === "child-fa1b4-1");
        const grandchildAfter = treeAfter.blocks.find((b) => b.id === "grandchild-fa1b4-2");
        assert.equal(pAfter?.spaceId, spaceB.id);
        assert.equal(pAfter?.folderId, folderB.id);
        assert.equal(childAfter?.spaceId, spaceB.id);
        assert.equal(grandchildAfter?.spaceId, spaceB.id);

        const pageChildren = await harness.invoke("get_page_blocks", { pageId: pageA.pageId });
        assert.ok(pageChildren.length >= 2);
        assert.equal(
          pageChildren.every((b) => b.spaceId === spaceB.id),
          true,
          "all direct child blocks must migrate spaceId to spaceB"
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] FA1-B5: Unsorted root doc preservation across delete_folder", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Root Preserve Space" } });
        const folder = await harness.invoke("create_folder", { input: { spaceId: space.id, name: "Delete Me" } });
        const unsorted = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, folderId: null, title: "Unsorted Doc", markdownContent: "Root doc" },
        });
        const folderDoc = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, folderId: folder.id, title: "Folder Doc", markdownContent: "Inside folder" },
        });

        await harness.invoke("delete_folder", { input: { id: folder.id } });
        const tree = await harness.invoke("get_workspace_tree", {});
        const persistedUnsorted = tree.blocks.find((b) => b.id === unsorted.pageId);
        assert.ok(persistedUnsorted);
        assert.equal(persistedUnsorted.folderId, null);
        assert.equal(persistedUnsorted.isDeleted, false);
        // Folder doc should remain valid in tree (either unsorted or deleted cleanly, never FK orphan crash)
        const persistedFolderDoc = tree.blocks.find((b) => b.id === folderDoc.pageId);
        if (persistedFolderDoc) {
          assert.notEqual(persistedFolderDoc.folderId, folder.id);
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] FA1-B6: Unicode (CJK + emoji) space/folder/unsorted persistence across SQLite reopen", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa1-"));
        h1 = await PersistentHarness.start({ dataDir });
        const sp = await h1.invoke("create_space", { input: { name: "知识库 🚀", badge: "知" } });
        const fl = await h1.invoke("create_folder", { input: { spaceId: sp.id, name: "项目📁" } });
        const pg = await h1.invoke("import_markdown_page", {
          input: { spaceId: sp.id, folderId: null, title: "未分类笔记✨", markdownContent: "# 未分类笔记✨" },
        });
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const tree = await h2.invoke("get_workspace_tree", {});
        assert.equal(tree.spaces.find((s) => s.id === sp.id)?.name, "知识库 🚀");
        assert.equal(tree.folders.find((f) => f.id === fl.id)?.name, "项目📁");
        const reloadedPg = tree.blocks.find((b) => b.id === pg.pageId);
        assert.equal(reloadedPg?.content?.title, "未分类笔记✨");
        assert.equal(reloadedPg?.folderId, null);
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA2 — Pages, Cards, Nesting & Trash Read-Only Guards (6 tests)
  // --------------------------------------------------------------------------
  describe("FA2: Pages, Cards, Nesting & Trash Guards", () => {
    test("[FA2][CORE-PASS] FA2-B1: get_page_blocks nonexistent pageId & invalid arg envelope", async () => {
      const harness = await HarnessClient.start();
      try {
        await assert.rejects(
          () => harness.invoke("get_page_blocks", {}),
          (err) => err.status === 400
        );
        let missingErr = null;
        let missingRes = null;
        try {
          missingRes = await harness.invoke("get_page_blocks", { pageId: "nonexistent-page-999" });
        } catch (err) {
          missingErr = err;
        }
        if (missingErr) {
          assert.equal(missingErr.status, 400);
        } else {
          assert.deepEqual(missingRes, []);
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA2][M2-CONTRACT] FA2-B2: Trash read-only guard rejects upsert_block update on trashed page", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa2b2");
        await harness.invoke("delete_block", { input: { id: page.id, permanent: false } });

        await assert.rejects(
          () =>
            harness.invoke(
              "upsert_block",
              makeBlockInput({
                id: page.id,
                spaceId: space.id,
                parentId: null,
                type: "page",
                rank: "a1",
                content: { title: "Hijacked Title", text: "Hijacked Title" },
                isDeleted: true,
              })
            ),
          (err) => err.status === 400
        );

        const tree = await harness.invoke("get_workspace_tree", {});
        const stored = tree.blocks.find((b) => b.id === page.id);
        assert.equal(stored?.isDeleted, true);
        assert.equal(stored?.content?.title, "Page fa2b2");
      } finally {
        await harness.close();
      }
    });

    test("[FA2][M2-CONTRACT] FA2-B3: Trash read-only guard rejects creating/appending child block under trashed page", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa2b3");
        await harness.invoke("delete_block", { input: { id: page.id, permanent: false } });

        await assert.rejects(
          () =>
            harness.invoke(
              "upsert_block",
              makeBlockInput({
                id: "child-into-trashed-fa2b3",
                spaceId: space.id,
                parentId: page.id,
                type: "text",
                rank: "a1",
                content: { text: "Should be blocked" },
              })
            ),
          (err) => err.status === 400
        );

        const appendRes = await harness.mcpRequest("/api/v1/tools/append_to_page", {
          method: "POST",
          body: { page_id: page.id, markdown_content: "Should not append to trashed page" },
        });
        assert.ok(appendRes.status >= 400, `Expected rejection appending to trashed page, got ${appendRes.status}`);

        const tree = await harness.invoke("get_workspace_tree", {});
        assert.equal(tree.blocks.some((b) => b.id === "child-into-trashed-fa2b3"), false);
      } finally {
        await harness.close();
      }
    });

    test("[FA2][M2-CONTRACT] FA2-B4: Trash read-only guard rejects move_block into a trashed page", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: trashedPage } = await createTestSpaceAndPage(harness, "fa2b4-trash");
        const activePage = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "page-fa2b4-active",
            spaceId: space.id,
            type: "page",
            rank: "a2",
            content: { title: "Active Page", text: "Active Page" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-fa2b4-active",
            spaceId: space.id,
            parentId: activePage.id,
            type: "text",
            rank: "a1",
            content: { text: "Active child" },
          })
        );
        await harness.invoke("delete_block", { input: { id: trashedPage.id, permanent: false } });

        await assert.rejects(
          () =>
            harness.invoke("move_block", {
              input: { id: "blk-fa2b4-active", parentId: trashedPage.id, newRank: "a1" },
            }),
          (err) => err.status === 400
        );

        const activeBlocks = await harness.invoke("get_page_blocks", { pageId: activePage.id });
        assert.equal(activeBlocks.some((b) => b.id === "blk-fa2b4-active"), true);
      } finally {
        await harness.close();
      }
    });

    test("[FA2][CORE-PASS] FA2-B5: Reject circular page/card nesting on move_block", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa2b5");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "card-c1", spaceId: space.id, parentId: page.id, type: "card", rank: "a1", content: { title: "C1", text: "C1" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "card-c2", spaceId: space.id, parentId: "card-c1", type: "card", rank: "a1", content: { title: "C2", text: "C2" } })
        );

        // Test self-parenting FIRST on an acyclic block with a bounded timeout;
        // if it creates a cycle (200) or times out, assert.rejects fails immediately
        // without issuing another hanging move_block on the cycled node.
        await assert.rejects(
          () => invokeWithTimeout(harness, "move_block", { input: { id: "card-c1", parentId: "card-c1", newRank: "a1" } }, 4000),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => invokeWithTimeout(harness, "move_block", { input: { id: "card-c1", parentId: "card-c2", newRank: "a1" } }, 4000),
          (err) => err.status === 400
        );

        const tree = await harness.invoke("get_workspace_tree", {});
        assert.equal(tree.blocks.find((b) => b.id === "card-c1")?.parentId, page.id);
        assert.equal(tree.blocks.find((b) => b.id === "card-c2")?.parentId, "card-c1");
      } finally {
        await harness.close();
      }
    });

    test("[FA2][CORE-PASS] FA2-B6: Cross-space empty_trash isolation", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space: spaceA, page: pageA } = await createTestSpaceAndPage(harness, "fa2b6-a");
        const { space: spaceB, page: pageB } = await createTestSpaceAndPage(harness, "fa2b6-b");

        await harness.invoke("delete_block", { input: { id: pageA.id, permanent: false } });
        await harness.invoke("delete_block", { input: { id: pageB.id, permanent: false } });

        await harness.invoke("empty_trash", { input: { spaceId: spaceA.id } });
        const tree = await harness.invoke("get_workspace_tree", {});
        assert.equal(tree.blocks.some((b) => b.id === pageA.id), false);
        const remainingB = tree.blocks.find((b) => b.id === pageB.id);
        assert.ok(remainingB);
        assert.equal(remainingB.spaceId, spaceB.id);
        assert.equal(remainingB.isDeleted, true);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA3 — Core Block CRUD, Text Styles & Fractional Ordering (6 tests)
  // --------------------------------------------------------------------------
  describe("FA3: Core Block & Bridge Boundaries", () => {
    test("[FA3][CORE-PASS] FA3-B1: Bridge rejects malformed JSON body & invalid IPC schema on upsert_block", async () => {
      const harness = await HarnessClient.start();
      try {
        const badJsonRes = await fetch(`${harness.bridgeUrl}/__e2e_invoke/upsert_block`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{bad-json",
        });
        assert.equal(badJsonRes.status, 400);
        const badJsonBody = await badJsonRes.json();
        assert.match(badJsonBody.error, /Invalid JSON body/);

        await assert.rejects(
          () => harness.invoke("upsert_block", {}),
          (err) => err.status === 400 && /Invalid IPC arguments/.test(err.message)
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] FA3-B2: Empty, whitespace, RTL, CJK & ZWJ emoji block roundtrip + SQLite reopen", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      const samples = ["", "   ", "中文测试", "مرحبا بالعالم", "👨‍👩‍👧‍👦🏳️‍🌈"];
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa3-"));
        h1 = await PersistentHarness.start({ dataDir });
        const { space, page } = await createTestSpaceAndPage(h1, "fa3b2");
        for (let i = 0; i < samples.length; i++) {
          await h1.invoke(
            "upsert_block",
            makeBlockInput({
              id: `uni-${i}`,
              spaceId: space.id,
              parentId: page.id,
              rank: `a${i + 1}`,
              content: { text: samples[i] },
            })
          );
        }
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const blocks = await h2.invoke("get_page_blocks", { pageId: page.id });
        assert.deepEqual(
          blocks.map((b) => b.content?.text),
          samples
        );
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA3][CORE-PASS] FA3-B3: Oversize block content payload (~256 KB from oversize_block.txt)", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa3b3");
        const oversizeText = readFixture("payloads/oversize_block.txt");
        assert.ok(Buffer.byteLength(oversizeText, "utf8") >= 256 * 1024);

        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-oversize-fa3b3",
            spaceId: space.id,
            parentId: page.id,
            rank: "a1",
            content: { text: oversizeText },
          })
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        const stored = blocks.find((b) => b.id === "blk-oversize-fa3b3");
        assert.ok(stored);
        assert.equal(stored.content?.text, oversizeText);
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] FA3-B4: Fractional indexing stress with 30 repeated midpoint insertions", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa3b4");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "anchor-start", spaceId: space.id, parentId: page.id, rank: "a1", content: { text: "start" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "anchor-end", spaceId: space.id, parentId: page.id, rank: "b1", content: { text: "end" } })
        );

        const expectedOrder = ["anchor-start"];
        for (let i = 1; i <= 30; i++) {
          const rank = `a1${String(i).padStart(2, "0")}1`;
          const id = `mid-${i}`;
          expectedOrder.push(id);
          await harness.invoke(
            "upsert_block",
            makeBlockInput({ id, spaceId: space.id, parentId: page.id, rank, content: { text: id } })
          );
        }
        expectedOrder.push("anchor-end");

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.equal(blocks.length, 32);
        assert.deepEqual(
          blocks.map((b) => b.id),
          expectedOrder
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] FA3-B5: delete_block missing ID returns 0 and move_block rejects nonexistent blockId / parentId", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa3b5");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-real-fa3b5", spaceId: space.id, parentId: page.id, rank: "a1", content: { text: "Stay" } })
        );

        const deletedCount = await harness.invoke("delete_block", { input: { id: "missing-blk-1", permanent: false } });
        assert.strictEqual(deletedCount, 0);

        await assert.rejects(
          () => harness.invoke("move_block", { input: { id: "missing-blk-2", parentId: page.id, newRank: "a2" } }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("move_block", { input: { id: "blk-real-fa3b5", parentId: "missing-parent", newRank: "a2" } }),
          (err) => err.status === 400
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.equal(blocks.length, 1);
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] FA3-B6: Unknown/invalid BlockType & unknown IPC command 404", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa3b6");
        await assert.rejects(
          () =>
            harness.invoke(
              "upsert_block",
              makeBlockInput({
                id: "blk-bad-type",
                spaceId: space.id,
                parentId: page.id,
                type: "bogus_block_type",
                content: { text: "Bad" },
              })
            ),
          (err) => err.status === 400
        );

        await assert.rejects(
          () => harness.invoke("nonexistent_ipc_cmd", {}),
          (err) => err.status === 404 && /Unknown IPC command: nonexistent_ipc_cmd/.test(err.message)
        );
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA4 — Rich Blocks & Local Asset Security Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA4: Rich Blocks & Asset Boundaries", () => {
    test("[FA4][M2-CONTRACT] FA4-B1: save_local_asset path traversal & invalid filename security guard", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Sec Asset Space" } });
        const invalidInputs = JSON.parse(readFixture("payloads/invalid_inputs.json"));
        const pngB64 = readFixtureBuffer("assets/pixel_1x1.png").toString("base64");

        for (const badFilename of invalidInputs.pathTraversals) {
          await assert.rejects(
            () =>
              harness.invoke("save_local_asset", {
                spaceId: space.id,
                filename: badFilename,
                mimeType: "image/png",
                base64Data: pngB64,
              }),
            (err) => err.status === 400,
            `Expected 400 for traversal filename: ${JSON.stringify(badFilename)}`
          );
        }

        const assetEntries = fs.readdirSync(harness.assetsDir);
        assert.equal(assetEntries.length, 0, "no files may be written on rejected traversal attempts");
      } finally {
        await harness.close();
      }
    });

    test("[FA4][M2-CONTRACT] FA4-B2: save_local_asset invalid Base64 & empty Base64 rejection", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "B64 Space" } });
        const invalidInputs = JSON.parse(readFixture("payloads/invalid_inputs.json"));

        for (const badB64 of invalidInputs.invalidBase64) {
          await assert.rejects(
            () =>
              harness.invoke("save_local_asset", {
                spaceId: space.id,
                filename: "bad.png",
                mimeType: "image/png",
                base64Data: badB64,
              }),
            (err) => err.status === 400,
            `Expected 400 for invalid base64: ${JSON.stringify(badB64)}`
          );
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA4][M2-CONTRACT] FA4-B3: read_local_asset nonexistent ID & path-traversal confinement", async () => {
      const harness = await HarnessClient.start();
      try {
        for (const badId of ["missing-asset-1", "", "../../craft.db", "../mcp_config.json"]) {
          await assert.rejects(
            () => harness.invoke("read_local_asset", { assetId: badId }),
            (err) => err.status === 400,
            `Expected 400 for bad assetId ${JSON.stringify(badId)}`
          );
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA4][M2-CONTRACT] FA4-B4: Binary asset (sample_blob.bin) persistence across SQLite reopen + invalid spaceId", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa4-"));
        h1 = await PersistentHarness.start({ dataDir });
        const rawBlob = readFixtureBuffer("assets/sample_blob.bin");
        await assert.rejects(
          () =>
            h1.invoke("save_local_asset", {
              spaceId: "missing-space-fa4b4",
              filename: "sample_blob.bin",
              mimeType: "application/octet-stream",
              base64Data: rawBlob.toString("base64"),
            }),
          (err) => err.status === 400
        );

        const space = await h1.invoke("create_space", { input: { name: "Blob Persist Space" } });
        const saved = await h1.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "sample_blob.bin",
          mimeType: "application/octet-stream",
          base64Data: rawBlob.toString("base64"),
        });
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const loaded = await h2.invoke("read_local_asset", { assetId: saved.id });
        const decoded = Buffer.from(loaded.base64Data, "base64");
        assert.equal(loaded.byteSize, rawBlob.length);
        assert.deepEqual(decoded, rawBlob);
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA4][M2-CONTRACT] FA4-B5: Rich block schemas (toggle, table+formulas, equation, mermaid, file, pagebreak) persist across reopen", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa4-rich-"));
        h1 = await PersistentHarness.start({ dataDir });
        const { space, page } = await createTestSpaceAndPage(h1, "fa4b5");
        const tableData = JSON.parse(readFixture("payloads/rich_table_block.json"));
        const pngBuf = readFixtureBuffer("assets/pixel_1x1.png");
        const asset = await h1.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "pixel_1x1.png",
          mimeType: "image/png",
          base64Data: pngBuf.toString("base64"),
        });

        await h1.invoke(
          "upsert_block",
          makeBlockInput({ id: "r-table", spaceId: space.id, parentId: page.id, type: "table", rank: "a1", content: { text: "T" }, style: { tableData } })
        );
        await h1.invoke(
          "upsert_block",
          makeBlockInput({ id: "r-eq", spaceId: space.id, parentId: page.id, type: "equation", rank: "a2", content: { text: "\\frac{1}{2}" } })
        );
        await h1.invoke(
          "upsert_block",
          makeBlockInput({ id: "r-mermaid", spaceId: space.id, parentId: page.id, type: "mermaid", rank: "a3", content: { text: "graph LR; A-->B;" } })
        );
        await h1.invoke(
          "upsert_block",
          makeBlockInput({ id: "r-toggle", spaceId: space.id, parentId: page.id, type: "toggle", rank: "a4", content: { text: "Tog" }, style: { toggleOpen: false } })
        );
        await h1.invoke(
          "upsert_block",
          makeBlockInput({
            id: "r-file",
            spaceId: space.id,
            parentId: page.id,
            type: "file",
            rank: "a5",
            content: { text: "pixel_1x1.png" },
            style: { assetId: asset.id, fileName: "pixel_1x1.png", fileMime: "image/png", fileSize: pngBuf.length },
          })
        );
        await h1.invoke(
          "upsert_block",
          makeBlockInput({ id: "r-pb", spaceId: space.id, parentId: page.id, type: "pagebreak", rank: "a6", content: { text: "" } })
        );
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const blocks = await h2.invoke("get_page_blocks", { pageId: page.id });
        const tbl = blocks.find((b) => b.id === "r-table")?.style?.tableData;
        assert.equal(tbl?.hasHeaderRow, true);
        assert.equal(tbl?.hasHeaderColumn, true);
        assert.equal(tbl?.alternatingRows, true);
        assert.equal(tbl?.rows?.[0]?.[0]?.text, "Item");
        assert.equal(tbl?.rows?.[0]?.[0]?.align, "left");
        assert.equal(tbl?.rows?.[1]?.[1]?.format, "currency");
        assert.equal(tbl?.rows?.[3]?.[1]?.text, "=SUM(B2:B3)");
        assert.equal(tbl?.rows?.[3]?.[1]?.align, "right");
        assert.equal(tbl?.rows?.[3]?.[1]?.format, "currency");
        assert.equal(tbl?.rows?.[3]?.[1]?.formula, "=SUM(B2:B3)");
        assert.equal(tbl?.rows?.[3]?.[2]?.text, "=AVERAGE(C2:C3)");
        assert.equal(tbl?.rows?.[3]?.[2]?.formula, "=AVERAGE(C2:C3)");
        assert.equal(blocks.find((b) => b.id === "r-eq")?.type, "equation");
        assert.equal(blocks.find((b) => b.id === "r-mermaid")?.type, "mermaid");
        assert.equal(blocks.find((b) => b.id === "r-toggle")?.style?.toggleOpen, false);
        assert.equal(blocks.find((b) => b.id === "r-file")?.style?.assetId, asset.id);
        assert.equal(blocks.find((b) => b.id === "r-pb")?.type, "pagebreak");
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA4][M2-CONTRACT] FA4-B6: save_local_asset empty mimeType & 1 MB binary payload handling", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Large Asset Space" } });
        const smallB64 = Buffer.from("hello").toString("base64");
        try {
          const fallbackSaved = await harness.invoke("save_local_asset", {
            spaceId: space.id,
            filename: "nomime.bin",
            mimeType: "",
            base64Data: smallB64,
          });
          assert.ok(fallbackSaved.mimeType && fallbackSaved.mimeType.length > 0);
        } catch (err) {
          assert.equal(err.status, 400);
        }

        const oneMb = crypto.randomBytes(1024 * 1024);
        const largeSaved = await harness.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "one_mb.bin",
          mimeType: "application/octet-stream",
          base64Data: oneMb.toString("base64"),
        });
        assert.ok(largeSaved.id);
        assert.equal(largeSaved.byteSize, oneMb.length);

        const readBack = await harness.invoke("read_local_asset", { assetId: largeSaved.id });
        assert.equal(readBack.byteSize, oneMb.length);
        assert.deepEqual(Buffer.from(readBack.base64Data, "base64"), oneMb);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA5 — Tri-State Todos & Global Tasks Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA5: Tri-State Todos & Tasks Boundaries", () => {
    test("[FA5][M2-CONTRACT] FA5-B1: list_all_tasks with nonexistent or empty spaceId", async () => {
      const harness = await HarnessClient.start();
      try {
        for (const badSpaceId of ["missing-space-id", ""]) {
          let err = null;
          let res = null;
          try {
            res = await harness.invoke("list_all_tasks", { spaceId: badSpaceId });
          } catch (e) {
            err = e;
          }
          if (err) {
            assert.equal(err.status, 400);
          } else {
            assert.deepEqual(res, []);
          }
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] FA5-B2: Cross-space task isolation & trashed-page task exclusion", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space: spaceA, page: activeA } = await createTestSpaceAndPage(harness, "fa5b2-a1");
        const trashedA = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-fa5b2-a2", spaceId: spaceA.id, type: "page", rank: "a2", content: { title: "Trashed A", text: "Trashed A" } })
        );
        const { space: spaceB, page: activeB } = await createTestSpaceAndPage(harness, "fa5b2-b1");

        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "t-a-active", spaceId: spaceA.id, parentId: activeA.id, type: "todo", content: { text: "Active A" }, style: { listStyle: "todo", todoState: "open" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "t-a-trashed", spaceId: spaceA.id, parentId: trashedA.id, type: "todo", content: { text: "Trashed A" }, style: { listStyle: "todo", todoState: "open" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "t-b-active", spaceId: spaceB.id, parentId: activeB.id, type: "todo", content: { text: "Active B" }, style: { listStyle: "todo", todoState: "open" } })
        );
        await harness.invoke("delete_block", { input: { id: trashedA.id, permanent: false } });

        const tasksA = await harness.invoke("list_all_tasks", { spaceId: spaceA.id });
        assert.deepEqual(
          tasksA.map((t) => t.blockId),
          ["t-a-active"]
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] FA5-B3: Tri-state todo (open / done / cancelled) persistence across SQLite reopen", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa5-"));
        h1 = await PersistentHarness.start({ dataDir });
        const { space, page } = await createTestSpaceAndPage(h1, "fa5b3");
        for (const st of ["open", "done", "cancelled"]) {
          await h1.invoke(
            "upsert_block",
            makeBlockInput({
              id: `todo-${st}`,
              spaceId: space.id,
              parentId: page.id,
              type: "todo",
              rank: `a${st[0]}`,
              content: { text: `State ${st}`, checked: st === "done" },
              style: { listStyle: "todo", todoState: st },
            })
          );
        }
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const tasks = await h2.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.find((t) => t.blockId === "todo-open")?.todoState, "open");
        assert.equal(tasks.find((t) => t.blockId === "todo-done")?.todoState, "done");
        assert.equal(tasks.find((t) => t.blockId === "todo-cancelled")?.todoState, "cancelled");
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA5][M2-CONTRACT] FA5-B4: Boundary scheduleDate & deadlineDate values handled cleanly", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa5b4");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "todo-dates-edge",
            spaceId: space.id,
            parentId: page.id,
            type: "todo",
            rank: "a1",
            content: { text: "Boundary dates" },
            style: { listStyle: "todo", todoState: "open", scheduleDate: "2020-01-01", deadlineDate: "2099-12-31" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "todo-dates-empty",
            spaceId: space.id,
            parentId: page.id,
            type: "todo",
            rank: "a2",
            content: { text: "Empty/unusual date" },
            style: { listStyle: "todo", todoState: "open", scheduleDate: "", deadlineDate: "2026-99-99" },
          })
        );

        const tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.length, 2);
        const edge = tasks.find((t) => t.blockId === "todo-dates-edge");
        assert.equal(edge?.scheduleDate, "2020-01-01");
        assert.equal(edge?.deadlineDate, "2099-12-31");
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] FA5-B5: Deeply nested todos (subpage, card, toggle) & empty-text todo", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa5b5");
        await harness.invoke("upsert_block", makeBlockInput({ id: "sub-fa5", spaceId: space.id, parentId: page.id, type: "page", content: { title: "Sub", text: "Sub" } }));
        await harness.invoke("upsert_block", makeBlockInput({ id: "card-fa5", spaceId: space.id, parentId: "sub-fa5", type: "card", content: { title: "Card", text: "Card" } }));
        await harness.invoke("upsert_block", makeBlockInput({ id: "tog-fa5", spaceId: space.id, parentId: "card-fa5", type: "toggle", content: { text: "Tog" } }));

        await harness.invoke("upsert_block", makeBlockInput({ id: "t-sub", spaceId: space.id, parentId: "sub-fa5", type: "todo", content: { text: "In subpage" }, style: { listStyle: "todo", todoState: "open" } }));
        await harness.invoke("upsert_block", makeBlockInput({ id: "t-card", spaceId: space.id, parentId: "card-fa5", type: "todo", content: { text: "In card" }, style: { listStyle: "todo", todoState: "open" } }));
        await harness.invoke("upsert_block", makeBlockInput({ id: "t-tog", spaceId: space.id, parentId: "tog-fa5", type: "todo", content: { text: "In toggle" }, style: { listStyle: "todo", todoState: "open" } }));
        await harness.invoke("upsert_block", makeBlockInput({ id: "t-empty", spaceId: space.id, parentId: page.id, type: "todo", content: { text: "" }, style: { listStyle: "todo", todoState: "open" } }));

        const tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        const ids = new Set(tasks.map((t) => t.blockId));
        assert.equal(ids.has("t-sub"), true);
        assert.equal(ids.has("t-card"), true);
        assert.equal(ids.has("t-tog"), true);
        assert.equal(ids.has("t-empty"), true);
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] FA5-B6: Markdown tri-state todo import/export corner cases", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "MD Todo Corner Space" } });
        const md = readFixture("markdown/edge_cases_malformed.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Todo Corners", markdownContent: md },
        });
        const exported = await harness.invoke("export_page_markdown", { pageId: imported.pageId });
        assert.match(exported.markdown, /- \[ \] Tri-state open/);
        assert.match(exported.markdown, /- \[x\] Tri-state done/);
        assert.match(exported.markdown, /- \[-\] Tri-state cancelled/);
        assert.match(exported.markdown, /- \[x\] Uppercase X done/i);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA6 — Wiki-Links, Backlinks, Date Badges & Tags Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA6: Wiki-Links, Backlinks & Tags Boundaries", () => {
    test("[FA6][M2-CONTRACT] FA6-B1: Tag syntax validation (spaces, >1 slash, emoji, numeric, hex, code-ignored)", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Tag Rules Space" } });
        const md = readFixture("markdown/tags_edge_cases.md");
        await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Tag Edges", markdownContent: md },
        });

        const tags = await harness.invoke("list_all_tags", { spaceId: space.id });
        const tagNames = new Set(tags.map((t) => t.tag));
        assert.equal(tagNames.has("valid_tag"), true, "expected #valid_tag");
        assert.equal(tagNames.has("parent/child"), true, "expected #parent/child");
        assert.equal(tagNames.has("中文标签"), true, "expected #中文标签");

        assert.equal(tagNames.has("123"), false, "numeric #123 must be ignored");
        assert.equal(tagNames.has("ff0000"), false, "hex #ff0000 must be ignored");
        assert.equal(tagNames.has("AABBCC"), false, "hex #AABBCC must be ignored");
        assert.equal(tagNames.has("ignored_in_code"), false, "fenced code tag must be ignored");
        assert.equal(tagNames.has("inline_code_ignored"), false, "inline code tag must be ignored");
        assert.equal(tagNames.has("a/b/c"), false, "depth > 1 (#a/b/c) must not be indexed verbatim");
        assert.equal(
          tags.some((t) => t.tag.includes(" ")),
          false,
          "tags must never contain spaces"
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] FA6-B2: get_backlinks with nonexistent blockId or unlinked page", async () => {
      const harness = await HarnessClient.start();
      try {
        const { page } = await createTestSpaceAndPage(harness, "fa6b2");
        const missing = await harness.invoke("get_backlinks", { blockId: "nonexistent-target-999" });
        assert.deepEqual(missing, []);
        const unlinked = await harness.invoke("get_backlinks", { blockId: page.id });
        assert.deepEqual(unlinked, []);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] FA6-B3: Self-links, duplicate links, and backlink cleanup on update/delete/trash", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: pageA } = await createTestSpaceAndPage(harness, "fa6b3-a");
        const pageB = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-fa6b3-b", spaceId: space.id, type: "page", rank: "a2", content: { title: "B", text: "B" } })
        );

        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-self-fa6b3",
            spaceId: space.id,
            parentId: pageA.id,
            content: { text: `Self [[${pageA.id}|A]]` },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-dup-fa6b3",
            spaceId: space.id,
            parentId: pageB.id,
            content: { text: `Twice [[${pageA.id}|A]] and [[${pageA.id}|A]]` },
          })
        );

        const initial = await harness.invoke("get_backlinks", { blockId: pageA.id });
        assert.ok(initial.length >= 1);

        // Remove link from blk-dup-fa6b3 and trash pageA/self
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-dup-fa6b3", spaceId: space.id, parentId: pageB.id, content: { text: "No links left" } })
        );
        await harness.invoke("delete_block", { input: { id: "blk-self-fa6b3", permanent: false } });

        const afterCleanup = await harness.invoke("get_backlinks", { blockId: pageA.id });
        assert.equal(afterCleanup.length, 0);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] FA6-B4: Cross-space isolation for list_all_tags and trashed-page exclusion", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space: spaceA, page: activeA } = await createTestSpaceAndPage(harness, "fa6b4-a");
        const trashedA = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-fa6b4-trash", spaceId: spaceA.id, type: "page", rank: "a2", content: { title: "Trash A", text: "Trash A" } })
        );
        const { space: spaceB, page: activeB } = await createTestSpaceAndPage(harness, "fa6b4-b");

        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "t-a", spaceId: spaceA.id, parentId: activeA.id, content: { text: "#spaceA_only" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "t-a-trash", spaceId: spaceA.id, parentId: trashedA.id, content: { text: "#trashed_tag" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "t-b", spaceId: spaceB.id, parentId: activeB.id, content: { text: "#spaceB_only" } })
        );
        await harness.invoke("delete_block", { input: { id: trashedA.id, permanent: false } });

        const tagsA = await harness.invoke("list_all_tags", { spaceId: spaceA.id });
        const namesA = new Set(tagsA.map((t) => t.tag));
        assert.equal(namesA.has("spaceA_only"), true);
        assert.equal(namesA.has("spaceB_only"), false);
        assert.equal(namesA.has("trashed_tag"), false);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] FA6-B5: Dangling [[Nonexistent]] links, @Today/@2026-11-26 tokens & code exclusion", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa6b5");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-dangling-fa6b5",
            spaceId: space.id,
            parentId: page.id,
            content: { text: `Dangling [[Ghost|missing-target-id]], @Today, @2026-11-26, and \`[[not_a_link|${page.id}]]\`` },
          })
        );
        const selfBacklinks = await harness.invoke("get_backlinks", { blockId: page.id });
        assert.equal(
          selfBacklinks.some((b) => b.sourceBlockId === "blk-dangling-fa6b5"),
          false,
          "inline code link must not be indexed as a backlink"
        );
        const missingBacklinks = await harness.invoke("get_backlinks", { blockId: "missing-target-id" });
        assert.ok(Array.isArray(missingBacklinks));
      } finally {
        await harness.close();
      }
    });

    test("[FA6][CORE-PASS] FA6-B6: Wiki-link [[Target]], date @2026-11-26 & #parent/child Markdown roundtrip", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Link MD Roundtrip" } });
        const md = "# Notes\n\nSee [[Alpha Page]] on @2026-11-26 tagged #work/q4.";
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Links Roundtrip", markdownContent: md },
        });
        const exported = await harness.invoke("export_page_markdown", { pageId: imported.pageId });
        assert.match(exported.markdown, /\[\[Alpha Page\]\]/);
        assert.match(exported.markdown, /@2026-11-26/);
        assert.match(exported.markdown, /#work\/q4/);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA9 — Templates Library & Daily Note Template Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA9: Templates Boundaries", () => {
    test("[FA9][M2-CONTRACT] FA9-B1: Built-in template deletion guard", async () => {
      const harness = await HarnessClient.start();
      try {
        const templates = await harness.invoke("list_templates", {});
        const builtin = templates.find((t) => t.isBuiltin === true);
        assert.ok(builtin, "at least one built-in template must exist");

        await assert.rejects(
          () => harness.invoke("delete_template", { id: builtin.id }),
          (err) => err.status === 400
        );

        const after = await harness.invoke("list_templates", {});
        assert.equal(after.some((t) => t.id === builtin.id), true);
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] FA9-B2: delete_template & create_page_from_template with nonexistent/empty templateId", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Missing Tpl Space" } });
        const before = await harness.invoke("get_workspace_tree", {});

        await assert.rejects(
          () => harness.invoke("delete_template", { id: "missing-tpl-999" }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("create_page_from_template", { templateId: "", spaceId: space.id }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.invoke("create_page_from_template", { templateId: "missing-tpl-999", spaceId: space.id }),
          (err) => err.status === 400
        );

        const after = await harness.invoke("get_workspace_tree", {});
        assert.equal(after.blocks.length, before.blocks.length);
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] FA9-B3: create_template empty name/content & Unicode content boundaries", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Tpl Boundary Space" } });
        const emptyBody = readFixture("templates/empty_body.md");

        await assert.rejects(
          () =>
            harness.invoke("create_template", {
              payload: {
                spaceId: space.id,
                name: "   ",
                category: "Custom",
                icon: "📄",
                description: "Bad name",
                contentMarkdown: "# Valid",
              },
            }),
          (err) => err.status === 400
        );

        let emptyContentErr = null;
        let emptyCreated = null;
        try {
          emptyCreated = await harness.invoke("create_template", {
            payload: {
              spaceId: space.id,
              name: "Empty Body Template",
              category: "Custom",
              icon: "📄",
              description: "Empty body",
              contentMarkdown: emptyBody,
            },
          });
        } catch (err) {
          emptyContentErr = err;
        }
        if (emptyContentErr) {
          assert.equal(emptyContentErr.status, 400);
        } else {
          assert.equal(emptyCreated.contentMarkdown, "");
        }

        const unicodeTpl = await harness.invoke("create_template", {
          payload: {
            spaceId: space.id,
            name: "双语模板 🚀",
            category: "Custom",
            icon: "🧪",
            description: "Unicode test",
            contentMarkdown: "# {{title}}\n\n中文内容 👨‍👩‍👧‍👦",
          },
        });
        assert.equal(unicodeTpl.name, "双语模板 🚀");
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] FA9-B4: Cross-space & nonexistent target rejection on create_page_from_template", async () => {
      const harness = await HarnessClient.start();
      try {
        const spaceA = await harness.invoke("create_space", { input: { name: "Tpl Space A" } });
        const spaceB = await harness.invoke("create_space", { input: { name: "Tpl Space B" } });
        const folderB = await harness.invoke("create_folder", { input: { spaceId: spaceB.id, name: "Folder B" } });
        const before = await harness.invoke("get_workspace_tree", {});

        await assert.rejects(
          () =>
            harness.invoke("create_page_from_template", {
              templateId: "tpl-daily-note",
              spaceId: "missing-space-fa9b4",
            }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () =>
            harness.invoke("create_page_from_template", {
              templateId: "tpl-daily-note",
              spaceId: spaceA.id,
              folderId: folderB.id,
            }),
          (err) => err.status === 400
        );

        const after = await harness.invoke("get_workspace_tree", {});
        assert.equal(after.blocks.length, before.blocks.length);
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] FA9-B5: Custom template SQLite reopen persistence, folderId null & title override", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa9-"));
        h1 = await PersistentHarness.start({ dataDir });
        const space = await h1.invoke("create_space", { input: { name: "Reopen Tpl Space" } });
        const tpl = await h1.invoke("create_template", {
          payload: {
            spaceId: space.id,
            name: "Reopen Sprint",
            category: "Meetings",
            icon: "⚡",
            description: "Persisted across reopen",
            contentMarkdown: "# {{title}}\n\n- [ ] Persistent task",
          },
        });
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const list = await h2.invoke("list_templates", { spaceId: space.id });
        assert.equal(list.some((t) => t.id === tpl.id), true);

        const page = await h2.invoke("create_page_from_template", {
          templateId: tpl.id,
          spaceId: space.id,
          folderId: null,
          title: "Custom Override",
        });
        assert.equal(page.folderId, null);
        assert.equal(page.content?.title, "Custom Override");
        const children = await h2.invoke("get_page_blocks", { pageId: page.id });
        assert.ok(children.length > 0);
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA9][M2-CONTRACT] FA9-B6: Space-scoped template visibility isolation", async () => {
      const harness = await HarnessClient.start();
      try {
        const spaceA = await harness.invoke("create_space", { input: { name: "Private Tpl A" } });
        const spaceB = await harness.invoke("create_space", { input: { name: "Private Tpl B" } });
        const tplA = await harness.invoke("create_template", {
          payload: {
            spaceId: spaceA.id,
            name: "Space A Secret Template",
            category: "Custom",
            icon: "🔒",
            description: "Scoped to A",
            contentMarkdown: "# Secret A",
          },
        });

        const listB = await harness.invoke("list_templates", { spaceId: spaceB.id });
        assert.equal(listB.some((t) => t.id === tplA.id), false, "Space B must not see Space A scoped template");
        assert.equal(listB.some((t) => t.isBuiltin === true), true, "Built-in templates must still appear");
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA11 — FTS5 + Local Vector RAG Search & Agent MCP/REST Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA11: FTS5, RAG & MCP/REST Boundaries", () => {
    test("[FA11][CORE-PASS] FA11-B1: MCP auth guard rejects missing, wrong, and malformed Authorization headers", async () => {
      const harness = await HarnessClient.start();
      try {
        const tree = await harness.invoke("get_workspace_tree", {});
        const beforeBlocks = tree.blocks.length;
        const fromIdx = harness.getEventCount();

        const r1 = await harness.mcpRequest("/api/v1/tools/create_page", {
          method: "POST",
          useAuth: false,
          body: { spaceId: tree.spaces[0].id, title: "Unauth", markdownContent: "No token" },
        });
        assert.ok(r1.status === 401 || r1.status === 403);

        const r2 = await harness.mcpRequest("/api/v1/tools/create_page", {
          method: "POST",
          token: "xtc_wrong_token_000",
          body: { spaceId: tree.spaces[0].id, title: "Wrong Token", markdownContent: "Bad token" },
        });
        assert.ok(r2.status === 401 || r2.status === 403);

        const r3 = await harness.mcpRequest("/mcp", {
          method: "POST",
          headers: { Authorization: "Basic dXNlcjpwYXNz" },
          body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        });
        assert.ok(r3.status === 401 || r3.status === 403);

        const after = await harness.invoke("get_workspace_tree", {});
        assert.equal(after.blocks.length, beforeBlocks);
        await assert.rejects(() => harness.waitForEvent("db:blocks-changed", () => true, 150, { fromIndex: fromIdx }));
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] FA11-B2: Malformed JSON-RPC & invalid JSON body on POST /mcp", async () => {
      const harness = await HarnessClient.start();
      try {
        const badJson = await harness.mcpRequest("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{malformed",
        });
        assert.equal(badJson.status, 400);

        const emptyObj = await harness.mcpRequest("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        assert.ok(
          emptyObj.status === 400 || emptyObj.status === 202 || Boolean(emptyObj.json?.error),
          `Unexpected MCP response for {}: status=${emptyObj.status} text=${emptyObj.text}`
        );

        const okAfter = await harness.mcpRequest("/mcp", {
          method: "POST",
          body: { jsonrpc: "2.0", id: 99, method: "tools/list", params: {} },
        });
        assert.equal(okAfter.status, 200);
        assert.ok(Array.isArray(okAfter.json?.result?.tools));
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] FA11-B3: Unknown MCP JSON-RPC method, unknown tool name & unknown REST tool route", async () => {
      const harness = await HarnessClient.start();
      try {
        const badMethod = await harness.mcpRequest("/mcp", {
          method: "POST",
          body: { jsonrpc: "2.0", id: 1, method: "bogus/method", params: {} },
        });
        assert.ok(badMethod.status >= 400 || Boolean(badMethod.json?.error), `badMethod=${badMethod.text}`);

        const badTool = await harness.mcpRequest("/mcp", {
          method: "POST",
          body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nonexistent_tool", arguments: {} } },
        });
        assert.ok(badTool.status >= 400 || Boolean(badTool.json?.error) || badTool.json?.result?.isError === true);

        const badRest = await harness.mcpRequest("/api/v1/tools/nonexistent_tool", {
          method: "POST",
          body: {},
        });
        assert.ok(badRest.status === 400 || badRest.status === 404, `badRest status=${badRest.status}`);

        const validCheck = await harness.mcpRequest("/mcp", {
          method: "POST",
          body: { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
        });
        assert.equal(validCheck.status, 200);
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] FA11-B4: update_agent_auth_config token rotation & persistence across reopen", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa11-"));
        h1 = await PersistentHarness.start({ dataDir });
        const oldToken = h1.mcpToken;
        const rotated = await h1.invoke("update_agent_auth_config", { input: { rotateToken: true } });
        const newToken = rotated.apiToken;
        assert.ok(newToken && newToken !== oldToken, "rotated token must differ from initial token");

        const oldAttempt = await h1.mcpRequest("/api/v1/workspace", { token: oldToken });
        assert.equal(oldAttempt.status, 401);
        const newAttempt = await h1.mcpRequest("/api/v1/workspace", { token: newToken });
        assert.equal(newAttempt.status, 200);

        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        assert.equal(h2.mcpToken, newToken);
        const oldAfterRestart = await h2.mcpRequest("/api/v1/workspace", { token: oldToken });
        assert.equal(oldAfterRestart.status, 401);
        const newAfterRestart = await h2.mcpRequest("/api/v1/workspace", { token: newToken });
        assert.equal(newAfterRestart.status, 200);
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA11][CORE-PASS] FA11-B5: FTS5 (search_blocks) & Hybrid RAG (semantic_search_blocks) boundary queries", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa11b5");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-zh-fa11b5",
            spaceId: space.id,
            parentId: page.id,
            content: { text: "本地向量检索与全文搜索测试" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-trash-fa11b5",
            spaceId: space.id,
            parentId: page.id,
            content: { text: "TrashedSecretPhrase987" },
            isDeleted: true,
          })
        );

        const invalidInputs = JSON.parse(readFixture("payloads/invalid_inputs.json"));
        for (const q of invalidInputs.ftsInjectionQueries) {
          const rFts = await harness.invoke("search_blocks", { input: { query: q, spaceId: space.id, limit: 10 } });
          assert.ok(Array.isArray(rFts.hits));
          const rSem = await harness.invoke("semantic_search_blocks", {
            input: { query: q, spaceId: space.id, limit: 10, mode: "hybrid" },
          });
          assert.ok(Array.isArray(rSem.hits));
        }

        const zhHit = await harness.invoke("search_blocks", { input: { query: "向量检索", spaceId: space.id, limit: 10 } });
        assert.ok(zhHit.hits.some((h) => h.blockId === "blk-zh-fa11b5"));

        const trashedHit = await harness.invoke("search_blocks", {
          input: { query: "TrashedSecretPhrase987", spaceId: space.id, limit: 10 },
        });
        assert.equal(trashedHit.hits.some((h) => h.blockId === "blk-trash-fa11b5"), false);

        const limZero = await harness.invoke("search_blocks", { input: { query: "向量", spaceId: space.id, limit: 0 } });
        assert.ok(Array.isArray(limZero.hits));
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] FA11-B6: MCP create_page invalid parent_id rejection vs large payload SSE sync", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "MCP Boundary Space" } });
        const badRes = await harness.mcpRequest("/api/v1/tools/create_page", {
          method: "POST",
          body: { parent_id: "missing-parent-fa11b6", title: "Orphan", markdown_content: "Nope" },
        });
        assert.ok(badRes.status >= 400, `Expected 400/404 for missing parent_id, got ${badRes.status}`);

        const largeText = readFixture("payloads/oversize_block.txt").slice(0, 100 * 1024);
        const fromIdx = harness.getEventCount();
        const okRes = await harness.mcpRequest("/api/v1/tools/create_page", {
          method: "POST",
          body: { parent_id: space.id, title: "Large MCP Page", markdown_content: largeText },
        });
        assert.ok(okRes.status === 200 || okRes.status === 201, okRes.text);
        const pageId = okRes.json?.data?.page_id || okRes.json?.data?.id;
        assert.ok(pageId);

        const evt = await harness.waitForEvent(
          "db:blocks-changed",
          (p) => Array.isArray(p?.affectedPageIds) && p.affectedPageIds.includes(pageId),
          5000,
          { fromIndex: fromIdx }
        );
        assert.equal(evt.event, "db:blocks-changed");
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA12 — Export / Import & Local Asset Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA12: Export, Import & TextBundle Boundaries", () => {
    test("[FA12][M2-CONTRACT] FA12-B1: export_page_textbundle path traversal & invalid targetDir guard", async () => {
      const harness = await HarnessClient.start();
      let tempDir = null;
      try {
        tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-tb-b1-"));
        const { page } = await createTestSpaceAndPage(harness, "fa12b1");
        const dummyFile = path.join(tempDir, "not-a-dir.txt");
        fs.writeFileSync(dummyFile, "file", "utf8");

        for (const badDir of ["", `${tempDir}/../escape`, dummyFile]) {
          await assert.rejects(
            () => harness.invoke("export_page_textbundle", { pageId: page.id, targetDir: badDir }),
            (err) => err.status === 400,
            `Expected 400 for targetDir=${JSON.stringify(badDir)}`
          );
        }
      } finally {
        if (tempDir) {
          await fsp.rm(path.join(path.dirname(tempDir), "escape"), { recursive: true, force: true }).catch(() => {});
          await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] FA12-B2: export_page_html & export_page_textbundle with nonexistent/empty pageId", async () => {
      const harness = await HarnessClient.start();
      const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-tb-b2-"));
      try {
        for (const badPageId of ["missing-page-404", ""]) {
          await assert.rejects(
            () => harness.invoke("export_page_html", { pageId: badPageId }),
            (err) => err.status === 400
          );
          await assert.rejects(
            () => harness.invoke("export_page_textbundle", { pageId: badPageId, targetDir: tempDir }),
            (err) => err.status === 400
          );
        }
        assert.equal(fs.readdirSync(tempDir).length, 0, "no partial textbundle directory should be created");
      } finally {
        await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        await harness.close();
      }
    });

    test("[FA12][CORE-PASS] FA12-B3: export_page_markdown nonexistent pageId & import_markdown_page invalid spaceId", async () => {
      const harness = await HarnessClient.start();
      try {
        await assert.rejects(
          () => harness.invoke("export_page_markdown", { pageId: "missing-page-md" }),
          (err) => err.status === 400
        );
        await assert.rejects(
          () =>
            harness.invoke("import_markdown_page", {
              input: { spaceId: "missing-space-md", title: "Bad", markdownContent: "# Hi" },
            }),
          (err) => err.status === 400
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA12][CORE-PASS] FA12-B4: Malformed & edge-case Markdown import/export roundtrip (edge_cases_malformed.md)", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Malformed MD Space" } });
        const md = readFixture("markdown/edge_cases_malformed.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Malformed Edge", markdownContent: md },
        });
        assert.ok(imported.pageId);
        const exported = await harness.invoke("export_page_markdown", { pageId: imported.pageId });
        assert.match(exported.markdown, /边界测试/);
        assert.match(exported.markdown, /Level 7 deep nesting/);
        assert.match(exported.markdown, /still valid input without crash/);
      } finally {
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] FA12-B5: export_page_html XSS sanitization / HTML escaping", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "XSS Space" } });
        const md = readFixture("markdown/edge_cases_malformed.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: '<script>alert("title_xss")</script>', markdownContent: md },
        });
        const html = await harness.invoke("export_page_html", { pageId: imported.pageId });
        assert.doesNotMatch(html.content, /<script>alert\(/i, "raw <script> tag must be escaped");
        assert.doesNotMatch(html.content, /<img\s+src=x\s+onerror=/i, "raw <img onerror=...> must be escaped");
        assert.match(html.content, /&lt;script&gt;/i, "XSS payload should appear HTML-escaped");
      } finally {
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] FA12-B6: export_page_textbundle asset packaging (pixel_1x1.png) byte-identical verification", async () => {
      const harness = await HarnessClient.start();
      const tempOut = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-tb-b6-"));
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "fa12b6");
        const pngBuf = readFixtureBuffer("assets/pixel_1x1.png");
        const asset = await harness.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "pixel_1x1.png",
          mimeType: "image/png",
          base64Data: pngBuf.toString("base64"),
        });
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "img-fa12b6",
            spaceId: space.id,
            parentId: page.id,
            type: "image",
            rank: "a1",
            content: { text: "Pixel", url: `asset://${asset.id}` },
            style: { assetId: asset.id, fileName: "pixel_1x1.png", fileMime: "image/png", fileSize: pngBuf.length },
          })
        );

        const bundleDir = await harness.invoke("export_page_textbundle", {
          pageId: page.id,
          targetDir: tempOut,
        });
        const info = JSON.parse(fs.readFileSync(path.join(bundleDir, "info.json"), "utf8"));
        assert.equal(info.version, 2);
        const assetsSubdir = path.join(bundleDir, "assets");
        const bundledFiles = fs.readdirSync(assetsSubdir);
        assert.ok(bundledFiles.length > 0, "TextBundle assets/ must package attached local asset");
        const matched = bundledFiles.some((f) => fs.readFileSync(path.join(assetsSubdir, f)).equals(pngBuf));
        assert.equal(matched, true, "Bundled PNG must match source fixture byte-for-byte");
      } finally {
        await fsp.rm(tempOut, { recursive: true, force: true }).catch(() => {});
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA14 — Persisted App Settings & Menu Event Boundaries (6 tests)
  // --------------------------------------------------------------------------
  describe("FA14: App Settings & Menu Boundaries", () => {
    test("[FA14][M2-CONTRACT] FA14-B1: Reject invalid enum values on update_app_settings", async () => {
      const harness = await HarnessClient.start();
      try {
        const baseline = await harness.invoke("get_app_settings", {});
        const invalidInputs = JSON.parse(readFixture("payloads/invalid_inputs.json"));

        for (const item of invalidInputs.invalidSettingsEnums) {
          await assert.rejects(
            () =>
              harness.invoke("update_app_settings", {
                settings: { ...baseline, [item.field]: item.value },
              }),
            (err) => err.status === 400,
            `Expected 400 for invalid ${item.field}=${item.value}`
          );
        }

        const reread = await harness.invoke("get_app_settings", {});
        assert.equal(reread.theme, baseline.theme);
        assert.equal(reread.defaultFont, baseline.defaultFont);
        assert.equal(reread.completedTaskStyle, baseline.completedTaskStyle);
        assert.equal(reread.blockSpacing, baseline.blockSpacing);
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] FA14-B2: Reject malformed/missing settings payload on update_app_settings", async () => {
      const harness = await HarnessClient.start();
      try {
        const baseline = await harness.invoke("get_app_settings", {});
        for (const badArgs of [{}, { settings: null }, { settings: "bad" }]) {
          await assert.rejects(
            () => harness.invoke("update_app_settings", badArgs),
            (err) => err.status === 400
          );
        }
        const reread = await harness.invoke("get_app_settings", {});
        assert.equal(reread.theme, baseline.theme);
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] FA14-B3: Optional dailyNoteTemplateId boundary (null vs valid vs nonexistent ID)", async () => {
      const harness = await HarnessClient.start();
      try {
        const baseline = await harness.invoke("get_app_settings", {});
        await harness.invoke("update_app_settings", { settings: { ...baseline, dailyNoteTemplateId: "tpl-daily-note" } });
        assert.equal((await harness.invoke("get_app_settings", {})).dailyNoteTemplateId, "tpl-daily-note");

        await harness.invoke("update_app_settings", { settings: { ...baseline, dailyNoteTemplateId: null } });
        assert.equal((await harness.invoke("get_app_settings", {})).dailyNoteTemplateId, null);

        let err = null;
        try {
          await harness.invoke("update_app_settings", {
            settings: { ...baseline, dailyNoteTemplateId: "tpl-nonexistent-999" },
          });
        } catch (e) {
          err = e;
        }
        if (err) {
          assert.equal(err.status, 400);
        } else {
          const check = await harness.invoke("get_app_settings", {});
          assert.ok(
            check.dailyNoteTemplateId === "tpl-nonexistent-999" || check.dailyNoteTemplateId === null,
            `unexpected dailyNoteTemplateId: ${JSON.stringify(check.dailyNoteTemplateId)}`
          );
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] FA14-B4: App settings persistence across SQLite reopen", async () => {
      let dataDir = null;
      let h1 = null;
      let h2 = null;
      try {
        dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-reopen-fa14-"));
        h1 = await PersistentHarness.start({ dataDir });
        const baseline = await h1.invoke("get_app_settings", {});
        const updated = await h1.invoke("update_app_settings", {
          settings: {
            ...baseline,
            theme: "dark",
            defaultFont: "mono",
            defaultPageWidth: "wide",
            isSidebarOpen: false,
            isInspectorOpen: false,
            showShortcutHints: false,
          },
        });
        await h1.close({ removeDir: false });
        h1 = null;

        h2 = await PersistentHarness.start({ dataDir });
        const reloaded = await h2.invoke("get_app_settings", {});
        assert.equal(reloaded.theme, updated.theme);
        assert.equal(reloaded.defaultFont, "mono");
        assert.equal(reloaded.defaultPageWidth, "wide");
        assert.equal(reloaded.isSidebarOpen, false);
        assert.equal(reloaded.isInspectorOpen, false);
        assert.equal(reloaded.showShortcutHints, false);
      } finally {
        if (h1) await h1.close({ removeDir: false });
        if (h2) await h2.close({ removeDir: false });
        if (dataDir) await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
      }
    });

    test("[FA14][M2-CONTRACT] FA14-B5: Sequential update_app_settings overwrites & monotonic updatedAt", async () => {
      const harness = await HarnessClient.start();
      try {
        let cur = await harness.invoke("get_app_settings", {});
        const sequence = ["light", "dark", "system", "dark", "light"];
        for (const theme of sequence) {
          const prevUpdatedAt = cur.updatedAt;
          cur = await harness.invoke("update_app_settings", { settings: { ...cur, theme } });
          assert.equal(cur.theme, theme);
          assert.ok(cur.updatedAt >= prevUpdatedAt);
        }
        const finalRead = await harness.invoke("get_app_settings", {});
        assert.equal(finalRead.theme, "light");
      } finally {
        await harness.close();
      }
    });

    test("[FA14][CORE-PASS] FA14-B6: /__e2e_emit_menu negative empty action & app.settings / help.shortcuts SSE frame", async () => {
      const harness = await HarnessClient.start();
      try {
        await assert.rejects(
          () => harness.emitMenu(""),
          (err) => err.status === 400
        );
        await assert.rejects(
          () => harness.emitMenu("   "),
          (err) => err.status === 400
        );

        for (const action of ["app.settings", "help.shortcuts"]) {
          const fromIdx = harness.getEventCount();
          const ack = await harness.emitMenu(action);
          assert.equal(ack.ok, true);
          assert.equal(ack.action, action);

          const evt = await harness.waitForEvent(
            "menu:action",
            (p) => p?.action === action,
            5000,
            { fromIndex: fromIdx }
          );
          assert.deepEqual(evt.payload, { action });
        }
      } finally {
        await harness.close();
      }
    });
  });
});
