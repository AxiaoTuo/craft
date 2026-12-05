import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { checkTypeScriptSource, runGuardrailChecks } from "../scripts/lint_guardrails.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

async function loadTsModule(relPath) {
  const source = fs.readFileSync(path.join(ROOT, relPath), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: relPath,
  });
  const encoded = Buffer.from(outputText, "utf8").toString("base64");
  return import(`data:text/javascript;base64,${encoded}`);
}

test("repository passes all executable architectural and macOS native guardrails", () => {
  const violations = runGuardrailChecks(ROOT);
  assert.deepEqual(violations, []);
});

test("guardrail linter rejects explicit any, disk/IPC bypass, linear motion, and recurring ablation defects", () => {
  const badAny = checkTypeScriptSource(
    "src/components/Fake.tsx",
    "export function f(x: any) { return x as any; }"
  );
  assert.equal(badAny.filter((v) => v.rule === "no-explicit-any").length, 2);

  const badFs = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'import fs from "node:fs"; export const x = fs;'
  );
  assert.ok(badFs.some((v) => v.rule === "no-frontend-disk-bypass"));

  const badInvoke = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'import { invoke } from "@tauri-apps/api/core"; export const x = invoke;'
  );
  assert.ok(badInvoke.some((v) => v.rule === "ipc-transport-boundary"));

  const badHttp = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'export async function bad() { return fetch("/api/v1/kb/snapshot"); }'
  );
  assert.ok(badHttp.some((v) => v.rule === "vault-http-transport-boundary"));

  const badMotion = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'export const C = () => <div transition={{ ease: "linear" }}><span transition={{ type: "tween" }} /></div>;'
  );
  assert.equal(badMotion.filter((v) => v.rule === "framer-motion-spring-physics").length, 2);

  // Recurring ablation failure modes turned into executable AST checks:
  const badCssVarAnim = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'export const C = () => <motion.button type="button" animate={{ backgroundColor: "var(--vault-accent-wash)" }} />;'
  );
  assert.ok(badCssVarAnim.some((v) => v.rule === "no-motion-css-var-animation"));

  const badMotionButton = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'export const C = () => <motion.button onClick={() => {}}>Click</motion.button>;'
  );
  assert.ok(badMotionButton.some((v) => v.rule === "motion-button-explicit-type"));

  const badHookCapture = checkTypeScriptSource(
    "src/components/Fake.tsx",
    "export function useBad(snapshot: { health: number }) { return useMemo(() => collect(snapshot), [snapshot.health]); }"
  );
  assert.ok(badHookCapture.some((v) => v.rule === "hook-deps-object-capture"));

  const goodHookCapture = checkTypeScriptSource(
    "src/components/Fake.tsx",
    "export function useGood(snapshot: { health: number }) { return useMemo(() => collect({ health: snapshot.health }), [snapshot.health]); }"
  );
  assert.equal(goodHookCapture.filter((v) => v.rule === "hook-deps-object-capture").length, 0);

  const badCatalogLit = checkTypeScriptSource(
    "src/components/Fake.tsx",
    'export const isCat = (id: string) => id === "90_System/catalog.md";'
  );
  assert.ok(badCatalogLit.some((v) => v.rule === "no-scattered-catalog-literal"));
});

test("canonical Framer Motion spring presets enforce physical spring physics", async () => {
  const motion = await loadTsModule("src/lib/motion.ts");
  assert.equal(motion.CRAFT_SPRING.type, "spring");
  assert.equal(motion.CRAFT_SPRING.stiffness, 350);
  assert.equal(motion.CRAFT_SPRING.damping, 30);
  for (const preset of [motion.CRAFT_SPRING, motion.CRAFT_SNAPPY_SPRING, motion.CRAFT_GENTLE_SPRING]) {
    assert.equal(preset.type, "spring");
    assert.ok(preset.stiffness > 0 && preset.damping > 0);
  }
});

test("six-zone edit policy enforces creation, protected, and system read-only tiers", async () => {
  const bridge = await loadTsModule("src/lib/vaultWorkspaceBridge.ts");
  assert.equal(bridge.VAULT_CATALOG_NOTE_ID, "90_System/catalog.md");
  assert.equal(bridge.isVaultCatalogNote({ id: "90_System/catalog.md" }), true);
  assert.equal(bridge.isVaultCatalogNote({ id: "30_Me/thoughts/a.md" }), false);

  const creationCases = [
    { id: "30_Me/thoughts/2026-12-05-idea.md", zone: "30_Me", subZone: "thoughts" },
    { id: "30_Me/profile/个人档案.md", zone: "30_Me", subZone: "profile" },
    { id: "40_Content/ideas/2026-12-03-编排选题.md", zone: "40_Content", subZone: "ideas" },
    { id: "40_Content/drafts/2026-12-05-demo/wechat.md", zone: "40_Content", subZone: "drafts" },
  ];
  for (const note of creationCases) {
    const policy = bridge.getVaultZoneEditPolicy(note);
    assert.equal(policy.role, "creation", note.id);
    assert.equal(policy.editableByDefault, true, note.id);
    assert.equal(policy.canUnlock, true, note.id);
  }

  const protectedCases = [
    { id: "00_Inbox/2026-12-05-raw.md", zone: "00_Inbox", subZone: "" },
    { id: "10_Sources/articles/2026-12-02-sample.md", zone: "10_Sources", subZone: "articles" },
    { id: "20_Knowledge/concepts/card.md", zone: "20_Knowledge", subZone: "concepts" },
    { id: "40_Content/published/2026-12-05-demo/wechat.md", zone: "40_Content", subZone: "published" },
  ];
  for (const note of protectedCases) {
    const policy = bridge.getVaultZoneEditPolicy(note);
    assert.equal(policy.role, "protected", note.id);
    assert.equal(policy.editableByDefault, false, note.id);
    assert.equal(policy.canUnlock, true, note.id);
  }

  const readonlyCases = [
    { id: "90_System/catalog.md", zone: "90_System", subZone: "" },
    { id: "90_System/templates/tpl-thought.md", zone: "90_System", subZone: "templates" },
    { id: "AGENTS.md", zone: "", subZone: "" },
    { id: "CLAUDE.md", zone: "", subZone: "" },
  ];
  for (const note of readonlyCases) {
    const policy = bridge.getVaultZoneEditPolicy(note);
    assert.equal(policy.role, "readonly", note.id);
    assert.equal(policy.editableByDefault, false, note.id);
    assert.equal(policy.canUnlock, false, note.id);
  }
});
