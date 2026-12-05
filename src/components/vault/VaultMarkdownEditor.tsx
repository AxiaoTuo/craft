import { Editor, Extension, Node, mergeAttributes } from "@tiptap/core";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type NodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { BubbleMenu } from "@tiptap/react/menus";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { isLocalAsset, normalizeEditorMarkdown, parseVaultMarkdown, safeLink, semanticMarkdownDocument, serializeVaultMarkdown } from "@/lib/vaultMarkdown";
import { useShellStore } from "@/store/useShellStore";
import type { VaultNote } from "@/types/vault";
import { MathPreview, MermaidPreview, vaultImageSource } from "./VaultMarkdownPreview";

const mdSpacing = Extension.create({
  name: "mdSpacing",
  addGlobalAttributes() {
    return [{
      types: ["paragraph", "heading", "horizontalRule", "codeBlock", "blockquote", "bulletList", "orderedList", "taskList", "listItem", "taskItem", "vaultCallout", "vaultFormula", "vaultMermaid", "vaultTable"],
      attributes: { mdBefore: { default: null, rendered: false } },
    }];
  },
});

const Wiki = Node.create({
  name: "vaultWiki", inline: true, group: "inline", atom: true,
  addAttributes() { return { target: { default: "" }, embed: { default: false } }; },
  renderHTML({ node }) {
    return ["span", { class: "vault-link-chip" }, `${node.attrs.embed ? "!" : ""}[[${node.attrs.target}]]`];
  },
  addNodeView() {
    return ReactNodeViewRenderer(({ node, selected, updateAttributes }) => (
      <NodeViewWrapper as="span" className="vault-link-chip" contentEditable={false}>
        {selected
          ? <input aria-label="编辑双链目标" value={node.attrs.target} onChange={(event) => updateAttributes({ target: event.target.value })} />
          : `${node.attrs.embed ? "!" : ""}[[${node.attrs.target}]]`}
      </NodeViewWrapper>
    ), { as: "span" });
  },
});

const InlineFormula = Node.create({
  name: "vaultInlineFormula", inline: true, group: "inline", atom: true,
  addAttributes() { return { formula: { default: "" } }; },
  renderHTML({ node }) { return ["code", `$${node.attrs.formula}$`]; },
  addNodeView() {
    return ReactNodeViewRenderer(({ node, updateAttributes }) => (
      <NodeViewWrapper as="span" contentEditable={false} className="vault-inline-formula">
        <MathPreview formula={node.attrs.formula} inline />
        <input aria-label="行内公式" value={node.attrs.formula} onChange={(event) => updateAttributes({ formula: event.target.value })} />
      </NodeViewWrapper>
    ), { as: "span" });
  },
});

function ImageEditor({ node, updateAttributes, noteId }: NodeViewProps & { noteId: string }) {
  const path = node.attrs.path as string;
  const source = vaultImageSource(noteId, path);
  return (
    <NodeViewWrapper as="span" contentEditable={false} className="vault-inline-image">
      {source && <img src={source} alt={node.attrs.alt} />}
      <label>图片路径 <input value={path} onChange={(event) => updateAttributes({ path: event.target.value })} /></label>
      <label>替代文字 <input value={node.attrs.alt} onChange={(event) => updateAttributes({ alt: event.target.value })} /></label>
    </NodeViewWrapper>
  );
}

const Image = Node.create({
  name: "vaultImage", inline: true, group: "inline", atom: true,
  addOptions() { return { noteId: "" }; },
  addAttributes() { return { path: { default: "" }, alt: { default: "" } }; },
  renderHTML({ node }) { return ["span", node.attrs.alt || node.attrs.path]; },
  addNodeView() {
    const noteId = this.options.noteId;
    return ReactNodeViewRenderer((props) => <ImageEditor {...props} noteId={noteId} />, { as: "span", attrs: { "data-note-id": noteId } });
  },
});

const Callout = Node.create({
  name: "vaultCallout", group: "block", content: "block+", defining: true,
  addAttributes() { return { kind: { default: "NOTE" } }; },
  renderHTML({ node }) {
    return ["blockquote", { class: "vault-callout", "data-kind": node.attrs.kind }, 0];
  },
});

const BlockFormula = Node.create({
  name: "vaultFormula", group: "block", content: "text*", marks: "", code: true, defining: true,
  addAttributes() { return { singleLine: { default: false, rendered: false } }; },
  renderHTML() { return ["pre", { class: "vault-formula-source" }, ["code", 0]]; },
  addNodeView() {
    return ReactNodeViewRenderer(({ node }) => (
      <NodeViewWrapper className="vault-special-editor">
        <div contentEditable={false}><MathPreview formula={node.textContent} /></div>
        <NodeViewContent className="vault-code-area" aria-label="块级公式源码" />
      </NodeViewWrapper>
    ));
  },
});

function MermaidNodeView({ node }: NodeViewProps) {
  const theme = useShellStore((state) => state.theme);
  return (
    <NodeViewWrapper className="vault-special-editor">
      <div contentEditable={false}>
        <MermaidPreview code={node.textContent} theme={theme} />
      </div>
      <NodeViewContent className="vault-code-area" aria-label="Mermaid 源码" />
    </NodeViewWrapper>
  );
}

const Mermaid = BlockFormula.extend({
  name: "vaultMermaid",
  renderHTML() { return ["pre", { class: "vault-mermaid-source" }, ["code", 0]]; },
  addNodeView() {
    return ReactNodeViewRenderer(MermaidNodeView);
  },
});

const Table = Node.create({
  name: "vaultTable", group: "block", content: "vaultTableRow+",
  renderHTML() { return ["table", ["tbody", 0]]; },
});
const Row = Node.create({
  name: "vaultTableRow", content: "vaultTableCell+",
  renderHTML() { return ["tr", 0]; },
});
const Cell = Node.create({
  name: "vaultTableCell", content: "inline*", isolating: true,
  addAttributes() { return { header: { default: false, rendered: false }, align: { default: null, rendered: false } }; },
  renderHTML({ node, HTMLAttributes }) {
    const align = ["left", "center", "right"].includes(node.attrs.align) ? node.attrs.align : "left";
    return [node.attrs.header ? "th" : "td", mergeAttributes(HTMLAttributes, { style: `text-align:${align}` }), 0];
  },
  addKeyboardShortcuts() {
    return { Enter: () => this.editor.isActive(this.name) };
  },
});

function findInEditor(editor: Editor, needle: string) {
  const matches: { from: number; to: number }[] = [];
  if (!needle) return matches;
  editor.state.doc.descendants((node, position) => {
    if (!node.isText || !node.text) return;
    let at = node.text.indexOf(needle);
    while (at >= 0) {
      matches.push({ from: position + at, to: position + at + needle.length });
      at = node.text.indexOf(needle, at + needle.length);
    }
  });
  return matches;
}

export function VaultMarkdownEditor({ noteId, initialBody, notes, onChange, onFallbackToSource }: {
  noteId: string;
  initialBody: string;
  notes: VaultNote[];
  onChange: (body: string, representable: boolean) => void;
  onFallbackToSource: () => void;
}) {
  const [insert, setInsert] = useState("");
  const [value, setValue] = useState("");
  const [find, setFind] = useState(false);
  const [needle, setNeedle] = useState("");
  const [replacement, setReplacement] = useState("");
  const [slash, setSlash] = useState<{ from: number; to: number; term: string } | null>(null);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ trailingNode: false, underline: false, link: { openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: safeLink } }),
      TaskList, TaskItem.configure({ nested: true }), mdSpacing, Wiki, InlineFormula,
      Image.configure({ noteId }), Callout, BlockFormula, Mermaid, Table, Row, Cell,
    ],
    content: parseVaultMarkdown(initialBody).document,
    editorProps: { attributes: { class: "vault-prose vault-rich-editor craft-selectable", "aria-label": "可视化正文编辑器" } },
    onCreate({ editor: current }) {
      const content = current.getJSON();
      try {
        current.state.doc.check();
        if (serializeVaultMarkdown(content) !== normalizeEditorMarkdown(initialBody)) onFallbackToSource();
      } catch {
        onFallbackToSource();
      }
    },
    onTransaction({ editor: current }) {
      const { selection } = current.state;
      const { $from } = selection;
      const before = selection.empty && $from.parent.isTextblock && !$from.parent.type.spec.code
        ? $from.parent.textBetween(0, $from.parentOffset, "\n", "\uFFFC")
        : "";
      const command = /(?:^|\s)\/([^\s/]*)$/u.exec(before);
      setSlash(command ? { from: selection.from - command[1].length - 1, to: selection.from, term: command[1] } : null);
    },
    onUpdate({ editor: current }) {
      const content = current.getJSON();
      const next = serializeVaultMarkdown(content);
      const parsed = parseVaultMarkdown(next);
      let representable = false;
      try {
        const roundTrip = current.schema.nodeFromJSON(parsed.document);
        roundTrip.check();
        representable = parsed.safe && JSON.stringify(semanticMarkdownDocument(content)) ===
          JSON.stringify(semanticMarkdownDocument(roundTrip.toJSON()));
      } catch {
        // Keep the live editor open, preserving the draft until it can be serialized.
      }
      const trailing = /(?:\r?\n)+$/u.exec(initialBody)?.[0] ?? "";
      onChange(next + trailing, representable);
    },
  });

  useEffect(() => {
    const openFind = (event: Event) => { event.preventDefault(); setFind(true); };
    window.addEventListener("edit.find", openFind);
    return () => window.removeEventListener("edit.find", openFind);
  }, []);

  if (!editor) return null;
  const matches = () => findInEditor(editor, needle);
  const add = (kind: string, command?: { from: number; to: number }) => {
    if (command) editor.chain().focus().deleteRange(command).run();
    if (kind === "image" || kind === "wiki") {
      if (command) { setInsert(kind); setValue(""); return; }
    }
    const chain = editor.chain().focus();
    const sample = (source: string) => chain.insertContent(parseVaultMarkdown(source).document.content ?? []).run();
    setInsert("");
    setValue("");
    switch (kind) {
      case "heading": chain.toggleHeading({ level: 2 }).run(); break;
      case "list": chain.toggleBulletList().run(); break;
      case "ordered": chain.toggleOrderedList().run(); break;
      case "task": chain.toggleTaskList().run(); break;
      case "quote": chain.toggleBlockquote().run(); break;
      case "code": chain.toggleCodeBlock().run(); break;
      case "callout": sample("> [!NOTE]\n> 内容"); break;
      case "mermaid": sample(["```mermaid", "flowchart TD", "  A --> B", "```"].join("\n")); break;
      case "formula": sample("$$\nx^2\n$$"); break;
      case "table": sample("| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |"); break;
      case "inline": chain.insertContent({ type: "vaultInlineFormula", attrs: { formula: "x^2" } }).run(); break;
      case "image":
        if (isLocalAsset(value)) chain.insertContent({ type: "vaultImage", attrs: { path: value, alt: "" } }).run();
        break;
      case "wiki":
        if (value.trim() && !/[\[\]\n]/u.test(value)) chain.insertContent({ type: "vaultWiki", attrs: { target: value.trim() } }).run();
        break;
    }
  };
  const format = (kind: "bold" | "italic" | "code") => {
    const chain = editor.chain().focus();
    if (kind === "bold") chain.toggleBold().run();
    else if (kind === "italic") chain.toggleItalic().run();
    else chain.toggleCode().run();
  };
  const commands = [
    ["heading", "标题"], ["list", "无序列表"], ["ordered", "有序列表"], ["task", "待办"],
    ["quote", "引用"], ["code", "代码块"], ["callout", "Callout"], ["mermaid", "Mermaid"],
    ["formula", "块级公式"], ["inline", "行内公式"], ["table", "表格"], ["image", "库内图片"], ["wiki", "双链"],
  ];
  const slashMatches = slash ? commands.filter(([kind, label]) =>
    kind.includes(slash.term.toLowerCase()) || label.toLowerCase().includes(slash.term.toLowerCase())
  ) : [];
  return (
    <>
      <BubbleMenu editor={editor} className="vault-inline vault-editor-bubble" shouldShow={({ state }) => !state.selection.empty}>
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("bold")}>粗体</button>
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("italic")}>斜体</button>
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => format("code")}>行内代码</button>
      </BubbleMenu>
      <div className="vault-inline vault-markdown-tools">
        <select aria-label="插入 Markdown 内容" value={insert} onChange={(event) => {
          const kind = event.target.value;
          if (kind === "wiki" || kind === "image") { setValue(""); setInsert(kind); }
          else if (kind) add(kind);
          else setInsert("");
        }}>
          <option value="">插入内容…</option>
          {commands.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
        <button type="button" onClick={() => setFind(!find)}>查找替换</button>
      </div>
      <AnimatePresence initial={false}>
        {insert && (
          <motion.form
            key="vault-editor-insert"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={CRAFT_SNAPPY_SPRING}
            className="vault-inline vault-markdown-tools"
            onSubmit={(event) => { event.preventDefault(); add(insert); }}
          >
            <input aria-label={insert === "wiki" ? "双链目标" : "图片路径"} list={insert === "wiki" ? "vault-editor-wiki" : undefined} value={value} onChange={(event) => setValue(event.target.value)} />
            {insert === "wiki" && <datalist id="vault-editor-wiki">{notes.filter((note) => note.id !== noteId).map((note) => <option key={note.id} value={note.stem}>{note.title}</option>)}</datalist>}
            <button type="submit" disabled={insert === "image" ? !isLocalAsset(value) : !value.trim()}>插入</button>
            <button type="button" onClick={() => setInsert("")}>取消</button>
          </motion.form>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {find && (
          <motion.div
            key="vault-editor-find"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={CRAFT_SNAPPY_SPRING}
            className="vault-inline vault-markdown-tools"
          >
            <input autoFocus aria-label="查找正文" value={needle} onChange={(event) => setNeedle(event.target.value)} />
            <input aria-label="替换为" value={replacement} onChange={(event) => setReplacement(event.target.value)} />
            <button type="button" disabled={!needle} onClick={() => {
              const results = matches();
              const next = results.find((match) => match.from >= editor.state.selection.to) ?? results[0];
              if (next) editor.chain().focus().setTextSelection(next).scrollIntoView().run();
            }}>查找下一个</button>
            <button type="button" disabled={!needle} onClick={() => {
              const chain = editor.chain().focus();
              for (const match of matches().reverse()) {
                if (replacement) chain.insertContentAt(match, { type: "text", text: replacement });
                else chain.deleteRange(match);
              }
              chain.run();
            }}>全部替换</button>
            <button type="button" onClick={() => setFind(false)}>关闭</button>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {slash && slashMatches.length > 0 && (
          <motion.div
            key="vault-editor-slash"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={CRAFT_SNAPPY_SPRING}
            className="vault-inline vault-markdown-tools vault-slash-menu"
            aria-label="斜杠命令"
          >
            {slashMatches.map(([kind, label]) => (
              <button key={kind} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => add(kind, slash)}>{label}</button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      <EditorContent editor={editor} onKeyDownCapture={(event) => {
        if (!slash || event.nativeEvent.isComposing || event.key !== "Enter" || !slashMatches.length) return;
        event.preventDefault();
        event.stopPropagation();
        add(slashMatches[0][0], slash);
      }} />
    </>
  );
}
