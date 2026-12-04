import type { Editor } from "@tiptap/core";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Calendar,
  CheckSquare,
  ChevronRightSquare,
  Code2,
  CornerDownLeft,
  Eraser,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Layers,
  Link2,
  List,
  ListOrdered,
  Minus,
  Paperclip,
  Quote,
  SeparatorHorizontal,
  Sigma,
  Sparkles,
  Square,
  Table2,
  Type,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  clearBlockAndInlineFormatting,
  insertDateBadgeAtSelection,
  resolveActiveBlockId,
} from "@/lib/editorBridge";
import { createDefaultTableData } from "@/lib/formula";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";

export interface SlashMenuKeyBridge {
  handleKeyDown: (event: KeyboardEvent) => boolean;
}

interface SlashExecuteHelpers {
  onOpenWikiMenu?: () => void;
}

interface SlashCommandItem {
  id: string;
  group:
    | "基础排版"
    | "列表与引用"
    | "高级内容块"
    | "代码与媒体"
    | "日期与引用"
    | "Craft 装饰与格式";
  label: string;
  description: string;
  shortcut: string;
  keywords: string[];
  icon: typeof Type;
  accentClass: string;
  execute: (editor: Editor, helpers: SlashExecuteHelpers) => void;
}

function getOffsetDateIso(days: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(dt.getDate()).padStart(2, "0")}`;
}

const SLASH_COMMANDS: SlashCommandItem[] = [
  {
    id: "text",
    group: "基础排版",
    label: "正文段落",
    description: "舒适行高的标准阅读段落",
    shortcut: "Aa",
    keywords: ["text", "paragraph", "body", "zhengwen", "正文", "段落"],
    icon: Type,
    accentClass: "text-[var(--text-secondary)]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .setParagraph()
        .updateAttributes("paragraph", { hierarchy: "body" })
        .run();
    },
  },
  {
    id: "h1",
    group: "基础排版",
    label: "一级标题",
    description: "章节核心大标题 (Title)",
    shortcut: "#",
    keywords: ["h1", "heading1", "title", "biaoti", "一级标题", "大标题"],
    icon: Heading1,
    accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .setHeading({ level: 1 })
        .updateAttributes("heading", { hierarchy: "title" })
        .run();
    },
  },
  {
    id: "h2",
    group: "基础排版",
    label: "二级标题",
    description: "清晰划分小节层级 (Subtitle)",
    shortcut: "##",
    keywords: ["h2", "heading2", "subtitle", "二级标题", "副标题"],
    icon: Heading2,
    accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .setHeading({ level: 2 })
        .updateAttributes("heading", { hierarchy: "subtitle" })
        .run();
    },
  },
  {
    id: "h3",
    group: "基础排版",
    label: "三级标题",
    description: "紧凑的子级要点标题 (Heading)",
    shortcut: "###",
    keywords: ["h3", "heading3", "三级标题", "小标题"],
    icon: Heading3,
    accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .setHeading({ level: 3 })
        .updateAttributes("heading", { hierarchy: "heading" })
        .run();
    },
  },
  {
    id: "todo",
    group: "列表与引用",
    label: "待办清单",
    description: "支持完成 / 取消三态与日程日期的任务项",
    shortcut: "[]",
    keywords: ["todo", "task", "checkbox", "check", "daiban", "待办", "任务"],
    icon: CheckSquare,
    accentClass: "text-emerald-500",
    execute: (editor) => {
      editor.chain().focus().toggleTaskList().run();
    },
  },
  {
    id: "bullet",
    group: "列表与引用",
    label: "无序列表",
    description: "用于罗列并列灵感与要点",
    shortcut: "-",
    keywords: ["bullet", "ul", "list", "wuxu", "无序列表", "列表"],
    icon: List,
    accentClass: "text-amber-500",
    execute: (editor) => {
      editor.chain().focus().toggleBulletList().run();
    },
  },
  {
    id: "ordered",
    group: "列表与引用",
    label: "有序列表",
    description: "自动递增编号的步骤列表",
    shortcut: "1.",
    keywords: ["ordered", "numbered", "ol", "youxu", "有序列表", "编号"],
    icon: ListOrdered,
    accentClass: "text-amber-500",
    execute: (editor) => {
      editor.chain().focus().toggleOrderedList().run();
    },
  },
  {
    id: "toggle",
    group: "列表与引用",
    label: "折叠列表 (Toggle)",
    description: "可展开与折叠子内容块的列表容器",
    shortcut: "+ ",
    keywords: ["toggle", "collapse", "accordion", "zhedie", "折叠", "展开"],
    icon: ChevronRightSquare,
    accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "craftToggle",
          attrs: { toggleOpen: true },
          content: [{ type: "paragraph" }],
        })
        .run();
    },
  },
  {
    id: "quote",
    group: "列表与引用",
    label: "引用块",
    description: "经典左侧竖线书摘与引文",
    shortcut: ">",
    keywords: ["quote", "blockquote", "yinyong", "引用", "摘录"],
    icon: Quote,
    accentClass: "text-violet-500",
    execute: (editor) => {
      editor.chain().focus().toggleBlockquote().run();
    },
  },
  {
    id: "callout",
    group: "列表与引用",
    label: "高亮提示框",
    description: "带自定义图标与底色的重点卡片",
    shortcut: ":::",
    keywords: ["callout", "tip", "alert", "note", "tishi", "提示", "高亮框"],
    icon: Sparkles,
    accentClass: "text-rose-500",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "craftCallout",
          attrs: { icon: "💡", color: "blue", decoration: "block" },
        })
        .run();
    },
  },
  {
    id: "table",
    group: "高级内容块",
    label: "数据表格 (Table)",
    description: "支持标题行列、排序与 SUM/AVERAGE 公式",
    shortcut: "TBL",
    keywords: ["table", "grid", "sheet", "biaoge", "表格", "公式"],
    icon: Table2,
    accentClass: "text-sky-500",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "craftTable",
          attrs: { tableData: createDefaultTableData(3, 3) },
        })
        .run();
    },
  },
  {
    id: "equation",
    group: "高级内容块",
    label: "TeX 公式块 (Formula)",
    description: "本地零网络实时渲染 LaTeX 数学公式",
    shortcut: "$$",
    keywords: [
      "formula",
      "equation",
      "tex",
      "latex",
      "math",
      "gongshi",
      "公式",
      "数学",
    ],
    icon: Sigma,
    accentClass: "text-indigo-500",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "craftEquation",
          attrs: { latex: "" },
        })
        .run();
    },
  },
  {
    id: "mermaid",
    group: "高级内容块",
    label: "Mermaid 图表",
    description: "支持 flowchart / sequence / mindmap / pie",
    shortcut: "SVG",
    keywords: ["mermaid", "diagram", "flowchart", "chart", "图表", "流程图"],
    icon: GitBranch,
    accentClass: "text-emerald-500",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent({
          type: "craftMermaid",
          attrs: {
            code: "flowchart TD\n  A[需求输入] --> B{本地解析}\n  B -->|有效| C[渲染 SVG 图表]\n  B -->|语法错误| D[诊断提示]",
          },
        })
        .run();
    },
  },
  {
    id: "pagebreak",
    group: "高级内容块",
    label: "分页符 (Page Break)",
    description: "打印与导出 PDF 时强制在此处换页",
    shortcut: "===",
    keywords: ["pagebreak", "break", "print", "fenye", "分页符", "换页"],
    icon: SeparatorHorizontal,
    accentClass: "text-[var(--text-muted)]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent([{ type: "craftPageBreak" }, { type: "paragraph" }])
        .run();
    },
  },
  {
    id: "code",
    group: "代码与媒体",
    label: "代码块",
    description: "支持多语言语法高亮与一键复制",
    shortcut: "```",
    keywords: ["code", "codeblock", "rust", "ts", "daima", "代码块", "代码"],
    icon: Code2,
    accentClass: "text-sky-500",
    execute: (editor) => {
      editor.chain().focus().toggleCodeBlock({ language: "typescript" }).run();
    },
  },
  {
    id: "image",
    group: "代码与媒体",
    label: "图片块",
    description: "嵌入本地图片、URL 或精选封面画廊",
    shortcut: "IMG",
    keywords: ["image", "img", "photo", "pic", "tupian", "图片", "插图"],
    icon: ImageIcon,
    accentClass: "text-pink-500",
    execute: (editor) => {
      editor.chain().focus().insertContent({ type: "craftImage" }).run();
    },
  },
  {
    id: "file",
    group: "代码与媒体",
    label: "本地文件附件 (File)",
    description: "持久化存储 PDF / 文档 / 任意本地附件",
    shortcut: "FILE",
    keywords: ["file", "attachment", "pdf", "fujian", "文件", "附件"],
    icon: Paperclip,
    accentClass: "text-amber-500",
    execute: (editor) => {
      editor.chain().focus().insertContent({ type: "craftFile" }).run();
    },
  },
  {
    id: "card",
    group: "代码与媒体",
    label: "子页面卡片",
    description: "插入或将当前段落转为可展开的嵌套卡片画布",
    shortcut: "⌘⇧G",
    keywords: ["card", "subpage", "kapian", "卡片", "子页面", "块转卡片"],
    icon: Layers,
    accentClass: "text-amber-500",
    execute: (editor) => {
      const state = useAppStore.getState();
      const activeDocId = state.activeDocumentId;
      const activeBlkId = resolveActiveBlockId(editor);
      const { $from } = editor.state.selection;
      const remainingText = $from.parent.textContent.trim();

      if (activeDocId && remainingText.length > 0) {
        state.convertBlockToCard(activeDocId, activeBlkId, false);
        return;
      }

      editor
        .chain()
        .focus()
        .insertContent({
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
        })
        .run();
    },
  },
  {
    id: "divider-extralight",
    group: "代码与媒体",
    label: "分割线 · 极细 (ExtraLight)",
    description: "轻盈细腻的极细分隔线",
    shortcut: "..-",
    keywords: ["divider", "line", "extralight", "极细", "分割线"],
    icon: Minus,
    accentClass: "text-[var(--text-muted)]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "horizontalRule", attrs: { lineWeight: "extralight" } },
          { type: "paragraph" },
        ])
        .run();
    },
  },
  {
    id: "divider-light",
    group: "代码与媒体",
    label: "分割线 · 轻柔 (Light)",
    description: "柔和淡雅的轻量化分隔线",
    shortcut: ".--",
    keywords: ["divider", "line", "light", "轻柔", "细分割线"],
    icon: Minus,
    accentClass: "text-[var(--text-muted)]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "horizontalRule", attrs: { lineWeight: "light" } },
          { type: "paragraph" },
        ])
        .run();
    },
  },
  {
    id: "divider",
    group: "代码与媒体",
    label: "分割线 · 标准 (Regular)",
    description: "细腻的 1.5px 章节呼吸分割线",
    shortcut: "---",
    keywords: ["divider", "hr", "line", "regular", "fenge", "分割线", "水平线"],
    icon: Minus,
    accentClass: "text-[var(--text-muted)]",
    execute: (editor) => {
      editor.chain().focus().setHorizontalRule().run();
    },
  },
  {
    id: "divider-strong",
    group: "代码与媒体",
    label: "分割线 · 粗重 (Strong)",
    description: "强调章节转场的粗重分割线",
    shortcut: "=--",
    keywords: ["divider", "line", "strong", "bold", "粗分割线", "分隔线"],
    icon: Minus,
    accentClass: "text-[var(--text-primary)]",
    execute: (editor) => {
      editor
        .chain()
        .focus()
        .insertContent([
          { type: "horizontalRule", attrs: { lineWeight: "strong" } },
          { type: "paragraph" },
        ])
        .run();
    },
  },
  {
    id: "block-link",
    group: "日期与引用",
    label: "引用页面 / 内容块",
    description: "插入指向其他文档、卡片或块的双向链接",
    shortcut: "[[",
    keywords: ["link", "wikilink", "mention", "page", "block", "引用", "双链"],
    icon: Link2,
    accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    execute: (_editor, helpers) => {
      helpers.onOpenWikiMenu?.();
    },
  },
  {
    id: "date-today",
    group: "日期与引用",
    label: "插入今天日期徽章 (Today)",
    description: "嵌入可点击的今日日期徽章",
    shortcut: "@Today",
    keywords: ["today", "date", "jintian", "今天", "日期"],
    icon: Calendar,
    accentClass: "text-amber-500",
    execute: (editor) => {
      insertDateBadgeAtSelection(editor, getOffsetDateIso(0), "Today · 今天");
    },
  },
  {
    id: "date-tomorrow",
    group: "日期与引用",
    label: "插入明天日期徽章 (Tomorrow)",
    description: "嵌入可点击的明日日期徽章",
    shortcut: "@Tmr",
    keywords: ["tomorrow", "date", "mingtian", "明天", "日期"],
    icon: Calendar,
    accentClass: "text-amber-500",
    execute: (editor) => {
      insertDateBadgeAtSelection(editor, getOffsetDateIso(1), "Tomorrow · 明天");
    },
  },
  {
    id: "date-yesterday",
    group: "日期与引用",
    label: "插入昨天日期徽章 (Yesterday)",
    description: "嵌入可点击的昨日日期徽章",
    shortcut: "@Yest",
    keywords: ["yesterday", "date", "zuotian", "昨天", "日期"],
    icon: Calendar,
    accentClass: "text-amber-500",
    execute: (editor) => {
      insertDateBadgeAtSelection(
        editor,
        getOffsetDateIso(-1),
        "Yesterday · 昨天"
      );
    },
  },
  {
    id: "turn-into-card",
    group: "Craft 装饰与格式",
    label: "块转卡片（原地收纳）",
    description: "保留当前块文字标题并坍缩为嵌套卡片",
    shortcut: "⌘⇧G",
    keywords: ["turncard", "group", "card", "zhuanhuan", "块转卡片", "转为卡片"],
    icon: Layers,
    accentClass: "text-amber-500",
    execute: (editor) => {
      const state = useAppStore.getState();
      if (!state.activeDocumentId) return;
      const activeBlkId = resolveActiveBlockId(editor);
      state.convertBlockToCard(state.activeDocumentId, activeBlkId, false);
    },
  },
  {
    id: "focus-dec",
    group: "Craft 装饰与格式",
    label: "Focus 聚焦竖线",
    description: "为当前段落添加左侧强调色竖线",
    shortcut: "Focus",
    keywords: ["focus", "stripe", "竖线", "聚焦", "装饰"],
    icon: Quote,
    accentClass: "text-[#0087FF] dark:text-[#2EC8FF]",
    execute: (editor) => {
      const { $from } = editor.state.selection;
      if ($from.depth >= 1) {
        const pos = $from.before(1);
        const node = $from.node(1);
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...node.attrs,
            decoration: "focus",
            color: node.attrs.color === "default" ? "blue" : node.attrs.color,
          })
        );
      }
    },
  },
  {
    id: "block-dec",
    group: "Craft 装饰与格式",
    label: "Block 底色卡片",
    description: "为当前段落包裹温润底色块",
    shortcut: "Block",
    keywords: ["block", "background", "card", "底色", "背景块"],
    icon: Square,
    accentClass: "text-violet-500",
    execute: (editor) => {
      const { $from } = editor.state.selection;
      if ($from.depth >= 1) {
        const pos = $from.before(1);
        const node = $from.node(1);
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...node.attrs,
            decoration: "block",
            color: node.attrs.color === "default" ? "violet" : node.attrs.color,
          })
        );
      }
    },
  },
  {
    id: "align-left",
    group: "Craft 装饰与格式",
    label: "左对齐 (Align Left)",
    description: "将当前块设为左对齐",
    shortcut: "Left",
    keywords: ["align", "left", "duiqi", "左对齐"],
    icon: AlignLeft,
    accentClass: "text-[var(--text-secondary)]",
    execute: (editor) => {
      editor.chain().focus().setTextAlign("left").run();
    },
  },
  {
    id: "align-center",
    group: "Craft 装饰与格式",
    label: "居中对齐 (Align Center)",
    description: "将当前块设为居中对齐",
    shortcut: "Center",
    keywords: ["align", "center", "juzhong", "居中"],
    icon: AlignCenter,
    accentClass: "text-[var(--text-secondary)]",
    execute: (editor) => {
      editor.chain().focus().setTextAlign("center").run();
    },
  },
  {
    id: "align-right",
    group: "Craft 装饰与格式",
    label: "右对齐 (Align Right)",
    description: "将当前块设为右对齐",
    shortcut: "Right",
    keywords: ["align", "right", "youduiqi", "右对齐"],
    icon: AlignRight,
    accentClass: "text-[var(--text-secondary)]",
    execute: (editor) => {
      editor.chain().focus().setTextAlign("right").run();
    },
  },
  {
    id: "align-justify",
    group: "Craft 装饰与格式",
    label: "两端对齐 (Justify)",
    description: "将当前块设为两端对齐",
    shortcut: "Justify",
    keywords: ["align", "justify", "两端对齐"],
    icon: AlignJustify,
    accentClass: "text-[var(--text-secondary)]",
    execute: (editor) => {
      editor.chain().focus().setTextAlign("justify").run();
    },
  },
  {
    id: "clear-format",
    group: "Craft 装饰与格式",
    label: "清除格式 (Clear Formatting)",
    description: "重置当前块为默认正文段落并清除行内样式",
    shortcut: "Clear",
    keywords: ["clear", "reset", "plain", "format", "清除格式", "重置"],
    icon: Eraser,
    accentClass: "text-rose-500",
    execute: (editor) => {
      clearBlockAndInlineFormatting(editor);
    },
  },
];

interface SlashTriggerMatch {
  slashFrom: number;
  cursorTo: number;
  query: string;
  left: number;
  top: number;
  placeAbove: boolean;
}

interface SlashCommandMenuProps {
  docId?: string;
  editor: Editor | null;
  keyBridgeRef: MutableRefObject<SlashMenuKeyBridge | null>;
  onOpenWikiMenu?: () => void;
}

export function SlashCommandMenu({
  editor,
  keyBridgeRef,
  onOpenWikiMenu,
}: SlashCommandMenuProps) {
  const [trigger, setTrigger] = useState<SlashTriggerMatch | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const dismissedSlashPosRef = useRef<number | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const filteredCommands = useMemo(() => {
    if (!trigger) return [];
    const q = trigger.query.trim().toLowerCase();
    if (!q) return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.shortcut.toLowerCase().includes(q) ||
        cmd.keywords.some((kw) => kw.toLowerCase().includes(q))
    );
  }, [trigger]);

  const executeSelection = useCallback(
    (item: SlashCommandItem | undefined) => {
      if (!editor || !trigger || !item || !editor.isEditable) return;
      const snap = trigger;
      setTrigger(null);
      const docSize = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(snap.slashFrom, docSize));
      const to = Math.max(from, Math.min(snap.cursorTo, docSize));
      if (to > from) {
        const rangeText = editor.state.doc.textBetween(from, to, "\n", "\ufffc");
        if (rangeText.includes("/")) {
          editor.chain().focus().deleteRange({ from, to }).run();
        }
      }
      item.execute(editor, { onOpenWikiMenu });
    },
    [editor, onOpenWikiMenu, trigger]
  );

  // Sync slash detection with editor transactions
  useEffect(() => {
    if (!editor) return;

    const evaluateSlashState = () => {
      if (!editor.isEditable || !editor.isFocused) {
        setTrigger(null);
        return;
      }

      const { selection } = editor.state;
      if (!selection.empty) {
        setTrigger(null);
        return;
      }

      const { $from } = selection;
      const parentType = $from.parent.type.name;
      if (
        parentType === "codeBlock" ||
        editor.isActive("code") ||
        !$from.parent.isTextblock
      ) {
        setTrigger(null);
        return;
      }

      const textBefore = $from.parent.textBetween(
        0,
        $from.parentOffset,
        "\n",
        "\ufffc"
      );

      // Match `/` at start of block or preceded by whitespace
      const match = /(?:^|\s)\/([^\s/]*)$/.exec(textBefore);
      if (!match) {
        dismissedSlashPosRef.current = null;
        setTrigger(null);
        return;
      }

      const query = match[1] ?? "";
      const slashFrom = selection.from - query.length - 1;
      const cursorTo = selection.from;

      if (dismissedSlashPosRef.current === slashFrom) {
        setTrigger(null);
        return;
      }

      const coords = editor.view.coordsAtPos(slashFrom);
      const menuEstimatedHeight = 336;
      const menuWidth = 296;
      const placeAbove =
        coords.bottom + menuEstimatedHeight > window.innerHeight - 16 &&
        coords.top > menuEstimatedHeight + 24;

      const clampedLeft = Math.max(
        16,
        Math.min(coords.left, window.innerWidth - menuWidth - 16)
      );

      setTrigger((prev) => {
        if (prev?.query !== query) {
          setActiveIndex(0);
        }
        return {
          slashFrom,
          cursorTo,
          query,
          left: clampedLeft,
          top: placeAbove ? coords.top - 8 : coords.bottom + 8,
          placeAbove,
        };
      });
    };

    editor.on("transaction", evaluateSlashState);
    editor.on("selectionUpdate", evaluateSlashState);

    return () => {
      editor.off("transaction", evaluateSlashState);
      editor.off("selectionUpdate", evaluateSlashState);
    };
  }, [editor]);

  // Outside click light-dismiss
  useEffect(() => {
    if (!trigger) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        menuContainerRef.current &&
        target &&
        menuContainerRef.current.contains(target)
      ) {
        return;
      }
      setTrigger(null);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [trigger]);

  // Keep active item scrolled into view during arrow navigation
  useEffect(() => {
    const el = itemRefs.current[activeIndex];
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  // Expose keyboard interceptor to ProseMirror handleKeyDown
  useEffect(() => {
    if (!trigger) {
      keyBridgeRef.current = null;
      return;
    }

    keyBridgeRef.current = {
      handleKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          dismissedSlashPosRef.current = trigger.slashFrom;
          setTrigger(null);
          return true;
        }

        if (filteredCommands.length === 0) {
          return false;
        }

        if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveIndex((prev) => (prev + 1) % filteredCommands.length);
          return true;
        }

        if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex(
            (prev) =>
              (prev - 1 + filteredCommands.length) % filteredCommands.length
          );
          return true;
        }

        if (event.key === "Home") {
          event.preventDefault();
          setActiveIndex(0);
          return true;
        }

        if (event.key === "End") {
          event.preventDefault();
          setActiveIndex(filteredCommands.length - 1);
          return true;
        }

        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          executeSelection(filteredCommands[activeIndex] ?? filteredCommands[0]);
          return true;
        }

        return false;
      },
    };

    return () => {
      keyBridgeRef.current = null;
    };
  }, [activeIndex, executeSelection, filteredCommands, keyBridgeRef, trigger]);

  if (typeof document === "undefined") return null;

  const groupedSections: Array<{
    group: SlashCommandItem["group"];
    entries: Array<{ item: SlashCommandItem; flatIndex: number }>;
  }> = [];

  filteredCommands.forEach((item, idx) => {
    const lastSection = groupedSections[groupedSections.length - 1];
    if (lastSection && lastSection.group === item.group) {
      lastSection.entries.push({ item, flatIndex: idx });
    } else {
      groupedSections.push({
        group: item.group,
        entries: [{ item, flatIndex: idx }],
      });
    }
  });

  return createPortal(
    <AnimatePresence>
      {trigger && (
        <motion.div
          ref={menuContainerRef}
          key="craft-slash-menu"
          role="listbox"
          aria-label="斜杠插入块命令菜单"
          initial={{
            opacity: 0,
            scale: 0.95,
            y: trigger.placeAbove ? 6 : -6,
            pointerEvents: "auto",
          }}
          animate={{
            opacity: 1,
            scale: 1,
            y: 0,
            pointerEvents: "auto",
          }}
          exit={{
            opacity: 0,
            scale: 0.96,
            y: trigger.placeAbove ? 4 : -4,
            pointerEvents: "none",
            transition: { duration: 0.06 },
          }}
          transition={CRAFT_SNAPPY_SPRING}
          style={{
            position: "fixed",
            left: trigger.left,
            top: trigger.top,
            transformOrigin: trigger.placeAbove ? "bottom left" : "top left",
          }}
          className={`z-50 flex w-[296px] flex-col overflow-hidden rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none ${
            trigger.placeAbove ? "-translate-y-full" : ""
          }`}
        >
          {/* Header Filter Indicator */}
          <div className="flex h-[32px] items-center justify-between border-b border-[var(--border-subtle)] px-3 text-[11px] text-[var(--text-muted)]">
            <span className="font-medium">
              {trigger.query
                ? `筛选命令: /${trigger.query}`
                : "插入或转换块类型"}
            </span>
            <span className="font-craft-mono text-[10px] opacity-75">
              ↑↓ 选择 · ↵
            </span>
          </div>

          {/* Scrollable Command List */}
          <div className="craft-scroll max-h-[300px] overflow-y-auto p-1.5">
            {filteredCommands.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                未匹配到「{trigger.query}」相关块命令
              </div>
            ) : (
              groupedSections.map((section) => (
                <div key={section.group} className="mb-1.5 last:mb-0">
                  <div className="px-2 py-1 text-[10px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                    {section.group}
                  </div>
                  <div className="space-y-0.5">
                    {section.entries.map(({ item, flatIndex }) => {
                      const Icon = item.icon;
                      const selected = flatIndex === activeIndex;
                      return (
                        <button
                          key={item.id}
                          ref={(el) => {
                            itemRefs.current[flatIndex] = el;
                          }}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onMouseDown={(e) => {
                            e.preventDefault();
                          }}
                          onMouseEnter={() => setActiveIndex(flatIndex)}
                          onClick={() => executeSelection(item)}
                          className={`flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left transition-colors ${
                            selected
                              ? "bg-[var(--craft-accent-soft)]"
                              : "hover:bg-[var(--bg-control)]"
                          }`}
                        >
                          <div
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] ${item.accentClass}`}
                          >
                            <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12.5px] font-medium leading-tight text-[var(--text-primary)]">
                              {item.label}
                            </div>
                            <div className="mt-0.5 truncate text-[10.5px] leading-tight text-[var(--text-muted)]">
                              {item.description}
                            </div>
                          </div>

                          <kbd
                            aria-hidden="true"
                            className="shrink-0 rounded-[5px] border border-[var(--border-subtle)] bg-black/[0.03] px-1.5 py-0.5 font-craft-mono text-[10px] text-[var(--text-muted)] dark:bg-white/[0.05]"
                          >
                            {item.shortcut}
                          </kbd>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Footer Hint */}
          <div className="flex h-[28px] items-center justify-between border-t border-[var(--border-subtle)] px-3 text-[10.5px] text-[var(--text-muted)]">
            <span>ESC 关闭</span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft aria-hidden="true" className="h-2.5 w-2.5" />
              插入块
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
