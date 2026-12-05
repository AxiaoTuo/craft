import { createElement, Fragment, useEffect, useId, useRef } from "react";
import type { Token, Tokens } from "marked";
import { isLocalAsset, safeLink, tokenizeVaultMarkdown } from "@/lib/vaultMarkdown";
import { resolveVaultImageSrc, vaultAssetUrl } from "@/lib/vault";
import { renderMermaidToSvg } from "@/lib/mermaidRenderer";
import { renderTexToMathML } from "@/lib/texRenderer";
import { useShellStore } from "@/store/useShellStore";
import type { VaultDetail } from "@/types/vault";
import type { OpenNote } from "./VaultReader";

type Context = { detail: VaultDetail; open: OpenNote; theme: "light" | "dark" };

export function vaultImageSource(noteId: string, path: string): string | undefined {
  if (!isLocalAsset(path)) return undefined;
  const clean = path.split("/").map((segment) => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
  if (clean.some((segment) => /[\/\\\u0000]/u.test(segment))) return undefined;
  const atVaultRoot = /^(?:00_Inbox|10_Sources|20_Knowledge|30_Me|40_Content|90_System)$/u.test(clean[0]);
  const resolved = atVaultRoot ? [] : noteId.split("/").slice(0, -1);
  for (const segment of clean) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!resolved.length) return undefined;
      resolved.pop();
    } else resolved.push(segment);
  }
  return resolved.length ? vaultAssetUrl(resolved.join("/")) : undefined;
}

export function MathPreview({ formula, inline = false }: { formula: string; inline?: boolean }) {
  const result = renderTexToMathML(formula, !inline);
  return result.ok
    ? <span className="vault-math" dangerouslySetInnerHTML={{ __html: result.mathml }} />
    : <code title={result.error}>{formula}</code>;
}

export function MermaidPreview({ code, theme }: { code: string; theme: Context["theme"] }) {
  const id = useId().replace(/[^\w]/gu, "");
  const rendered = renderMermaidToSvg(code, theme);
  if (!rendered.ok) return <pre title={rendered.error}>{code}</pre>;
  const svg = rendered.svg.replace(/(id="|url\(#)([^")]+)/gu, (_match, prefix: string, value: string) => prefix + id + value);
  return <div className="vault-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function wiki(raw: string, target: string, context: Context) {
  const link = context.detail.references.find((ref) => ref.raw === raw);
  const alias = target.split("|")[1];
  const label = link?.name ?? alias ?? target;
  if (link?.asset && raw.startsWith("!") && !link.asset.toLowerCase().endsWith(".pdf")) {
    const width = alias && /^\d+$/u.test(alias) ? Number(alias) : undefined;
    return <img src={resolveVaultImageSrc(link.asset)} width={width || undefined} alt={width ? "" : label} />;
  }
  if (link?.asset) return <a href={resolveVaultImageSrc(link.asset)} target="_blank" rel="noreferrer">{label}</a>;
  if (link?.noteId) {
    const noteId = link.noteId;
    return <button className="vault-link-chip" type="button" onClick={(event) =>
      context.open(noteId, event.metaKey || event.ctrlKey, link.heading ?? undefined)
    }>{label}</button>;
  }
  return <span className="vault-link-chip" title="未解析的双链">{label}</span>;
}

function rendering(tokens: Token[], context: Context) {
  return tokens.map((token, index) => <Fragment key={index}>{render(token, context)}</Fragment>);
}

function render(token: Token, context: Context): React.ReactNode {
  switch (token.type) {
    case "space":
    case "def": return null;
    case "paragraph": return <p>{rendering((token as Tokens.Paragraph).tokens, context)}</p>;
    case "heading": {
      const heading = token as Tokens.Heading;
      return createElement(`h${heading.depth}`, { "data-vault-heading": "" }, rendering(heading.tokens, context));
    }
    case "vaultWiki": return wiki(token.raw, token.text, context);
    case "vaultInlineFormula": return <MathPreview formula={token.text} inline />;
    case "vaultFormula": return <div><MathPreview formula={token.text} /></div>;
    case "code": {
      const code = token as Tokens.Code;
      return code.lang === "mermaid" ? <MermaidPreview code={code.text} theme={context.theme} /> : <pre><code>{code.text}</code></pre>;
    }
    case "blockquote": {
      const quote = token as Tokens.Blockquote;
      const callout = /^\[!([\w-]+)\](?:\n|$)/u.exec(quote.text);
      return callout ? (
        <blockquote className="vault-callout">
          <strong>{callout[1]}</strong>
          {rendering(tokenizeVaultMarkdown(quote.text.slice(callout[0].length)), context)}
        </blockquote>
      ) : <blockquote>{rendering(quote.tokens, context)}</blockquote>;
    }
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => (
        <li key={index} className={item.task ? "vault-preview-task" : undefined}>{rendering(item.tokens, context)}</li>
      ));
      return list.ordered ? <ol start={Number(list.start) || 1}>{items}</ol> : <ul>{items}</ul>;
    }
    case "checkbox": return <input type="checkbox" aria-label="待办状态" checked={Boolean(token.checked)} disabled />;
    case "table": {
      const table = token as Tokens.Table;
      return <table>
        <thead><tr>{table.header.map((cell, index) => <th key={index} style={{ textAlign: cell.align ?? undefined }}>{rendering(cell.tokens, context)}</th>)}</tr></thead>
        <tbody>{table.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => (
          <td key={column} style={{ textAlign: cell.align ?? undefined }}>{rendering(cell.tokens, context)}</td>
        ))}</tr>)}</tbody>
      </table>;
    }
    case "strong": return <strong>{rendering((token as Tokens.Strong).tokens, context)}</strong>;
    case "em": return <em>{rendering((token as Tokens.Em).tokens, context)}</em>;
    case "del": return <del>{rendering((token as Tokens.Del).tokens, context)}</del>;
    case "codespan": return <code>{token.text}</code>;
    case "br": return <br />;
    case "hr": return <hr />;
    case "link": {
      const link = token as Tokens.Link;
      const inner = rendering(link.tokens, context);
      return safeLink(link.href) ? <a href={link.href} target="_blank" rel="noreferrer">{inner}</a> : inner;
    }
    case "image": {
      const image = token as Tokens.Image;
      const source = vaultImageSource(context.detail.note.id, image.href);
      return source ? <img src={source} alt={image.text} loading="lazy" /> : <span>{image.text || image.raw}</span>;
    }
    case "text": {
      const node = token as Tokens.Text;
      return node.tokens ? rendering(node.tokens, context) : node.text;
    }
    case "escape": return token.text;
    default: return token.raw;
  }
}

function headingText(tokens: Token[]): string {
  return tokens.map((token) => {
    if (token.type === "vaultWiki") return (token as Tokens.Generic).text.split("|").at(-1);
    const node = token as Tokens.Text;
    return node.tokens ? headingText(node.tokens) : node.text ?? node.raw;
  }).join("");
}

export function vaultOutline(markdown: string) {
  const headings: { index: number; level: number; title: string; from: number; to: number }[] = [];
  let cursor = 0;
  for (const token of tokenizeVaultMarkdown(markdown)) {
    const start = markdown.indexOf(token.raw, cursor);
    if (start >= 0) cursor = start + token.raw.length;
    if (token.type !== "heading") continue;
    const heading = token as Tokens.Heading;
    headings.push({ index: headings.length, level: heading.depth, title: headingText(heading.tokens), from: start, to: cursor });
  }
  return headings;
}

export function scrollVaultHeading(element: HTMLElement | null, title: string, index?: number) {
  const headings = element?.querySelectorAll("h1,h2,h3,h4,h5,h6");
  const directHeadings = [...headings ?? []].filter((node) => node.parentElement?.classList.contains("vault-prose"));
  const heading = index === undefined
    ? [...headings ?? []].find((node) => node.textContent?.trim() === title.trim())
    : directHeadings[index];
  heading?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function VaultMarkdownPreview({ detail, heading, onOpen }: { detail: VaultDetail; heading?: string; onOpen: OpenNote }) {
  const area = useRef<HTMLDivElement>(null);
  const theme = useShellStore((state) => state.theme);
  useEffect(() => { if (heading) scrollVaultHeading(area.current, heading); }, [detail, heading]);
  return (
    <div ref={area} className="vault-prose craft-selectable">
      {rendering(tokenizeVaultMarkdown(detail.body), { detail, open: onOpen, theme })}
    </div>
  );
}
