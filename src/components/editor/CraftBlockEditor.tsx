import Color from "@tiptap/extension-color";
import TiptapHighlight from "@tiptap/extension-highlight";
import { BulletList } from "@tiptap/extension-list";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle } from "@tiptap/extension-text-style";
import { wrappingInputRule } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { useEditorUIState } from "@/hooks/useEditorUIState";
import {
  adjustActiveBlockIndent,
  applyBlockStylePatchToEditor,
  blocksToTiptapDoc,
  clearBlockAndInlineFormatting,
  coerceIndent,
  collectOrderedSelectableBlockIds,
  findNodeByBlockId,
  groupBlocksIntoCardInEditor,
  insertDateBadgeAtSelection,
  registerActiveEditorInstance,
  resolveActiveBlockId,
  setAllTogglesOpenInEditor,
  tiptapDocToBlocks,
  unregisterEditorInstance,
} from "@/lib/editorBridge";
import { createDefaultTableData } from "@/lib/formula";
import { createBlockId, generateRankBetween } from "@/lib/fractionalRank";
import { isDocumentOrAncestorTrashed, useAppStore } from "@/store/useAppStore";
import "@/styles/editor-parity.css";
import type {
  BlockAlignment,
  BlockColorId,
  BlockDecoration,
  BlockStyleConfig,
  DocumentPage,
  TextHierarchy,
} from "@/types/block";
import { BlockDragHandle } from "./BlockDragHandle";
import { CraftBlockAttributes } from "./extensions/CraftBlockAttributes";
import { CraftCalloutBlock } from "./extensions/CraftCalloutBlock";
import { CraftCardBlock } from "./extensions/CraftCardBlock";
import { CraftCodeBlock } from "./extensions/CraftCodeBlock";
import { CraftDivider } from "./extensions/CraftDivider";
import {
  CraftEquationBlock,
  CraftInlineEquation,
} from "./extensions/CraftEquationBlock";
import {
  CraftFileBlock,
  saveFileAsLocalAsset,
  validateUploadFile,
} from "./extensions/CraftFileBlock";
import { CraftImageBlock } from "./extensions/CraftImageBlock";
import { CraftMermaidBlock } from "./extensions/CraftMermaidBlock";
import {
  CraftMultiSelectPlugin,
  setMultiSelectedBlockIds,
} from "./extensions/CraftMultiSelectPlugin";
import { CraftPageBreakBlock } from "./extensions/CraftPageBreakBlock";
import { CraftTagHighlighter } from "./extensions/CraftTagHighlighter";
import { CraftTableBlock } from "./extensions/CraftTableBlock";
import { CraftTaskItem } from "./extensions/CraftTaskItem";
import { CraftToggleBlock } from "./extensions/CraftToggleBlock";
import { CraftDateBadge, CraftWikiLink } from "./extensions/CraftWikiLink";
import { CraftFindHighlightPlugin, FindReplaceBar } from "./FindReplaceBar";
import { MultiBlockBar } from "./MultiBlockBar";
import { SelectionBubbleMenu } from "./SelectionBubbleMenu";
import { SlashCommandMenu, type SlashMenuKeyBridge } from "./SlashCommandMenu";
import { WikiLinkMenu } from "./WikiLinkMenu";

interface CraftBlockEditorProps {
  doc: DocumentPage;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  isActiveLayer?: boolean;
}

/**
 * Custom BulletList excluding `+ ` so `+ ` triggers CraftToggleBlock cleanly.
 */
const CraftBulletList = BulletList.extend({
  addInputRules() {
    return [
      wrappingInputRule({
        find: /^\s*([-*])\s$/,
        type: this.type,
      }),
    ];
  },
});

const HIERARCHY_BY_DIGIT: Record<string, TextHierarchy> = {
  "1": "title",
  "2": "subtitle",
  "3": "heading",
  "4": "strong",
  "5": "body",
  "6": "caption",
};

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(now.getDate()).padStart(2, "0")}`;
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
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    typeof Highlight !== "undefined"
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
  const documents = useAppStore((s) => s.documents);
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
  const ensureCardSubpage = useAppStore((s) => s.ensureCardSubpage);

  const isTrashed = useMemo(
    () => isDocumentOrAncestorTrashed(documents, doc.id),
    [doc.id, documents]
  );
  const canEdit = isActiveLayer && !isTrashed;

  const {
    findState,
    setFindState,
    openFind,
    openFindReplace,
    closeFind,
    multiSelect,
    setMultiSelectedIds,
    setBlockSelectedMode,
    clearMultiSelect,
    copiedBlockStyle,
    setCopiedBlockStyle,
    wikiManualTrigger,
    triggerWikiMenu,
    clearWikiManualTrigger,
  } = useEditorUIState();

  const editorShellRef = useRef<HTMLDivElement | null>(null);
  const slashKeyBridgeRef = useRef<SlashMenuKeyBridge | null>(null);
  const wikiKeyBridgeRef = useRef<SlashMenuKeyBridge | null>(null);
  const announceTimerRef = useRef<number | null>(null);
  const [liveMessage, setLiveMessage] = useState("");

  // Latest-state refs so ProseMirror editorProps callbacks stay fresh without recreating editor
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const findStateRef = useRef(findState);
  findStateRef.current = findState;
  const multiSelectRef = useRef(multiSelect);
  multiSelectRef.current = multiSelect;
  const copiedStyleRef = useRef(copiedBlockStyle);
  copiedStyleRef.current = copiedBlockStyle;
  const openFindRef = useRef(openFind);
  openFindRef.current = openFind;
  const openFindReplaceRef = useRef(openFindReplace);
  openFindReplaceRef.current = openFindReplace;
  const closeFindRef = useRef(closeFind);
  closeFindRef.current = closeFind;
  const triggerWikiMenuRef = useRef(triggerWikiMenu);
  triggerWikiMenuRef.current = triggerWikiMenu;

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
    editable: canEdit,
    content: initialContent,
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        horizontalRule: false,
        bulletList: false,
        heading: {
          levels: [1, 2, 3],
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
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            class: "craft-inline-link",
            rel: "noopener noreferrer",
          },
        },
      }),
      CraftBulletList.configure({
        keepMarks: true,
        HTMLAttributes: {
          role: "list",
          class: "craft-bullet-list",
        },
      }),
      CraftDivider.configure({
        HTMLAttributes: {
          class: "craft-divider",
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
      CraftToggleBlock,
      CraftTableBlock,
      CraftEquationBlock,
      CraftInlineEquation,
      CraftMermaidBlock,
      CraftFileBlock,
      CraftPageBreakBlock,
      CraftWikiLink,
      CraftDateBadge,
      CraftTagHighlighter,
      CraftMultiSelectPlugin.configure({
        isBlockSelectedMode: () => multiSelectRef.current.blockSelectedMode,
        onSelectionChange: (ids, blockMode) => {
          multiSelectRef.current = {
            selectedIds: ids,
            anchorId: ids[0] ?? null,
            blockSelectedMode: blockMode,
          };
          setMultiSelectedIds(ids, ids[0] ?? null, blockMode);
        },
      }),
      CraftFindHighlightPlugin,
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
          return "输入 '/' 唤出块菜单，'+' 折叠块，'[[' 引用页面…";
        },
      }),
    ],
    editorProps: {
      attributes: {
        class: "craft-prosemirror craft-selectable",
        spellcheck: "false",
      },
      handleKeyDown: (view, event) => {
        if (slashKeyBridgeRef.current?.handleKeyDown(event)) {
          return true;
        }
        if (wikiKeyBridgeRef.current?.handleKeyDown(event)) {
          return true;
        }

        const mod = event.metaKey || event.ctrlKey;
        const lowerKey = event.key.toLowerCase();

        // Find / Replace (`Cmd+F`, `Opt+Cmd+F`)
        if (mod && lowerKey === "f") {
          event.preventDefault();
          const { from, to, empty } = view.state.selection;
          const selectedText = empty
            ? undefined
            : view.state.doc.textBetween(from, to, " ").split("\n")[0]?.trim();
          if (event.altKey && canEditRef.current) {
            openFindReplaceRef.current(selectedText || undefined);
          } else {
            openFindRef.current(selectedText || undefined);
          }
          return true;
        }

        // Two-stage Escape
        if (event.key === "Escape") {
          if (findStateRef.current.open) {
            event.preventDefault();
            closeFindRef.current();
            return true;
          }
          if (
            multiSelectRef.current.selectedIds.length > 0 ||
            multiSelectRef.current.blockSelectedMode
          ) {
            event.preventDefault();
            multiSelectRef.current = {
              selectedIds: [],
              anchorId: null,
              blockSelectedMode: false,
            };
            setBlockSelectedMode(false);
            clearMultiSelect();
            if (editor && !editor.isDestroyed) {
              setMultiSelectedBlockIds(editor, [], false);
              editor.commands.focus();
            }
            return true;
          }
          if (canEditRef.current && editor && !editor.isDestroyed) {
            const activeId = resolveActiveBlockId(editor);
            if (activeId) {
              event.preventDefault();
              multiSelectRef.current = {
                selectedIds: [activeId],
                anchorId: activeId,
                blockSelectedMode: true,
              };
              setBlockSelectedMode(true);
              setMultiSelectedIds([activeId], activeId, true);
              setMultiSelectedBlockIds(editor, [activeId], true);
              return true;
            }
          }
        }

        if (!canEditRef.current || !editor) {
          return false;
        }

        // `Shift+Cmd+K` -> open WikiLinkMenu
        if (mod && event.shiftKey && lowerKey === "k") {
          event.preventDefault();
          const { from, to, empty } = view.state.selection;
          const q = empty ? "" : view.state.doc.textBetween(from, to, " ").trim();
          triggerWikiMenuRef.current({
            initialQuery: q,
            replaceRange: { from, to },
          });
          return true;
        }

        // `Tab` / `Shift-Tab` -> block indentation (0..6) on non-list textblocks
        if (event.key === "Tab" && !mod && !event.altKey) {
          const isInList =
            editor.isActive("bulletList") ||
            editor.isActive("orderedList") ||
            editor.isActive("taskList");
          if (!isInList && adjustActiveBlockIndent(editor, event.shiftKey ? -1 : 1)) {
            event.preventDefault();
            return true;
          }
        }

        // `Cmd+Enter` -> enter Card or toggle Toggle block
        if (mod && !event.shiftKey && !event.altKey && event.key === "Enter") {
          const { selection } = view.state;
          if (
            selection instanceof NodeSelection &&
            selection.node.type.name === "craftCard"
          ) {
            const cardId = String(selection.node.attrs.blockId ?? "");
            if (cardId) {
              event.preventDefault();
              openDocument(cardId);
              return true;
            }
          }
          if (multiSelectRef.current.blockSelectedMode) {
            const targetId =
              multiSelectRef.current.selectedIds[0] ??
              resolveActiveBlockId(editor);
            const located = findNodeByBlockId(view.state.doc, targetId);
            if (located?.node.type.name === "craftCard") {
              const cardId = String(located.node.attrs.blockId ?? "");
              if (cardId) {
                event.preventDefault();
                openDocument(cardId);
                return true;
              }
            }
            if (located?.node.type.name === "craftToggle") {
              event.preventDefault();
              view.dispatch(
                view.state.tr.setNodeMarkup(located.pos, undefined, {
                  ...located.node.attrs,
                  toggleOpen: located.node.attrs.toggleOpen === false,
                })
              );
              return true;
            }
          }
          const { $from } = selection;
          for (let d = $from.depth; d >= 1; d -= 1) {
            const ancestor = $from.node(d);
            if (ancestor.type.name === "craftToggle") {
              event.preventDefault();
              const pos = $from.before(d);
              view.dispatch(
                view.state.tr.setNodeMarkup(pos, undefined, {
                  ...ancestor.attrs,
                  toggleOpen: ancestor.attrs.toggleOpen === false,
                })
              );
              return true;
            }
          }
        }

        // In blockSelectedMode: Enter (without Cmd/Shift/Alt) returns to text editing without splitting,
        // and plain Arrow navigation or printable text/IME exits blockSelectedMode cleanly.
        if (multiSelectRef.current.blockSelectedMode) {
          const exitBlockSelectedMode = () => {
            multiSelectRef.current = {
              selectedIds: [],
              anchorId: null,
              blockSelectedMode: false,
            };
            setBlockSelectedMode(false);
            clearMultiSelect();
            if (!editor.isDestroyed) {
              setMultiSelectedBlockIds(editor, [], false);
            }
          };

          if (
            event.key === "Enter" &&
            !mod &&
            !event.shiftKey &&
            !event.altKey &&
            !event.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            exitBlockSelectedMode();
            if (!editor.isDestroyed) {
              editor.commands.focus();
            }
            return true;
          }

          if (
            !mod &&
            !event.shiftKey &&
            !event.altKey &&
            (event.key === "ArrowUp" ||
              event.key === "ArrowDown" ||
              event.key === "ArrowLeft" ||
              event.key === "ArrowRight")
          ) {
            exitBlockSelectedMode();
            return false;
          }

          if (
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            (event.key.length === 1 ||
              event.isComposing ||
              event.key === "Process")
          ) {
            exitBlockSelectedMode();
            return false;
          }
        }

        // `Shift+Cmd+V` -> Paste plain text
        if (mod && event.shiftKey && lowerKey === "v") {
          if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
            event.preventDefault();
            void navigator.clipboard
              .readText()
              .then((text) => {
                if (text && !editor.isDestroyed && editor.isEditable) {
                  editor.chain().focus().insertContent(text).run();
                }
              })
              .catch(() => {
                // Ignore clipboard read permission errors
              });
            return true;
          }
        }

        // `Opt+Cmd+C` -> Copy block style
        if (mod && event.altKey && lowerKey === "c") {
          const activeId = resolveActiveBlockId(editor);
          const located = findNodeByBlockId(view.state.doc, activeId);
          if (located) {
            event.preventDefault();
            const a = located.node.attrs ?? {};
            const styleSnapshot: Partial<BlockStyleConfig> & { indent?: number } = {
              hierarchy: (a.hierarchy as TextHierarchy | undefined) ?? "body",
              decoration: (a.decoration as BlockDecoration | undefined) ?? "none",
              align: (a.textAlign as BlockAlignment | undefined) ?? "left",
              color: (a.color as BlockColorId | undefined) ?? "default",
              indent: coerceIndent(a.indent),
            };
            setCopiedBlockStyle(styleSnapshot);
            announce("已复制当前块样式");
            return true;
          }
        }

        // `Opt+Cmd+V` -> Paste block style
        if (mod && event.altKey && lowerKey === "v" && copiedStyleRef.current) {
          const activeId = resolveActiveBlockId(editor);
          if (activeId) {
            event.preventDefault();
            const copied = copiedStyleRef.current as Partial<BlockStyleConfig> & {
              indent?: number;
            };
            applyBlockStylePatchToEditor(editor, activeId, copied);
            if (typeof copied.indent === "number") {
              const located = findNodeByBlockId(editor.state.doc, activeId);
              if (located) {
                editor.view.dispatch(
                  editor.state.tr.setNodeMarkup(located.pos, undefined, {
                    ...located.node.attrs,
                    indent: coerceIndent(copied.indent),
                  })
                );
              }
            }
            announce("已粘贴块样式");
            return true;
          }
        }

        // `Ctrl+1..6` -> Text hierarchy shortcuts (Title..Caption)
        if (
          event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          HIERARCHY_BY_DIGIT[event.key]
        ) {
          const activeId = resolveActiveBlockId(editor);
          const hierarchy = HIERARCHY_BY_DIGIT[event.key];
          if (activeId && hierarchy) {
            event.preventDefault();
            applyBlockStylePatchToEditor(editor, activeId, { hierarchy });
            return true;
          }
        }

        // `Shift+Cmd+B` -> Toggle block card decoration
        if (mod && event.shiftKey && lowerKey === "b") {
          const activeId = resolveActiveBlockId(editor);
          const located = findNodeByBlockId(view.state.doc, activeId);
          if (located) {
            event.preventDefault();
            const nextDec: BlockDecoration =
              located.node.attrs.decoration === "block" ? "none" : "block";
            applyBlockStylePatchToEditor(editor, activeId, {
              decoration: nextDec,
            });
            return true;
          }
        }

        // `Cmd+G` -> Group multi-selected blocks into Card
        if (
          mod &&
          !event.shiftKey &&
          !event.altKey &&
          lowerKey === "g" &&
          multiSelectRef.current.selectedIds.length > 0
        ) {
          event.preventDefault();
          const ids = multiSelectRef.current.selectedIds;
          const res = groupBlocksIntoCardInEditor(editor, doc.id, ids);
          if (res) {
            ensureCardSubpage(doc.id, res.cardInfo);
            syncDocumentBlocks(res.cardInfo.cardId, res.childBlocks);
            multiSelectRef.current = {
              selectedIds: [],
              anchorId: null,
              blockSelectedMode: false,
            };
            setMultiSelectedBlockIds(editor, [], false);
            clearMultiSelect();
            announce(`已将 ${ids.length} 个块组合为卡片`);
          }
          return true;
        }

        return false;
      },
      handlePaste: (view, event) => {
        if (!canEditRef.current) return false;
        const items = event.clipboardData?.items;
        if (!items) return false;

        for (const item of Array.from(items)) {
          if (item.kind !== "file") continue;
          const file = item.getAsFile();
          if (!file) continue;

          event.preventDefault();
          const validationError = validateUploadFile(file);
          if (validationError) {
            useAppStore.getState().showToast(validationError);
            return true;
          }
          if (file.type.startsWith("image/")) {
            void saveFileAsLocalAsset(file)
              .then((saved) => {
                if (saved) {
                  const imageNode = view.state.schema.nodes.craftImage?.create({
                    src: `asset://${saved.assetId}`,
                    assetId: saved.assetId,
                    alt: saved.fileName || "剪贴板粘贴图片",
                    caption: "",
                  });
                  if (imageNode) {
                    view.dispatch(view.state.tr.replaceSelectionWith(imageNode));
                  }
                  return;
                }
                if (file.size <= 5 * 1024 * 1024) {
                  const reader = new FileReader();
                  reader.onload = () => {
                    if (typeof reader.result === "string") {
                      const imageNode = view.state.schema.nodes.craftImage?.create({
                        src: reader.result,
                        alt: "剪贴板粘贴图片",
                        caption: "",
                      });
                      if (imageNode) {
                        view.dispatch(
                          view.state.tr.replaceSelectionWith(imageNode)
                        );
                      }
                    }
                  };
                  reader.readAsDataURL(file);
                }
              })
              .catch(() => {
                useAppStore.getState().showToast("保存粘贴图片失败");
              });
          } else {
            void saveFileAsLocalAsset(file)
              .then((saved) => {
                if (!saved) {
                  useAppStore
                    .getState()
                    .showToast("保存附件失败（可能超过 20 MiB 限制）");
                  return;
                }
                const fileNode = view.state.schema.nodes.craftFile?.create(saved);
                if (fileNode) {
                  view.dispatch(view.state.tr.replaceSelectionWith(fileNode));
                }
              })
              .catch(() => {
                useAppStore.getState().showToast("保存粘贴附件失败");
              });
          }
          return true;
        }
        return false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved || !canEditRef.current) return false;
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;

        const file = files[0];
        if (!file) return false;

        event.preventDefault();
        const validationError = validateUploadFile(file);
        if (validationError) {
          useAppStore.getState().showToast(validationError);
          return true;
        }
        const coords = view.posAtCoords({
          left: event.clientX,
          top: event.clientY,
        });
        const insertPos = coords?.pos ?? view.state.selection.from;

        if (file.type.startsWith("image/")) {
          const cleanName = file.name
            .replace(/\.[^/.]+$/, "")
            .replace(/[_-]+/g, " ");
          void saveFileAsLocalAsset(file)
            .then((saved) => {
              if (saved) {
                const imageNode = view.state.schema.nodes.craftImage?.create({
                  src: `asset://${saved.assetId}`,
                  assetId: saved.assetId,
                  alt: cleanName || "拖入图片",
                  caption: cleanName,
                });
                if (imageNode) {
                  const safePos = Math.min(insertPos, view.state.doc.content.size);
                  view.dispatch(view.state.tr.insert(safePos, imageNode));
                }
                return;
              }
              if (file.size <= 5 * 1024 * 1024) {
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result === "string") {
                    const imageNode = view.state.schema.nodes.craftImage?.create({
                      src: reader.result,
                      alt: cleanName || "拖入图片",
                      caption: cleanName,
                    });
                    if (imageNode) {
                      const safePos = Math.min(
                        insertPos,
                        view.state.doc.content.size
                      );
                      view.dispatch(view.state.tr.insert(safePos, imageNode));
                    }
                  }
                };
                reader.readAsDataURL(file);
              }
            })
            .catch(() => {
              useAppStore.getState().showToast("保存拖入图片失败");
            });
          return true;
        }

        void saveFileAsLocalAsset(file)
          .then((saved) => {
            if (!saved) {
              useAppStore
                .getState()
                .showToast("保存附件失败（可能超过 20 MiB 限制）");
              return;
            }
            const fileNode = view.state.schema.nodes.craftFile?.create(saved);
            if (fileNode) {
              const safePos = Math.min(insertPos, view.state.doc.content.size);
              view.dispatch(view.state.tr.insert(safePos, fileNode));
            }
          })
          .catch(() => {
            useAppStore.getState().showToast("保存拖入附件失败");
          });
        return true;
      },
      handleDOMEvents: {
        click: (view, event) => {
          const target = event.target;
          if (
            target instanceof HTMLElement &&
            target.closest(
              "[data-craft-table-block], [data-craft-card-block], [data-craft-equation-block], [data-craft-mermaid-block], [data-craft-image-block], [data-craft-file-block]"
            )
          ) {
            return false;
          }
          const posInfo = view.posAtCoords({
            left: event.clientX,
            top: event.clientY,
          });
          if (posInfo) {
            const resolved = view.state.doc.resolve(posInfo.pos);
            for (let d = resolved.depth; d >= 1; d -= 1) {
              const blkId = resolved.node(d).attrs?.blockId;
              if (typeof blkId === "string" && blkId.length > 0) {
                selectBlock(blkId);
                break;
              }
            }
          }
          return false;
        },
      },
    },
    onUpdate: ({ editor: ed }) => {
      const nextBlocks = tiptapDocToBlocks(ed.getJSON(), doc.id);
      const activeId = resolveActiveBlockId(ed);
      syncDocumentBlocks(doc.id, nextBlocks, activeId);
    },
    onFocus: ({ editor: ed }) => {
      const activeId = resolveActiveBlockId(ed);
      if (activeId) {
        selectBlock(activeId);
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const activeId = resolveActiveBlockId(ed);
      if (activeId) {
        selectBlock(activeId);
      }
    },
  });

  useLayoutEffect(() => {
    if (!editor) return;
    if (editor.isEditable !== canEdit) {
      editor.setEditable(canEdit, false);
    }
  }, [canEdit, editor]);

  // Register live editor instance in multi-layer registry
  useEffect(() => {
    registerActiveEditorInstance(doc.id, editor);
    return () => {
      unregisterEditorInstance(doc.id, editor);
    };
  }, [doc.id, editor]);

  // Listen for native macOS menu / global shortcut editor commands (`xtcraft:editor-command`)
  useEffect(() => {
    if (!isActiveLayer || !editor || typeof window === "undefined") return;

    const handleCommand = (event: Event) => {
      const custom = event as CustomEvent<{
        action?: string;
        docId?: string;
      }>;
      const action = custom.detail?.action;
      if (!action || editor.isDestroyed) return;
      if (custom.detail?.docId && custom.detail.docId !== doc.id) return;

      if (action === "edit.find") {
        event.preventDefault();
        openFind();
        return;
      }
      if (action === "edit.find_replace") {
        event.preventDefault();
        if (canEdit) openFindReplace();
        else openFind();
        return;
      }

      if (!canEdit) return;

      const findActiveTaskItemTarget = () => {
        const { $from } = editor.state.selection;
        for (let d = $from.depth; d >= 1; d -= 1) {
          const n = $from.node(d);
          if (n.type.name === "taskItem") {
            return { node: n, pos: $from.before(d) };
          }
        }
        const activeId = resolveActiveBlockId(editor);
        const located = findNodeByBlockId(editor.state.doc, activeId);
        if (located && located.node.type.name === "taskItem") {
          return { node: located.node, pos: located.pos };
        }
        return null;
      };

      const insertBlockPayload = (payload: Parameters<typeof editor.commands.insertContent>[0]) => {
        const sel = editor.state.selection;
        if (sel instanceof NodeSelection) {
          editor.chain().focus().insertContentAt(sel.to, payload).run();
        } else {
          editor.chain().focus().insertContent(payload).run();
        }
      };

      switch (action) {
        case "edit.group_card": {
          event.preventDefault();
          const ids = multiSelectRef.current.selectedIds;
          if (ids.length > 0) {
            const res = groupBlocksIntoCardInEditor(editor, doc.id, ids);
            if (res) {
              ensureCardSubpage(doc.id, res.cardInfo);
              syncDocumentBlocks(res.cardInfo.cardId, res.childBlocks);
              multiSelectRef.current = {
                selectedIds: [],
                anchorId: null,
                blockSelectedMode: false,
              };
              setMultiSelectedBlockIds(editor, [], false);
              clearMultiSelect();
            }
          } else {
            convertBlockToCard(doc.id, resolveActiveBlockId(editor), false);
          }
          break;
        }
        case "insert.open": {
          event.preventDefault();
          const { selection } = editor.state;
          const { $from } = selection;
          if (!selection.empty || !$from.parent.isTextblock) {
            const afterPos =
              selection instanceof NodeSelection
                ? selection.to
                : $from.depth >= 1
                ? $from.after(1)
                : editor.state.doc.content.size;
            editor
              .chain()
              .focus()
              .insertContentAt(afterPos, {
                type: "paragraph",
                content: [{ type: "text", text: "/" }],
              })
              .setTextSelection(afterPos + 2)
              .run();
          } else {
            const textBefore = $from.parent.textBetween(
              0,
              $from.parentOffset,
              "\n",
              "\ufffc"
            );
            const needsSpace = textBefore.length > 0 && !/\s$/.test(textBefore);
            editor
              .chain()
              .focus()
              .insertContent(needsSpace ? " /" : "/")
              .run();
          }
          break;
        }
        case "insert.toggle":
          event.preventDefault();
          insertBlockPayload({
            type: "craftToggle",
            attrs: { toggleOpen: true },
            content: [{ type: "paragraph" }],
          });
          break;
        case "insert.table": {
          event.preventDefault();
          const prevTableIds = new Set<string>();
          editor.state.doc.descendants((n) => {
            if (n.type.name === "craftTable" && typeof n.attrs?.blockId === "string") {
              prevTableIds.add(n.attrs.blockId);
            }
          });
          insertBlockPayload({
            type: "craftTable",
            attrs: { tableData: createDefaultTableData(3, 3) },
          });
          let newTableId: string | null = null;
          editor.state.doc.descendants((n) => {
            if (
              n.type.name === "craftTable" &&
              typeof n.attrs?.blockId === "string" &&
              !prevTableIds.has(n.attrs.blockId)
            ) {
              newTableId = n.attrs.blockId;
            }
          });
          if (newTableId) {
            selectBlock(newTableId);
          }
          break;
        }
        case "insert.equation":
          event.preventDefault();
          insertBlockPayload({ type: "craftEquation", attrs: { latex: "" } });
          break;
        case "insert.mermaid":
          event.preventDefault();
          insertBlockPayload({
            type: "craftMermaid",
            attrs: {
              code: "flowchart TD\n  A[需求输入] --> B{本地解析}\n  B -->|有效| C[渲染 SVG 图表]\n  B -->|语法错误| D[诊断提示]",
            },
          });
          break;
        case "insert.code":
          event.preventDefault();
          if (editor.state.selection instanceof NodeSelection) {
            insertBlockPayload({
              type: "codeBlock",
              attrs: { language: "typescript" },
            });
          } else {
            editor.chain().focus().toggleCodeBlock({ language: "typescript" }).run();
          }
          break;
        case "insert.callout":
          event.preventDefault();
          insertBlockPayload({
            type: "craftCallout",
            attrs: { icon: "💡", color: "blue", decoration: "block" },
          });
          break;
        case "insert.card":
          event.preventDefault();
          insertBlockPayload({
            type: "craftCard",
            attrs: {
              title: "新建灵感子卡片",
              secondaryText: "点击卡片平滑展开为子页面，按 ⌘[ 缩回原位",
              icon: "🗂️",
              cardBadge: "Subpage Card",
              cardTheme: "sunset",
              cardLayout: "wide",
              color: "amber",
            },
          });
          break;
        case "insert.divider":
          event.preventDefault();
          if (editor.state.selection instanceof NodeSelection) {
            insertBlockPayload({ type: "horizontalRule" });
          } else {
            editor.chain().focus().setHorizontalRule().run();
          }
          break;
        case "insert.pagebreak":
          event.preventDefault();
          insertBlockPayload([{ type: "craftPageBreak" }, { type: "paragraph" }]);
          break;
        case "insert.file":
          event.preventDefault();
          insertBlockPayload({ type: "craftFile" });
          break;
        case "insert.block_link":
          event.preventDefault();
          triggerWikiMenu();
          break;
        case "insert.date_today":
          event.preventDefault();
          insertDateBadgeAtSelection(editor, getLocalTodayIso(), "Today · 今天");
          break;
        case "task.schedule":
        case "task.deadline": {
          const taskTarget = findActiveTaskItemTarget();
          if (taskTarget) {
            const blkId =
              typeof taskTarget.node.attrs?.blockId === "string"
                ? taskTarget.node.attrs.blockId
                : "";
            if (blkId) {
              event.preventDefault();
              window.dispatchEvent(
                new CustomEvent("xtcraft:task-date-picker", {
                  detail: {
                    blockId: blkId,
                    field: action === "task.schedule" ? "schedule" : "deadline",
                  },
                })
              );
            }
          }
          break;
        }
        case "task.schedule_today": {
          const taskTarget = findActiveTaskItemTarget();
          if (taskTarget) {
            event.preventDefault();
            const todayIso = getLocalTodayIso();
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(taskTarget.pos, undefined, {
                ...taskTarget.node.attrs,
                scheduleDate: todayIso,
              })
            );
            announce(`已将待办排期至今天 (${todayIso})`);
          }
          break;
        }
        case "format.bold":
          event.preventDefault();
          editor.chain().focus().toggleBold().run();
          break;
        case "format.italic":
          event.preventDefault();
          editor.chain().focus().toggleItalic().run();
          break;
        case "format.underline":
          event.preventDefault();
          editor.chain().focus().toggleUnderline().run();
          break;
        case "format.strike":
          event.preventDefault();
          editor.chain().focus().toggleStrike().run();
          break;
        case "format.code":
          event.preventDefault();
          editor.chain().focus().toggleCode().run();
          break;
        case "format.highlight":
          event.preventDefault();
          editor
            .chain()
            .focus()
            .toggleHighlight({ color: "rgba(250, 204, 21, 0.36)" })
            .run();
          break;
        case "format.title":
        case "format.subtitle":
        case "format.heading":
        case "format.strong":
        case "format.body":
        case "format.caption": {
          event.preventDefault();
          const h = action.replace("format.", "") as TextHierarchy;
          applyBlockStylePatchToEditor(editor, resolveActiveBlockId(editor), {
            hierarchy: h,
          });
          break;
        }
        case "format.clear":
          event.preventDefault();
          clearBlockAndInlineFormatting(editor);
          break;
        case "view.open_all_toggles":
          event.preventDefault();
          setAllTogglesOpenInEditor(editor, true);
          break;
        case "view.close_all_toggles":
          event.preventDefault();
          setAllTogglesOpenInEditor(editor, false);
          break;
        default:
          break;
      }
    };

    window.addEventListener("xtcraft:editor-command", handleCommand);
    return () =>
      window.removeEventListener("xtcraft:editor-command", handleCommand);
  }, [
    announce,
    canEdit,
    clearMultiSelect,
    convertBlockToCard,
    doc.id,
    editor,
    ensureCardSubpage,
    isActiveLayer,
    openFind,
    openFindReplace,
    syncDocumentBlocks,
    triggerWikiMenu,
  ]);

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

  const extendMultiSelectionToBlock = useCallback(
    (clickedBlockId: string) => {
      if (!editor || editor.isDestroyed) return;
      const ordered = collectOrderedSelectableBlockIds(editor.state.doc);
      if (ordered.length === 0) return;

      const anchor =
        multiSelectRef.current.anchorId ??
        resolveActiveBlockId(editor) ??
        clickedBlockId;

      const idxA = ordered.indexOf(anchor);
      const idxB = ordered.indexOf(clickedBlockId);
      if (idxA < 0 || idxB < 0) return;

      const minIdx = Math.min(idxA, idxB);
      const maxIdx = Math.max(idxA, idxB);
      const rangeIds = ordered.slice(minIdx, maxIdx + 1);

      multiSelectRef.current = {
        selectedIds: rangeIds,
        anchorId: anchor,
        blockSelectedMode: false,
      };
      setMultiSelectedBlockIds(editor, rangeIds, false);
      setMultiSelectedIds(rangeIds, anchor, false);
    },
    [editor, setMultiSelectedIds]
  );

  const handleShellMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!canEdit || !editor || editor.isDestroyed) return;

      if (event.shiftKey) {
        const targetEl = event.target as HTMLElement | null;
        const blockEl = targetEl?.closest<HTMLElement>("[data-block-id]");
        const clickedId = blockEl?.getAttribute("data-block-id");
        const activeId = resolveActiveBlockId(editor);
        if (
          clickedId &&
          (multiSelectRef.current.selectedIds.length > 0 ||
            (activeId && clickedId !== activeId))
        ) {
          event.preventDefault();
          extendMultiSelectionToBlock(clickedId);
          return;
        }
      }

      if (
        !event.shiftKey &&
        (multiSelectRef.current.selectedIds.length > 0 ||
          multiSelectRef.current.blockSelectedMode)
      ) {
        multiSelectRef.current = {
          selectedIds: [],
          anchorId: null,
          blockSelectedMode: false,
        };
        setMultiSelectedBlockIds(editor, [], false);
        clearMultiSelect();
      }
    },
    [canEdit, clearMultiSelect, editor, extendMultiSelectionToBlock]
  );

  const handleEditorContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!canEdit || !editor || editor.isDestroyed) return;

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
              const convertedId = convertBlockToCard(
                doc.id,
                activeBlockId,
                false
              );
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
              ancestor.type.name === "listItem" ||
              ancestor.type.name === "craftToggle"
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

        const $resolved = editor.state.doc.resolve(fresh.pos);
        const insertPos =
          $resolved.depth >= 1
            ? $resolved.after(1)
            : fresh.pos + fresh.node.nodeSize;
        const newBlockId = createBlockId();
        const prevTop = $resolved.depth >= 1 ? $resolved.node(1) : fresh.node;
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
      canEdit,
      convertBlockToCard,
      doc.id,
      editor,
      isInspectorOpen,
      openDocument,
      selectBlock,
      toggleInspector,
    ]
  );

  return (
    <div
      ref={editorShellRef}
      data-block-selected-mode={multiSelect.blockSelectedMode ? "true" : undefined}
      onMouseDown={handleShellMouseDown}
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

      {/* In-Document Find & Replace Bar */}
      {isActiveLayer && (
        <FindReplaceBar
          editor={editor}
          canEdit={canEdit}
          findState={findState}
          setFindState={setFindState}
          onClose={closeFind}
        />
      )}

      {/* Left Hover Drag Handle + Block Action Menu */}
      {canEdit && (
        <BlockDragHandle
          docId={doc.id}
          editor={editor}
          editorShellRef={editorShellRef}
          scrollContainerRef={scrollContainerRef}
          onAnnounce={announce}
          multiSelectActive={multiSelect.selectedIds.length > 0}
          onShiftSelectBlock={extendMultiSelectionToBlock}
        />
      )}

      {/* TipTap ProseMirror Surface */}
      <EditorContent editor={editor} />

      {/* `/` Slash Command Frosted Popover */}
      {canEdit && (
        <SlashCommandMenu
          docId={doc.id}
          editor={editor}
          keyBridgeRef={slashKeyBridgeRef}
          onOpenWikiMenu={() => triggerWikiMenu()}
        />
      )}

      {/* `[[` / `@` Wiki-Link & Date Badge Menu */}
      {canEdit && (
        <WikiLinkMenu
          docId={doc.id}
          editor={editor}
          keyBridgeRef={wikiKeyBridgeRef}
          manualTrigger={wikiManualTrigger}
          onClearManualTrigger={clearWikiManualTrigger}
        />
      )}

      {/* Selection Floating Formatting Bubble Toolbar */}
      {canEdit && (
        <SelectionBubbleMenu
          docId={doc.id}
          editor={editor}
          scrollContainerRef={scrollContainerRef}
          multiSelectActive={multiSelect.selectedIds.length > 0}
          onOpenWikiMenu={(initialQuery, replaceRange) =>
            triggerWikiMenu({ initialQuery, replaceRange })
          }
        />
      )}

      {/* Multi-Block Selection Floating Action Bar */}
      {canEdit && (
        <MultiBlockBar
          docId={doc.id}
          editor={editor}
          canEdit={canEdit}
          selectedIds={multiSelect.selectedIds}
          blockSelectedMode={multiSelect.blockSelectedMode}
          onClear={() => {
            multiSelectRef.current = {
              selectedIds: [],
              anchorId: null,
              blockSelectedMode: false,
            };
            if (editor && !editor.isDestroyed) {
              setMultiSelectedBlockIds(editor, [], false);
            }
            setBlockSelectedMode(false);
            clearMultiSelect();
          }}
          onAnnounce={announce}
        />
      )}
    </div>
  );
}
