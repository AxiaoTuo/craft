import Color from "@tiptap/extension-color";
import TiptapHighlight from "@tiptap/extension-highlight";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  ClipboardCopy,
  Copy,
  CopyPlus,
  ExternalLink,
  Highlighter,
  Italic,
  Layers,
  PanelRight,
  Plus,
  Scissors,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import {
  blocksToTiptapDoc,
  findNodeByBlockId,
  registerActiveEditorInstance,
  resolveActiveBlockId,
  tiptapDocToBlocks,
  unregisterEditorInstance,
} from "@/lib/editorBridge";
import { createBlockId, generateRankBetween } from "@/lib/fractionalRank";
import { useAppStore } from "@/store/useAppStore";
import type { DocumentPage } from "@/types/block";
import { BlockDragHandle } from "./BlockDragHandle";
import { CraftBlockAttributes } from "./extensions/CraftBlockAttributes";
import { CraftCalloutBlock } from "./extensions/CraftCalloutBlock";
import { CraftCardBlock } from "./extensions/CraftCardBlock";
import { CraftCodeBlock } from "./extensions/CraftCodeBlock";
import { CraftImageBlock } from "./extensions/CraftImageBlock";
import { CraftTaskItem } from "./extensions/CraftTaskItem";
import { SelectionBubbleMenu } from "./SelectionBubbleMenu";
import { SlashCommandMenu, type SlashMenuKeyBridge } from "./SlashCommandMenu";

interface CraftBlockEditorProps {
  doc: DocumentPage;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  isActiveLayer?: boolean;
}

/**
 * Applies a transient CSS Custom Highlight (`CSS.highlights`, modern-web-guidance `highlight-text-ranges`)
 * over matching query substrings inside `targetEl` without mutating ProseMirror's DOM tree.
 */
function highlightSearchMatchesInElement(
  targetEl: HTMLElement,
  rawQuery: string
): () => void {
  const cleanTerms = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  targetEl.setAttribute("data-craft-search-pulse", "true");

  const cssWithHighlights =
    typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined"
      ? CSS.highlights
      : null;

  if (cssWithHighlights && cleanTerms.length > 0) {
    const walker = document.createTreeWalker(targetEl, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      if (current instanceof Text) {
        textNodes.push(current);
      }
      current = walker.nextNode();
    }

    const ranges: Range[] = [];
    for (const textNode of textNodes) {
      const value = textNode.nodeValue ?? "";
      const lower = value.toLowerCase();
      for (const term of cleanTerms) {
        let idx = lower.indexOf(term);
        while (idx !== -1) {
          const range = new Range();
          range.setStart(textNode, idx);
          range.setEnd(textNode, idx + term.length);
          ranges.push(range);
          idx = lower.indexOf(term, idx + term.length);
        }
      }
    }

    cssWithHighlights.delete("craft-search-hit");
    if (ranges.length > 0) {
      cssWithHighlights.set("craft-search-hit", new Highlight(...ranges));
    }
  }

  const timer = window.setTimeout(() => {
    targetEl.removeAttribute("data-craft-search-pulse");
    cssWithHighlights?.delete("craft-search-hit");
  }, 2600);

  return () => {
    window.clearTimeout(timer);
    targetEl.removeAttribute("data-craft-search-pulse");
    cssWithHighlights?.delete("craft-search-hit");
  };
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function CraftBlockEditor({
  doc,
  scrollContainerRef,
  isActiveLayer = true,
}: CraftBlockEditorProps) {
  const syncDocumentBlocks = useAppStore((s) => s.syncDocumentBlocks);
  const selectBlock = useAppStore((s) => s.selectBlock);
  const convertBlockToCard = useAppStore((s) => s.convertBlockToCard);
  const openDocument = useAppStore((s) => s.openDocument);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const isInspectorOpen = useAppStore((s) => s.isInspectorOpen);
  const focusedSearchTarget = useAppStore((s) => s.focusedSearchTarget);
  const clearFocusedSearchTarget = useAppStore(
    (s) => s.clearFocusedSearchTarget
  );

  const editorShellRef = useRef<HTMLDivElement | null>(null);
  const slashKeyBridgeRef = useRef<SlashMenuKeyBridge | null>(null);
  const announceTimerRef = useRef<number | null>(null);
  const [liveMessage, setLiveMessage] = useState("");

  const announce = useCallback((msg: string) => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
    }
    setLiveMessage("");
    announceTimerRef.current = window.setTimeout(() => {
      setLiveMessage(msg);
    }, 120);
  }, []);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  const initialContent = useMemo(
    () => blocksToTiptapDoc(doc.blocks),
    // Initialized once per mounted document (`key={doc.id}` in parent)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc.id]
  );

  const editor = useEditor({
    immediatelyRender: true,
    editable: isActiveLayer,
    content: initialContent,
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        heading: {
          levels: [1, 2, 3],
        },
        bulletList: {
          keepMarks: true,
          HTMLAttributes: {
            role: "list",
            class: "craft-bullet-list",
          },
        },
        orderedList: {
          keepMarks: true,
          HTMLAttributes: {
            role: "list",
            class: "craft-ordered-list",
          },
        },
        blockquote: {
          HTMLAttributes: {
            class: "craft-blockquote",
          },
        },
        horizontalRule: {
          HTMLAttributes: {
            class: "craft-divider",
          },
        },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            class: "craft-inline-link",
            rel: "noopener noreferrer",
          },
        },
      }),
      CraftBlockAttributes,
      TaskList.configure({
        HTMLAttributes: {
          class: "craft-task-list",
        },
      }),
      CraftTaskItem.configure({
        nested: true,
      }),
      CraftCodeBlock,
      CraftCalloutBlock,
      CraftImageBlock,
      CraftCardBlock,
      TextStyle,
      Color,
      TiptapHighlight.configure({
        multicolor: true,
      }),
      TextAlign.configure({
        types: ["heading", "paragraph", "blockquote", "craftCallout"],
      }),
      Placeholder.configure({
        includeChildren: false,
        placeholder: ({ node }) => {
          if (node.type.name === "heading") {
            const level = Number(node.attrs.level ?? 1);
            if (level === 1) return "一级标题…";
            if (level === 2) return "二级标题…";
            return "三级标题…";
          }
          if (node.type.name === "craftCallout") {
            return "输入重点提示内容…";
          }
          return "输入 '/' 唤出块菜单，或按 ⌘⇧G 将段落转为卡片…";
        },
      }),
    ],
    editorProps: {
      attributes: {
        class: "craft-prosemirror craft-selectable",
        spellcheck: "false",
      },
      handleKeyDown: (_view, event) => {
        if (slashKeyBridgeRef.current?.handleKeyDown(event)) {
          return true;
        }
        return false;
      },
      handlePaste: (view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (!file) continue;
            event.preventDefault();
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === "string") {
                const imageNode = view.state.schema.nodes.craftImage?.create({
                  src: reader.result,
                  alt: "剪贴板粘贴图片",
                  caption: "",
                });
                if (imageNode) {
                  view.dispatch(view.state.tr.replaceSelectionWith(imageNode));
                }
              }
            };
            reader.readAsDataURL(file);
            return true;
          }
        }
        return false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const imageFile = Array.from(files).find((f) =>
          f.type.startsWith("image/")
        );
        if (!imageFile) return false;

        event.preventDefault();
        const coords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") {
            const cleanName = imageFile.name
              .replace(/\.[^/.]+$/, "")
              .replace(/[_-]+/g, " ");
            const imageNode = view.state.schema.nodes.craftImage?.create({
              src: reader.result,
              alt: cleanName || "拖入图片",
              caption: cleanName,
            });
            if (imageNode) {
              const insertPos = coords?.pos ?? view.state.selection.from;
              view.dispatch(view.state.tr.insert(insertPos, imageNode));
            }
          }
        };
        reader.readAsDataURL(imageFile);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const nextBlocks = tiptapDocToBlocks(ed.getJSON(), doc.id);
      const activeId = resolveActiveBlockId(ed);
      syncDocumentBlocks(doc.id, nextBlocks, activeId);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const activeId = resolveActiveBlockId(ed);
      if (activeId) {
        selectBlock(activeId);
      }
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(isActiveLayer);
  }, [editor, isActiveLayer]);

  // Register live editor instance in multi-layer registry
  useEffect(() => {
    registerActiveEditorInstance(doc.id, editor);
    return () => {
      unregisterEditorInstance(doc.id, editor);
    };
  }, [doc.id, editor]);

  // Deep-link scroll & CSS Custom Highlight when jumping from Cmd+K Global Search
  useEffect(() => {
    if (
      !isActiveLayer ||
      !focusedSearchTarget ||
      focusedSearchTarget.pageId !== doc.id
    ) {
      return;
    }

    let cleanupHighlight: (() => void) | null = null;
    const rafId = window.requestAnimationFrame(() => {
      const shell = editorShellRef.current;
      if (!shell) return;

      if (focusedSearchTarget.blockId === doc.id) {
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        clearFocusedSearchTarget();
        return;
      }

      const escapedId = CSS.escape(focusedSearchTarget.blockId);
      const blockEl = shell.querySelector<HTMLElement>(
        `[data-block-id="${escapedId}"]`
      );
      if (blockEl) {
        blockEl.scrollIntoView({ behavior: "smooth", block: "center" });
        cleanupHighlight = highlightSearchMatchesInElement(
          blockEl,
          focusedSearchTarget.query
        );
      }
      clearFocusedSearchTarget();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      cleanupHighlight?.();
    };
  }, [
    clearFocusedSearchTarget,
    doc.id,
    focusedSearchTarget,
    isActiveLayer,
    scrollContainerRef,
  ]);

  const handleEditorContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!isActiveLayer || !editor || editor.isDestroyed) return;

      const { state, view } = editor;
      const { selection } = state;
      const isTextRangeSelected = !selection.empty && !("node" in selection);
      const selectedText = isTextRangeSelected
        ? state.doc.textBetween(selection.from, selection.to, "\n")
        : "";

      if (isTextRangeSelected && selectedText.trim().length > 0) {
        const range = { from: selection.from, to: selection.to };
        const activeBlockId = resolveActiveBlockId(editor);
        const isBold = editor.isActive("bold");
        const isItalic = editor.isActive("italic");
        const isHighlight = editor.isActive("highlight");

        const items: CraftContextMenuItem[] = [
          { type: "label", id: "editor-sel-label", label: "选中文本" },
          {
            type: "item",
            id: "editor-sel-copy",
            label: "复制",
            icon: Copy,
            shortcut: "⌘C",
            onSelect: () => {
              void copyTextToClipboard(selectedText).then((ok) => {
                announce(ok ? "已复制选中文本" : "复制失败");
              });
            },
          },
          {
            type: "item",
            id: "editor-sel-cut",
            label: "剪切",
            icon: Scissors,
            shortcut: "⌘X",
            onSelect: () => {
              void copyTextToClipboard(selectedText);
              editor
                .chain()
                .focus()
                .setTextSelection(range)
                .deleteSelection()
                .run();
              announce("已剪切选中文本");
            },
          },
          { type: "separator", id: "editor-sel-sep-1" },
          {
            type: "item",
            id: "editor-sel-bold",
            label: "加粗",
            icon: Bold,
            shortcut: "⌘B",
            checked: isBold,
            onSelect: () => {
              editor
                .chain()
                .focus()
                .setTextSelection(range)
                .toggleBold()
                .run();
            },
          },
          {
            type: "item",
            id: "editor-sel-italic",
            label: "斜体",
            icon: Italic,
            shortcut: "⌘I",
            checked: isItalic,
            onSelect: () => {
              editor
                .chain()
                .focus()
                .setTextSelection(range)
                .toggleItalic()
                .run();
            },
          },
          {
            type: "item",
            id: "editor-sel-highlight",
            label: "高亮",
            icon: Highlighter,
            checked: isHighlight,
            onSelect: () => {
              const chain = editor.chain().focus().setTextSelection(range);
              if (isHighlight) {
                chain.unsetHighlight().run();
              } else {
                chain
                  .toggleHighlight({ color: "rgba(250, 204, 21, 0.36)" })
                  .run();
              }
            },
          },
          { type: "separator", id: "editor-sel-sep-2" },
          {
            type: "item",
            id: "editor-sel-turn-card",
            label: "将此块转为卡片",
            icon: Layers,
            shortcut: "⌘⇧G",
            disabled: !activeBlockId,
            onSelect: () => {
              const convertedId = convertBlockToCard(doc.id, activeBlockId, false);
              if (convertedId) {
                announce("已将该内容块转换为子页面卡片");
              }
            },
          },
          {
            type: "item",
            id: "editor-sel-inspector",
            label: "样式检查器",
            icon: PanelRight,
            shortcut: "⌘⌥I",
            checked: isInspectorOpen,
            onSelect: () => {
              toggleInspector();
            },
          },
        ];

        openCraftContextMenu(event, items);
        return;
      }

      // Resolve the clicked block from DOM `[data-block-id]` or ProseMirror coordinates
      let targetBlockId: string | null = null;
      const targetEl = event.target as HTMLElement | null;
      const blockHost = targetEl?.closest<HTMLElement>("[data-block-id]");
      if (blockHost) {
        const attrId = blockHost.getAttribute("data-block-id");
        if (attrId && attrId.length > 0) {
          targetBlockId = attrId;
        }
      }

      if (!targetBlockId) {
        const coords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        if (coords) {
          const $pos = state.doc.resolve(coords.pos);
          for (let depth = $pos.depth; depth >= 1; depth -= 1) {
            const ancestor = $pos.node(depth);
            if (
              ancestor.type.name === "taskItem" ||
              ancestor.type.name === "listItem"
            ) {
              const id = ancestor.attrs?.blockId;
              if (typeof id === "string" && id.length > 0) {
                targetBlockId = id;
                break;
              }
            }
          }
          if (!targetBlockId && $pos.depth >= 1) {
            const topId = $pos.node(1).attrs?.blockId;
            if (typeof topId === "string" && topId.length > 0) {
              targetBlockId = topId;
            }
          }
        }
      }

      if (!targetBlockId) {
        targetBlockId = resolveActiveBlockId(editor);
      }

      const located = findNodeByBlockId(state.doc, targetBlockId);
      if (targetBlockId) {
        selectBlock(targetBlockId);
      }

      const isCardNode = located?.node.type.name === "craftCard";
      const blockPlainText = located
        ? isCardNode
          ? String(located.node.attrs?.title ?? "")
          : located.node.textContent
        : "";

      const handleDuplicateBlock = () => {
        if (!located) return;
        const fresh = findNodeByBlockId(editor.state.doc, targetBlockId);
        if (!fresh) return;
        const currentRank =
          typeof fresh.node.attrs?.rank === "string"
            ? fresh.node.attrs.rank
            : null;
        const afterPos = fresh.pos + fresh.node.nodeSize;
        const nextSibling = editor.state.doc.nodeAt(afterPos);
        const nextRank =
          typeof nextSibling?.attrs?.rank === "string"
            ? nextSibling.attrs.rank
            : null;
        const cloned = fresh.node.type.create(
          {
            ...fresh.node.attrs,
            blockId: createBlockId(),
            rank: generateRankBetween(currentRank, nextRank),
          },
          fresh.node.content,
          fresh.node.marks
        );
        editor.view.dispatch(editor.state.tr.insert(afterPos, cloned));
        announce("已在下方复制内容块");
      };

      const handleInsertParagraphBelow = () => {
        if (!located) return;
        const fresh = findNodeByBlockId(editor.state.doc, targetBlockId);
        if (!fresh) return;
        const paragraphType = editor.state.schema.nodes.paragraph;
        if (!paragraphType) return;

        // Compute top-level insertion position right after the block (or its parent list)
        const $resolved = editor.state.doc.resolve(fresh.pos);
        const insertPos =
          $resolved.depth >= 1
            ? $resolved.after(1)
            : fresh.pos + fresh.node.nodeSize;
        const newBlockId = createBlockId();
        const prevTop =
          $resolved.depth >= 1 ? $resolved.node(1) : fresh.node;
        const prevRank =
          typeof prevTop.attrs?.rank === "string" ? prevTop.attrs.rank : null;
        const nextTop = editor.state.doc.nodeAt(insertPos);
        const nextRank =
          typeof nextTop?.attrs?.rank === "string" ? nextTop.attrs.rank : null;

        const paragraphNode = paragraphType.create({
          blockId: newBlockId,
          rank: generateRankBetween(prevRank, nextRank),
          hierarchy: "body",
          decoration: "none",
          color: "default",
          textAlign: "left",
        });

        let tr = editor.state.tr.insert(insertPos, paragraphNode);
        const focusPos = Math.min(insertPos + 1, tr.doc.content.size);
        tr = tr.setSelection(TextSelection.near(tr.doc.resolve(focusPos), 1));
        editor.view.dispatch(tr);
        editor.commands.focus();
        selectBlock(newBlockId);
        announce("已在下方插入新段落");
      };

      const handleDeleteBlock = () => {
        if (!located) return;
        const fresh = findNodeByBlockId(editor.state.doc, targetBlockId);
        if (!fresh) return;

        if (
          fresh.parentNode &&
          (fresh.node.type.name === "taskItem" ||
            fresh.node.type.name === "listItem") &&
          fresh.parentNode.childCount === 1
        ) {
          let listPos: number | null = null;
          editor.state.doc.descendants((n, p) => {
            if (listPos !== null) return false;
            if (n === fresh.parentNode) {
              listPos = p;
              return false;
            }
            return true;
          });
          if (listPos !== null) {
            editor.view.dispatch(
              editor.state.tr.delete(
                listPos,
                listPos + fresh.parentNode.nodeSize
              )
            );
            announce("已删除内容块");
            return;
          }
        }

        editor.view.dispatch(
          editor.state.tr.delete(fresh.pos, fresh.pos + fresh.node.nodeSize)
        );
        announce("已删除内容块");
      };

      const items: CraftContextMenuItem[] = [
        {
          type: "label",
          id: "editor-blk-label",
          label: isCardNode ? "子卡片块" : "内容块操作",
        },
        isCardNode && targetBlockId
          ? {
              type: "item",
              id: "editor-blk-open-card",
              label: "展开子页面卡片",
              icon: ExternalLink,
              onSelect: () => {
                openDocument(targetBlockId);
              },
            }
          : {
              type: "item",
              id: "editor-blk-turn-card",
              label: "转为子页面卡片",
              icon: Layers,
              shortcut: "⌘⇧G",
              disabled: !targetBlockId,
              onSelect: () => {
                const convertedId = convertBlockToCard(
                  doc.id,
                  targetBlockId,
                  false
                );
                if (convertedId) {
                  announce("已将该内容块转换为子页面卡片");
                }
              },
            },
        {
          type: "item",
          id: "editor-blk-duplicate",
          label: "在下方复制块",
          icon: CopyPlus,
          disabled: !located,
          onSelect: handleDuplicateBlock,
        },
        {
          type: "item",
          id: "editor-blk-insert-para",
          label: "在下方插入段落",
          icon: Plus,
          disabled: !located,
          onSelect: handleInsertParagraphBelow,
        },
        {
          type: "item",
          id: "editor-blk-copy-text",
          label: "复制块纯文本",
          icon: ClipboardCopy,
          disabled: !located || blockPlainText.trim().length === 0,
          onSelect: () => {
            void copyTextToClipboard(blockPlainText).then((ok) => {
              announce(ok ? "已复制块纯文本" : "复制失败");
            });
          },
        },
        { type: "separator", id: "editor-blk-sep-1" },
        {
          type: "item",
          id: "editor-blk-inspector",
          label: "切换样式检查器",
          icon: PanelRight,
          shortcut: "⌘⌥I",
          checked: isInspectorOpen,
          onSelect: () => {
            toggleInspector();
          },
        },
        { type: "separator", id: "editor-blk-sep-2" },
        {
          type: "item",
          id: "editor-blk-delete",
          label: "删除此内容块",
          icon: Trash2,
          destructive: true,
          disabled: !located,
          onSelect: handleDeleteBlock,
        },
      ];

      openCraftContextMenu(event, items);
    },
    [
      announce,
      convertBlockToCard,
      doc.id,
      editor,
      isActiveLayer,
      isInspectorOpen,
      openDocument,
      selectBlock,
      toggleInspector,
    ]
  );

  return (
    <div
      ref={editorShellRef}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={handleEditorContextMenu}
      className="relative px-11 pb-24 sm:px-14"
    >
      {/* Polite Live Region for Accessible Action Feedback */}
      {isActiveLayer && (
        <p role="status" aria-live="polite" className="sr-only">
          {liveMessage}
        </p>
      )}

      {/* Left Hover Drag Handle + Block Action Menu */}
      {isActiveLayer && (
        <BlockDragHandle
          docId={doc.id}
          editor={editor}
          editorShellRef={editorShellRef}
          scrollContainerRef={scrollContainerRef}
          onAnnounce={announce}
        />
      )}

      {/* TipTap ProseMirror Surface */}
      <EditorContent editor={editor} />

      {/* `/` Slash Command Frosted Popover */}
      {isActiveLayer && (
        <SlashCommandMenu
          docId={doc.id}
          editor={editor}
          keyBridgeRef={slashKeyBridgeRef}
        />
      )}

      {/* Selection Floating Formatting Bubble Toolbar */}
      {isActiveLayer && (
        <SelectionBubbleMenu
          docId={doc.id}
          editor={editor}
          scrollContainerRef={scrollContainerRef}
        />
      )}
    </div>
  );
}
