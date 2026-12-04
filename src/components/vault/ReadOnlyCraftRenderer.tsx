import { Node, mergeAttributes, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import { TextStyle } from "@tiptap/extension-text-style";
import { CraftBlockAttributes } from "@/components/editor/extensions/CraftBlockAttributes";
import { CraftCalloutBlock } from "@/components/editor/extensions/CraftCalloutBlock";
import { CraftCardBlock } from "@/components/editor/extensions/CraftCardBlock";
import { CraftCodeBlock } from "@/components/editor/extensions/CraftCodeBlock";
import { CraftDivider } from "@/components/editor/extensions/CraftDivider";
import { CraftEquationBlock, CraftInlineEquation } from "@/components/editor/extensions/CraftEquationBlock";
import { CraftFileBlock } from "@/components/editor/extensions/CraftFileBlock";
import { CraftImageBlock } from "@/components/editor/extensions/CraftImageBlock";
import { CraftMermaidBlock } from "@/components/editor/extensions/CraftMermaidBlock";
import { CraftPageBreakBlock } from "@/components/editor/extensions/CraftPageBreakBlock";
import { CraftTableBlock } from "@/components/editor/extensions/CraftTableBlock";
import { CraftTaskItem } from "@/components/editor/extensions/CraftTaskItem";
import { CraftToggleBlock } from "@/components/editor/extensions/CraftToggleBlock";
import { CraftDateBadge } from "@/components/editor/extensions/CraftWikiLink";
import { blocksToTiptapDoc } from "@/lib/editorBridge";
import { resolveVaultImageSrc } from "@/lib/vault";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Block } from "@/types/block";
import type { VaultDetail, VaultNote } from "@/types/vault";

const VaultWikiLink = Node.create({
  name: "vaultWikiLink",
  inline: true,
  group: "inline",
  atom: true,
  addAttributes() {
    return { label: { default: "" }, noteId: { default: null }, heading: { default: null }, asset: { default: null } };
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["button", mergeAttributes(HTMLAttributes, {
      class: "vault-link-chip", type: "button", "data-vault-link": "",
      "data-note-id": node.attrs.noteId, "data-heading": node.attrs.heading,
      "data-asset": node.attrs.asset, "aria-disabled": !node.attrs.noteId && !node.attrs.asset ? "true" : null,
    }), String(node.attrs.label)];
  },
  renderText({ node }) { return String(node.attrs.label); },
});

const readonlyExtensions = [
  StarterKit.configure({ codeBlock: false, horizontalRule: false, undoRedo: false, heading: { levels: [1, 2, 3] },
    link: { openOnClick: false, HTMLAttributes: { rel: "noopener noreferrer" } } }),
  CraftDivider, CraftBlockAttributes, TaskList, CraftTaskItem.configure({ onReadOnlyChecked: () => false }),
  CraftCodeBlock, CraftCalloutBlock, CraftImageBlock, CraftCardBlock, CraftToggleBlock, CraftTableBlock,
  CraftEquationBlock, CraftInlineEquation, CraftMermaidBlock, CraftFileBlock, CraftPageBreakBlock,
  CraftDateBadge, VaultWikiLink, TextStyle, Color, Highlight.configure({ multicolor: true }),
];

function readerDocument(detail: VaultDetail): JSONContent {
  const refs = new Map(detail.references.map((ref) => [ref.raw, ref]));
  const rich = (node: JSONContent): JSONContent[] => {
    if (node.type !== "text" || !node.text || node.marks?.some((mark) => mark.type === "code")) {
      return [{ ...node, content: node.content?.flatMap(rich) }];
    }
    const out: JSONContent[] = [];
    let end = 0;
    for (const match of node.text.matchAll(/!?\[\[[^\[\]\n]+\]\]/g)) {
      const ref = refs.get(match[0]);
      if (!ref) continue;
      const start = match.index ?? 0;
      if (start > end) out.push({ ...node, text: node.text.slice(end, start) });
      out.push({ type: "vaultWikiLink", attrs: { label: ref.name, noteId: ref.noteId, heading: ref.heading, asset: ref.asset ? resolveVaultImageSrc(ref.asset) : null } });
      end = start + match[0].length;
    }
    if (end < node.text.length) out.push({ ...node, text: node.text.slice(end) });
    return out;
  };
  const imageWidths = new Map<string, number>();
  const blocks: Block[] = detail.blocks.map((block, index) => {
    const id = `vault-${index}`;
    if (block.content.vaultImageWidth) imageWidths.set(id, block.content.vaultImageWidth);
    const content = {
      ...block.content,
      ...(typeof block.content.imageSrc === "string"
        ? { imageSrc: resolveVaultImageSrc(block.content.imageSrc) }
        : {}),
      inlineContent: block.content.inlineContent?.flatMap(rich),
    };
    return { ...block, content, id, parentId: null, rank: "" };
  });
  const document = blocksToTiptapDoc(blocks);
  for (const node of document.content ?? []) {
    if (node.type !== "craftImage" || typeof node.attrs?.blockId !== "string") continue;
    const width = imageWidths.get(node.attrs.blockId);
    if (width) node.attrs.vaultImageWidth = width;
  }
  return document;
}

export function scrollVaultHeading(element: HTMLElement | null, title: string) {
  const heading = [...(element?.querySelectorAll("h1,h2,h3") ?? [])].find((node) => node.textContent?.trim() === title.trim());
  heading?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export function ReadOnlyCraftRenderer({ detail, heading, notes, onOpen }: {
  detail: VaultDetail;
  heading?: string;
  notes: VaultNote[];
  onOpen: (id: string, background?: boolean, heading?: string) => void;
}) {
  const content = useMemo(() => readerDocument(detail), [detail]);
  const editor = useEditor({ editable: false, extensions: readonlyExtensions, content,
    editorProps: { attributes: { class: "craft-prosemirror vault-prose" } } }, [content]);
  const area = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [preview, setPreview] = useState<{ text: string; x: number; y: number } | null>(null);
  const cancelPreview = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setPreview(null);
  };
  useEffect(() => {
    if (!editor || !heading) return;
    const frame = requestAnimationFrame(() => scrollVaultHeading(area.current, heading));
    return () => cancelAnimationFrame(frame);
  }, [editor, heading]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  return (
    <div ref={area} className="select-text" onClick={(event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-vault-link]") : null;
      if (!target) return;
      event.preventDefault();
      if (target.dataset.noteId === detail.note.id && target.dataset.heading) scrollVaultHeading(area.current, target.dataset.heading);
      else if (target.dataset.noteId) onOpen(target.dataset.noteId, event.metaKey, target.dataset.heading);
      else if (target.dataset.asset) window.open(resolveVaultImageSrc(target.dataset.asset), "_blank", "noopener");
    }} onMouseOver={(event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-vault-link]") : null;
      const note = notes.find((candidate) => candidate.id === target?.dataset.noteId);
      if (!target || !note) return;
      cancelPreview();
      const rect = target.getBoundingClientRect();
      timer.current = setTimeout(() => setPreview({ text: note.summary || note.title, x: Math.min(rect.left, window.innerWidth - 280), y: rect.bottom + 5 }), 300);
    }} onMouseOut={cancelPreview} onBlur={cancelPreview}>
      <EditorContent editor={editor} />
      {preview && <div className="vault-link-preview" role="tooltip" style={{ left: preview.x, top: preview.y }}>{preview.text}</div>}
    </div>
  );
}
