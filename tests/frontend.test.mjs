import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importTypeScript } from "./load_typescript.mjs";

const vaultBridge = await importTypeScript("src/lib/vaultWorkspaceBridge.ts");
const vaultClient = await importTypeScript("src/lib/vault.ts");
const vaultStoreModule = await importTypeScript("src/store/useVaultStore.ts");

describe("Blog-Notes v3 Workspace Bridge", () => {
  it("enforces zone-tiered edit policies across creation, protected, and system zones", () => {
    const thought = vaultBridge.getVaultZoneEditPolicy({
      id: "30_Me/thoughts/2026-12-04-观点.md",
      zone: "30_Me",
      subZone: "thoughts",
    });
    assert.equal(thought.role, "creation");
    assert.equal(thought.editableByDefault, true);
    assert.equal(thought.canUnlock, true);

    const idea = vaultBridge.getVaultZoneEditPolicy({
      id: "40_Content/ideas/2026-12-04-选题.md",
      zone: "40_Content",
      subZone: "ideas",
    });
    assert.equal(idea.editableByDefault, true);

    const draft = vaultBridge.getVaultZoneEditPolicy({
      id: "40_Content/drafts/2026-12-04-选题/wechat.md",
      zone: "40_Content",
      subZone: "drafts",
    });
    assert.equal(draft.editableByDefault, true);

    const knowledge = vaultBridge.getVaultZoneEditPolicy({
      id: "20_Knowledge/playbooks/SOP.md",
      zone: "20_Knowledge",
      subZone: "playbooks",
    });
    assert.equal(knowledge.role, "protected");
    assert.equal(knowledge.editableByDefault, false);
    assert.equal(knowledge.canUnlock, true);

    const published = vaultBridge.getVaultZoneEditPolicy({
      id: "40_Content/published/2026-12-01-文章/wechat.md",
      zone: "40_Content",
      subZone: "published",
    });
    assert.equal(published.role, "protected");
    assert.equal(published.editableByDefault, false);

    const catalog = vaultBridge.getVaultZoneEditPolicy({
      id: "90_System/catalog.md",
      zone: "90_System",
      subZone: "",
    });
    assert.equal(catalog.role, "readonly");
    assert.equal(catalog.editableByDefault, false);
    assert.equal(catalog.canUnlock, false);
  });

  it("projects vault snapshot into calendar buckets, queues tasks, and standard templates", () => {
    const snapshot = {
      vault: { id: "vault-blog-notes", name: "Blog-Notes", rootPath: "/tmp/bn", obsidianVaultName: "Blog-Notes", staleDays: 14 },
      notes: [
        {
          id: "90_System/catalog.md",
          stem: "catalog",
          zone: "90_System",
          subZone: "",
          role: "context",
          title: "Catalog",
          noteType: "moc",
          status: "evergreen",
          tags: [],
          summary: "",
          summaryIsFallback: false,
          created: "2026-12-01",
          updated: "2026-12-04",
          outgoing: [],
          incoming: [],
          platforms: [],
          angle: null,
          publishedAt: null,
          publishedUrl: null,
          packageKey: null,
          charCount: 100,
          isUntappedGoldmine: false,
          contentHash: "h0",
          mtimeMs: 1,
        },
        {
          id: "00_Inbox/2026-12-04-新素材.md",
          stem: "2026-12-04-新素材",
          zone: "00_Inbox",
          subZone: "",
          role: "content",
          title: "新素材",
          noteType: "inbox",
          status: "inbox",
          tags: ["待整理"],
          summary: "待精读内容",
          summaryIsFallback: false,
          created: "2026-12-04",
          updated: "2026-12-04",
          outgoing: [],
          incoming: [],
          platforms: [],
          angle: null,
          publishedAt: null,
          publishedUrl: null,
          packageKey: null,
          charCount: 500,
          isUntappedGoldmine: false,
          contentHash: "h1",
          mtimeMs: 2,
        },
        {
          id: "40_Content/published/2026-12-03-测试/wechat.md",
          stem: "wechat",
          zone: "40_Content",
          subZone: "published",
          role: "content",
          title: "已发布测试",
          noteType: "published",
          status: "evergreen",
          tags: ["创作/公众号"],
          summary: "已发布摘要",
          summaryIsFallback: false,
          created: "2026-12-02",
          updated: "2026-12-03",
          outgoing: [],
          incoming: [],
          platforms: ["wechat"],
          angle: null,
          publishedAt: "2026-12-04",
          publishedUrl: "https://example.com",
          packageKey: "40_Content/published/2026-12-03-测试",
          charCount: 1200,
          isUntappedGoldmine: false,
          contentHash: "h2",
          mtimeMs: 3,
        },
      ],
      folderPaths: ["00_Inbox", "40_Content/published"],
      packages: [],
      edges: [],
      zoneCounts: {},
      tagTree: {},
      queues: {
        inboxPending: [{ noteId: "00_Inbox/2026-12-04-新素材.md", days: 1, prompt: null, packageKey: null }],
        untappedGoldmines: [],
        ideasToDraft: [],
        packagesToPublish: [],
        staleSeeds: [],
      },
      health: { ok: true, errorCount: 0, warningCount: 0, issues: [], ranAt: 1, validatorAvailable: true, reason: null },
      generatedAt: 1,
      trend: [],
    };

    const projected = vaultBridge.projectVaultSnapshotToWorkspace(snapshot);
    assert.equal(projected.contentNotes.length, 2);
    assert.equal(projected.calendarByDate.get("2026-12-04")?.created.length, 1);
    assert.equal(projected.calendarByDate.get("2026-12-04")?.published.length, 1);
    assert.equal(projected.tasks.length, 1);
    assert.equal(projected.tasks[0].category, "inbox");
    assert.ok(projected.templates.some((t) => t.id === "tpl-draft-package"));
  });

  it("mounts, writes, and unmounts via local IPC despite a saved remote configuration", async () => {
    const calls = [];
    const mount = { id: "vault-blog-notes", rootPath: "/fixture", name: "Blog-Notes" };
    const snapshot = { vault: mount, notes: [], generatedAt: 1 };
    const previousWindow = globalThis.window;
    const fetchBefore = globalThis.fetch;
    globalThis.window = {
      localStorage: { getItem: () => '{"mode":"remote","serverUrl":"http://localhost:27125"}' },
      __TAURI_INTERNALS__: {
        invoke(cmd, args) {
          calls.push([cmd, args]);
          switch (cmd) {
            case "get_mounted_vaults": return Promise.resolve([]);
            case "mount_local_vault":
            case "get_vault_snapshot": return Promise.resolve(snapshot);
            case "update_vault_note_body": return Promise.resolve({ contentHash: "new" });
            case "unmount_local_vault": return Promise.resolve();
            default: throw new Error(cmd);
          }
        },
      },
    };
    globalThis.fetch = () => assert.fail("Desktop vault must use IPC");
    try {
      const store = vaultStoreModule.useVaultStore.getState();
      assert.equal(await store.loadMount(), null);
      assert.equal((await store.bind(mount.rootPath)).id, mount.id);
      await store.reload(mount.id);
      const result = await vaultClient.vaultWrites.updateBody({
        vaultId: mount.id, noteId: "test.md", expectedHash: "old", body: "edited",
      });
      assert.equal(result.contentHash, "new");
      await store.unbind();
      assert.equal(vaultStoreModule.useVaultStore.getState().mount, null);
      assert.deepEqual(calls.map(([command]) => command), [
        "get_mounted_vaults", "mount_local_vault", "get_vault_snapshot", "update_vault_note_body", "unmount_local_vault",
      ]);
    } finally {
      globalThis.window = previousWindow;
      globalThis.fetch = fetchBefore;
    }
  });
});
