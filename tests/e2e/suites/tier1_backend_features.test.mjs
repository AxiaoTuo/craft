import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { HarnessClient } from "../lib/harness_client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, "../fixtures");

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
    input: {
      id,
      spaceId,
      parentId,
      folderId,
      type,
      rank,
      content,
      style,
      isDeleted,
    },
  };
}

async function createTestSpaceAndPage(harness, suffix = "test") {
  const space = await harness.invoke("create_space", {
    input: { name: `Space ${suffix}`, badge: "TS", roleLabel: "E2E" },
  });
  const pageId = `page-${suffix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const page = await harness.invoke(
    "upsert_block",
    makeBlockInput({
      id: pageId,
      spaceId: space.id,
      parentId: null,
      folderId: null,
      type: "page",
      rank: "a1",
      content: { title: `Page ${suffix}`, text: `Page ${suffix}`, icon: "📄" },
      style: { hierarchy: "title", listStyle: "none", decoration: "none", align: "left", color: "default" },
    })
  );
  return { space, page };
}

describe("Tier 1 Backend Features", () => {
  // --------------------------------------------------------------------------
  // FA1 — Spaces, Folders & Unsorted Root Docs (6 tests)
  // --------------------------------------------------------------------------
  describe("FA1: Spaces, Folders & Unsorted Root Docs", () => {
    test("[FA1][CORE-PASS] T1-B01: Seeded workspace tree contains spaces, folders, and blocks", async () => {
      const harness = await HarnessClient.start();
      try {
        const tree = await harness.invoke("get_workspace_tree", {});
        assert.ok(Array.isArray(tree.spaces) && tree.spaces.length > 0, "spaces must be non-empty");
        assert.ok(Array.isArray(tree.folders) && tree.folders.length > 0, "folders must be non-empty");
        assert.ok(Array.isArray(tree.blocks) && tree.blocks.length > 0, "blocks must be non-empty");
        assert.equal(tree.dbPath, harness.dbPath);
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] T1-B02: Create new Space and verify persistence in workspace tree", async () => {
      const harness = await HarnessClient.start();
      try {
        const created = await harness.invoke("create_space", {
          input: { name: "E2E Lab", badge: "EL", roleLabel: "Testing" },
        });
        assert.ok(created.id && typeof created.id === "string");
        assert.equal(created.name, "E2E Lab");
        assert.equal(created.badge, "EL");
        assert.equal(created.roleLabel, "Testing");

        const tree = await harness.invoke("get_workspace_tree", {});
        const found = tree.spaces.find((s) => s.id === created.id);
        assert.ok(found, "Created space must persist in get_workspace_tree");
        assert.equal(found.name, "E2E Lab");
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] T1-B03: Create nested Folder hierarchy (root + child folder)", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Folder Space" } });
        const rootFolder = await harness.invoke("create_folder", {
          input: { spaceId: space.id, name: "Root Folder", icon: "Folder", accentColor: "#0087FF" },
        });
        assert.equal(rootFolder.spaceId, space.id);
        assert.equal(rootFolder.parentId, null);

        const childFolder = await harness.invoke("create_folder", {
          input: {
            spaceId: space.id,
            name: "Child Folder",
            parentId: rootFolder.id,
            icon: "Layers",
            accentColor: "#10B981",
          },
        });
        assert.equal(childFolder.parentId, rootFolder.id);

        const tree = await harness.invoke("get_workspace_tree", {});
        const persistedChild = tree.folders.find((f) => f.id === childFolder.id);
        assert.ok(persistedChild);
        assert.equal(persistedChild.parentId, rootFolder.id);
        assert.equal(persistedChild.spaceId, space.id);
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] T1-B04: Rename and update Folder metadata (name, icon, accentColor)", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Update Folder Space" } });
        const folder = await harness.invoke("create_folder", {
          input: { spaceId: space.id, name: "Original Name", icon: "Folder", accentColor: "#0087FF" },
        });

        const updated = await harness.invoke("update_folder", {
          input: {
            id: folder.id,
            name: "Renamed Folder",
            icon: "Layers",
            accentColor: "#10B981",
          },
        });
        assert.equal(updated.name, "Renamed Folder");
        assert.equal(updated.icon, "Layers");
        assert.equal(updated.accentColor, "#10B981");

        const tree = await harness.invoke("get_workspace_tree", {});
        const persisted = tree.folders.find((f) => f.id === folder.id);
        assert.equal(persisted?.name, "Renamed Folder");
        assert.equal(persisted?.icon, "Layers");
        assert.equal(persisted?.accentColor, "#10B981");
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] T1-B05: Move page between Folder and Unsorted (folderId: null)", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Unsorted Space" } });
        const folder = await harness.invoke("create_folder", {
          input: { spaceId: space.id, name: "Inbox Folder" },
        });
        const imported = await harness.invoke("import_markdown_page", {
          input: {
            spaceId: space.id,
            folderId: folder.id,
            title: "Movable Page",
            markdownContent: "# Movable Page\n\nBody text",
          },
        });

        const movedToUnsorted = await harness.invoke("move_page_to_folder", {
          input: { pageId: imported.pageId, folderId: null },
        });
        assert.equal(movedToUnsorted.folderId, null);

        const tree1 = await harness.invoke("get_workspace_tree", {});
        const p1 = tree1.blocks.find((b) => b.id === imported.pageId);
        assert.equal(p1?.folderId, null);

        const movedBack = await harness.invoke("move_page_to_folder", {
          input: { pageId: imported.pageId, folderId: folder.id },
        });
        assert.equal(movedBack.folderId, folder.id);
      } finally {
        await harness.close();
      }
    });

    test("[FA1][CORE-PASS] T1-B06: Delete Folder cleans up folder entry without corrupting space", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Delete Folder Space" } });
        const folder = await harness.invoke("create_folder", {
          input: { spaceId: space.id, name: "Temp Folder" },
        });
        const deletedCount = await harness.invoke("delete_folder", {
          input: { id: folder.id },
        });
        assert.ok(typeof deletedCount === "number" && deletedCount >= 1);

        const tree = await harness.invoke("get_workspace_tree", {});
        assert.equal(tree.folders.some((f) => f.id === folder.id), false);
        assert.equal(tree.spaces.some((s) => s.id === space.id), true);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA2 — Pages, Cards, Nesting & Trash Read-Only Guards (6 tests)
  // --------------------------------------------------------------------------
  describe("FA2: Pages, Cards, Nesting & Trash Read-Only Guards", () => {
    test("[FA2][CORE-PASS] T1-B07: Create root Page via upsert_block and retrieve via get_workspace_tree", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Page Space" } });
        const page = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "page-root-t1b07",
            spaceId: space.id,
            parentId: null,
            folderId: null,
            type: "page",
            rank: "a1",
            content: { title: "Architecture Overview", text: "Architecture Overview", icon: "📘" },
            style: {
              hierarchy: "title",
              listStyle: "none",
              decoration: "none",
              align: "left",
              color: "default",
              pageStyle: { backdrop: "sage", fontFamily: "serif", pageWidth: "wide" },
            },
          })
        );
        assert.equal(page.id, "page-root-t1b07");
        assert.equal(page.type, "page");
        assert.equal(page.isDeleted, false);

        const tree = await harness.invoke("get_workspace_tree", {});
        const found = tree.blocks.find((b) => b.id === "page-root-t1b07");
        assert.ok(found);
        assert.equal(found.content?.title, "Architecture Overview");
        assert.equal(found.content?.icon, "📘");
        assert.equal(found.style?.pageStyle?.backdrop, "sage");
      } finally {
        await harness.close();
      }
    });

    test("[FA2][CORE-PASS] T1-B08: Create nested Card inside a Page with child blocks", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b08");
        const card = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "card-t1b08",
            spaceId: space.id,
            parentId: page.id,
            type: "card",
            rank: "a1",
            content: { title: "Sprint Card", text: "Sprint Card", subtitle: "Nested card details" },
            style: {
              hierarchy: "strong",
              listStyle: "none",
              decoration: "block",
              align: "left",
              color: "blue",
              cardLayout: "wide",
            },
          })
        );
        const child = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "card-child-t1b08",
            spaceId: space.id,
            parentId: card.id,
            type: "text",
            rank: "a1",
            content: { text: "Inside nested card" },
          })
        );
        assert.equal(child.parentId, card.id);

        const cardBlocks = await harness.invoke("get_page_blocks", { pageId: card.id });
        assert.equal(cardBlocks.length, 1);
        assert.equal(cardBlocks[0].id, child.id);
        assert.equal(cardBlocks[0].content?.text, "Inside nested card");
      } finally {
        await harness.close();
      }
    });

    test("[FA2][CORE-PASS] T1-B09: Multi-level Page -> Subpage -> Card nesting and get_page_blocks isolation", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b09");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "subpage-t1b09",
            spaceId: space.id,
            parentId: page.id,
            type: "page",
            rank: "a1",
            content: { title: "Subpage", text: "Subpage" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "card-in-sub-t1b09",
            spaceId: space.id,
            parentId: "subpage-t1b09",
            type: "card",
            rank: "a1",
            content: { title: "Nested Card", text: "Nested Card" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "leaf-text-t1b09",
            spaceId: space.id,
            parentId: "card-in-sub-t1b09",
            type: "text",
            rank: "a1",
            content: { text: "Leaf content" },
          })
        );

        const rootChildren = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.deepEqual(
          rootChildren.map((b) => b.id),
          ["subpage-t1b09"]
        );

        const subChildren = await harness.invoke("get_page_blocks", { pageId: "subpage-t1b09" });
        assert.deepEqual(
          subChildren.map((b) => b.id),
          ["card-in-sub-t1b09"]
        );

        const cardChildren = await harness.invoke("get_page_blocks", { pageId: "card-in-sub-t1b09" });
        assert.deepEqual(
          cardChildren.map((b) => b.id),
          ["leaf-text-t1b09"]
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA2][CORE-PASS] T1-B10: Soft-delete Page subtree moves page and children to Trash (isDeleted: true)", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b10");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "child-t1b10",
            spaceId: space.id,
            parentId: page.id,
            type: "text",
            rank: "a1",
            content: { text: "Trashed child" },
          })
        );

        const affected = await harness.invoke("delete_block", {
          input: { id: page.id, permanent: false },
        });
        assert.ok(affected >= 2);

        const tree = await harness.invoke("get_workspace_tree", {});
        const trashedPage = tree.blocks.find((b) => b.id === page.id);
        const trashedChild = tree.blocks.find((b) => b.id === "child-t1b10");
        assert.equal(trashedPage?.isDeleted, true);
        assert.equal(trashedChild?.isDeleted, true);
      } finally {
        await harness.close();
      }
    });

    test("[FA2][CORE-PASS] T1-B11: Restore soft-deleted Page via MCP restore and purge Trash via empty_trash", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: page1 } = await createTestSpaceAndPage(harness, "t1b11-a");
        const page2 = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "page-t1b11-b",
            spaceId: space.id,
            parentId: null,
            type: "page",
            rank: "a2",
            content: { title: "Purge Target", text: "Purge Target" },
          })
        );

        await harness.invoke("delete_block", { input: { id: page1.id, permanent: false } });
        await harness.invoke("delete_block", { input: { id: page2.id, permanent: false } });

        const restoreRes = await harness.mcpRequest("/api/v1/tools/delete_page_or_block", {
          method: "POST",
          body: { id: page1.id, restore: true },
        });
        assert.ok(restoreRes.status === 200 || restoreRes.status === 201, `restore failed: ${restoreRes.text}`);

        const purged = await harness.invoke("empty_trash", { input: { spaceId: space.id } });
        assert.ok(typeof purged === "number" && purged >= 1);

        const tree = await harness.invoke("get_workspace_tree", {});
        const p1 = tree.blocks.find((b) => b.id === page1.id);
        const p2 = tree.blocks.find((b) => b.id === page2.id);
        assert.equal(p1?.isDeleted, false);
        assert.equal(p2, undefined);
      } finally {
        await harness.close();
      }
    });

    test("[FA2][M2-CONTRACT] T1-B12: Trashed page enforces read-only guard while preserving metadata", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b12");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "child-t1b12",
            spaceId: space.id,
            parentId: page.id,
            type: "text",
            rank: "a1",
            content: { text: "Immutable trashed content" },
          })
        );
        await harness.invoke("delete_block", { input: { id: page.id, permanent: false } });

        await assert.rejects(
          () =>
            harness.invoke(
              "upsert_block",
              makeBlockInput({
                id: "child-t1b12",
                spaceId: space.id,
                parentId: page.id,
                type: "text",
                rank: "a1",
                content: { text: "Mutated while trashed" },
              })
            ),
          (err) => err.status === 400
        );

        const tree = await harness.invoke("get_workspace_tree", {});
        const preserved = tree.blocks.find((b) => b.id === "child-t1b12");
        assert.equal(preserved?.isDeleted, true);
        assert.equal(preserved?.content?.text, "Immutable trashed content");
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA3 — Core Block CRUD, Text Styles & Fractional Ordering (6 tests)
  // --------------------------------------------------------------------------
  describe("FA3: Core Block CRUD, Text Styles & Fractional Ordering", () => {
    test("[FA3][CORE-PASS] T1-B13: Upsert all core text styles (title, subtitle, heading, strong, body, caption)", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b13");
        const hierarchies = ["title", "subtitle", "heading", "strong", "body", "caption"];
        for (let i = 0; i < hierarchies.length; i++) {
          const h = hierarchies[i];
          await harness.invoke(
            "upsert_block",
            makeBlockInput({
              id: `blk-style-${h}`,
              spaceId: space.id,
              parentId: page.id,
              type: h === "heading" || h === "title" || h === "subtitle" ? "heading" : "text",
              rank: `a${i + 1}`,
              content: { text: `Sample ${h}` },
              style: { hierarchy: h, listStyle: "none", decoration: "none", align: "left", color: "default" },
            })
          );
        }

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.equal(blocks.length, hierarchies.length);
        for (let i = 0; i < hierarchies.length; i++) {
          assert.equal(blocks[i].style?.hierarchy, hierarchies[i]);
          assert.equal(blocks[i].content?.text, `Sample ${hierarchies[i]}`);
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] T1-B14: Upsert list, quote/focus, callout, code, and divider blocks", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b14");
        const specs = [
          { id: "b-bullet", type: "bullet", rank: "a1", content: { text: "Bullet" }, style: { listStyle: "bullet" } },
          { id: "b-num", type: "numbered", rank: "a2", content: { text: "Numbered" }, style: { listStyle: "numbered" } },
          { id: "b-quote", type: "quote", rank: "a3", content: { text: "Quote" }, style: { decoration: "focus" } },
          { id: "b-callout", type: "callout", rank: "a4", content: { text: "Callout" }, style: { decoration: "block", color: "amber" } },
          { id: "b-code", type: "code", rank: "a5", content: { text: "fn main() {}", language: "rust" }, style: { fontFamily: "mono" } },
          { id: "b-div", type: "divider", rank: "a6", content: { text: "" }, style: { lineWeight: "regular" } },
        ];
        for (const s of specs) {
          await harness.invoke("upsert_block", makeBlockInput({ ...s, spaceId: space.id, parentId: page.id }));
        }

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.equal(blocks.length, 6);
        assert.equal(blocks.find((b) => b.id === "b-quote")?.style?.decoration, "focus");
        assert.equal(blocks.find((b) => b.id === "b-callout")?.style?.decoration, "block");
        assert.equal(blocks.find((b) => b.id === "b-code")?.content?.language, "rust");
        assert.equal(blocks.find((b) => b.id === "b-div")?.type, "divider");
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] T1-B15: Update existing block content and style in-place via upsert_block", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b15");
        const first = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-inplace-t1b15",
            spaceId: space.id,
            parentId: page.id,
            content: { text: "Draft 1" },
            style: { color: "default", align: "left" },
          })
        );
        await new Promise((r) => setTimeout(r, 10));
        const second = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-inplace-t1b15",
            spaceId: space.id,
            parentId: page.id,
            content: { text: "Draft 2 Final" },
            style: { color: "purple", align: "center" },
          })
        );

        assert.equal(second.content?.text, "Draft 2 Final");
        assert.equal(second.style?.color, "purple");
        assert.ok(second.updatedAt >= first.updatedAt);

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.equal(blocks.length, 1);
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] T1-B16: Fractional rank ordering preserved by get_page_blocks", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b16");
        const ranks = ["a3", "a1", "a2", "a1V"];
        for (const rank of ranks) {
          await harness.invoke(
            "upsert_block",
            makeBlockInput({
              id: `blk-${rank}`,
              spaceId: space.id,
              parentId: page.id,
              rank,
              content: { text: rank },
            })
          );
        }

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        assert.deepEqual(
          blocks.map((b) => b.rank),
          ["a1", "a1V", "a2", "a3"]
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] T1-B17: move_block reorders within page and reparents across pages", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: pageA } = await createTestSpaceAndPage(harness, "t1b17-a");
        const pageB = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "page-t1b17-b",
            spaceId: space.id,
            parentId: null,
            type: "page",
            rank: "a2",
            content: { title: "Page B", text: "Page B" },
          })
        );

        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-move-1", spaceId: space.id, parentId: pageA.id, rank: "a1", content: { text: "M1" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-stay-b1", spaceId: space.id, parentId: pageB.id, rank: "a2", content: { text: "B1" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-stay-b2", spaceId: space.id, parentId: pageB.id, rank: "a4", content: { text: "B2" } })
        );

        // Reparent across pages with explicit newRank (valid Base-62, no trailing '0')
        const moved = await harness.invoke("move_block", {
          input: { id: "blk-move-1", parentId: pageB.id, newRank: "a1" },
        });
        assert.equal(moved.parentId, pageB.id);
        assert.equal(moved.rank, "a1");

        const blocksA = await harness.invoke("get_page_blocks", { pageId: pageA.id });
        assert.equal(blocksA.length, 0);

        const blocksBAfterReparent = await harness.invoke("get_page_blocks", { pageId: pageB.id });
        assert.deepEqual(
          blocksBAfterReparent.map((b) => b.id),
          ["blk-move-1", "blk-stay-b1", "blk-stay-b2"]
        );

        // Within-page reordering: move blk-move-1 between blk-stay-b1 ("a2") and blk-stay-b2 ("a4") using prevRank/nextRank
        const reorderedMid = await harness.invoke("move_block", {
          input: { id: "blk-move-1", parentId: pageB.id, prevRank: "a2", nextRank: "a4" },
        });
        assert.equal(reorderedMid.parentId, pageB.id);
        assert.ok(reorderedMid.rank > "a2" && reorderedMid.rank < "a4", `expected rank in (a2, a4), got ${reorderedMid.rank}`);

        const blocksBAfterMid = await harness.invoke("get_page_blocks", { pageId: pageB.id });
        assert.deepEqual(
          blocksBAfterMid.map((b) => b.id),
          ["blk-stay-b1", "blk-move-1", "blk-stay-b2"]
        );

        // Within-page reordering: move blk-stay-b2 to the top before blk-stay-b1 ("a2") using nextRank
        const reorderedTop = await harness.invoke("move_block", {
          input: { id: "blk-stay-b2", parentId: pageB.id, nextRank: "a2" },
        });
        assert.ok(reorderedTop.rank < "a2", `expected rank < a2, got ${reorderedTop.rank}`);

        const blocksBAfterTop = await harness.invoke("get_page_blocks", { pageId: pageB.id });
        assert.deepEqual(
          blocksBAfterTop.map((b) => b.id),
          ["blk-stay-b2", "blk-stay-b1", "blk-move-1"]
        );
      } finally {
        await harness.close();
      }
    });

    test("[FA3][CORE-PASS] T1-B18: Permanent delete_block removes block and nested children", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b18");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "parent-t1b18", spaceId: space.id, parentId: page.id, type: "toggle", rank: "a1", content: { text: "Toggle" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "child-t1b18", spaceId: space.id, parentId: "parent-t1b18", type: "text", rank: "a1", content: { text: "Child" } })
        );

        const count = await harness.invoke("delete_block", { input: { id: "parent-t1b18", permanent: true } });
        assert.ok(count >= 2);

        const tree = await harness.invoke("get_workspace_tree", {});
        assert.equal(tree.blocks.some((b) => b.id === "parent-t1b18" || b.id === "child-t1b18"), false);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA4 — Rich Blocks: Toggle, Table+Formulas, Equation, Mermaid, File, PageBreak (6 tests)
  // --------------------------------------------------------------------------
  describe("FA4: Rich Blocks", () => {
    test("[FA4][CORE-PASS] T1-B19: Toggle block (type: toggle) with nested child blocks", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b19");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "toggle-t1b19",
            spaceId: space.id,
            parentId: page.id,
            type: "toggle",
            rank: "a1",
            content: { text: "Architecture Details" },
            style: { listStyle: "toggle", toggleOpen: true },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "toggle-child-t1b19",
            spaceId: space.id,
            parentId: "toggle-t1b19",
            type: "text",
            rank: "a1",
            content: { text: "Inside toggle block" },
          })
        );

        const pageBlocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        const toggle = pageBlocks.find((b) => b.id === "toggle-t1b19");
        assert.equal(toggle?.type, "toggle");
        assert.equal(toggle?.style?.toggleOpen, true);

        const toggleChildren = await harness.invoke("get_page_blocks", { pageId: "toggle-t1b19" });
        assert.equal(toggleChildren.length, 1);
        assert.equal(toggleChildren[0].content?.text, "Inside toggle block");
      } finally {
        await harness.close();
      }
    });

    test("[FA4][CORE-PASS] T1-B20: Table block with tableData fixture (headers, alignments, formulas)", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b20");
        const tableData = JSON.parse(readFixture("payloads/rich_table_block.json"));
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "table-t1b20",
            spaceId: space.id,
            parentId: page.id,
            type: "table",
            rank: "a1",
            content: { text: "Budget Table" },
            style: { tableData },
          })
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        const tbl = blocks.find((b) => b.id === "table-t1b20");
        assert.equal(tbl?.type, "table");
        assert.equal(tbl?.style?.tableData?.hasHeaderRow, true);
        assert.equal(tbl?.style?.tableData?.hasHeaderColumn, true);
        assert.equal(tbl?.style?.tableData?.alternatingRows, true);
        assert.equal(tbl?.style?.tableData?.rows?.length, 4);
        assert.equal(tbl?.style?.tableData?.rows?.[0]?.[0]?.text, "Item");
        assert.equal(tbl?.style?.tableData?.rows?.[0]?.[0]?.align, "left");
        assert.equal(tbl?.style?.tableData?.rows?.[1]?.[1]?.format, "currency");
        assert.equal(tbl?.style?.tableData?.rows?.[3]?.[1]?.text, "=SUM(B2:B3)");
        assert.equal(tbl?.style?.tableData?.rows?.[3]?.[1]?.align, "right");
        assert.equal(tbl?.style?.tableData?.rows?.[3]?.[1]?.format, "currency");
        assert.equal(tbl?.style?.tableData?.rows?.[3]?.[1]?.formula, "=SUM(B2:B3)");
        assert.equal(tbl?.style?.tableData?.rows?.[3]?.[2]?.text, "=AVERAGE(C2:C3)");
        assert.equal(tbl?.style?.tableData?.rows?.[3]?.[2]?.formula, "=AVERAGE(C2:C3)");
      } finally {
        await harness.close();
      }
    });

    test("[FA4][CORE-PASS] T1-B21: Equation block (type: equation) with LaTeX content", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b21");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "eq-t1b21",
            spaceId: space.id,
            parentId: page.id,
            type: "equation",
            rank: "a1",
            content: { text: "E = mc^2", latex: "\\int_0^1 x^2\\,dx = \\frac{1}{3}" },
          })
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        const eq = blocks.find((b) => b.id === "eq-t1b21");
        assert.equal(eq?.type, "equation");
        assert.equal(eq?.content?.text, "E = mc^2");
        assert.equal(eq?.content?.latex, "\\int_0^1 x^2\\,dx = \\frac{1}{3}");
      } finally {
        await harness.close();
      }
    });

    test("[FA4][CORE-PASS] T1-B22: Mermaid diagram block (type: mermaid) persistence", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b22");
        const diagram = "graph TD;\n  Client-->IPC;\n  IPC-->SQLite;";
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "mermaid-t1b22",
            spaceId: space.id,
            parentId: page.id,
            type: "mermaid",
            rank: "a1",
            content: { text: diagram },
          })
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        const m = blocks.find((b) => b.id === "mermaid-t1b22");
        assert.equal(m?.type, "mermaid");
        assert.equal(m?.content?.text, diagram);
      } finally {
        await harness.close();
      }
    });

    test("[FA4][M2-CONTRACT] T1-B23: File block (type: file) linked to save_local_asset metadata", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b23");
        const noteBuf = readFixtureBuffer("assets/sample_note.txt");
        const asset = await harness.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "sample_note.txt",
          mimeType: "text/plain",
          base64Data: noteBuf.toString("base64"),
        });
        assert.ok(asset.id);
        assert.equal(asset.filename, "sample_note.txt");
        assert.equal(asset.byteSize, noteBuf.length);

        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "file-t1b23",
            spaceId: space.id,
            parentId: page.id,
            type: "file",
            rank: "a1",
            content: { text: "sample_note.txt" },
            style: {
              assetId: asset.id,
              fileName: asset.filename,
              fileSize: asset.byteSize,
              fileMime: asset.mimeType,
            },
          })
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        const fileBlock = blocks.find((b) => b.id === "file-t1b23");
        assert.equal(fileBlock?.type, "file");
        assert.equal(fileBlock?.style?.assetId, asset.id);
        assert.equal(fileBlock?.style?.fileName, "sample_note.txt");

        const loaded = await harness.invoke("read_local_asset", { assetId: asset.id });
        assert.deepEqual(Buffer.from(loaded.base64Data, "base64"), noteBuf);
      } finally {
        await harness.close();
      }
    });

    test("[FA4][CORE-PASS] T1-B24: PageBreak (type: pagebreak) and 4 separator lineWeight variants", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b24");
        const weights = ["extralight", "light", "regular", "strong"];
        for (let i = 0; i < weights.length; i++) {
          await harness.invoke(
            "upsert_block",
            makeBlockInput({
              id: `div-${weights[i]}`,
              spaceId: space.id,
              parentId: page.id,
              type: "divider",
              rank: `a${i + 1}`,
              content: { text: "" },
              style: { lineWeight: weights[i] },
            })
          );
        }
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "pb-t1b24",
            spaceId: space.id,
            parentId: page.id,
            type: "pagebreak",
            rank: "a9",
            content: { text: "" },
          })
        );

        const blocks = await harness.invoke("get_page_blocks", { pageId: page.id });
        for (const w of weights) {
          assert.equal(blocks.find((b) => b.id === `div-${w}`)?.style?.lineWeight, w);
        }
        assert.equal(blocks.find((b) => b.id === "pb-t1b24")?.type, "pagebreak");
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA5 — Tri-State Todos & Global Tasks IPC (5 tests)
  // --------------------------------------------------------------------------
  describe("FA5: Tri-State Todos & Global Tasks IPC", () => {
    test("[FA5][M2-CONTRACT] T1-B25: list_all_tasks returns seeded tasks for space-personal with valid TaskItemDto fields", async () => {
      const harness = await HarnessClient.start();
      try {
        const tasks = await harness.invoke("list_all_tasks", { spaceId: "space-personal" });
        assert.ok(Array.isArray(tasks) && tasks.length > 0, "seeded personal space should have tasks");
        for (const t of tasks) {
          assert.ok(typeof t.blockId === "string" && t.blockId.length > 0);
          assert.ok(typeof t.pageId === "string" && t.pageId.length > 0);
          assert.ok(typeof t.pageTitle === "string");
          assert.ok(["open", "done", "cancelled"].includes(t.todoState), `unexpected todoState: ${t.todoState}`);
          assert.ok(typeof t.text === "string");
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] T1-B26: Tri-state todo persistence (open, done, cancelled)", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b26");
        const states = ["open", "done", "cancelled"];
        for (let i = 0; i < states.length; i++) {
          const st = states[i];
          await harness.invoke(
            "upsert_block",
            makeBlockInput({
              id: `todo-${st}-t1b26`,
              spaceId: space.id,
              parentId: page.id,
              type: "todo",
              rank: `a${i + 1}`,
              content: { text: `Task ${st}`, checked: st === "done" },
              style: { listStyle: "todo", todoState: st },
            })
          );
        }

        const tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.length, 3);
        for (const st of states) {
          const found = tasks.find((t) => t.blockId === `todo-${st}-t1b26`);
          assert.ok(found, `missing task for state ${st}`);
          assert.equal(found.todoState, st);
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] T1-B27: Task scheduleDate & deadlineDate round-trip", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b27");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "todo-dates-t1b27",
            spaceId: space.id,
            parentId: page.id,
            type: "todo",
            rank: "a1",
            content: { text: "Submit milestone report", checked: false },
            style: {
              listStyle: "todo",
              todoState: "open",
              scheduleDate: "2026-11-27",
              deadlineDate: "2026-11-30",
            },
          })
        );

        const tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        const found = tasks.find((t) => t.blockId === "todo-dates-t1b27");
        assert.ok(found);
        assert.equal(found.scheduleDate, "2026-11-27");
        assert.equal(found.deadlineDate, "2026-11-30");
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] T1-B28: Updating a task from open to done updates list_all_tasks projection", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b28");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "todo-toggle-t1b28",
            spaceId: space.id,
            parentId: page.id,
            type: "todo",
            rank: "a1",
            content: { text: "Ship release", checked: false },
            style: { listStyle: "todo", todoState: "open" },
          })
        );
        let tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.find((t) => t.blockId === "todo-toggle-t1b28")?.todoState, "open");

        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "todo-toggle-t1b28",
            spaceId: space.id,
            parentId: page.id,
            type: "todo",
            rank: "a1",
            content: { text: "Ship release", checked: true },
            style: { listStyle: "todo", todoState: "done" },
          })
        );
        tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.find((t) => t.blockId === "todo-toggle-t1b28")?.todoState, "done");
      } finally {
        await harness.close();
      }
    });

    test("[FA5][M2-CONTRACT] T1-B29: Soft-deleted page tasks are excluded from active list_all_tasks", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b29");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "todo-trash-t1b29",
            spaceId: space.id,
            parentId: page.id,
            type: "todo",
            rank: "a1",
            content: { text: "Soon trashed task", checked: false },
            style: { listStyle: "todo", todoState: "open" },
          })
        );
        let tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.some((t) => t.blockId === "todo-trash-t1b29"), true);

        await harness.invoke("delete_block", { input: { id: page.id, permanent: false } });
        tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.equal(tasks.some((t) => t.blockId === "todo-trash-t1b29"), false);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA6 — Wiki-Links, Backlinks, Date Badges & #tag / Tags IPC (6 tests)
  // --------------------------------------------------------------------------
  describe("FA6: Wiki-Links, Backlinks, Date Badges & Tags", () => {
    test("[FA6][M2-CONTRACT] T1-B30: get_backlinks extracts [[targetId|Title]] wiki-link on block save", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: pageA } = await createTestSpaceAndPage(harness, "target-a");
        const pageB = await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "page-source-b",
            spaceId: space.id,
            parentId: null,
            type: "page",
            rank: "a2",
            content: { title: "Source B", text: "Source B" },
          })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-link-t1b30",
            spaceId: space.id,
            parentId: pageB.id,
            type: "text",
            rank: "a1",
            content: { text: `Check [[${pageA.id}|Target Page]] for specs` },
          })
        );

        const backlinks = await harness.invoke("get_backlinks", { blockId: pageA.id });
        assert.equal(backlinks.length, 1);
        assert.equal(backlinks[0].sourceBlockId, "blk-link-t1b30");
        assert.equal(backlinks[0].sourcePageId, pageB.id);
        assert.equal(backlinks[0].targetBlockId, pageA.id);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] T1-B31: Updating or removing a link updates block_links index", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: pageA } = await createTestSpaceAndPage(harness, "t1b31-a");
        const pageB = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-t1b31-b", spaceId: space.id, type: "page", rank: "a2", content: { title: "B", text: "B" } })
        );
        const pageC = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-t1b31-c", spaceId: space.id, type: "page", rank: "a3", content: { title: "C", text: "C" } })
        );

        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-link-t1b31",
            spaceId: space.id,
            parentId: pageB.id,
            content: { text: `Links to [[${pageA.id}|Page A]]` },
          })
        );
        assert.equal((await harness.invoke("get_backlinks", { blockId: pageA.id })).length, 1);

        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-link-t1b31",
            spaceId: space.id,
            parentId: pageB.id,
            content: { text: `Retargeted to [[${pageC.id}|Page C]]` },
          })
        );
        assert.equal((await harness.invoke("get_backlinks", { blockId: pageA.id })).length, 0);
        assert.equal((await harness.invoke("get_backlinks", { blockId: pageC.id })).length, 1);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] T1-B32: Multiple backlinks from different pages aggregate cleanly", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: pageA } = await createTestSpaceAndPage(harness, "t1b32-a");
        const pageB = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-t1b32-b", spaceId: space.id, type: "page", rank: "a2", content: { title: "B", text: "B" } })
        );
        const pageC = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-t1b32-c", spaceId: space.id, type: "page", rank: "a3", content: { title: "C", text: "C" } })
        );

        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-b-t1b32", spaceId: space.id, parentId: pageB.id, content: { text: `Ref [[${pageA.id}|A]]` } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-c-t1b32", spaceId: space.id, parentId: pageC.id, content: { text: `Also [[${pageA.id}|A]]` } })
        );

        const backlinks = await harness.invoke("get_backlinks", { blockId: pageA.id });
        const sourcePages = new Set(backlinks.map((b) => b.sourcePageId));
        assert.equal(backlinks.length, 2);
        assert.equal(sourcePages.has(pageB.id), true);
        assert.equal(sourcePages.has(pageC.id), true);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] T1-B33: list_all_tags extracts flat #tag and hierarchical #parent/child tags", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b33");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-tags-t1b33",
            spaceId: space.id,
            parentId: page.id,
            content: { text: "Planning #roadmap and #roadmap/q4 milestones" },
          })
        );

        const tags = await harness.invoke("list_all_tags", { spaceId: space.id });
        const flat = tags.find((t) => t.tag === "roadmap");
        const nested = tags.find((t) => t.tag === "roadmap/q4");
        assert.ok(flat, "expected #roadmap tag");
        assert.equal(flat.parentTag, null);
        assert.ok(nested, "expected #roadmap/q4 tag");
        assert.equal(nested.parentTag, "roadmap");
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] T1-B34: list_all_tags aggregates counts and occurrences across multiple blocks/pages", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page: page1 } = await createTestSpaceAndPage(harness, "t1b34-1");
        const page2 = await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "page-t1b34-2", spaceId: space.id, type: "page", rank: "a2", content: { title: "P2", text: "P2" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-t1b34-1", spaceId: space.id, parentId: page1.id, content: { text: "Item one #shared-tag" } })
        );
        await harness.invoke(
          "upsert_block",
          makeBlockInput({ id: "blk-t1b34-2", spaceId: space.id, parentId: page2.id, content: { text: "Item two #shared-tag" } })
        );

        const tags = await harness.invoke("list_all_tags", { spaceId: space.id });
        const shared = tags.find((t) => t.tag === "shared-tag");
        assert.ok(shared);
        assert.ok(shared.count >= 2);
        const occPages = new Set(shared.occurrences.map((o) => o.pageId));
        assert.equal(occPages.has(page1.id), true);
        assert.equal(occPages.has(page2.id), true);
      } finally {
        await harness.close();
      }
    });

    test("[FA6][M2-CONTRACT] T1-B35: tasks_and_tags.md fixture persists tasks, tags, and date tokens cleanly", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Fixture Tags Space" } });
        const md = readFixture("markdown/tasks_and_tags.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Tasks and Tags", markdownContent: md },
        });
        assert.ok(imported.pageId);

        const tags = await harness.invoke("list_all_tags", { spaceId: space.id });
        assert.ok(tags.some((t) => t.tag === "release"));
        assert.ok(tags.some((t) => t.tag === "release/v1"));
        assert.ok(tags.some((t) => t.tag === "infra/sqlite"));

        const tasks = await harness.invoke("list_all_tasks", { spaceId: space.id });
        assert.ok(tasks.length >= 2);
        const exported = await harness.invoke("export_page_markdown", { pageId: imported.pageId });
        assert.match(exported.markdown, /@2026-11-26/);
        assert.match(exported.markdown, /@Today/);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA9 — Templates Library & create_page_from_template (5 tests)
  // --------------------------------------------------------------------------
  describe("FA9: Templates Library", () => {
    test("[FA9][M2-CONTRACT] T1-B36: list_templates returns built-in starter template library", async () => {
      const harness = await HarnessClient.start();
      try {
        const templates = await harness.invoke("list_templates", {});
        assert.ok(Array.isArray(templates) && templates.length > 0);
        const daily = templates.find((t) => t.id === "tpl-daily-note");
        assert.ok(daily, "built-in tpl-daily-note must exist");
        assert.equal(daily.isBuiltin, true);
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] T1-B37: create_template persists a custom space-scoped template", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Templates Space" } });
        const contentMarkdown = readFixture("templates/sprint_planning.md");
        const created = await harness.invoke("create_template", {
          payload: {
            spaceId: space.id,
            name: "Sprint Planning Custom",
            category: "Meetings",
            icon: "🚀",
            description: "Sprint planning template",
            contentMarkdown,
          },
        });
        assert.ok(created.id);
        assert.equal(created.isBuiltin, false);
        assert.equal(created.spaceId, space.id);
        assert.equal(created.name, "Sprint Planning Custom");

        const list = await harness.invoke("list_templates", { spaceId: space.id });
        assert.ok(list.some((t) => t.id === created.id));
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] T1-B38: create_page_from_template creates page and expands Markdown child blocks", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "From Template Space" } });
        const createdPage = await harness.invoke("create_page_from_template", {
          templateId: "tpl-daily-note",
          spaceId: space.id,
          folderId: null,
          title: "Sprint Day 1",
        });
        assert.equal(createdPage.type, "page");
        assert.equal(createdPage.content?.title, "Sprint Day 1");
        assert.equal(createdPage.spaceId, space.id);

        const blocks = await harness.invoke("get_page_blocks", { pageId: createdPage.id });
        assert.ok(blocks.length > 0, "template expansion must create child blocks");
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] T1-B39: create_page_from_template inside a specific folderId preserves folder placement", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Folder Tpl Space" } });
        const folder = await harness.invoke("create_folder", {
          input: { spaceId: space.id, name: "Meetings" },
        });
        const page = await harness.invoke("create_page_from_template", {
          templateId: "tpl-technical-spec",
          spaceId: space.id,
          folderId: folder.id,
          title: "RFC 001",
        });
        assert.equal(page.folderId, folder.id);
        assert.equal(page.content?.title, "RFC 001");
      } finally {
        await harness.close();
      }
    });

    test("[FA9][M2-CONTRACT] T1-B40: delete_template removes custom template", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Del Tpl Space" } });
        const tpl = await harness.invoke("create_template", {
          payload: {
            spaceId: space.id,
            name: "Ephemeral Template",
            category: "Custom",
            icon: "📝",
            description: "To delete",
            contentMarkdown: "# Ephemeral\n\nBody",
          },
        });
        await harness.invoke("delete_template", { id: tpl.id });
        const list = await harness.invoke("list_templates", { spaceId: space.id });
        assert.equal(list.some((t) => t.id === tpl.id), false);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA11 — FTS5 + Local Vector RAG Search & Agent MCP/REST Server (6 tests)
  // --------------------------------------------------------------------------
  describe("FA11: FTS5, Local Vector RAG & MCP/REST Server", () => {
    test("[FA11][CORE-PASS] T1-B41: search_blocks FTS5 finds newly created English & Chinese content", async () => {
      const harness = await HarnessClient.start();
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b41");
        await harness.invoke(
          "upsert_block",
          makeBlockInput({
            id: "blk-fts-t1b41",
            spaceId: space.id,
            parentId: page.id,
            content: { text: "QuantumFluxTopology 量子拓扑索引 verification" },
          })
        );

        const resEn = await harness.invoke("search_blocks", {
          input: { query: "QuantumFluxTopology", spaceId: space.id, limit: 10 },
        });
        assert.ok(resEn.hits.some((h) => h.blockId === "blk-fts-t1b41"));

        const resZh = await harness.invoke("search_blocks", {
          input: { query: "量子拓扑", spaceId: space.id, limit: 10 },
        });
        assert.ok(resZh.hits.some((h) => h.blockId === "blk-fts-t1b41"));
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] T1-B42: semantic_search_blocks (hybrid, semantic, fts) & vector index status", async () => {
      const harness = await HarnessClient.start();
      try {
        const statusBefore = await harness.invoke("get_vector_index_status", {});
        assert.equal(statusBefore.dimensions, 256);
        assert.ok(statusBefore.totalActiveBlocks > 0);

        const reindexed = await harness.invoke("reindex_vector_embeddings", {});
        assert.equal(reindexed.coveragePercent, 100);

        for (const mode of ["hybrid", "semantic", "fts"]) {
          const res = await harness.invoke("semantic_search_blocks", {
            input: { query: "SQLite", limit: 5, mode },
          });
          assert.equal(res.mode, mode);
          assert.ok(Array.isArray(res.hits) && res.hits.length > 0, `expected hits for mode=${mode}`);
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] T1-B43: MCP GET /health & authenticated POST /mcp JSON-RPC tools/list and tools/call", async () => {
      const harness = await HarnessClient.start();
      try {
        const health = await harness.mcpRequest("/health", { useAuth: false });
        assert.equal(health.status, 200);
        assert.equal(health.json?.ok, true);

        const listRes = await harness.mcpRequest("/mcp", {
          method: "POST",
          body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        });
        assert.equal(listRes.status, 200);
        const tools = listRes.json?.result?.tools || [];
        assert.equal(tools.length, 9);

        const callRes = await harness.mcpRequest("/mcp", {
          method: "POST",
          body: {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "search_knowledge", arguments: { query: "Craft" } },
          },
        });
        assert.equal(callRes.status, 200);
        assert.ok(callRes.json?.result);
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] T1-B44: MCP REST POST /api/v1/tools/create_page + GET /api/v1/pages/{id}/markdown + SSE", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "MCP REST Space" } });
        const fromIdx = harness.getEventCount();
        const createRes = await harness.mcpRequest("/api/v1/tools/create_page", {
          method: "POST",
          body: {
            spaceId: space.id,
            title: "MCP REST Spec Page",
            markdownContent: "# Heading\n\nMCP REST paragraph",
          },
        });
        assert.ok(createRes.status === 200 || createRes.status === 201, createRes.text);
        const createdPageId = createRes.json?.data?.page_id || createRes.json?.data?.id;
        assert.ok(createdPageId);

        const evt = await harness.waitForEvent(
          "db:blocks-changed",
          (p) => Array.isArray(p?.affectedPageIds) && p.affectedPageIds.includes(createdPageId),
          5000,
          { fromIndex: fromIdx }
        );
        assert.equal(evt.event, "db:blocks-changed");

        const mdRes = await harness.mcpRequest(`/api/v1/pages/${createdPageId}/markdown`);
        assert.equal(mdRes.status, 200);
        assert.equal(mdRes.json?.ok, true);
        assert.match(mdRes.json?.data?.markdown || "", /MCP REST paragraph/);
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] T1-B45: MCP REST append_to_page & update_page_markdown trigger live SSE updates", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "MCP Update Space" } });
        const createRes = await harness.mcpRequest("/api/v1/tools/create_page", {
          method: "POST",
          body: { spaceId: space.id, title: "Mutable Page", subtitle: "Page summary", markdownContent: "Initial body line" },
        });
        const pageId = createRes.json?.data?.page_id || createRes.json?.data?.id;
        assert.ok(pageId);

        const idx1 = harness.getEventCount();
        const appendRes = await harness.mcpRequest("/api/v1/tools/append_to_page", {
          method: "POST",
          body: { page_id: pageId, markdown_content: "Appended line" },
        });
        assert.equal(appendRes.status, 200, appendRes.text);
        await harness.waitForEvent("db:blocks-changed", (p) => p?.affectedPageIds?.includes(pageId), 5000, { fromIndex: idx1 });

        const idx2 = harness.getEventCount();
        const updateRes = await harness.mcpRequest("/api/v1/tools/update_page_markdown", {
          method: "POST",
          body: { page_id: pageId, title: "Updated Title", subtitle: "Updated summary", markdown_content: "Replaced line" },
        });
        assert.equal(updateRes.status, 200, updateRes.text);
        await harness.waitForEvent("db:blocks-changed", (p) => p?.affectedPageIds?.includes(pageId), 5000, { fromIndex: idx2 });

        const exported = await harness.invoke("export_page_markdown", { pageId });
        assert.match(exported.markdown, /Replaced line/);
        assert.doesNotMatch(exported.markdown, /Initial body line/);
      } finally {
        await harness.close();
      }
    });

    test("[FA11][CORE-PASS] T1-B46: get_agent_server_status & update_agent_auth_config auth toggle", async () => {
      const harness = await HarnessClient.start();
      try {
        const status = await harness.invoke("get_agent_server_status", {});
        assert.equal(status.running, true);
        assert.equal(status.authEnabled, true);

        const unauthBefore = await harness.mcpRequest("/api/v1/workspace", { useAuth: false });
        assert.equal(unauthBefore.status, 401);

        const disabled = await harness.invoke("update_agent_auth_config", { input: { authEnabled: false } });
        assert.equal(disabled.authEnabled, false);
        const unauthDuring = await harness.mcpRequest("/api/v1/workspace", { useAuth: false });
        assert.equal(unauthDuring.status, 200);

        const enabled = await harness.invoke("update_agent_auth_config", { input: { authEnabled: true } });
        assert.equal(enabled.authEnabled, true);
        const unauthAfter = await harness.mcpRequest("/api/v1/workspace", { useAuth: false });
        assert.equal(unauthAfter.status, 401);
        const authAfter = await harness.mcpRequest("/api/v1/workspace", { useAuth: true });
        assert.equal(authAfter.status, 200);
      } finally {
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA12 — Export / Import (Markdown, HTML, TextBundle) & Local Assets (5 tests)
  // --------------------------------------------------------------------------
  describe("FA12: Export, Import & Local Assets", () => {
    test("[FA12][CORE-PASS] T1-B47: import_markdown_page + export_page_markdown lossless round-trip", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "MD Roundtrip Space" } });
        const md = readFixture("markdown/basic_roundtrip.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Basic Roundtrip", markdownContent: md },
        });
        assert.ok(imported.pageId);
        assert.ok(imported.createdBlocks >= 5);

        const exported = await harness.invoke("export_page_markdown", { pageId: imported.pageId });
        assert.equal(exported.pageId, imported.pageId);
        assert.match(exported.markdown, /Section Two Heading 2/);
        assert.match(exported.markdown, /\*\*bold text\*\*/);
        assert.match(exported.markdown, /- First bullet point/);
        assert.match(exported.markdown, /1\. First numbered item/);
        assert.match(exported.markdown, /> A focused quote block/);
      } finally {
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] T1-B48: Rich Markdown export/import (rich_blocks.md) preserves rich block syntax", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Rich MD Space" } });
        const md = readFixture("markdown/rich_blocks.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "Rich Blocks", markdownContent: md },
        });
        const exported = await harness.invoke("export_page_markdown", { pageId: imported.pageId });
        assert.match(exported.markdown, /- \[ \] Open todo item/);
        assert.match(exported.markdown, /- \[x\] Completed todo item/);
        assert.match(exported.markdown, /- \[-\] Cancelled todo item/);
        assert.match(exported.markdown, /\+ Toggle summary header/);
        assert.match(exported.markdown, /```rust/);
        assert.match(exported.markdown, /\| Feature \| Status \| Score \|/);
        assert.match(exported.markdown, /E = mc\^2/);
        assert.match(exported.markdown, /graph TD/);
        assert.match(exported.markdown, /===/);
      } finally {
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] T1-B49: export_page_html produces valid standalone HTML payload", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "HTML Export Space" } });
        const md = readFixture("markdown/basic_roundtrip.md");
        const imported = await harness.invoke("import_markdown_page", {
          input: { spaceId: space.id, title: "HTML Export Doc", markdownContent: md },
        });
        const htmlPayload = await harness.invoke("export_page_html", { pageId: imported.pageId });
        assert.equal(htmlPayload.pageId, imported.pageId);
        assert.ok(
          typeof htmlPayload.mimeType === "string" && htmlPayload.mimeType.startsWith("text/html"),
          `unexpected mimeType: ${htmlPayload.mimeType}`
        );
        assert.ok(htmlPayload.filename.endsWith(".html"));
        assert.match(htmlPayload.content, /<!doctype html|<html/i);
        assert.match(htmlPayload.content, /HTML Export Doc/);
        assert.match(htmlPayload.content, /Section Two Heading 2/);
      } finally {
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] T1-B50: save_local_asset & read_local_asset round-trip binary PNG and SVG/text files", async () => {
      const harness = await HarnessClient.start();
      try {
        const space = await harness.invoke("create_space", { input: { name: "Asset Space" } });
        const pngBuf = readFixtureBuffer("assets/pixel_1x1.png");
        const savedPng = await harness.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "pixel_1x1.png",
          mimeType: "image/png",
          base64Data: pngBuf.toString("base64"),
        });
        assert.ok(savedPng.id);
        assert.equal(savedPng.byteSize, pngBuf.length);
        assert.equal(savedPng.mimeType, "image/png");
        assert.ok(fs.existsSync(path.join(harness.assetsDir, savedPng.relPath)));

        const readPng = await harness.invoke("read_local_asset", { assetId: savedPng.id });
        assert.equal(readPng.base64Data, pngBuf.toString("base64"));
        assert.ok(readPng.dataUrl.startsWith("data:image/png;base64,"));

        const svgBuf = readFixtureBuffer("assets/sample_diagram.svg");
        const savedSvg = await harness.invoke("save_local_asset", {
          spaceId: space.id,
          filename: "sample_diagram.svg",
          mimeType: "image/svg+xml",
          base64Data: svgBuf.toString("base64"),
        });
        const readSvg = await harness.invoke("read_local_asset", { assetId: savedSvg.id });
        assert.deepEqual(Buffer.from(readSvg.base64Data, "base64"), svgBuf);
      } finally {
        await harness.close();
      }
    });

    test("[FA12][M2-CONTRACT] T1-B51: export_page_textbundle creates valid .textbundle directory with info.json, text.markdown, and assets/", async () => {
      const harness = await HarnessClient.start();
      const tempOut = await fsp.mkdtemp(path.join(os.tmpdir(), "xt-e2e-tb-"));
      try {
        const { space, page } = await createTestSpaceAndPage(harness, "t1b51");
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
            id: "img-t1b51",
            spaceId: space.id,
            parentId: page.id,
            type: "image",
            rank: "a1",
            content: { text: "Pixel Image", caption: "Pixel", url: `asset://${asset.id}` },
            style: { assetId: asset.id, fileName: asset.filename, fileMime: asset.mimeType, fileSize: asset.byteSize },
          })
        );

        const bundlePath = await harness.invoke("export_page_textbundle", {
          pageId: page.id,
          targetDir: tempOut,
        });
        assert.ok(typeof bundlePath === "string" && bundlePath.endsWith(".textbundle"));
        assert.equal(fs.existsSync(path.join(bundlePath, "info.json")), true);
        assert.equal(fs.existsSync(path.join(bundlePath, "text.markdown")), true);
        assert.equal(fs.existsSync(path.join(bundlePath, "assets")), true);

        const info = JSON.parse(fs.readFileSync(path.join(bundlePath, "info.json"), "utf8"));
        assert.equal(info.version, 2);
        const textMd = fs.readFileSync(path.join(bundlePath, "text.markdown"), "utf8");
        assert.ok(textMd.length > 0);
      } finally {
        await fsp.rm(tempOut, { recursive: true, force: true }).catch(() => {});
        await harness.close();
      }
    });
  });

  // --------------------------------------------------------------------------
  // FA14 — Persisted App Settings (5 tests)
  // --------------------------------------------------------------------------
  describe("FA14: Persisted App Settings", () => {
    test("[FA14][M2-CONTRACT] T1-B52: get_app_settings returns complete default AppSettingsDto", async () => {
      const harness = await HarnessClient.start();
      try {
        const s = await harness.invoke("get_app_settings", {});
        for (const key of [
          "theme",
          "accentColor",
          "defaultFont",
          "defaultPageWidth",
          "blockSpacing",
          "completedTaskStyle",
          "showShortcutHints",
          "isSidebarOpen",
          "isInspectorOpen",
          "expandedFolderIds",
          "updatedAt",
        ]) {
          assert.ok(key in s, `missing AppSettingsDto field: ${key}`);
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] T1-B53: update_app_settings persists theme, accentColor, font, and layout fields", async () => {
      const harness = await HarnessClient.start();
      try {
        const custom = JSON.parse(readFixture("payloads/app_settings_custom.json"));
        const current = await harness.invoke("get_app_settings", {});
        const next = { ...current, ...custom };
        const updated = await harness.invoke("update_app_settings", { settings: next });
        assert.equal(updated.theme, custom.theme);
        assert.equal(updated.accentColor, custom.accentColor);
        assert.equal(updated.defaultFont, custom.defaultFont);
        assert.equal(updated.defaultPageWidth, custom.defaultPageWidth);

        const reread = await harness.invoke("get_app_settings", {});
        assert.equal(reread.theme, custom.theme);
        assert.equal(reread.accentColor, custom.accentColor);
        assert.equal(reread.defaultFont, custom.defaultFont);
        assert.equal(reread.defaultPageWidth, custom.defaultPageWidth);
        assert.equal(reread.isSidebarOpen, custom.isSidebarOpen);
        assert.equal(reread.showShortcutHints, custom.showShortcutHints);
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] T1-B54: update_app_settings persists dailyNoteTemplateId and expandedFolderIds map", async () => {
      const harness = await HarnessClient.start();
      try {
        const current = await harness.invoke("get_app_settings", {});
        const next = {
          ...current,
          dailyNoteTemplateId: "tpl-daily-note",
          expandedFolderIds: { "folder-a": true, "folder-b": false },
        };
        await harness.invoke("update_app_settings", { settings: next });

        const reread = await harness.invoke("get_app_settings", {});
        assert.equal(reread.dailyNoteTemplateId, "tpl-daily-note");
        assert.deepEqual(reread.expandedFolderIds, { "folder-a": true, "folder-b": false });
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] T1-B55: update_app_settings persists completedTaskStyle and blockSpacing enums", async () => {
      const harness = await HarnessClient.start();
      try {
        for (const completedTaskStyle of ["strikethrough", "faded", "none"]) {
          for (const blockSpacing of ["classic", "dynamic"]) {
            const cur = await harness.invoke("get_app_settings", {});
            await harness.invoke("update_app_settings", {
              settings: { ...cur, completedTaskStyle, blockSpacing },
            });
            const reread = await harness.invoke("get_app_settings", {});
            assert.equal(reread.completedTaskStyle, completedTaskStyle);
            assert.equal(reread.blockSpacing, blockSpacing);
          }
        }
      } finally {
        await harness.close();
      }
    });

    test("[FA14][M2-CONTRACT] T1-B56: update_app_settings updates updatedAt timestamp monotonically", async () => {
      const harness = await HarnessClient.start();
      try {
        const before = await harness.invoke("get_app_settings", {});
        await new Promise((r) => setTimeout(r, 10));
        const after = await harness.invoke("update_app_settings", {
          settings: { ...before, theme: before.theme === "dark" ? "light" : "dark" },
        });
        assert.ok(after.updatedAt >= before.updatedAt);
        const reread = await harness.invoke("get_app_settings", {});
        assert.equal(reread.updatedAt, after.updatedAt);
      } finally {
        await harness.close();
      }
    });
  });
});
