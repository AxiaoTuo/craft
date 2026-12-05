import { readFile } from "node:fs/promises";
import ts from "typescript";

const modulePaths = {
  "@/lib/tauri": "src/lib/tauri.ts",
  "@/lib/vault": "src/lib/vault.ts",
};

export async function loadTypeScript(path) {
  const content = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(content, {
    fileName: path,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  let output = outputText;
  for (const match of outputText.matchAll(/ from "([^"]+)"/gu)) {
    const name = match[1];
    const target = modulePaths[name] ? await moduleUrl(modulePaths[name]) : import.meta.resolve(name);
    output = output.replace(` from "${name}"`, ` from "${target}"`);
  }
  return encode(output);
}

function encode(source) {
  return `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
}

const cache = new Map();
export function moduleUrl(path) {
  if (!cache.has(path)) cache.set(path, loadTypeScript(path));
  return cache.get(path);
}

export async function importTypeScript(path) {
  return import(await moduleUrl(path));
}
