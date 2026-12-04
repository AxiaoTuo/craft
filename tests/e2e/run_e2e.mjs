#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run as runNodeTests } from "node:test";
import { spec as specReporter } from "node:test/reporters";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const SUITES_DIR = path.join(__dirname, "suites");
const HARNESS_MANIFEST = path.join(__dirname, "rust_harness/Cargo.toml");
const HARNESS_TARGET_DIR = path.join(__dirname, "rust_harness/target");

const TIER_MAP = {
  "1": ["tier1_backend_features.test.mjs", "tier1_ui_features.test.mjs"],
  "2": ["tier2_backend_boundaries.test.mjs", "tier2_ui_boundaries.test.mjs"],
  "3": ["tier3_cross_feature.test.mjs"],
  "4": ["tier4_workflows.test.mjs"],
  "5": ["tier5_adversarial.test.mjs"],
};

function parseCliArgs(argv) {
  const opts = {
    smoke: false,
    tier: null,
    suite: null,
    skipBuild: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--smoke") {
      opts.smoke = true;
    } else if (arg === "--skip-build") {
      opts.skipBuild = true;
    } else if (arg === "--tier") {
      opts.tier = argv[++i] ?? null;
    } else if (arg.startsWith("--tier=")) {
      opts.tier = arg.slice("--tier=".length);
    } else if (arg === "--suite") {
      opts.suite = argv[++i] ?? null;
    } else if (arg.startsWith("--suite=")) {
      opts.suite = arg.slice("--suite=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node tests/e2e/run_e2e.mjs [--smoke] [--tier 1|2|3|4|5] [--suite <name>] [--skip-build]"
      );
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }

  return opts;
}

function buildRustHarness() {
  console.log("[run_e2e] Building rust_harness (--offline)...");
  const cargoBinDir = path.join(os.homedir(), ".cargo/bin");
  const env = {
    ...process.env,
    PATH: `${cargoBinDir}:/opt/homebrew/bin:${process.env.PATH || ""}`,
  };

  const result = spawnSync(
    "cargo",
    [
      "build",
      "--offline",
      "--manifest-path",
      HARNESS_MANIFEST,
      "--target-dir",
      HARNESS_TARGET_DIR,
    ],
    {
      cwd: REPO_ROOT,
      env,
      stdio: "inherit",
    }
  );

  if (result.status !== 0) {
    throw new Error(`cargo build failed with exit code ${result.status ?? 1}`);
  }
}

function resolveSuiteFiles(opts) {
  if (!fs.existsSync(SUITES_DIR)) {
    throw new Error(`Suites directory not found: ${SUITES_DIR}`);
  }

  const allSuites = fs
    .readdirSync(SUITES_DIR)
    .filter((f) => f.endsWith(".test.mjs"))
    .sort();

  if (opts.smoke) {
    const smokeFile = path.join(SUITES_DIR, "smoke_infra.test.mjs");
    if (!fs.existsSync(smokeFile)) {
      throw new Error(`Smoke suite not found: ${smokeFile}`);
    }
    return [smokeFile];
  }

  let selected = allSuites.filter((f) => f !== "smoke_infra.test.mjs");

  if (opts.tier !== null) {
    const tierFiles = TIER_MAP[String(opts.tier)];
    if (!tierFiles) {
      throw new Error(`Invalid --tier "${opts.tier}". Expected 1, 2, 3, 4, or 5.`);
    }
    selected = selected.filter((f) => tierFiles.includes(f));
  }

  if (opts.suite !== null) {
    const pattern = opts.suite.replaceAll("*", "");
    const includeSmoke = opts.suite.includes("smoke");
    const pool = includeSmoke ? allSuites : selected;
    selected = pool.filter((f) => f.includes(pattern));
  }

  if (selected.length === 0) {
    throw new Error("No matching E2E test suites found.");
  }

  return selected.map((f) => path.join(SUITES_DIR, f));
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.skipBuild) {
    buildRustHarness();
  }

  const files = resolveSuiteFiles(opts);
  console.log(`[run_e2e] Running ${files.length} suite(s):`);
  for (const f of files) {
    console.log(`  - ${path.relative(REPO_ROOT, f)}`);
  }

  const statsByFile = new Map(
    files.map((f) => [
      f,
      { file: path.relative(REPO_ROOT, f), passed: 0, failed: 0, skipped: 0, durationMs: 0 },
    ])
  );

  let totalPassed = 0;
  let totalFailed = 0;
  let totalSkipped = 0;

  const stream = runNodeTests({
    files,
    concurrency: false,
    timeout: 300000,
  });

  stream.on("test:pass", (evt) => {
    if (!evt.details?.type || evt.details.type === "test") {
      totalPassed++;
      const row = statsByFile.get(evt.file);
      if (row) {
        row.passed++;
        row.durationMs += evt.details?.duration_ms ?? 0;
      }
    }
  });

  stream.on("test:fail", (evt) => {
    if (!evt.details?.type || evt.details.type === "test") {
      totalFailed++;
      const row = statsByFile.get(evt.file);
      if (row) {
        row.failed++;
        row.durationMs += evt.details?.duration_ms ?? 0;
      }
    }
  });

  stream.on("test:skip", (evt) => {
    if (!evt.details?.type || evt.details.type === "test") {
      totalSkipped++;
      const row = statsByFile.get(evt.file);
      if (row) {
        row.skipped++;
      }
    }
  });

  stream.compose(specReporter).pipe(process.stdout);

  await new Promise((resolve) => {
    stream.on("end", resolve);
    stream.on("close", resolve);
  });

  console.log("\n=== E2E Summary ===");
  console.table(
    Array.from(statsByFile.values()).map((r) => ({
      Suite: r.file,
      Passed: r.passed,
      Failed: r.failed,
      Skipped: r.skipped,
      DurationMs: Math.round(r.durationMs),
    }))
  );
  console.log(
    `Total: passed=${totalPassed}, failed=${totalFailed}, skipped=${totalSkipped}`
  );

  if (totalFailed > 0 || totalPassed === 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[run_e2e] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
