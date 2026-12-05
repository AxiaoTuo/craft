import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const FORBIDDEN_FRONTEND_MODULES = new Set([
  "fs",
  "node:fs",
  "node:fs/promises",
  "fs/promises",
  "child_process",
  "node:child_process",
  "@tauri-apps/plugin-fs",
]);

const ALLOWED_TAURI_CORE_IMPORTERS = new Set([
  "src/lib/tauri.ts",
  "src/lib/vault.ts",
]);

const ALLOWED_CATALOG_LITERAL_FILES = new Set([
  "src/lib/vaultWorkspaceBridge.ts",
]);

const REACT_HOOKS_WITH_DEPS = new Set(["useMemo", "useCallback", "useEffect"]);
const MOTION_STATE_PROPS = new Set(["animate", "initial", "exit"]);

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function posOf(sourceFile, node) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return `${line + 1}:${character + 1}`;
}

function collectWholeIdentArguments(node, out) {
  if (ts.isCallExpression(node)) {
    for (const arg of node.arguments) {
      if (ts.isIdentifier(arg)) {
        out.add(arg.text);
      }
    }
  }
  ts.forEachChild(node, (child) => collectWholeIdentArguments(child, out));
}

function containsCssVarLiteral(node) {
  if (
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
    node.text.includes("var(--")
  ) {
    return true;
  }
  let found = false;
  ts.forEachChild(node, (child) => {
    if (!found && containsCssVarLiteral(child)) found = true;
  });
  return found;
}

export function checkTypeScriptSource(relPath, content) {
  const violations = [];
  const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind);

  function visit(node) {
    // 1. Ban explicit `any` anywhere in src/**/*.{ts,tsx}
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      violations.push({
        rule: "no-explicit-any",
        file: relPath,
        location: posOf(sourceFile, node),
        message: "Explicit `any` is forbidden; use a concrete type or `unknown` with narrowing.",
      });
    }

    // 2. Restrict filesystem & Tauri IPC transport boundaries
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const mod = node.moduleSpecifier.text;
      if (FORBIDDEN_FRONTEND_MODULES.has(mod)) {
        violations.push({
          rule: "no-frontend-disk-bypass",
          file: relPath,
          location: posOf(sourceFile, node),
          message: `Frontend module must not import '${mod}'; route all persistence through src/lib/vault.ts or src/lib/tauri.ts.`,
        });
      }
      if (mod === "@tauri-apps/api/core" && !ALLOWED_TAURI_CORE_IMPORTERS.has(relPath)) {
        violations.push({
          rule: "ipc-transport-boundary",
          file: relPath,
          location: posOf(sourceFile, node),
          message: "Direct '@tauri-apps/api/core' invoke imports are restricted to src/lib/tauri.ts and src/lib/vault.ts.",
        });
      }
    }

    // 3. The desktop bundle must stay free of retired vault HTTP routes.
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
      node.text.includes("/api/v1/kb")
    ) {
      violations.push({
        rule: "vault-http-transport-boundary",
        file: relPath,
        location: posOf(sourceFile, node),
        message: "Desktop vault data access must use Tauri IPC.",
      });
    }

    // 4. Forbid scattered "90_System/catalog.md" literals outside vaultWorkspaceBridge.ts
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      node.text === "90_System/catalog.md" &&
      !ALLOWED_CATALOG_LITERAL_FILES.has(relPath)
    ) {
      violations.push({
        rule: "no-scattered-catalog-literal",
        file: relPath,
        location: posOf(sourceFile, node),
        message: "Import VAULT_CATALOG_NOTE_ID or isVaultCatalogNote from '@/lib/vaultWorkspaceBridge' instead of duplicating '90_System/catalog.md'.",
      });
    }

    // 5. Ban linear/tween Framer Motion transitions in JSX transition={{ ... }}
    if (
      ts.isJsxAttribute(node) &&
      node.name.getText(sourceFile) === "transition" &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression &&
      ts.isObjectLiteralExpression(node.initializer.expression)
    ) {
      for (const prop of node.initializer.expression.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const propName = prop.name.getText(sourceFile).replace(/^['"]|['"]$/gu, "");
        const propValue = ts.isStringLiteral(prop.initializer) ? prop.initializer.text : null;
        if (
          (propName === "ease" && propValue === "linear") ||
          (propName === "type" && propValue === "tween")
        ) {
          violations.push({
            rule: "framer-motion-spring-physics",
            file: relPath,
            location: posOf(sourceFile, prop),
            message: `Avoid '${propName}: "${propValue}"' in Framer Motion transitions; use CRAFT_SPRING / CRAFT_SNAPPY_SPRING / CRAFT_GENTLE_SPRING from '@/lib/motion'.`,
          });
        }
      }
    }

    // 6. Ban animating CSS custom properties (var(--...)) inside Framer Motion animate/initial/exit
    if (
      ts.isJsxAttribute(node) &&
      MOTION_STATE_PROPS.has(node.name.getText(sourceFile)) &&
      node.initializer &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression &&
      containsCssVarLiteral(node.initializer.expression)
    ) {
      violations.push({
        rule: "no-motion-css-var-animation",
        file: relPath,
        location: posOf(sourceFile, node),
        message: "Avoid animating CSS custom properties (`var(--...)`) inline in Framer Motion; style state colors via CSS classes/attributes so :hover and themes stay intact.",
      });
    }

    // 7. Require explicit type="..." on <motion.button> elements
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText(sourceFile) === "motion.button"
    ) {
      const hasType = node.attributes.properties.some(
        (attr) =>
          (ts.isJsxAttribute(attr) && attr.name.getText(sourceFile) === "type") ||
          ts.isJsxSpreadAttribute(attr)
      );
      if (!hasType) {
        violations.push({
          rule: "motion-button-explicit-type",
          file: relPath,
          location: posOf(sourceFile, node),
          message: '<motion.button> must declare an explicit `type` attribute (e.g. type="button").',
        });
      }
    }

    // 8. Catch React hook dep mismatch where callback passes bare object `x` while deps only list `x.prop`
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      REACT_HOOKS_WITH_DEPS.has(node.expression.text) &&
      node.arguments.length >= 2 &&
      (ts.isArrowFunction(node.arguments[0]) || ts.isFunctionExpression(node.arguments[0])) &&
      ts.isArrayLiteralExpression(node.arguments[1])
    ) {
      const deps = node.arguments[1].elements;
      const directDepIdents = new Set();
      const memberDepRoots = new Set();
      for (const el of deps) {
        if (ts.isIdentifier(el)) {
          directDepIdents.add(el.text);
        } else if (ts.isPropertyAccessExpression(el) && ts.isIdentifier(el.expression)) {
          memberDepRoots.add(el.expression.text);
        }
      }
      if (memberDepRoots.size > 0) {
        const passedWhole = new Set();
        collectWholeIdentArguments(node.arguments[0].body, passedWhole);
        for (const root of memberDepRoots) {
          if (passedWhole.has(root) && !directDepIdents.has(root)) {
            violations.push({
              rule: "hook-deps-object-capture",
              file: relPath,
              location: posOf(sourceFile, node),
              message: `${node.expression.text} passes whole '${root}' to a call while only listing '${root}.*' in its dependency array; pass only the dependent slice (e.g. { prop: ${root}.prop }) or list '${root}'.`,
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

export function runGuardrailChecks(rootDir) {
  const violations = [];

  // A. TypeScript & React AST checks across src/
  const tsFiles = walkFiles(path.join(rootDir, "src"), [".ts", ".tsx"]);
  for (const absPath of tsFiles) {
    const relPath = path.relative(rootDir, absPath).split(path.sep).join("/");
    const content = fs.readFileSync(absPath, "utf8");
    violations.push(...checkTypeScriptSource(relPath, content));
  }

  // B. macOS native feel CSS invariants (src/styles/globals.css)
  const globalsPath = path.join(rootDir, "src/styles/globals.css");
  if (!fs.existsSync(globalsPath)) {
    violations.push({
      rule: "macos-native-css",
      file: "src/styles/globals.css",
      location: "1:1",
      message: "Missing src/styles/globals.css.",
    });
  } else {
    const css = fs.readFileSync(globalsPath, "utf8");
    const requiredSnippets = [
      ["user-select: none", "Global user-select: none must stay enabled to prevent webby text selection."],
      ["-webkit-user-select: none", "Global -webkit-user-select: none must stay enabled for WKWebView."],
      ["-webkit-font-smoothing: antialiased", "macOS antialiased font smoothing must stay enabled."],
      ["overscroll-behavior: none", "Global overscroll-behavior: none must stay enabled."],
      ["*:focus", "Default browser blue focus outline must stay suppressed."],
      [".craft-selectable", "Explicit .craft-selectable opt-in class must exist for text editing areas."],
    ];
    for (const [needle, msg] of requiredSnippets) {
      if (!css.includes(needle)) {
        violations.push({
          rule: "macos-native-css",
          file: "src/styles/globals.css",
          location: "1:1",
          message: msg,
        });
      }
    }
  }

  // C. Native browser context menu suppression (AppShell.tsx)
  const appShellPath = path.join(rootDir, "src/components/layout/AppShell.tsx");
  if (fs.existsSync(appShellPath)) {
    const shell = fs.readFileSync(appShellPath, "utf8");
    if (!shell.includes("onContextMenu") || !shell.includes("preventDefault()")) {
      violations.push({
        rule: "macos-native-contextmenu",
        file: "src/components/layout/AppShell.tsx",
        location: "1:1",
        message: "AppShell must globally suppress default browser context menu via onContextMenu + preventDefault().",
      });
    }
  }

  // D. Canonical spring physics constants (src/lib/motion.ts)
  const motionPath = path.join(rootDir, "src/lib/motion.ts");
  if (fs.existsSync(motionPath)) {
    const motion = fs.readFileSync(motionPath, "utf8");
    if (
      !motion.includes("export const CRAFT_SPRING") ||
      !motion.includes('type: "spring"') ||
      !motion.includes("stiffness: 350") ||
      !motion.includes("damping: 30")
    ) {
      violations.push({
        rule: "framer-motion-spring-physics",
        file: "src/lib/motion.ts",
        location: "1:1",
        message: "CRAFT_SPRING must define canonical spring physics (type: 'spring', stiffness: 350, damping: 30).",
      });
    }
  }

  // E. Vault writer system-readonly invariants
  const writerPath = path.join(rootDir, "src-tauri/src/vault/writer.rs");
  if (fs.existsSync(writerPath)) {
    const writerRs = fs.readFileSync(writerPath, "utf8");
    const matches = writerRs.match(/if\s+is_system_readonly_note\(/gu) ?? [];
    if (matches.length < 2) {
      violations.push({
        rule: "vault-system-readonly-guard",
        file: "src-tauri/src/vault/writer.rs",
        location: "1:1",
        message: "Both frontmatter update and body update in writer.rs must enforce is_system_readonly_note().",
      });
    }
  }

  return violations;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const violations = runGuardrailChecks(rootDir);
  if (violations.length > 0) {
    console.error(`Guardrail lint failed with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  [${v.rule}] ${v.file}:${v.location} — ${v.message}`);
    }
    process.exit(1);
  }
  console.log("Guardrail lint passed: 0 violations.");
}
