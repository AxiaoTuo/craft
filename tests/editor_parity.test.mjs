import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { importTypeScript } from "./load_typescript.mjs";

const { normalizeEditorMarkdown, parseVaultMarkdown, serializeVaultMarkdown, tokenizeVaultMarkdown } =
  await importTypeScript("src/lib/vaultMarkdown.ts");

const markdown = [
  "# 往返样本",
  "",
  "段落 **加粗**、*斜体*、`code`、[[未整理素材|素材]] 和 $x^2$。",
  "",
  "1. 第一项",
  "2. 第二项",
  "",
  "- 普通列表",
  "  - 嵌套条目",
  "",
  "- [ ] 待办",
  "- [x] 已完成",
  "",
  "> 这是一条引用",
  "",
  "> [!NOTE]",
  "> 保留这个提示。",
  "",
  "```ts",
  "const result = 3;",
  "```",
  "",
  "```mermaid",
  "flowchart TD",
  "  A --> B",
  "```",
  "",
  "$$",
  "f(x)=x^2",
  "$$",
  "",
  "| 左 | 中 |",
  "| --- | :---: |",
  "| 值 | 2 |",
  "",
  "![示意图](assets/diagram.png)",
].join("\n");

test("round-trips every supported Markdown block without altering the source", () => {
  const { safe, document } = parseVaultMarkdown(markdown);
  assert.equal(serializeVaultMarkdown(document), markdown);
  assert.equal(safe, true);
});

test("forces source mode for content that the visual editor cannot round-trip", () => {
  for (const source of ["<details>旧 HTML</details>", "- [ ] 待办\n- 混排", "标题\n=====", "![one](https://example.com/photo.png)", "~~~~\ncaptured\n~~~~", "[链接][ref]\n\n[ref]: https://example.com", "> [!NOTE]", ">"]) {
    assert.equal(parseVaultMarkdown(source).safe, false, source);
  }
  assert.equal(parseVaultMarkdown("").safe, true);
  assert.equal(parseVaultMarkdown("价格$$").safe, true);
  assert.equal(tokenizeVaultMarkdown("价格$$")[0].type, "paragraph");
  assert.equal(parseVaultMarkdown("# 标题\r\n\r\n保留正文\r\n").safe, true);
});

test("edits rich structures at their Markdown anchors", () => {
  const parsed = parseVaultMarkdown(markdown);
  const task = parsed.document.content.find((node) => node.type === "taskList");
  task.content[0].attrs.checked = true;
  const formula = parsed.document.content.find((node) => node.type === "vaultFormula");
  formula.content[0].text = "f(x)=2x";
  const edited = serializeVaultMarkdown(parsed.document);
  assert.equal(edited, markdown.replace("- [ ] 待办", "- [x] 待办").replace("f(x)=x^2", "f(x)=2x"));
});

test("checks tracked Markdown fixtures and optional local Blog-Notes templates", async () => {
  const files = ["basic_roundtrip.md", "blog_notes_sample.md", "rich_blocks.md", "tasks_and_tags.md", "edge_cases_malformed.md", "tags_edge_cases.md"]
    .map((name) => new URL(`./e2e/fixtures/markdown/${name}`, import.meta.url));
  if (process.env.XT_CRAFT_SAMPLE_VAULT) {
    const dir = `${process.env.XT_CRAFT_SAMPLE_VAULT}/90_System/templates`;
    for (const name of await readdir(dir)) if (name.endsWith(".md")) files.push(`${dir}/${name}`);
  }
  let visual = 0;
  let sampleVerified = false;
  for (const file of files) {
    const source = await readFile(file, "utf8");
    const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n(?:\r?\n)?/u, "");
    const result = parseVaultMarkdown(body);
    if (String(file).endsWith("blog_notes_sample.md")) {
      assert.equal(result.safe, true, "blog_notes_sample.md must round-trip cleanly");
      assert.equal(serializeVaultMarkdown(result.document), normalizeEditorMarkdown(body));
      sampleVerified = true;
    }
    if (result.safe) {
      visual++;
      assert.equal(serializeVaultMarkdown(result.document), normalizeEditorMarkdown(body));
    }
  }
  assert.ok(sampleVerified);
  assert.ok(visual, "at least one tracked fixture must use the visual editor");
});

test("preserves visual plain text that looks like Markdown syntax", () => {
  for (const plain of ["# heading", "**literal**", "[[literal]]", "1. plain item", "$a^2$"]) {
    const document = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: plain }] }] };
    const escaped = serializeVaultMarkdown(document);
    assert.notEqual(escaped, plain);
    const result = parseVaultMarkdown(escaped);
    assert.equal(result.safe, true, escaped);
    assert.equal(result.document.content[0].type, "paragraph");
    const children = result.document.content[0].content;
    assert.ok(children.every((child) => child.type === "text" && !child.marks?.length));
    assert.equal(children.map((child) => child.text).join(""), plain);
  }
  const singleLine = parseVaultMarkdown("$$x^2$$");
  assert.equal(singleLine.safe, true);
  assert.equal(singleLine.document.content[0].type, "vaultFormula");
});
