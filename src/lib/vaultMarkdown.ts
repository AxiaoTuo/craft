import type { JSONContent } from "@tiptap/core";
import { Marked, type Token, type Tokens } from "marked";

type VaultToken = Tokens.Generic & { text: string };
const markdown = new Marked({ gfm: true });
markdown.use({
  extensions: [
    {
      name: "vaultFormula",
      level: "block",
      tokenizer(source): VaultToken | undefined {
        const match = /^\$\$(?:\n([\s\S]*?)\n|([^\n$]+))\$\$(?=\n|$)/u.exec(source);
        if (match) return { type: "vaultFormula", raw: match[0], text: match[1] ?? match[2] };
      },
    },
    {
      name: "vaultWiki",
      level: "inline",
      start: (source) => /!?\[\[/u.exec(source)?.index,
      tokenizer(source): VaultToken | undefined {
        const match = /^!?\[\[([^\[\]\n]+)\]\]/u.exec(source);
        if (match) return { type: "vaultWiki", raw: match[0], text: match[1] };
      },
    },
    {
      name: "vaultInlineFormula",
      level: "inline",
      start: (source) => /\$[^\s$]/u.exec(source)?.index,
      tokenizer(source): VaultToken | undefined {
        const match = /^\$(?![\s$])([^$\n]*?\S)\$(?!\$)/u.exec(source);
        if (match) return { type: "vaultInlineFormula", raw: match[0], text: match[1] };
      },
    },
  ],
});

export function tokenizeVaultMarkdown(body: string) {
  return markdown.lexer(body);
}

function text(value: string): JSONContent[] {
  return value ? [{ type: "text", text: value }] : [];
}

function withMark(nodes: JSONContent[], mark: NonNullable<JSONContent["marks"]>[number]): JSONContent[] {
  return nodes.map((node) => node.type === "text" ? { ...node, marks: [...(node.marks ?? []), mark] } : node);
}

type ParseState = { unsupported: boolean };
function inline(tokens: Token[], state: ParseState): JSONContent[] {
  const content = tokens.flatMap((token): JSONContent[] => {
    switch (token.type) {
      case "text": {
        const value = token as Tokens.Text;
        return value.tokens ? inline(value.tokens, state) : text(value.text);
      }
      case "escape":
        return text((token as Tokens.Escape).text);
      case "strong":
      case "em":
      case "del":
        return withMark(inline((token as Tokens.Strong).tokens, state), {
          type: token.type === "strong" ? "bold" : token.type === "em" ? "italic" : "strike",
        });
      case "codespan": return withMark(text((token as Tokens.Codespan).text), { type: "code" });
      case "checkbox": return [];
      case "br": return [{ type: "hardBreak" }];
      case "link": {
        const link = token as Tokens.Link;
        if (!safeLink(link.href) || link.title || !token.raw.startsWith("[")) state.unsupported = true;
        return withMark(inline(link.tokens, state), { type: "link", attrs: { href: link.href } });
      }
      case "image": {
        const image = token as Tokens.Image;
        if (!isLocalAsset(image.href) || image.title) state.unsupported = true;
        return [{ type: "vaultImage", attrs: { path: image.href, alt: image.text } }];
      }
      case "vaultInlineFormula":
        return [{ type: "vaultInlineFormula", attrs: { formula: (token as VaultToken).text } }];
      case "vaultWiki": {
        const target = (token as VaultToken).text;
        return [{ type: "vaultWiki", attrs: { target, embed: token.raw.startsWith("!") } }];
      }
      default:
        state.unsupported = true;
        return text(token.raw);
    }
  });
  const merged: JSONContent[] = [];
  for (const node of content) {
    const previous = merged.at(-1);
    if (previous?.type === "text" && node.type === "text" &&
      JSON.stringify(previous.marks ?? []) === JSON.stringify(node.marks ?? [])) {
      previous.text = (previous.text ?? "") + (node.text ?? "");
    } else {
      merged.push(node);
    }
  }
  return merged;
}

function block(token: Token, state: ParseState): JSONContent {
  switch (token.type) {
    case "paragraph":
    case "text":
      return { type: "paragraph", content: inline((token as Tokens.Paragraph).tokens ?? [token], state) };
    case "heading": {
      const heading = token as Tokens.Heading;
      return { type: "heading", attrs: { level: heading.depth }, content: inline(heading.tokens, state) };
    }
    case "hr": return { type: "horizontalRule" };
    case "vaultFormula":
      return { type: "vaultFormula", attrs: { singleLine: !token.raw.includes("\n") }, content: text((token as VaultToken).text) };
    case "code": {
      const code = token as Tokens.Code;
      const language = code.lang || null;
      return { type: language === "mermaid" ? "vaultMermaid" : "codeBlock", attrs: { language }, content: text(code.text) };
    }
    case "blockquote": {
      const quote = token as Tokens.Blockquote;
      const callout = /^\[!([\w-]+)\](?:\n|$)/u.exec(quote.text);
      if (callout) {
        const remainder = quote.text.slice(callout[0].length);
        const inner = blocks(tokenizeVaultMarkdown(remainder), state);
        if (!inner.length) state.unsupported = true;
        return { type: "vaultCallout", attrs: { kind: callout[1] }, content: inner };
      }
      const inner = blocks(quote.tokens, state);
      if (!inner.length) state.unsupported = true;
      return { type: "blockquote", content: inner };
    }
    case "list": {
      const list = token as Tokens.List;
      const tasks = list.items.every((item) => item.task);
      if (!tasks && list.items.some((item) => item.task)) state.unsupported = true;
      if (tasks && list.ordered) state.unsupported = true;
      let gap = "";
      return {
        type: tasks ? "taskList" : list.ordered ? "orderedList" : "bulletList",
        attrs: list.ordered ? { start: list.start } : {},
        content: list.items.map((item) => {
          const content = blocks(item.tokens.filter((child) => child.type !== "checkbox"), state);
          if (!content.length || content[0].type !== "paragraph") content.unshift({ type: "paragraph" });
          const result = { type: tasks ? "taskItem" : "listItem", attrs: { mdBefore: gap, ...(tasks ? { checked: item.checked } : {}) }, content };
          gap = /\n+$/u.exec(item.raw)?.[0] ?? "\n";
          return result;
        }),
      };
    }
    case "table": {
      const table = token as Tokens.Table;
      return { type: "vaultTable", content: [table.header, ...table.rows].map((row, index) => ({
        type: "vaultTableRow",
        content: row.map((cell) => ({
          type: "vaultTableCell",
          attrs: { header: index === 0, align: cell.align ?? null },
          content: inline(cell.tokens, state),
        })),
      })) };
    }
    default:
      state.unsupported = true;
      return { type: "paragraph", content: text(token.raw) };
  }
}

function blocks(tokens: Token[], state: ParseState) {
  const nodes: JSONContent[] = [];
  let gap = "";
  for (const token of tokens) {
    if (token.type === "space") {
      gap += token.raw;
      continue;
    }
    const append = (next: Token) => {
      const node = block(next, state);
      node.attrs = { ...node.attrs, mdBefore: gap };
      nodes.push(node);
      gap = /\n+$/u.exec(next.raw)?.[0] ?? "";
    };
    if (token.type !== "list") {
      append(token);
      continue;
    }
    const list = token as Tokens.List;
    const groups: Tokens.ListItem[][] = [];
    for (const item of list.items) {
      const group = groups.at(-1);
      const previous = group?.at(-1);
      if (group && previous && (previous.task === item.task || !/\n{2,}$/u.test(previous.raw))) group.push(item);
      else groups.push([item]);
    }
    for (const items of groups) append({ ...list, items, raw: items.map((item) => item.raw).join("") });
    gap = /\n+$/u.exec(token.raw)?.[0] ?? "";
  }
  return nodes;
}

function escapeLiteral(value: string, lineStart: boolean): string {
  const escaped = value
    .replace(/[\\`*~\[\]<>]/gu, "\\$&")
    .replace(/_{2,}|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, (run) => run.replace(/_/gu, "\\_"))
    .replace(/\$(?=[^\s$\n]+[^\n]*?\$(?!\$))/gu, "\\$");
  const protectBlockStart = (line: string) => line
    .replace(/^( {0,3})(#{1,6}(?= |$)|[-+](?= )|-{3,}(?= *$))/u, "$1\\$2")
    .replace(/^( {0,3}\d{1,9})([.)])(?= )/u, "$1\\$2");
  const lines = escaped.split("\n");
  return lines.map((line, index) => index || lineStart ? protectBlockStart(line) : line).join("\n");
}

function encodeInline(nodes: JSONContent[] = [], table = false): string {
  // Keep adjacent marked spans together, including cases such as "***both***".
  let out = "";
  let active: { start: string; end: string }[] = [];
  for (const node of nodes) {
    let raw: string;
    switch (node.type) {
      case "hardBreak": raw = "  \n"; break;
      case "vaultInlineFormula": raw = `$${node.attrs?.formula ?? ""}$`; break;
      case "vaultWiki": raw = `${node.attrs?.embed ? "!" : ""}[[${node.attrs?.target ?? ""}]]`; break;
      case "vaultImage": raw = `![${node.attrs?.alt ?? ""}](${node.attrs?.path ?? ""})`; break;
      default: raw = node.text ?? "";
    }
    const decorations = (node.marks ?? []).map((mark) => {
      switch (mark.type) {
        case "bold": return { start: "**", end: "**" };
        case "italic": return { start: "*", end: "*" };
        case "strike": return { start: "~~", end: "~~" };
        case "code": return { start: "`", end: "`" };
        case "link": return { start: "[", end: `](${mark.attrs?.href ?? ""})` };
        default: return { start: "", end: "" };
      }
    });
    let common = 0;
    while (common < active.length && common < decorations.length &&
      active[common].start === decorations[common].start && active[common].end === decorations[common].end) common++;
    out += active.slice(common).reverse().map((mark) => mark.end).join("");
    out += decorations.slice(common).map((mark) => mark.start).join("");
    if (node.type === "text" && !node.marks?.some((mark) => mark.type === "code")) {
      raw = escapeLiteral(raw, out === "" || out.endsWith("\n"));
    }
    out += table ? raw.replace(/\|/gu, "\\|") : raw;
    active = decorations;
  }
  return out + active.reverse().map((mark) => mark.end).join("");
}

const separator: Record<string, string> = { left: ":---", center: ":---:", right: "---:" };

function serializeNode(node: JSONContent): string {
  const content = node.content ?? [];
  switch (node.type) {
    case "paragraph": return encodeInline(content);
    case "heading": return `${"#".repeat(node.attrs?.level ?? 1)} ${encodeInline(content)}`;
    case "horizontalRule": return "---";
    case "codeBlock":
    case "vaultMermaid": return `\`\`\`${node.type === "vaultMermaid" ? "mermaid" : node.attrs?.language ?? ""}\n${content.map((child) => child.text ?? "").join("")}\n\`\`\``;
    case "vaultFormula": {
      const formula = content.map((child) => child.text ?? "").join("");
      return node.attrs?.singleLine && !formula.includes("\n") ? `$$${formula}$$` : `$$\n${formula}\n$$`;
    }
    case "blockquote":
    case "vaultCallout": {
      const body = serializeBlocks(content);
      const quoted = node.type === "vaultCallout" ? `[!${node.attrs?.kind ?? "NOTE"}]${body ? `\n${body}` : ""}` : body;
      return quoted.split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
    }
    case "bulletList":
    case "orderedList":
    case "taskList":
      return content.map((item, index) => {
        const marker = node.type === "orderedList" ? `${(node.attrs?.start ?? 1) + index}.` : "-";
        const lines = serializeBlocks(item.content ?? []).split("\n");
        const first = node.type === "taskList" ? `[${item.attrs?.checked ? "x" : " "}] ${lines[0]}` : lines[0];
        const rest = lines.slice(1).map((line) => line ? `${" ".repeat(marker.length + 1)}${line}` : "");
        return (index ? item.attrs?.mdBefore || "\n" : "") + [`${marker} ${first}`, ...rest].join("\n");
      }).join("");
    case "vaultTable": {
      const [header, ...rows] = content;
      if (!header) return "";
      const rowText = (row: JSONContent) => `| ${(row.content ?? []).map((cell) => encodeInline(cell.content, true)).join(" | ")} |`;
      const divider = `| ${(header.content ?? []).map((cell) => separator[cell.attrs?.align] ?? "---").join(" | ")} |`;
      return [rowText(header), divider, ...rows.map(rowText)].join("\n");
    }
    default: return "";
  }
}

function serializeBlocks(nodes: JSONContent[]): string {
  return nodes.map((node, index) => {
    const originalGap = node.attrs?.mdBefore;
    const gap = index === 0 ? originalGap ?? "" : originalGap || "\n\n";
    return gap + serializeNode(node);
  }).join("");
}

export function serializeVaultMarkdown(document: JSONContent): string {
  return serializeBlocks(document.content ?? []);
}

// The editor treats the final line ending as a file boundary, and preserves all interior whitespace.
export function normalizeEditorMarkdown(body: string): string {
  return body.replace(/\r\n?/gu, "\n").replace(/\n+$/u, "");
}

export function parseVaultMarkdown(body: string) {
  const normalized = normalizeEditorMarkdown(body);
  const state = { unsupported: false };
  const content = blocks(tokenizeVaultMarkdown(normalized), state);
  const document: JSONContent = { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
  return { document, safe: !state.unsupported && serializeVaultMarkdown(document) === normalized };
}

export function safeLink(url: string): boolean {
  return /^(?:https?:\/\/|mailto:)/iu.test(url);
}

export function isLocalAsset(path: string): boolean {
  return Boolean(path) && !/^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path) && !/[\u0000-\u001f]/u.test(path);
}

export function semanticMarkdownDocument(node: JSONContent): unknown {
  const { mdBefore: _spacing, ...attrs } = node.attrs ?? {};
  return {
    type: node.type,
    text: node.text,
    attrs,
    marks: node.marks ?? [],
    content: node.content?.map(semanticMarkdownDocument) ?? [],
  };
}
