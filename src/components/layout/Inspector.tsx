import * as Switch from "@radix-ui/react-switch";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowUpRight,
  BookmarkPlus,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Circle,
  Clipboard,
  Code2,
  Columns,
  Copy,
  Download,
  Eraser,
  FileCode2,
  FileText,
  Folder,
  FolderInput,
  Info,
  Keyboard,
  Layers,
  LayoutTemplate,
  Link2,
  List,
  ListOrdered,
  ListTree,
  Maximize2,
  Minimize2,
  Minus,
  Paintbrush,
  Palette,
  Paperclip,
  Plus,
  Printer,
  Quote,
  Rows,
  Settings,
  Sigma,
  Sparkles,
  Square,
  Table2,
  Trash2,
  Type,
  Workflow,
  X,
  XCircle,
} from "lucide-react";
import { NodeSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useMemo, useState } from "react";
import { SettingsModal, openAppModal } from "@/components/ui/SettingsModal";
import { ShortcutsModal } from "@/components/ui/ShortcutsModal";
import {
  findNodeByBlockId,
  getActiveEditorForDoc,
  insertDateBadgeAtSelection,
  triggerSearchPulseInEditor,
} from "@/lib/editorBridge";
import {
  cloneTableData,
  columnIndexToLabel,
  evaluateTableFormulas,
  formatTableCellValue,
  normalizeTableData,
} from "@/lib/formula";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  BLOCK_COLOR_TOKENS,
  BLOCK_SPACING_OPTIONS,
  CARD_COVER_THEMES,
  CARD_LAYOUT_OPTIONS,
  CARD_QUICK_ICONS,
  CRAFT_THEME_PRESETS,
  FONT_FAMILY_OPTIONS,
  LINE_WEIGHT_OPTIONS,
  PAGE_BACKDROP_PRESETS,
  TEXT_HIERARCHY_OPTIONS,
  deleteCustomStylePreset,
  loadCustomStylePresets,
  saveCustomStylePreset,
  type CustomStylePreset,
} from "@/lib/stylePresets";
import { toggleNativeWindowMaximize } from "@/lib/tauri";
import {
  isDocumentOrAncestorTrashed,
  useAppStore,
} from "@/store/useAppStore";
import type {
  BacklinkDto,
  Block,
  BlockAlignment,
  BlockColorId,
  BlockDecoration,
  BlockSpacingStyle,
  BlockType,
  CardCoverTheme,
  CardLayoutStyle,
  DividerLineWeight,
  DocumentPage,
  ListStyleType,
  PageBackdropId,
  PageStyleConfig,
  TableBlockData,
  TableCellData,
  TextHierarchy,
  TodoState,
} from "@/types/block";

export type InspectorTabId = "style" | "insert" | "organize" | "info";

export const INSPECTOR_TABS: Array<{ id: InspectorTabId; label: string }> = [
  { id: "style", label: "Style" },
  { id: "insert", label: "Insert" },
  { id: "organize", label: "Organize" },
  { id: "info", label: "Info" },
];

const BLOCK_TYPE_LABELS: Record<BlockType, string> = {
  page: "页面",
  card: "子卡片",
  heading: "标题块",
  text: "正文块",
  todo: "待办项",
  bullet: "无序列表",
  numbered: "有序列表",
  quote: "引用块",
  code: "代码块",
  callout: "提示框",
  image: "图片块",
  divider: "分割线",
  toggle: "折叠列表",
  table: "表格",
  equation: "公式块",
  mermaid: "流程图",
  file: "文件附件",
  pagebreak: "分页符",
};

const TABLE_FILL_SWATCHES: Array<{ id: string; label: string; value: string }> = [
  { id: "none", label: "透明", value: "" },
  { id: "gray", label: "浅灰", value: "rgba(100, 116, 139, 0.14)" },
  { id: "blue", label: "浅蓝", value: "rgba(0, 135, 255, 0.14)" },
  { id: "emerald", label: "浅绿", value: "rgba(16, 185, 129, 0.15)" },
  { id: "amber", label: "浅黄", value: "rgba(245, 158, 11, 0.17)" },
  { id: "rose", label: "浅红", value: "rgba(244, 63, 94, 0.14)" },
  { id: "violet", label: "浅紫", value: "rgba(139, 92, 246, 0.15)" },
];

const TABLE_TEXT_SWATCHES: Array<{ id: string; label: string; value: string }> = [
  { id: "default", label: "默认", value: "" },
  { id: "slate", label: "石板", value: "#475569" },
  { id: "blue", label: "海洋蓝", value: "#0062BD" },
  { id: "emerald", label: "翡翠绿", value: "#047857" },
  { id: "amber", label: "琥珀金", value: "#B45309" },
  { id: "rose", label: "珊瑚红", value: "#BE123C" },
  { id: "violet", label: "鸢尾紫", value: "#6D28D9" },
];

const TABLE_CELL_FORMATS: Array<{
  id: NonNullable<TableCellData["format"]>;
  label: string;
}> = [
  { id: "text", label: "文本" },
  { id: "number", label: "数字" },
  { id: "decimals", label: "两位小数" },
  { id: "percent", label: "百分比" },
  { id: "currency", label: "货币" },
];

export interface CopiedBlockStyleSnapshot {
  hierarchy: TextHierarchy;
  decoration: BlockDecoration;
  align: BlockAlignment;
  listStyle: ListStyleType;
  color: BlockColorId;
  cardLayout?: CardLayoutStyle;
  lineWeight?: DividerLineWeight;
}

export function buildCopiedBlockStyleSnapshot(
  block: Block
): CopiedBlockStyleSnapshot {
  return {
    hierarchy: block.style.hierarchy,
    decoration: block.style.decoration,
    align: block.style.align,
    listStyle: block.style.listStyle,
    color: block.style.color,
    ...(block.style.cardLayout ? { cardLayout: block.style.cardLayout } : {}),
    ...(block.style.lineWeight ? { lineWeight: block.style.lineWeight } : {}),
  };
}

export interface OutlineItem {
  blockId: string;
  label: string;
  level: 1 | 2 | 3;
  kind: "title" | "subtitle" | "heading" | "card";
}

export function extractDocumentOutline(doc: DocumentPage): OutlineItem[] {
  const items: OutlineItem[] = [];
  for (const blk of doc.blocks) {
    if (blk.type === "card") {
      const label =
        (blk.content.title ?? blk.content.text).trim() || "未命名卡片";
      items.push({
        blockId: blk.id,
        label: `${blk.content.icon ?? "🗂️"} ${label}`,
        level: 3,
        kind: "card",
      });
      continue;
    }

    const h = blk.style.hierarchy;
    const isHeadingBlock =
      blk.type === "heading" ||
      h === "title" ||
      h === "subtitle" ||
      h === "heading";
    if (!isHeadingBlock) continue;

    const text = blk.content.text.trim();
    if (!text) continue;

    const level: 1 | 2 | 3 =
      h === "title" ? 1 : h === "subtitle" ? 2 : 3;
    const kind: OutlineItem["kind"] =
      h === "title" ? "title" : h === "subtitle" ? "subtitle" : "heading";
    items.push({ blockId: blk.id, label: text, level, kind });
  }
  return items;
}

export interface AttachmentItem {
  blockId: string;
  kind: "image" | "file";
  label: string;
  mimeType: string;
  byteSize?: number;
}

export function formatByteSize(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return "本地附件";
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function extractDocumentAttachments(
  doc: DocumentPage
): AttachmentItem[] {
  const items: AttachmentItem[] = [];
  for (const blk of doc.blocks) {
    if (blk.type === "file") {
      items.push({
        blockId: blk.id,
        kind: "file",
        label:
          blk.content.fileName ??
          blk.style.fileName ??
          (blk.content.text.trim() || "未命名附件"),
        mimeType:
          blk.content.fileMime ?? blk.style.fileMime ?? "application/octet-stream",
        byteSize: blk.content.fileSize ?? blk.style.fileSize,
      });
    } else if (blk.type === "image") {
      items.push({
        blockId: blk.id,
        kind: "image",
        label:
          blk.content.imageCaption?.trim() ||
          blk.content.imageAlt?.trim() ||
          blk.content.fileName ||
          "图片资源",
        mimeType: blk.content.fileMime ?? "image/*",
        byteSize: blk.content.fileSize ?? blk.style.fileSize,
      });
    }
  }
  return items;
}

export interface TaskEntry {
  blockId: string;
  text: string;
  todoState: TodoState;
  scheduleDate: string | null;
  deadlineDate: string | null;
}

export function extractDocumentTasks(doc: DocumentPage): TaskEntry[] {
  const tasks: TaskEntry[] = [];
  for (const blk of doc.blocks) {
    if (blk.type !== "todo" && blk.style.listStyle !== "todo") continue;
    const todoState: TodoState =
      blk.style.todoState ??
      blk.content.todoState ??
      (blk.content.checked ? "done" : "open");
    tasks.push({
      blockId: blk.id,
      text: blk.content.text.trim() || "空待办项",
      todoState,
      scheduleDate: blk.style.scheduleDate ?? blk.content.scheduleDate ?? null,
      deadlineDate: blk.style.deadlineDate ?? blk.content.deadlineDate ?? null,
    });
  }
  return tasks;
}

export interface DocumentStats {
  words: number;
  charsWithSpaces: number;
  charsWithoutSpaces: number;
  blockCount: number;
  subpageCount: number;
  readingTimeMinutes: number;
}

function collectDocSubtree(
  rootId: string,
  documents: DocumentPage[]
): DocumentPage[] {
  const byId = new Map(documents.map((d) => [d.id, d]));
  const root = byId.get(rootId);
  if (!root) return [];
  const result: DocumentPage[] = [root];
  const visited = new Set<string>([rootId]);
  let idx = 0;
  while (idx < result.length) {
    const cur = result[idx]!;
    idx += 1;
    for (const candidate of documents) {
      if (candidate.parentId === cur.id && !visited.has(candidate.id)) {
        visited.add(candidate.id);
        result.push(candidate);
      }
    }
  }
  return result;
}

function countWordsCjkAware(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const cjkMatches = trimmed.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = trimmed
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, " ")
    .trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  return cjkCount + latinWords;
}

export function computeDocumentStats(
  doc: DocumentPage,
  documents: DocumentPage[],
  scope: "page" | "document"
): DocumentStats {
  const targets =
    scope === "document" ? collectDocSubtree(doc.id, documents) : [doc];

  let fullText = "";
  let blockCount = 0;

  for (const page of targets) {
    const headerParts = [page.title, page.subtitle].filter(Boolean);
    if (headerParts.length > 0) {
      fullText += `${headerParts.join(" ")}\n`;
    }
    blockCount += page.blocks.length;
    for (const blk of page.blocks) {
      if (blk.type === "table") {
        const td = blk.style.tableData ?? blk.content.tableData;
        if (td?.rows) {
          for (const row of td.rows) {
            for (const cell of row) {
              if (cell.text) fullText += `${cell.text} `;
            }
          }
        }
        continue;
      }
      const parts = [
        blk.content.title,
        blk.content.text,
        blk.content.secondaryText,
        blk.content.imageCaption,
      ].filter((p): p is string => typeof p === "string" && p.trim().length > 0);
      if (parts.length > 0) {
        fullText += `${parts.join(" ")}\n`;
      }
    }
  }

  const charsWithSpaces = fullText.replace(/\n+$/g, "").length;
  const charsWithoutSpaces = fullText.replace(/\s+/g, "").length;
  const words = countWordsCjkAware(fullText);
  const subpageCount =
    scope === "document"
      ? Math.max(0, targets.length - 1)
      : doc.blocks.filter((b) => b.type === "card").length;
  const readingTimeMinutes = Math.max(1, Math.ceil(words / 240));

  return {
    words,
    charsWithSpaces,
    charsWithoutSpaces,
    blockCount,
    subpageCount,
    readingTimeMinutes,
  };
}

const TEXT_FORMATTABLE_BLOCK_TYPES = new Set<BlockType>([
  "text",
  "heading",
  "todo",
  "bullet",
  "numbered",
  "toggle",
  "quote",
  "callout",
]);

export function isTextFormattableBlock(type: BlockType): boolean {
  return TEXT_FORMATTABLE_BLOCK_TYPES.has(type);
}

export function syncAtomNodeSelection(
  editor: ReturnType<typeof getActiveEditorForDoc> | undefined,
  blockId: string
): boolean {
  if (!editor || !editor.state?.doc) return false;
  const located = findNodeByBlockId(editor.state.doc, blockId);
  if (!located || !located.node?.isAtom) return false;

  const selection = editor.state.selection;
  const alreadySelected =
    Boolean(selection) &&
    "node" in selection &&
    Boolean((selection as { node?: unknown }).node) &&
    selection.from === located.pos;
  if (alreadySelected) return true;

  if (editor.view?.dispatch && editor.state.tr) {
    try {
      const nodeSel = NodeSelection.create(editor.state.doc, located.pos);
      editor.view.dispatch(editor.state.tr.setSelection(nodeSel));
      return true;
    } catch {
      // Fallback to TipTap command when lightweight mocks lack full ResolvedPos internals
    }
  }

  if (typeof editor.commands?.setNodeSelection === "function") {
    try {
      return Boolean(editor.commands.setNodeSelection(located.pos));
    } catch {
      return false;
    }
  }

  return false;
}

export function resolveInspectorActiveDocument(
  documents: DocumentPage[],
  activeDocumentId: string | null,
  activeSpaceId: string
): DocumentPage | undefined {
  return (
    documents.find((d) => d.id === activeDocumentId) ??
    documents.find(
      (d) => d.spaceId === activeSpaceId && !d.isCardSubpage && !d.trashed
    ) ??
    documents[0]
  );
}

export function mutateTableCell(
  rawTable: TableBlockData | undefined,
  row: number,
  col: number,
  patch: Partial<TableCellData>
): TableBlockData {
  const cloned = cloneTableData(normalizeTableData(rawTable));
  const targetRow = cloned.rows[row];
  const targetCell = targetRow?.[col];
  if (!targetRow || !targetCell) return evaluateTableFormulas(cloned);
  const nextCell: TableCellData = {
    ...targetCell,
    ...patch,
  };
  if (
    !nextCell.formula &&
    !nextCell.text.trim().startsWith("=") &&
    nextCell.format &&
    nextCell.format !== "text" &&
    (patch.format !== undefined || patch.text !== undefined)
  ) {
    nextCell.text = formatTableCellValue(nextCell.text, nextCell.format);
  }
  targetRow[col] = nextCell;
  return evaluateTableFormulas(cloned);
}

export function toggleTableFlag(
  rawTable: TableBlockData | undefined,
  key: "hasHeaderRow" | "hasHeaderColumn" | "alternatingRows",
  value: boolean
): TableBlockData {
  const nextTable: TableBlockData = {
    ...cloneTableData(normalizeTableData(rawTable)),
    [key]: value,
  };
  return evaluateTableFormulas(nextTable);
}

export function mutateTableStructure(
  rawTable: TableBlockData | undefined,
  action: "add-row" | "remove-row" | "add-col" | "remove-col"
): TableBlockData {
  const cloned = cloneTableData(normalizeTableData(rawTable));
  const rowCount = cloned.rows.length;
  const colCount = cloned.rows[0]?.length ?? 1;

  if (action === "add-row") {
    cloned.rows.push(
      Array.from({ length: colCount }, () => ({ text: "", align: "left" }))
    );
  } else if (action === "remove-row" && rowCount > 1) {
    cloned.rows.pop();
  } else if (action === "add-col") {
    cloned.rows = cloned.rows.map((r, rIdx) => [
      ...r,
      {
        text: rIdx === 0 && cloned.hasHeaderRow ? `列 ${colCount + 1}` : "",
        align: "left",
      },
    ]);
  } else if (action === "remove-col" && colCount > 1) {
    cloned.rows = cloned.rows.map((r) => r.slice(0, colCount - 1));
  }

  return evaluateTableFormulas(cloned);
}

function getLocalDateOffsetIso(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function Inspector() {
  const theme = useAppStore((s) => s.theme);
  const isInspectorOpen = useAppStore((s) => s.isInspectorOpen);
  const documents = useAppStore((s) => s.documents);
  const spaces = useAppStore((s) => s.spaces);
  const folders = useAppStore((s) => s.folders);
  const appSettings = useAppStore((s) => s.appSettings);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const selectedBlockId = useAppStore((s) => s.selectedBlockId);
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const selectBlock = useAppStore((s) => s.selectBlock);
  const updatePageStyle = useAppStore((s) => s.updatePageStyle);
  const updateBlockStyle = useAppStore((s) => s.updateBlockStyle);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const convertBlockToCard = useAppStore((s) => s.convertBlockToCard);
  const updateCardAppearance = useAppStore((s) => s.updateCardAppearance);
  const updateTaskBlock = useAppStore((s) => s.updateTaskBlock);
  const moveDocumentToFolder = useAppStore((s) => s.moveDocumentToFolder);
  const openDocument = useAppStore((s) => s.openDocument);
  const openSearchResult = useAppStore((s) => s.openSearchResult);
  const getBacklinks = useAppStore((s) => s.getBacklinks);
  const saveStatus = useAppStore((s) => s.saveStatus);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const exportDocumentHtml = useAppStore((s) => s.exportDocumentHtml);
  const showToast = useAppStore((s) => s.showToast);

  const [activeTab, setActiveTab] = useState<InspectorTabId>("style");
  const [showAllPresets, setShowAllPresets] = useState(false);
  const [customPresets, setCustomPresets] = useState<CustomStylePreset[]>(() =>
    loadCustomStylePresets()
  );
  const [newPresetName, setNewPresetName] = useState("");
  const [copiedFormat, setCopiedFormat] =
    useState<CopiedBlockStyleSnapshot | null>(null);
  const [tableCellCoord, setTableCellCoord] = useState<{
    row: number;
    col: number;
  }>({ row: 0, col: 0 });
  const [formulaDraft, setFormulaDraft] = useState("");
  const [statsScope, setStatsScope] = useState<"page" | "document">("page");
  const [backlinks, setBacklinks] = useState<BacklinkDto[]>([]);
  const [isBacklinksLoading, setIsBacklinksLoading] = useState(false);

  const activeDoc = resolveInspectorActiveDocument(
    documents,
    activeDocumentId,
    activeSpaceId
  );
  const selectedBlock =
    activeDoc?.blocks.find((b) => b.id === selectedBlockId) ??
    activeDoc?.blocks[0] ??
    null;
  const isSelectedTextFormattable = selectedBlock
    ? isTextFormattableBlock(selectedBlock.type)
    : false;

  const isTrashed = activeDoc
    ? isDocumentOrAncestorTrashed(documents, activeDoc.id)
    : false;

  const activeTableData = useMemo(() => {
    if (!selectedBlock || selectedBlock.type !== "table") return null;
    return normalizeTableData(
      selectedBlock.style.tableData ?? selectedBlock.content.tableData
    );
  }, [selectedBlock]);

  const safeTableCoord = useMemo(() => {
    if (!activeTableData) return { row: 0, col: 0 };
    const maxR = Math.max(0, activeTableData.rows.length - 1);
    const maxC = Math.max(0, (activeTableData.rows[0]?.length ?? 1) - 1);
    return {
      row: Math.min(tableCellCoord.row, maxR),
      col: Math.min(tableCellCoord.col, maxC),
    };
  }, [activeTableData, tableCellCoord.col, tableCellCoord.row]);

  const activeTableCell =
    activeTableData?.rows[safeTableCoord.row]?.[safeTableCoord.col] ?? null;

  useEffect(() => {
    if (activeTableCell) {
      setFormulaDraft(activeTableCell.formula ?? activeTableCell.text ?? "");
    }
  }, [activeTableCell, safeTableCoord.row, safeTableCoord.col, selectedBlock?.id]);

  // Load backlinks when viewing Info tab or activeDoc changes
  useEffect(() => {
    if (!activeDoc || activeTab !== "info") return;
    if (saveStatus === "saving" || saveStatus === "hydrating") return;
    let cancelled = false;
    setIsBacklinksLoading(true);
    void getBacklinks(activeDoc.id)
      .then((items) => {
        if (!cancelled) {
          setBacklinks(items);
          setIsBacklinksLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBacklinks([]);
          setIsBacklinksLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeDoc, activeTab, documents, getBacklinks, saveStatus]);

  const outlineItems = useMemo(
    () => (activeDoc ? extractDocumentOutline(activeDoc) : []),
    [activeDoc]
  );
  const attachmentItems = useMemo(
    () => (activeDoc ? extractDocumentAttachments(activeDoc) : []),
    [activeDoc]
  );
  const taskItems = useMemo(
    () => (activeDoc ? extractDocumentTasks(activeDoc) : []),
    [activeDoc]
  );
  const docStats = useMemo(
    () =>
      activeDoc
        ? computeDocumentStats(activeDoc, documents, statsScope)
        : null,
    [activeDoc, documents, statsScope]
  );

  const handleBlockPatch = useCallback(
    (
      docId: string,
      blockId: string,
      patch: Parameters<typeof updateBlockStyle>[2]
    ) => {
      const editor = getActiveEditorForDoc(docId);
      syncAtomNodeSelection(editor, blockId);
      updateBlockStyle(docId, blockId, patch);
      if (useAppStore.getState().selectedBlockId !== blockId) {
        selectBlock(blockId);
      }
    },
    [selectBlock, updateBlockStyle]
  );

  const handleCardAppearancePatch = useCallback(
    (
      parentDocId: string,
      cardId: string,
      patch: Parameters<typeof updateCardAppearance>[2]
    ) => {
      const editor = getActiveEditorForDoc(parentDocId);
      syncAtomNodeSelection(editor, cardId);
      updateCardAppearance(parentDocId, cardId, patch);
      if (useAppStore.getState().selectedBlockId !== cardId) {
        selectBlock(cardId);
      }
    },
    [selectBlock, updateCardAppearance]
  );

  const jumpToBlock = useCallback(
    (blockId: string) => {
      if (!activeDoc) return;
      if (viewMode !== "document") {
        setViewMode("document");
      }
      selectBlock(blockId);
      if (viewMode === "document") {
        syncAtomNodeSelection(getActiveEditorForDoc(activeDoc.id), blockId);
      }

      const attemptScroll = () => {
        let targetEl: HTMLElement | null = null;
        let pulsedViaPlugin = false;
        const editor = getActiveEditorForDoc(activeDoc.id);
        if (editor) {
          syncAtomNodeSelection(editor, blockId);
          pulsedViaPlugin = triggerSearchPulseInEditor(editor, blockId, 1400);
          const located = findNodeByBlockId(editor.state.doc, blockId);
          if (located) {
            const dom = editor.view?.nodeDOM?.(located.pos);
            if (typeof HTMLElement !== "undefined" && dom instanceof HTMLElement) {
              targetEl = dom;
            }
          }
        }
        if (
          !targetEl &&
          typeof document !== "undefined" &&
          typeof document.querySelector === "function"
        ) {
          const escaped =
            typeof CSS !== "undefined" && typeof CSS.escape === "function"
              ? CSS.escape(blockId)
              : blockId.replace(/"/g, '\\"');
          targetEl = document.querySelector<HTMLElement>(
            `[data-block-id="${escaped}"]`
          );
        }
        if (targetEl) {
          targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
          if (!pulsedViaPlugin) {
            targetEl.setAttribute("data-craft-search-pulse", "true");
            window.setTimeout(() => {
              targetEl?.removeAttribute("data-craft-search-pulse");
            }, 1400);
          }
        }
      };

      window.setTimeout(attemptScroll, viewMode !== "document" ? 90 : 20);
    },
    [activeDoc, selectBlock, setViewMode, viewMode]
  );

  const runInsertAction = useCallback(
    (runner: () => void) => {
      if (!activeDoc || isTrashed) return;
      if (viewMode !== "document") {
        setViewMode("document");
        window.setTimeout(runner, 110);
      } else {
        runner();
      }
    },
    [activeDoc, isTrashed, setViewMode, viewMode]
  );

  const dispatchEditorCommand = useCallback(
    (action: string) => {
      if (!activeDoc || isTrashed) return;
      runInsertAction(() => {
        window.dispatchEvent(
          new CustomEvent("xtcraft:editor-command", {
            detail: { action, docId: activeDoc.id },
          })
        );
      });
    },
    [activeDoc, isTrashed, runInsertAction]
  );

  const insertWithLiveEditor = useCallback(
    (kind:
      | "paragraph"
      | "h1"
      | "h2"
      | "h3"
      | "bullet"
      | "ordered"
      | "todo"
      | "blockquote"
      | "image"
      | "date-tomorrow"
      | "date-yesterday"
      | "divider-extralight"
      | "divider-light"
      | "divider-regular"
      | "divider-strong") => {
      if (!activeDoc || isTrashed) return;
      runInsertAction(() => {
        const editor = getActiveEditorForDoc(activeDoc.id);
        if (!editor || !editor.isEditable) return;
        switch (kind) {
          case "paragraph":
            editor.chain().focus().insertContent({ type: "paragraph" }).run();
            break;
          case "h1":
            editor
              .chain()
              .focus()
              .insertContent({ type: "heading", attrs: { level: 1 } })
              .run();
            break;
          case "h2":
            editor
              .chain()
              .focus()
              .insertContent({ type: "heading", attrs: { level: 2 } })
              .run();
            break;
          case "h3":
            editor
              .chain()
              .focus()
              .insertContent({ type: "heading", attrs: { level: 3 } })
              .run();
            break;
          case "bullet":
            editor.chain().focus().toggleBulletList().run();
            break;
          case "ordered":
            editor.chain().focus().toggleOrderedList().run();
            break;
          case "todo":
            editor.chain().focus().toggleTaskList().run();
            break;
          case "blockquote":
            editor.chain().focus().toggleBlockquote().run();
            break;
          case "image":
            editor.chain().focus().insertContent({ type: "craftImage" }).run();
            break;
          case "date-tomorrow":
            insertDateBadgeAtSelection(
              editor,
              getLocalDateOffsetIso(1),
              "Tomorrow · 明天"
            );
            break;
          case "date-yesterday":
            insertDateBadgeAtSelection(
              editor,
              getLocalDateOffsetIso(-1),
              "Yesterday · 昨天"
            );
            break;
          case "divider-extralight":
          case "divider-light":
          case "divider-regular":
          case "divider-strong": {
            const lw = kind.replace("divider-", "") as DividerLineWeight;
            editor
              .chain()
              .focus()
              .insertContent([
                { type: "horizontalRule", attrs: { lineWeight: lw } },
                { type: "paragraph" },
              ])
              .run();
            break;
          }
        }
      });
    },
    [activeDoc, isTrashed, runInsertAction]
  );

  const handleCopyFormat = () => {
    if (!selectedBlock) return;
    setCopiedFormat(buildCopiedBlockStyleSnapshot(selectedBlock));
    showToast("已复制当前块格式 (⌥⌘C)");
  };

  const handlePasteFormat = () => {
    if (!activeDoc || !selectedBlock || !copiedFormat || isTrashed) return;
    const textFormattable = isTextFormattableBlock(selectedBlock.type);
    handleBlockPatch(activeDoc.id, selectedBlock.id, {
      ...(textFormattable
        ? {
            hierarchy: copiedFormat.hierarchy,
            align: copiedFormat.align,
            listStyle: copiedFormat.listStyle,
          }
        : {}),
      decoration: copiedFormat.decoration,
      color: copiedFormat.color,
      ...(selectedBlock.type === "card" && copiedFormat.cardLayout
        ? { cardLayout: copiedFormat.cardLayout }
        : {}),
      ...(selectedBlock.type === "divider" && copiedFormat.lineWeight
        ? { lineWeight: copiedFormat.lineWeight }
        : {}),
    });
    showToast("已粘贴块格式 (⌥⌘V)");
  };

  const handleClearFormatting = () => {
    if (!activeDoc || !selectedBlock || isTrashed) return;
    if (!isTextFormattableBlock(selectedBlock.type)) {
      handleBlockPatch(activeDoc.id, selectedBlock.id, {
        decoration: "none",
        color: "default",
        ...(selectedBlock.type === "card" ? { cardLayout: "wide" } : {}),
        ...(selectedBlock.type === "divider" ? { lineWeight: "regular" } : {}),
      });
      showToast("已清除当前块视觉样式");
      return;
    }

    handleBlockPatch(activeDoc.id, selectedBlock.id, {
      hierarchy: "body",
      decoration: "none",
      align: "left",
      listStyle: "none",
      color: "default",
    });
    const editor = getActiveEditorForDoc(activeDoc.id);
    if (editor && editor.state?.doc) {
      const located = findNodeByBlockId(editor.state.doc, selectedBlock.id);
      if (located && !located.node?.isAtom) {
        window.dispatchEvent(
          new CustomEvent("xtcraft:editor-command", {
            detail: { action: "format.clear", docId: activeDoc.id },
          })
        );
      }
    }
    showToast("已清除当前块格式");
  };

  const handleApplyThemePreset = (pageStyle: PageStyleConfig) => {
    if (!activeDoc || isTrashed) return;
    updatePageStyle(activeDoc.id, pageStyle);
    showToast("已应用页面主题预设");
  };

  const handleSaveCustomPreset = () => {
    if (!activeDoc) return;
    const next = saveCustomStylePreset(
      newPresetName || activeDoc.title || "我的样式",
      activeDoc.pageStyle
    );
    setCustomPresets(next);
    setNewPresetName("");
    showToast("已保存到 Your Styles");
  };

  const handleDeleteCustomPreset = (id: string) => {
    setCustomPresets(deleteCustomStylePreset(id));
  };

  const handleSetAsDefaultStyle = () => {
    if (!activeDoc) return;
    void updateAppSettings({
      defaultFont: activeDoc.pageStyle.fontFamily,
      defaultPageWidth: activeDoc.pageStyle.pageWidth,
      blockSpacing:
        activeDoc.pageStyle.blockSpacing ?? appSettings.blockSpacing,
    });
    showToast("已设为新建文档默认样式");
  };

  const handleCommitTableCell = (patch: Partial<TableCellData>) => {
    if (!activeDoc || !selectedBlock || !activeTableData || isTrashed) return;
    const nextTable = mutateTableCell(
      activeTableData,
      safeTableCoord.row,
      safeTableCoord.col,
      patch
    );
    handleBlockPatch(activeDoc.id, selectedBlock.id, { tableData: nextTable });
  };

  const handleTableToggle = (
    key: "hasHeaderRow" | "hasHeaderColumn" | "alternatingRows",
    value: boolean
  ) => {
    if (!activeDoc || !selectedBlock || !activeTableData || isTrashed) return;
    const nextTable = toggleTableFlag(activeTableData, key, value);
    handleBlockPatch(activeDoc.id, selectedBlock.id, { tableData: nextTable });
  };

  const handleToggleOrganizeTask = (blockId: string, nextState: TodoState) => {
    if (!activeDoc || isTrashed) return;
    const liveEditor = getActiveEditorForDoc(activeDoc.id);
    if (liveEditor) {
      handleBlockPatch(activeDoc.id, blockId, {
        todoState: nextState,
        completedAt: nextState === "done" ? Date.now() : undefined,
      });
      return;
    }
    updateTaskBlock(activeDoc.id, blockId, { todoState: nextState });
  };

  const handleTableStructure = (
    action: "add-row" | "remove-row" | "add-col" | "remove-col"
  ) => {
    if (!activeDoc || !selectedBlock || !activeTableData || isTrashed) return;
    const nextTable = mutateTableStructure(activeTableData, action);
    handleBlockPatch(activeDoc.id, selectedBlock.id, { tableData: nextTable });
  };

  const handleExportMarkdown = async () => {
    if (!activeDoc) return;
    const md = await exportDocumentMarkdown(activeDoc.id);
    if (!md) {
      showToast("导出 Markdown 失败");
      return;
    }
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeDoc.title.trim() || "untitled"}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(
      attachmentItems.length > 0
        ? "已导出 Markdown（纯文本不含本地附件文件，打包请用 TextBundle）"
        : `已导出 ${activeDoc.title || "文档"}.md`
    );
  };

  const handleExportHtml = async () => {
    if (!activeDoc) return;
    const payload = await exportDocumentHtml(activeDoc.id);
    if (!payload) {
      showToast("导出 HTML 失败");
      return;
    }
    const blob = new Blob([payload.content], {
      type: payload.mimeType || "text/html;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = payload.filename;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${payload.filename}`);
  };

  const handleCopyMarkdown = async () => {
    if (!activeDoc) return;
    const md = await exportDocumentMarkdown(activeDoc.id);
    if (!md) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
      showToast("已复制整页 Markdown");
    }
  };

  const activeSpace = activeDoc
    ? spaces.find((s) => s.id === activeDoc.spaceId)
    : undefined;
  const activeFolder = activeDoc?.folderId
    ? folders.find((f) => f.id === activeDoc.folderId)
    : undefined;
  const parentCardDoc = activeDoc?.parentId
    ? documents.find((d) => d.id === activeDoc.parentId)
    : undefined;
  const spaceFolders = activeDoc
    ? folders.filter((f) => f.spaceId === activeDoc.spaceId)
    : [];

  const visiblePresets = showAllPresets
    ? CRAFT_THEME_PRESETS
    : CRAFT_THEME_PRESETS.slice(0, 6);

  return (
    <>
      <AnimatePresence initial={false}>
        {isInspectorOpen && activeDoc && (
          <motion.aside
            key="craft-right-inspector"
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 292, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={CRAFT_SPRING}
            className="relative z-20 flex h-full shrink-0 flex-col overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-inspector)] select-none"
          >
            <div className="flex h-full w-[292px] flex-col">
              {/* Top Drag Header aligned with 52px Titlebar */}
              <div
                data-tauri-drag-region
                onDoubleClick={() => void toggleNativeWindowMaximize()}
                className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5"
              >
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                  <Palette
                    aria-hidden="true"
                    className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                  />
                  <span>检查器 · Inspector</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="打开快捷键速查"
                    title="快捷键速查 (⌥⌘,)"
                    onClick={() => openAppModal("shortcuts")}
                    className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Keyboard aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="打开偏好设置"
                    title="偏好设置 (⌘,)"
                    onClick={() => openAppModal("settings")}
                    className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Settings aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Accessible 4-Tab Bar */}
              <div className="border-b border-[var(--border-subtle)] bg-black/[0.015] px-3 py-2 dark:bg-white/[0.02]">
                <div
                  role="tablist"
                  aria-label="右侧检查器面板"
                  className="grid grid-cols-4 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5"
                >
                  {INSPECTOR_TABS.map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        id={`inspector-tab-${tab.id}`}
                        aria-selected={selected}
                        aria-controls={`inspector-panel-${tab.id}`}
                        onClick={() => setActiveTab(tab.id)}
                        className={`relative flex h-[27px] items-center justify-center rounded-[7px] text-[11.5px] font-medium transition-colors ${
                          selected
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                        }`}
                      >
                        {selected && (
                          <motion.div
                            layoutId="inspector-active-tab"
                            transition={CRAFT_SNAPPY_SPRING}
                            className="absolute inset-0 rounded-[7px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                          />
                        )}
                        <span className="relative z-10">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Trash Read-Only Banner */}
              {isTrashed && (
                <div className="mx-3 mt-2.5 flex items-center gap-1.5 rounded-[9px] border border-rose-500/25 bg-rose-500/[0.08] px-2.5 py-2 text-[11px] font-medium text-rose-700 dark:border-rose-400/25 dark:bg-rose-400/[0.1] dark:text-rose-200">
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <span>废纸篓只读保护：已锁定样式修改与插入</span>
                </div>
              )}

              {viewMode === "grid" && activeTab === "style" && (
                <div className="mx-3 mt-2.5 rounded-[10px] border border-[var(--craft-accent-border)] bg-[var(--craft-accent-soft)] p-2.5 text-[11px] text-[var(--text-secondary)]">
                  <div className="font-medium text-[var(--text-primary)]">
                    当前处于卡片墙预览
                  </div>
                  <button
                    type="button"
                    onClick={() => setViewMode("document")}
                    className="mt-1.5 rounded-[6px] bg-[var(--craft-accent)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--craft-accent-hover)]"
                  >
                    打开文档编辑页 →
                  </button>
                </div>
              )}

              {/* Scrollable Tab Content */}
              <div className="craft-scroll flex-1 space-y-5 overflow-y-auto px-3.5 py-3.5">
                {activeTab === "style" && (
                  <div
                    role="tabpanel"
                    id="inspector-panel-style"
                    aria-labelledby="inspector-tab-style"
                    className="space-y-5"
                  >
                    {/* SECTION 1: PAGE STYLE & THEME PRESETS */}
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                          Page Style · 页面样式
                        </h3>
                        <span className="max-w-[115px] truncate text-[11px] text-[var(--text-muted)]">
                          {activeDoc.icon} {activeDoc.title}
                        </span>
                      </div>

                      {/* Craft Theme Presets */}
                      <div className="mb-3.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                          <span className="font-medium text-[var(--text-secondary)]">
                            Craft 主题预设 ({CRAFT_THEME_PRESETS.length})
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowAllPresets((v) => !v)}
                            className="text-[10.5px] font-medium text-[var(--craft-accent)] hover:underline"
                          >
                            {showAllPresets ? "收起" : "展开全部"}
                          </button>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {visiblePresets.map((preset) => {
                            const matched =
                              activeDoc.pageStyle.fontFamily ===
                                preset.pageStyle.fontFamily &&
                              activeDoc.pageStyle.backdrop ===
                                preset.pageStyle.backdrop &&
                              activeDoc.pageStyle.pageWidth ===
                                preset.pageStyle.pageWidth;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                disabled={isTrashed}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() =>
                                  handleApplyThemePreset(preset.pageStyle)
                                }
                                className={`flex flex-col items-start rounded-[8px] border p-1.5 text-left transition-colors disabled:opacity-45 ${
                                  matched
                                    ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-control-hover)]"
                                }`}
                              >
                                <div
                                  className="h-4 w-full rounded-[4px] border border-black/8 dark:border-white/10"
                                  style={{ background: preset.swatch }}
                                />
                                <span className="mt-1 w-full truncate text-[10px] font-medium text-[var(--text-primary)]">
                                  {preset.name}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Your Styles (Custom Saved Presets) */}
                      <div className="mb-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
                          <span>Your Styles · 自定义预设</span>
                          <span>{customPresets.length}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            disabled={isTrashed}
                            value={newPresetName}
                            onChange={(e) => setNewPresetName(e.target.value)}
                            placeholder="命名当前样式…"
                            className="craft-selectable h-[26px] min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 text-[11px] text-[var(--text-primary)] disabled:opacity-45"
                          />
                          <button
                            type="button"
                            disabled={isTrashed}
                            onClick={handleSaveCustomPreset}
                            className="inline-flex h-[26px] shrink-0 items-center gap-1 rounded-[6px] bg-[var(--craft-accent)] px-2 text-[10.5px] font-medium text-white disabled:opacity-45"
                          >
                            <BookmarkPlus className="h-3 w-3" />
                            <span>保存</span>
                          </button>
                        </div>
                        {customPresets.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {customPresets.map((cp) => (
                              <div
                                key={cp.id}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-control)] pl-2 pr-1 py-0.5 text-[10.5px]"
                              >
                                <button
                                  type="button"
                                  disabled={isTrashed}
                                  onClick={() =>
                                    handleApplyThemePreset(cp.pageStyle)
                                  }
                                  className="max-w-[90px] truncate text-[var(--text-primary)] hover:text-[var(--craft-accent)] disabled:opacity-45"
                                >
                                  {cp.name}
                                </button>
                                <button
                                  type="button"
                                  aria-label={`删除预设 ${cp.name}`}
                                  onClick={() =>
                                    handleDeleteCustomPreset(cp.id)
                                  }
                                  className="rounded-full p-0.5 text-[var(--text-muted)] hover:text-rose-500"
                                >
                                  <X className="h-2.5 w-2.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 1.1 Font Family Cards (Sans / Serif / Mono / Rounded) */}
                      <div className="grid grid-cols-2 gap-1.5">
                        {FONT_FAMILY_OPTIONS.map((font) => {
                          const active =
                            activeDoc.pageStyle.fontFamily === font.id;
                          return (
                            <button
                              key={font.id}
                              type="button"
                              disabled={isTrashed}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() =>
                                updatePageStyle(activeDoc.id, {
                                  fontFamily: font.id,
                                })
                              }
                              className={`relative flex items-center justify-between rounded-[9px] border px-2.5 py-2 transition-colors disabled:opacity-45 ${
                                active
                                  ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--text-primary)]"
                                  : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                              }`}
                            >
                              <div className="text-left">
                                <div className="text-[11.5px] font-semibold">
                                  {font.label}
                                </div>
                                <div className="text-[9.5px] text-[var(--text-muted)]">
                                  {font.sublabel}
                                </div>
                              </div>
                              <span
                                className={`text-[17px] font-semibold leading-none ${font.cssClass}`}
                              >
                                Ag
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {/* 1.2 Page Backdrop Swatches */}
                      <div className="mt-3.5">
                        <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                          <span className="text-[var(--text-secondary)]">
                            纸张背景色
                          </span>
                          <span className="text-[10.5px] text-[var(--text-muted)]">
                            {
                              PAGE_BACKDROP_PRESETS[
                                activeDoc.pageStyle.backdrop
                              ].label
                            }
                          </span>
                        </div>
                        <div className="grid grid-cols-6 gap-2">
                          {(
                            Object.keys(
                              PAGE_BACKDROP_PRESETS
                            ) as PageBackdropId[]
                          ).map((backdropId) => {
                            const preset = PAGE_BACKDROP_PRESETS[backdropId];
                            const active =
                              activeDoc.pageStyle.backdrop === backdropId;
                            const swatch =
                              theme === "dark"
                                ? preset.swatchDark
                                : preset.swatchLight;
                            return (
                              <button
                                key={backdropId}
                                type="button"
                                disabled={isTrashed}
                                aria-label={`纸张背景色：${preset.label}`}
                                title={preset.label}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() =>
                                  updatePageStyle(activeDoc.id, {
                                    backdrop: backdropId,
                                  })
                                }
                                style={{ backgroundColor: swatch }}
                                className={`flex h-7 w-full items-center justify-center rounded-full border transition-transform hover:scale-105 disabled:opacity-45 ${
                                  active
                                    ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/30"
                                    : "border-black/15 dark:border-white/20"
                                }`}
                              >
                                {active && (
                                  <Check
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5 stroke-[2.6] text-[var(--craft-accent)]"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 1.3 Page Width Control */}
                      <div className="mt-3.5">
                        <div className="mb-1.5 text-[11.5px] text-[var(--text-secondary)]">
                          页面版心宽度
                        </div>
                        <div className="grid grid-cols-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                          {(
                            [
                              {
                                id: "standard",
                                label: "标准 (720px)",
                                icon: Minimize2,
                              },
                              {
                                id: "wide",
                                label: "宽屏 (960px)",
                                icon: Maximize2,
                              },
                            ] as const
                          ).map((opt) => {
                            const Icon = opt.icon;
                            const active =
                              activeDoc.pageStyle.pageWidth === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={isTrashed}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() =>
                                  updatePageStyle(activeDoc.id, {
                                    pageWidth: opt.id,
                                  })
                                }
                                className={`relative flex h-[27px] items-center justify-center gap-1 rounded-[7px] text-[11px] font-medium disabled:opacity-45 ${
                                  active
                                    ? "text-[var(--text-primary)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                                }`}
                              >
                                {active && (
                                  <motion.div
                                    layoutId="inspector-width-pill"
                                    transition={CRAFT_SNAPPY_SPRING}
                                    className="absolute inset-0 rounded-[7px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                                  />
                                )}
                                <Icon
                                  aria-hidden="true"
                                  className="relative z-10 h-3 w-3"
                                />
                                <span className="relative z-10">
                                  {opt.label}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 1.4 Block Spacing (Classic vs Dynamic) */}
                      <div className="mt-3">
                        <div className="mb-1.5 text-[11.5px] text-[var(--text-secondary)]">
                          段落块间距 (Block Spacing)
                        </div>
                        <div className="grid grid-cols-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                          {BLOCK_SPACING_OPTIONS.map((opt) => {
                            const currentSpacing: BlockSpacingStyle =
                              activeDoc.pageStyle.blockSpacing ??
                              appSettings.blockSpacing ??
                              "classic";
                            const active = currentSpacing === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                disabled={isTrashed}
                                title={opt.description}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() =>
                                  updatePageStyle(activeDoc.id, {
                                    blockSpacing: opt.id,
                                  })
                                }
                                className={`relative flex h-[27px] items-center justify-center rounded-[7px] text-[11px] font-medium disabled:opacity-45 ${
                                  active
                                    ? "text-[var(--text-primary)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                                }`}
                              >
                                {active && (
                                  <motion.div
                                    layoutId="inspector-spacing-pill"
                                    transition={CRAFT_SNAPPY_SPRING}
                                    className="absolute inset-0 rounded-[7px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                                  />
                                )}
                                <span className="relative z-10">
                                  {opt.id === "classic"
                                    ? "Classic · 经典"
                                    : "Dynamic · 舒展"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* 1.5 Page Chrome Switches + Set As Default */}
                      <div className="mt-3 space-y-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                        <InspectorSwitchRow
                          label="顶部流体封面带"
                          disabled={isTrashed}
                          checked={activeDoc.pageStyle.showCoverBand}
                          onCheckedChange={(val) =>
                            updatePageStyle(activeDoc.id, {
                              showCoverBand: val,
                            })
                          }
                        />
                        <div className="h-[1px] bg-[var(--border-subtle)]" />
                        <InspectorSwitchRow
                          label="显示副标题与时间"
                          disabled={isTrashed}
                          checked={activeDoc.pageStyle.showSubtitleMeta}
                          onCheckedChange={(val) =>
                            updatePageStyle(activeDoc.id, {
                              showSubtitleMeta: val,
                            })
                          }
                        />
                      </div>

                      <button
                        type="button"
                        onClick={handleSetAsDefaultStyle}
                        className="mt-2.5 flex h-[30px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Sparkles aria-hidden="true" className="h-3 w-3" />
                        <span>设为默认页面样式</span>
                      </button>
                    </section>

                    <div className="h-[1px] bg-[var(--border-subtle)]" />

                    {/* SECTION 2: ACTIVE BLOCK FORMAT */}
                    {selectedBlock && (
                      <section>
                        <div className="mb-2.5 flex items-center justify-between gap-2">
                          <h3 className="flex items-center gap-1 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                            <Type aria-hidden="true" className="h-3 w-3" />
                            <span>Active Block</span>
                          </h3>
                          <div className="flex items-center gap-1">
                            <span className="rounded-full bg-[var(--craft-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--craft-accent)]">
                              {BLOCK_TYPE_LABELS[selectedBlock.type]}
                            </span>
                            <span className="font-craft-mono text-[10px] text-[var(--text-muted)]">
                              #{selectedBlock.rank}
                            </span>
                          </div>
                        </div>

                        {/* Copy / Paste / Clear Format Toolbar */}
                        <div className="mb-3 grid grid-cols-3 gap-1.5">
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={handleCopyFormat}
                            className="flex h-[28px] items-center justify-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                          >
                            <Paintbrush className="h-3 w-3" />
                            <span>复制格式</span>
                          </button>
                          <button
                            type="button"
                            disabled={!copiedFormat || isTrashed}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={handlePasteFormat}
                            className="flex h-[28px] items-center justify-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-40"
                          >
                            <Clipboard className="h-3 w-3" />
                            <span>粘贴格式</span>
                          </button>
                          <button
                            type="button"
                            disabled={isTrashed}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={handleClearFormatting}
                            className="flex h-[28px] items-center justify-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-40"
                          >
                            <Eraser className="h-3 w-3" />
                            <span>清除格式</span>
                          </button>
                        </div>

                        {/* Contextual Card Style Controls */}
                        {selectedBlock.type === "card" ? (
                          <div className="mb-4 space-y-3 rounded-[11px] border border-amber-500/25 bg-amber-500/[0.06] p-3 dark:border-amber-400/25 dark:bg-amber-400/[0.08]">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                <Layers
                                  aria-hidden="true"
                                  className="h-3.5 w-3.5 text-amber-500"
                                />
                                <span>卡片样式与封面</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => openDocument(selectedBlock.id)}
                                className="inline-flex items-center gap-1 rounded-[7px] bg-[var(--craft-accent)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--craft-accent-hover)]"
                              >
                                <span>展开子页面</span>
                                <ArrowUpRight
                                  aria-hidden="true"
                                  className="h-3 w-3"
                                />
                              </button>
                            </div>

                            {/* 5 Card Layouts */}
                            <div>
                              <div className="mb-1 text-[10.5px] font-medium text-[var(--text-secondary)]">
                                卡片布局 (Card Layout)
                              </div>
                              <div className="grid grid-cols-5 gap-1">
                                {CARD_LAYOUT_OPTIONS.map((layout) => {
                                  const currentLayout: CardLayoutStyle =
                                    selectedBlock.style.cardLayout ?? "wide";
                                  const active = currentLayout === layout.id;
                                  return (
                                    <button
                                      key={layout.id}
                                      type="button"
                                      disabled={isTrashed}
                                      title={layout.description}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() =>
                                        handleBlockPatch(
                                          activeDoc.id,
                                          selectedBlock.id,
                                          { cardLayout: layout.id }
                                        )
                                      }
                                      className={`h-[26px] rounded-[6px] border text-[10px] font-medium disabled:opacity-45 ${
                                        active
                                          ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                          : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                                      }`}
                                    >
                                      {layout.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            {/* Card Cover Themes */}
                            <div className="grid grid-cols-2 gap-1.5">
                              {(
                                Object.keys(
                                  CARD_COVER_THEMES
                                ) as CardCoverTheme[]
                              ).map((themeKey) => {
                                const preset = CARD_COVER_THEMES[themeKey];
                                const currentCardTheme =
                                  selectedBlock.content.cardTheme ?? "sunset";
                                const active = currentCardTheme === themeKey;
                                return (
                                  <button
                                    key={themeKey}
                                    type="button"
                                    disabled={isTrashed}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() =>
                                      handleCardAppearancePatch(
                                        activeDoc.id,
                                        selectedBlock.id,
                                        { cardTheme: themeKey }
                                      )
                                    }
                                    className={`flex items-center gap-1.5 rounded-[8px] border px-2 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-45 ${
                                      active
                                        ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                                    }`}
                                  >
                                    <span
                                      className="h-3 w-3 shrink-0 rounded-full border border-black/10 dark:border-white/15"
                                      style={{
                                        background: preset.hasCoverBand
                                          ? preset.coverGradientLight
                                          : preset.swatch,
                                      }}
                                    />
                                    <span className="truncate">
                                      {preset.label}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>

                            {/* Quick Card Icons */}
                            <div>
                              <div className="mb-1 text-[10.5px] font-medium text-[var(--text-secondary)]">
                                卡片图标
                              </div>
                              <div className="grid grid-cols-8 gap-1">
                                {CARD_QUICK_ICONS.map((ico) => {
                                  const active =
                                    (selectedBlock.content.icon ?? "🗂️") ===
                                    ico;
                                  return (
                                    <button
                                      key={ico}
                                      type="button"
                                      disabled={isTrashed}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() =>
                                        handleCardAppearancePatch(
                                          activeDoc.id,
                                          selectedBlock.id,
                                          { icon: ico }
                                        )
                                      }
                                      className={`flex h-6 items-center justify-center rounded-[5px] text-[13px] disabled:opacity-45 ${
                                        active
                                          ? "bg-[var(--craft-accent-soft)] ring-1 ring-[var(--craft-accent)]"
                                          : "bg-[var(--bg-elevated)] hover:bg-[var(--bg-control-hover)]"
                                      }`}
                                    >
                                      {ico}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        ) : (
                          isSelectedTextFormattable && (
                            <button
                              type="button"
                              disabled={isTrashed}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() =>
                                convertBlockToCard(
                                  activeDoc.id,
                                  selectedBlock.id,
                                  false
                                )
                              }
                              className="mb-3.5 flex h-[34px] w-full items-center justify-between rounded-[9px] border border-amber-500/25 bg-amber-500/[0.08] px-3 text-[11.5px] font-semibold text-amber-700 transition-colors hover:bg-amber-500/[0.15] disabled:opacity-45 dark:border-amber-400/25 dark:bg-amber-400/[0.11] dark:text-amber-300"
                            >
                              <span className="flex items-center gap-1.5">
                                <Layers
                                  aria-hidden="true"
                                  className="h-3.5 w-3.5"
                                />
                                <span>将当前块转为卡片 (Card)</span>
                              </span>
                              {appSettings.showShortcutHints && (
                                <kbd className="craft-shortcut-hint font-craft-mono text-[10px] opacity-75">
                                  ⌘⇧G
                                </kbd>
                              )}
                            </button>
                          )
                        )}

                        {/* Contextual Table Style Panel (ONLY when selectedBlock.type === "table") */}
                        {selectedBlock.type === "table" && activeTableData && (
                          <div className="mb-4 space-y-3 rounded-[11px] border border-[var(--craft-accent-border)] bg-[var(--craft-accent-soft)] p-3">
                            <div className="flex items-center justify-between">
                              <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                                <Table2 className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
                                <span>表格样式与公式</span>
                              </span>
                              <span className="font-craft-mono text-[10px] text-[var(--text-muted)]">
                                {activeTableData.rows.length}×
                                {activeTableData.rows[0]?.length ?? 1}
                              </span>
                            </div>

                            <div className="space-y-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2">
                              <InspectorSwitchRow
                                label="表头行 (Header Row)"
                                disabled={isTrashed}
                                checked={activeTableData.hasHeaderRow}
                                onCheckedChange={(val) =>
                                  handleTableToggle("hasHeaderRow", val)
                                }
                              />
                              <InspectorSwitchRow
                                label="表头列 (Header Col)"
                                disabled={isTrashed}
                                checked={activeTableData.hasHeaderColumn}
                                onCheckedChange={(val) =>
                                  handleTableToggle("hasHeaderColumn", val)
                                }
                              />
                              <InspectorSwitchRow
                                label="隔行斑马纹 (Striped)"
                                disabled={isTrashed}
                                checked={activeTableData.alternatingRows}
                                onCheckedChange={(val) =>
                                  handleTableToggle("alternatingRows", val)
                                }
                              />
                            </div>

                            {/* Row & Column Controls */}
                            <div className="grid grid-cols-2 gap-1.5">
                              <div className="flex items-center justify-between rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]">
                                <span className="flex items-center gap-1 text-[var(--text-secondary)]">
                                  <Rows className="h-3 w-3" /> 行
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    aria-label="减少行"
                                    disabled={
                                      isTrashed ||
                                      activeTableData.rows.length <= 1
                                    }
                                    onClick={() =>
                                      handleTableStructure("remove-row")
                                    }
                                    className="rounded p-0.5 hover:bg-[var(--bg-control-hover)] disabled:opacity-35"
                                  >
                                    <Minus className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="增加行"
                                    disabled={isTrashed}
                                    onClick={() =>
                                      handleTableStructure("add-row")
                                    }
                                    className="rounded p-0.5 hover:bg-[var(--bg-control-hover)] disabled:opacity-35"
                                  >
                                    <Plus className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                              <div className="flex items-center justify-between rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]">
                                <span className="flex items-center gap-1 text-[var(--text-secondary)]">
                                  <Columns className="h-3 w-3" /> 列
                                </span>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    aria-label="减少列"
                                    disabled={
                                      isTrashed ||
                                      (activeTableData.rows[0]?.length ?? 1) <=
                                        1
                                    }
                                    onClick={() =>
                                      handleTableStructure("remove-col")
                                    }
                                    className="rounded p-0.5 hover:bg-[var(--bg-control-hover)] disabled:opacity-35"
                                  >
                                    <Minus className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="增加列"
                                    disabled={isTrashed}
                                    onClick={() =>
                                      handleTableStructure("add-col")
                                    }
                                    className="rounded p-0.5 hover:bg-[var(--bg-control-hover)] disabled:opacity-35"
                                  >
                                    <Plus className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            </div>

                            {/* Cell Picker + Formula + Format */}
                            <div className="space-y-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                                  单元格设置
                                </span>
                                <select
                                  aria-label="选择单元格"
                                  value={`${safeTableCoord.row}:${safeTableCoord.col}`}
                                  onChange={(e) => {
                                    const [rStr, cStr] =
                                      e.target.value.split(":");
                                    setTableCellCoord({
                                      row: Number.parseInt(rStr ?? "0", 10),
                                      col: Number.parseInt(cStr ?? "0", 10),
                                    });
                                  }}
                                  className="h-[24px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 font-craft-mono text-[11px]"
                                >
                                  {activeTableData.rows.map((r, rIdx) =>
                                    r.map((_, cIdx) => (
                                      <option
                                        key={`${rIdx}:${cIdx}`}
                                        value={`${rIdx}:${cIdx}`}
                                      >
                                        {columnIndexToLabel(cIdx)}
                                        {rIdx + 1}
                                      </option>
                                    ))
                                  )}
                                </select>
                              </div>

                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  aria-label="单元格值或公式"
                                  disabled={isTrashed}
                                  value={formulaDraft}
                                  onChange={(e) =>
                                    setFormulaDraft(e.target.value)
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      const trimmed = formulaDraft.trim();
                                      handleCommitTableCell(
                                        trimmed.startsWith("=")
                                          ? { formula: trimmed, text: trimmed }
                                          : {
                                              formula: undefined,
                                              text: formulaDraft,
                                            }
                                      );
                                    }
                                  }}
                                  placeholder="内容或 =SUM(ABOVE)"
                                  className="craft-selectable h-[26px] min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 font-craft-mono text-[11px]"
                                />
                                <button
                                  type="button"
                                  disabled={isTrashed}
                                  onClick={() => {
                                    const trimmed = formulaDraft.trim();
                                    handleCommitTableCell(
                                      trimmed.startsWith("=")
                                        ? { formula: trimmed, text: trimmed }
                                        : {
                                            formula: undefined,
                                            text: formulaDraft,
                                          }
                                    );
                                  }}
                                  className="h-[26px] rounded-[6px] bg-[var(--craft-accent)] px-2 text-[10.5px] font-medium text-white disabled:opacity-45"
                                >
                                  应用
                                </button>
                              </div>

                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex flex-1 items-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                                  {(
                                    [
                                      { id: "left", icon: AlignLeft },
                                      { id: "center", icon: AlignCenter },
                                      { id: "right", icon: AlignRight },
                                    ] as Array<{
                                      id: BlockAlignment;
                                      icon: typeof AlignLeft;
                                    }>
                                  ).map((al) => {
                                    const Icon = al.icon;
                                    const active =
                                      (activeTableCell?.align ?? "left") ===
                                      al.id;
                                    return (
                                      <button
                                        key={al.id}
                                        type="button"
                                        disabled={isTrashed}
                                        aria-label={`单元格${al.id}对齐`}
                                        onClick={() =>
                                          handleCommitTableCell({
                                            align: al.id,
                                          })
                                        }
                                        className={`flex h-5 flex-1 items-center justify-center rounded-[4px] ${
                                          active
                                            ? "bg-[var(--bg-segment-active)] text-[var(--craft-accent)]"
                                            : "text-[var(--text-muted)]"
                                        }`}
                                      >
                                        <Icon className="h-3 w-3" />
                                      </button>
                                    );
                                  })}
                                </div>

                                <select
                                  aria-label="单元格数值格式"
                                  disabled={isTrashed}
                                  value={activeTableCell?.format ?? "text"}
                                  onChange={(e) =>
                                    handleCommitTableCell({
                                      format: e.target
                                        .value as TableCellData["format"],
                                    })
                                  }
                                  className="h-[26px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 text-[10.5px]"
                                >
                                  {TABLE_CELL_FORMATS.map((fmt) => (
                                    <option key={fmt.id} value={fmt.id}>
                                      {fmt.label}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div>
                                <div className="mb-1 text-[10px] text-[var(--text-muted)]">
                                  背景填充色
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {TABLE_FILL_SWATCHES.map((sw) => {
                                    const active =
                                      (activeTableCell?.fillColor ?? "") ===
                                      sw.value;
                                    return (
                                      <button
                                        key={sw.id}
                                        type="button"
                                        disabled={isTrashed}
                                        title={sw.label}
                                        onClick={() =>
                                          handleCommitTableCell({
                                            fillColor: sw.value || undefined,
                                          })
                                        }
                                        style={{
                                          backgroundColor:
                                            sw.value || "transparent",
                                        }}
                                        className={`h-4 w-4 rounded-full border ${
                                          active
                                            ? "border-[var(--craft-accent)] ring-1 ring-[var(--craft-accent)]"
                                            : "border-black/15 dark:border-white/20"
                                        }`}
                                      />
                                    );
                                  })}
                                </div>
                              </div>

                              <div>
                                <div className="mb-1 text-[10px] text-[var(--text-muted)]">
                                  文字颜色
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {TABLE_TEXT_SWATCHES.map((sw) => {
                                    const active =
                                      (activeTableCell?.textColor ?? "") ===
                                      sw.value;
                                    return (
                                      <button
                                        key={sw.id}
                                        type="button"
                                        disabled={isTrashed}
                                        title={sw.label}
                                        onClick={() =>
                                          handleCommitTableCell({
                                            textColor: sw.value || undefined,
                                          })
                                        }
                                        style={{
                                          backgroundColor:
                                            sw.value || "#8E8E93",
                                        }}
                                        className={`h-4 w-4 rounded-full border ${
                                          active
                                            ? "border-[var(--craft-accent)] ring-1 ring-[var(--craft-accent)]"
                                            : "border-black/15 dark:border-white/20"
                                        }`}
                                      />
                                    );
                                  })}
                                </div>
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Contextual Divider Line Weight */}
                        {selectedBlock.type === "divider" && (
                          <div className="mb-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
                            <div className="mb-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                              分割线粗细 (Line Weight)
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              {LINE_WEIGHT_OPTIONS.map((lw) => {
                                const currentLw: DividerLineWeight =
                                  selectedBlock.style.lineWeight ?? "regular";
                                const active = currentLw === lw.id;
                                return (
                                  <button
                                    key={lw.id}
                                    type="button"
                                    disabled={isTrashed}
                                    onClick={() =>
                                      handleBlockPatch(
                                        activeDoc.id,
                                        selectedBlock.id,
                                        { lineWeight: lw.id }
                                      )
                                    }
                                    className={`flex items-center justify-between rounded-[7px] border px-2 py-1.5 text-[11px] disabled:opacity-45 ${
                                      active
                                        ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-control)] text-[var(--text-secondary)]"
                                    }`}
                                  >
                                    <span>{lw.label}</span>
                                    <span className="font-craft-mono text-[10px] opacity-65">
                                      {lw.shortcut}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* 2.1 Typography Hierarchy Grid (Text-formattable blocks only) */}
                        {isSelectedTextFormattable ? (
                          <div className="grid grid-cols-3 gap-1.5">
                            {TEXT_HIERARCHY_OPTIONS.map((item) => {
                              const active =
                                selectedBlock.style.hierarchy === item.id;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  disabled={isTrashed}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() =>
                                    handleBlockPatch(
                                      activeDoc.id,
                                      selectedBlock.id,
                                      { hierarchy: item.id }
                                    )
                                  }
                                  className={`flex h-[31px] items-center justify-between rounded-[8px] border px-2 text-[11px] transition-colors disabled:opacity-45 ${
                                    active
                                      ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] font-semibold text-[var(--craft-accent)]"
                                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                                  }`}
                                >
                                  <span>{item.label}</span>
                                  <span className="font-craft-mono text-[9.5px] opacity-60">
                                    {item.shortLabel}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-[11px] text-[var(--text-muted)]">
                            当前块（{BLOCK_TYPE_LABELS[selectedBlock.type]}
                            ）为非文本结构块，已锁定正文层级与列表转换，仅保留视觉装饰与强调色设置。
                          </div>
                        )}

                        {/* 2.2 Block Decorations */}
                        <div className="mt-3.5">
                          <div className="mb-1.5 text-[11.5px] text-[var(--text-secondary)]">
                            块级视觉装饰（Decorations）
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(
                              [
                                {
                                  id: "focus",
                                  label: "Focus 竖线",
                                  icon: Quote,
                                },
                                {
                                  id: "block",
                                  label: "Block 底色卡",
                                  icon: Square,
                                },
                              ] as const
                            ).map((dec) => {
                              const Icon = dec.icon;
                              const active =
                                selectedBlock.style.decoration === dec.id;
                              return (
                                <button
                                  key={dec.id}
                                  type="button"
                                  disabled={isTrashed}
                                  aria-pressed={active}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() => {
                                    const next: BlockDecoration = active
                                      ? "none"
                                      : dec.id;
                                    handleBlockPatch(
                                      activeDoc.id,
                                      selectedBlock.id,
                                      { decoration: next }
                                    );
                                  }}
                                  className={`flex h-[32px] items-center justify-center gap-1.5 rounded-[8px] border text-[11.5px] font-medium transition-colors disabled:opacity-45 ${
                                    active
                                      ? "border-[var(--craft-accent)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                                      : "border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                                  }`}
                                >
                                  <Icon
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5"
                                  />
                                  <span>{dec.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* 2.3 Alignment & List Style (Text-formattable blocks only) */}
                        {isSelectedTextFormattable && (
                          <div className="mt-3.5 space-y-2.5">
                            <div>
                              <div className="mb-1 text-[11px] text-[var(--text-secondary)]">
                                对齐方式
                              </div>
                              <div className="flex h-[28px] items-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                                {(
                                  [
                                    {
                                      id: "left",
                                      label: "左对齐",
                                      icon: AlignLeft,
                                    },
                                    {
                                      id: "center",
                                      label: "居中对齐",
                                      icon: AlignCenter,
                                    },
                                    {
                                      id: "right",
                                      label: "右对齐",
                                      icon: AlignRight,
                                    },
                                    {
                                      id: "justify",
                                      label: "两端对齐",
                                      icon: AlignJustify,
                                    },
                                  ] as Array<{
                                    id: BlockAlignment;
                                    label: string;
                                    icon: typeof AlignLeft;
                                  }>
                                ).map((al) => {
                                  const Icon = al.icon;
                                  const active =
                                    selectedBlock.style.align === al.id;
                                  return (
                                    <button
                                      key={al.id}
                                      type="button"
                                      disabled={isTrashed}
                                      aria-label={al.label}
                                      aria-pressed={active}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() =>
                                        handleBlockPatch(
                                          activeDoc.id,
                                          selectedBlock.id,
                                          { align: al.id }
                                        )
                                      }
                                      className={`flex h-full flex-1 items-center justify-center rounded-[6px] disabled:opacity-45 ${
                                        active
                                          ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-[var(--shadow-xs)]"
                                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                      }`}
                                    >
                                      <Icon
                                        aria-hidden="true"
                                        className="h-3.5 w-3.5"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            </div>

                            <div>
                              <div className="mb-1 text-[11px] text-[var(--text-secondary)]">
                                列表标记（含 Toggle 折叠列表）
                              </div>
                              <div className="flex h-[28px] items-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                                {(
                                  [
                                    {
                                      id: "bullet",
                                      label: "无序列表",
                                      icon: List,
                                    },
                                    {
                                      id: "numbered",
                                      label: "有序列表",
                                      icon: ListOrdered,
                                    },
                                    {
                                      id: "todo",
                                      label: "待办列表",
                                      icon: CheckSquare,
                                    },
                                    {
                                      id: "toggle",
                                      label: "折叠列表",
                                      icon: ChevronRight,
                                    },
                                  ] as Array<{
                                    id: ListStyleType;
                                    label: string;
                                    icon: typeof List;
                                  }>
                                ).map((ls) => {
                                  const Icon = ls.icon;
                                  const active =
                                    selectedBlock.style.listStyle === ls.id;
                                  return (
                                    <button
                                      key={ls.id}
                                      type="button"
                                      disabled={isTrashed}
                                      aria-label={ls.label}
                                      aria-pressed={active}
                                      title={ls.label}
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() =>
                                        handleBlockPatch(
                                          activeDoc.id,
                                          selectedBlock.id,
                                          {
                                            listStyle: active ? "none" : ls.id,
                                          }
                                        )
                                      }
                                      className={`flex h-full flex-1 items-center justify-center rounded-[6px] disabled:opacity-45 ${
                                        active
                                          ? "bg-[var(--bg-segment-active)] text-[var(--craft-accent)] shadow-[var(--shadow-xs)]"
                                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                      }`}
                                    >
                                      <Icon
                                        aria-hidden="true"
                                        className="h-3.5 w-3.5"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* 2.4 Semantic Block Color Dots */}
                        <div className="mt-3.5">
                          <div className="mb-1.5 flex items-center justify-between text-[11.5px]">
                            <span className="text-[var(--text-secondary)]">
                              块强调色与装饰色
                            </span>
                            <span className="text-[10.5px] text-[var(--text-muted)]">
                              {
                                BLOCK_COLOR_TOKENS[selectedBlock.style.color]
                                  .label
                              }
                            </span>
                          </div>
                          <div className="flex items-center justify-between rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2">
                            {(
                              Object.keys(BLOCK_COLOR_TOKENS) as BlockColorId[]
                            ).map((colorId) => {
                              const token = BLOCK_COLOR_TOKENS[colorId];
                              const active =
                                selectedBlock.style.color === colorId;
                              return (
                                <button
                                  key={colorId}
                                  type="button"
                                  disabled={isTrashed}
                                  aria-label={`块强调色：${token.label}`}
                                  title={token.label}
                                  onMouseDown={(e) => e.preventDefault()}
                                  onClick={() =>
                                    handleBlockPatch(
                                      activeDoc.id,
                                      selectedBlock.id,
                                      { color: colorId }
                                    )
                                  }
                                  style={{ backgroundColor: token.dot }}
                                  className={`flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-110 disabled:opacity-45 ${
                                    active
                                      ? "ring-2 ring-[var(--craft-accent)] ring-offset-2 ring-offset-[var(--bg-elevated)]"
                                      : "opacity-80 hover:opacity-100"
                                  }`}
                                >
                                  {active && (
                                    <Check
                                      aria-hidden="true"
                                      className="h-3 w-3 stroke-[2.8] text-white"
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </section>
                    )}
                  </div>
                )}

                {activeTab === "insert" && (
                  <div
                    role="tabpanel"
                    id="inspector-panel-insert"
                    aria-labelledby="inspector-tab-insert"
                    className="space-y-4"
                  >
                    <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                      点击任意组件即可在当前文档光标位置插入块元素。
                    </p>

                    <InsertSection title="基础排版">
                      <InsertCatalogButton
                        label="正文段落"
                        hint="Text"
                        disabled={isTrashed}
                        icon={Type}
                        onClick={() => insertWithLiveEditor("paragraph")}
                      />
                      <InsertCatalogButton
                        label="一级标题"
                        hint="# "
                        disabled={isTrashed}
                        icon={Type}
                        onClick={() => insertWithLiveEditor("h1")}
                      />
                      <InsertCatalogButton
                        label="二级标题"
                        hint="## "
                        disabled={isTrashed}
                        icon={Type}
                        onClick={() => insertWithLiveEditor("h2")}
                      />
                      <InsertCatalogButton
                        label="三级标题"
                        hint="### "
                        disabled={isTrashed}
                        icon={Type}
                        onClick={() => insertWithLiveEditor("h3")}
                      />
                      <InsertCatalogButton
                        label="引用块"
                        hint="> "
                        disabled={isTrashed}
                        icon={Quote}
                        onClick={() => insertWithLiveEditor("blockquote")}
                      />
                      <InsertCatalogButton
                        label="提示框 Callout"
                        hint="::: "
                        disabled={isTrashed}
                        icon={Sparkles}
                        onClick={() => dispatchEditorCommand("insert.callout")}
                      />
                    </InsertSection>

                    <InsertSection title="列表与子页面">
                      <InsertCatalogButton
                        label="无序列表"
                        hint="- "
                        disabled={isTrashed}
                        icon={List}
                        onClick={() => insertWithLiveEditor("bullet")}
                      />
                      <InsertCatalogButton
                        label="有序列表"
                        hint="1. "
                        disabled={isTrashed}
                        icon={ListOrdered}
                        onClick={() => insertWithLiveEditor("ordered")}
                      />
                      <InsertCatalogButton
                        label="待办清单"
                        hint="[] "
                        disabled={isTrashed}
                        icon={CheckSquare}
                        onClick={() => insertWithLiveEditor("todo")}
                      />
                      <InsertCatalogButton
                        label="折叠列表 Toggle"
                        hint="+ "
                        disabled={isTrashed}
                        icon={ChevronRight}
                        onClick={() => dispatchEditorCommand("insert.toggle")}
                      />
                      <InsertCatalogButton
                        label="嵌套子页面卡片"
                        hint="Card"
                        disabled={isTrashed}
                        icon={Layers}
                        onClick={() => dispatchEditorCommand("insert.card")}
                      />
                      <InsertCatalogButton
                        label="从模板插入"
                        hint="Template"
                        disabled={isTrashed}
                        icon={LayoutTemplate}
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent("xtcraft:open-modal", {
                              detail: { modal: "template-picker" },
                            })
                          )
                        }
                      />
                    </InsertSection>

                    <InsertSection title="代码、公式与表格">
                      <InsertCatalogButton
                        label="代码块"
                        hint="```"
                        disabled={isTrashed}
                        icon={Code2}
                        onClick={() => dispatchEditorCommand("insert.code")}
                      />
                      <InsertCatalogButton
                        label="数据表格"
                        hint="Table"
                        disabled={isTrashed}
                        icon={Table2}
                        onClick={() => dispatchEditorCommand("insert.table")}
                      />
                      <InsertCatalogButton
                        label="TeX 数学公式"
                        hint="$$ "
                        disabled={isTrashed}
                        icon={Sigma}
                        onClick={() => dispatchEditorCommand("insert.equation")}
                      />
                      <InsertCatalogButton
                        label="Mermaid 流程图"
                        hint="Diagram"
                        disabled={isTrashed}
                        icon={Workflow}
                        onClick={() => dispatchEditorCommand("insert.mermaid")}
                      />
                    </InsertSection>

                    <InsertSection title="分割线与分页">
                      <InsertCatalogButton
                        label="极细分割线"
                        hint="..-"
                        disabled={isTrashed}
                        icon={Minus}
                        onClick={() =>
                          insertWithLiveEditor("divider-extralight")
                        }
                      />
                      <InsertCatalogButton
                        label="轻细分割线"
                        hint=".--"
                        disabled={isTrashed}
                        icon={Minus}
                        onClick={() => insertWithLiveEditor("divider-light")}
                      />
                      <InsertCatalogButton
                        label="标准分割线"
                        hint="---"
                        disabled={isTrashed}
                        icon={Minus}
                        onClick={() => insertWithLiveEditor("divider-regular")}
                      />
                      <InsertCatalogButton
                        label="粗分割线"
                        hint="=--"
                        disabled={isTrashed}
                        icon={Minus}
                        onClick={() => insertWithLiveEditor("divider-strong")}
                      />
                      <InsertCatalogButton
                        label="打印分页符"
                        hint="==="
                        disabled={isTrashed}
                        icon={FileText}
                        onClick={() =>
                          dispatchEditorCommand("insert.pagebreak")
                        }
                      />
                    </InsertSection>

                    <InsertSection title="媒体、链接与日期">
                      <InsertCatalogButton
                        label="本地文件附件"
                        hint="File"
                        disabled={isTrashed}
                        icon={Paperclip}
                        onClick={() => dispatchEditorCommand("insert.file")}
                      />
                      <InsertCatalogButton
                        label="图片块"
                        hint="Image"
                        disabled={isTrashed}
                        icon={FileText}
                        onClick={() => insertWithLiveEditor("image")}
                      />
                      <InsertCatalogButton
                        label="双向页面/块链接"
                        hint="[["
                        disabled={isTrashed}
                        icon={Link2}
                        onClick={() =>
                          dispatchEditorCommand("insert.block_link")
                        }
                      />
                      <InsertCatalogButton
                        label="今天日期标签"
                        hint="Today"
                        disabled={isTrashed}
                        icon={Calendar}
                        onClick={() =>
                          dispatchEditorCommand("insert.date_today")
                        }
                      />
                      <InsertCatalogButton
                        label="明天日期标签"
                        hint="Tomorrow"
                        disabled={isTrashed}
                        icon={Calendar}
                        onClick={() => insertWithLiveEditor("date-tomorrow")}
                      />
                      <InsertCatalogButton
                        label="昨天日期标签"
                        hint="Yesterday"
                        disabled={isTrashed}
                        icon={Calendar}
                        onClick={() => insertWithLiveEditor("date-yesterday")}
                      />
                    </InsertSection>
                  </div>
                )}

                {activeTab === "organize" && (
                  <div
                    role="tabpanel"
                    id="inspector-panel-organize"
                    aria-labelledby="inspector-tab-organize"
                    className="space-y-4"
                  >
                    {/* Document Outline (TOC) */}
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                          <ListTree className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
                          <span>页面大纲 (TOC)</span>
                        </h3>
                        <span className="font-craft-mono text-[10.5px] text-[var(--text-muted)]">
                          {outlineItems.length}
                        </span>
                      </div>
                      {outlineItems.length === 0 ? (
                        <div className="rounded-[9px] border border-dashed border-[var(--border-strong)] px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
                          暂无标题或子卡片，输入 <code># 标题</code> 即可生成大纲
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {outlineItems.map((item) => (
                            <button
                              key={item.blockId}
                              type="button"
                              onClick={() => jumpToBlock(item.blockId)}
                              style={{
                                paddingLeft: `${8 + (item.level - 1) * 12}px`,
                              }}
                              className={`flex w-full items-center rounded-[7px] pr-2.5 py-1.5 text-left text-[11.5px] transition-colors ${
                                selectedBlockId === item.blockId
                                  ? "bg-[var(--craft-accent-soft)] font-semibold text-[var(--craft-accent)]"
                                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <span className="truncate">{item.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Attachments */}
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                          <Paperclip className="h-3.5 w-3.5" />
                          <span>附件与图片</span>
                        </h3>
                        <span className="font-craft-mono text-[10.5px] text-[var(--text-muted)]">
                          {attachmentItems.length}
                        </span>
                      </div>
                      {attachmentItems.length === 0 ? (
                        <p className="text-[11px] text-[var(--text-muted)]">
                          当前页面暂无文件或图片附件
                        </p>
                      ) : (
                        <div className="space-y-1">
                          {attachmentItems.map((att) => (
                            <button
                              key={att.blockId}
                              type="button"
                              onClick={() => jumpToBlock(att.blockId)}
                              className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left text-[11px] hover:border-[var(--craft-accent-border)]"
                            >
                              <span className="truncate font-medium text-[var(--text-primary)]">
                                {att.label}
                              </span>
                              <span className="shrink-0 font-craft-mono text-[10px] text-[var(--text-muted)]">
                                {formatByteSize(att.byteSize)}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>

                    {/* Tasks */}
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                          <CheckSquare className="h-3.5 w-3.5" />
                          <span>本页待办</span>
                        </h3>
                        <span className="font-craft-mono text-[10.5px] text-[var(--text-muted)]">
                          {taskItems.length}
                        </span>
                      </div>
                      {taskItems.length === 0 ? (
                        <p className="text-[11px] text-[var(--text-muted)]">
                          当前页面暂无待办项
                        </p>
                      ) : (
                        <div className="space-y-1">
                          {taskItems.map((t) => {
                            const nextState: TodoState =
                              t.todoState === "open"
                                ? "done"
                                : t.todoState === "done"
                                  ? "cancelled"
                                  : "open";
                            return (
                              <div
                                key={t.blockId}
                                className="flex items-center gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px]"
                              >
                                <button
                                  type="button"
                                  disabled={isTrashed}
                                  aria-label={`切换任务 ${t.text} 状态`}
                                  onClick={() =>
                                    handleToggleOrganizeTask(t.blockId, nextState)
                                  }
                                  className="shrink-0 text-[var(--craft-accent)] disabled:opacity-45"
                                >
                                  {t.todoState === "done" ? (
                                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                                  ) : t.todoState === "cancelled" ? (
                                    <XCircle className="h-3.5 w-3.5 text-rose-500" />
                                  ) : (
                                    <Circle className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => jumpToBlock(t.blockId)}
                                  className={`min-w-0 flex-1 truncate text-left ${
                                    t.todoState !== "open"
                                      ? "line-through opacity-55"
                                      : "text-[var(--text-primary)]"
                                  }`}
                                >
                                  {t.text}
                                </button>
                                {(t.scheduleDate || t.deadlineDate) && (
                                  <span className="shrink-0 rounded bg-[var(--bg-control)] px-1 py-0.5 font-craft-mono text-[9.5px] text-[var(--text-muted)]">
                                    {t.scheduleDate ?? t.deadlineDate}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    {/* Quick Organize Actions */}
                    <section className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                      <div className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                        快捷整理动作
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          disabled={isTrashed}
                          onClick={() =>
                            dispatchEditorCommand("view.open_all_toggles")
                          }
                          className="h-[29px] rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-45"
                        >
                          展开全部折叠
                        </button>
                        <button
                          type="button"
                          disabled={isTrashed}
                          onClick={() =>
                            dispatchEditorCommand("view.close_all_toggles")
                          }
                          className="h-[29px] rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-45"
                        >
                          收起全部折叠
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={isTrashed || !selectedBlock}
                        onClick={() => dispatchEditorCommand("edit.group_card")}
                        className="flex h-[30px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)] disabled:opacity-45"
                      >
                        <Layers className="h-3.5 w-3.5 text-amber-500" />
                        <span>将选中块组合为卡片 (⌘G)</span>
                      </button>

                      {!activeDoc.isCardSubpage && (
                        <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2">
                          <label className="mb-1 flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                            <FolderInput className="h-3 w-3" />
                            <span>移动页面到文件夹</span>
                          </label>
                          <select
                            aria-label="移动页面到文件夹"
                            disabled={isTrashed}
                            value={activeDoc.folderId ?? ""}
                            onChange={(e) =>
                              void moveDocumentToFolder(
                                activeDoc.id,
                                e.target.value || null
                              )
                            }
                            className="h-[28px] w-full rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 text-[11.5px] text-[var(--text-primary)] disabled:opacity-45"
                          >
                            <option value="">根目录（Unsorted）</option>
                            {spaceFolders.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleCopyMarkdown()}
                        className="flex h-[30px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)]"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        <span>复制整页 Markdown</span>
                      </button>
                    </section>
                  </div>
                )}

                {activeTab === "info" && (
                  <div
                    role="tabpanel"
                    id="inspector-panel-info"
                    aria-labelledby="inspector-tab-info"
                    className="space-y-4"
                  >
                    {/* Document Stats */}
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                          <Info className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
                          <span>字数与统计</span>
                        </h3>
                        <div className="flex rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setStatsScope("page")}
                            className={`rounded-[4px] px-1.5 py-0.5 ${
                              statsScope === "page"
                                ? "bg-[var(--bg-segment-active)] font-medium text-[var(--text-primary)]"
                                : "text-[var(--text-muted)]"
                            }`}
                          >
                            This Page
                          </button>
                          <button
                            type="button"
                            onClick={() => setStatsScope("document")}
                            className={`rounded-[4px] px-1.5 py-0.5 ${
                              statsScope === "document"
                                ? "bg-[var(--bg-segment-active)] font-medium text-[var(--text-primary)]"
                                : "text-[var(--text-muted)]"
                            }`}
                          >
                            Full Doc
                          </button>
                        </div>
                      </div>

                      {docStats && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <StatTile
                            label="词数 (Words)"
                            value={String(docStats.words)}
                          />
                          <StatTile
                            label="阅读时长"
                            value={`~${docStats.readingTimeMinutes} min`}
                          />
                          <StatTile
                            label="字符（含空格）"
                            value={String(docStats.charsWithSpaces)}
                          />
                          <StatTile
                            label="字符（不含空格）"
                            value={String(docStats.charsWithoutSpaces)}
                          />
                          <StatTile
                            label="块数量 (Blocks)"
                            value={String(docStats.blockCount)}
                          />
                          <StatTile
                            label="嵌套卡片子页"
                            value={String(docStats.subpageCount)}
                          />
                        </div>
                      )}
                    </section>

                    {/* Location */}
                    <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-[11.5px]">
                      <div className="mb-1.5 text-[10.5px] font-semibold text-[var(--text-muted)] uppercase">
                        所属位置 · Location
                      </div>
                      <div className="space-y-1 text-[var(--text-secondary)]">
                        <div className="flex items-center justify-between">
                          <span>空间</span>
                          <span className="font-medium text-[var(--text-primary)]">
                            {activeSpace?.name ?? activeDoc.spaceId}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span>文件夹</span>
                          <span className="flex items-center gap-1 font-medium text-[var(--text-primary)]">
                            <Folder className="h-3 w-3 text-[var(--text-muted)]" />
                            {activeFolder?.name ?? "根目录 (Unsorted)"}
                          </span>
                        </div>
                        {parentCardDoc && (
                          <div className="flex items-center justify-between">
                            <span>上级页面</span>
                            <button
                              type="button"
                              onClick={() => openDocument(parentCardDoc.id)}
                              className="max-w-[140px] truncate font-medium text-[var(--craft-accent)] hover:underline"
                            >
                              {parentCardDoc.icon} {parentCardDoc.title}
                            </button>
                          </div>
                        )}
                      </div>
                    </section>

                    {/* Export Menu */}
                    <section className="space-y-1.5">
                      <div className="text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                        导出与打印 · Export
                      </div>
                      {attachmentItems.length > 0 && (
                        <p className="rounded-[7px] border border-amber-500/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-[10.5px] text-amber-700 dark:text-amber-300">
                          包含 {attachmentItems.length}{" "}
                          个本地附件：纯 Markdown 导出不含附件文件，完整打包请选用 TextBundle。
                        </p>
                      )}
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleExportMarkdown()}
                          className="flex h-[32px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                        >
                          <FileCode2 className="h-3.5 w-3.5" />
                          <span>Markdown</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleExportHtml()}
                          className="flex h-[32px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>HTML 网页</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            window.dispatchEvent(
                              new CustomEvent("xtcraft:open-modal", {
                                detail: { modal: "export-textbundle" },
                              })
                            )
                          }
                          className="flex h-[32px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                        >
                          <Paperclip className="h-3.5 w-3.5" />
                          <span>TextBundle</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => window.print()}
                          className="flex h-[32px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-control-hover)]"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          <span>导出 PDF / 打印</span>
                        </button>
                      </div>
                    </section>

                    {/* Backlinks */}
                    <section>
                      <div className="mb-2 flex items-center justify-between">
                        <h3 className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)]">
                          <Link2 className="h-3.5 w-3.5 text-[var(--craft-accent)]" />
                          <span>反向链接 (Backlinks)</span>
                        </h3>
                        <span className="font-craft-mono text-[10.5px] text-[var(--text-muted)]">
                          {backlinks.length}
                        </span>
                      </div>

                      {isBacklinksLoading && backlinks.length === 0 ? (
                        <p className="text-[11px] text-[var(--text-muted)]">
                          加载反向链接中…
                        </p>
                      ) : backlinks.length === 0 ? (
                        <p className="rounded-[9px] border border-dashed border-[var(--border-strong)] px-3 py-3 text-center text-[11px] text-[var(--text-muted)]">
                          暂无其他文档链接到此处
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {backlinks.map((bl) => (
                            <button
                              key={bl.id}
                              type="button"
                              onClick={() =>
                                openSearchResult(
                                  bl.sourcePageId,
                                  bl.sourceBlockId,
                                  bl.label || ""
                                )
                              }
                              className="flex w-full flex-col items-start rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-left hover:border-[var(--craft-accent-border)]"
                            >
                              <div className="flex w-full items-center justify-between gap-1.5 text-[11.5px] font-medium text-[var(--text-primary)]">
                                <span className="truncate">
                                  {bl.sourcePageIcon} {bl.sourcePageTitle}
                                </span>
                                <span className="font-craft-mono text-[9.5px] text-[var(--text-muted)]">
                                  {bl.linkType}
                                </span>
                              </div>
                              {bl.snippet && (
                                <span className="mt-0.5 line-clamp-2 text-[10.5px] text-[var(--text-secondary)]">
                                  {bl.snippet}
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {/* Mounted outside Inspector collapse gate so Settings/Shortcuts work in Grid view too */}
      <SettingsModal />
      <ShortcutsModal />
    </>
  );
}

interface InspectorSwitchRowProps {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function InspectorSwitchRow({
  label,
  checked,
  disabled = false,
  onCheckedChange,
}: InspectorSwitchRowProps) {
  return (
    <label className="flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
      <span>{label}</span>
      <Switch.Root
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        className="relative h-[19px] w-[32px] rounded-full bg-black/15 transition-colors disabled:opacity-45 data-[state=checked]:bg-[var(--craft-accent)] dark:bg-white/20"
      >
        <Switch.Thumb className="block h-[15px] w-[15px] translate-x-[2px] rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-[15px]" />
      </Switch.Root>
    </label>
  );
}

function InsertSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h4 className="mb-1.5 text-[10.5px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
        {title}
      </h4>
      <div className="grid grid-cols-2 gap-1.5">{children}</div>
    </section>
  );
}

function InsertCatalogButton({
  label,
  hint,
  icon: Icon,
  disabled,
  onClick,
}: {
  label: string;
  hint: string;
  icon: typeof Type;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex items-center justify-between gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--craft-accent-border)] hover:bg-[var(--craft-accent-soft)] disabled:opacity-45"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <Icon
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0 text-[var(--craft-accent)]"
        />
        <span className="truncate">{label}</span>
      </span>
      <span className="shrink-0 font-craft-mono text-[9.5px] text-[var(--text-muted)]">
        {hint}
      </span>
    </button>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2">
      <div className="text-[10px] text-[var(--text-muted)]">{label}</div>
      <div className="mt-0.5 font-craft-mono text-[14px] font-semibold text-[var(--text-primary)]">
        {value}
      </div>
    </div>
  );
}
