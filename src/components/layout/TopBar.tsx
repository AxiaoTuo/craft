import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlignLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Code2,
  Copy,
  Cpu,
  Download,
  FileArchive,
  FileCode2,
  FileText,
  Globe,
  LayoutGrid,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  MoreHorizontal,
  PanelLeftOpen,
  Printer,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Trash2,
} from "lucide-react";
import { useMemo } from "react";
import { createPortal } from "react-dom";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  copyTextToClipboard,
  downloadMarkdownFile,
} from "@/lib/persistence";
import { toggleNativeWindowMaximize } from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type {
  DocumentPage,
  FolderNode,
  SidebarSelection,
} from "@/types/block";

export function buildCraftDeeplink(targetId: string): string {
  return `craftdocs://open?blockId=${targetId.trim()}`;
}

export function buildMarkdownDeeplink(title: string, targetId: string): string {
  const cleanTitle = (title.trim() || "Untitled")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
  return `[${cleanTitle}](${buildCraftDeeplink(targetId)})`;
}

export function serializeDocumentToPlainText(doc: DocumentPage): string {
  const lines: string[] = [];
  const title = doc.title.trim();
  if (title) {
    lines.push(title);
  }
  const subtitle = doc.subtitle.trim();
  if (subtitle) {
    lines.push(subtitle);
  }
  if (lines.length > 0 && doc.blocks.length > 0) {
    lines.push("");
  }

  let numberedIndex = 1;
  for (const blk of doc.blocks) {
    if (blk.type === "divider") {
      numberedIndex = 1;
      lines.push("---");
      continue;
    }
    if (blk.type === "pagebreak") {
      numberedIndex = 1;
      continue;
    }
    if (blk.type === "table") {
      const tableData = blk.style.tableData ?? blk.content.tableData;
      if (tableData) {
        numberedIndex = 1;
        for (const row of tableData.rows) {
          lines.push(row.map((cell) => cell.text.trim()).join("\t"));
        }
        continue;
      }
    }
    const rawText = (
      blk.type === "card"
        ? blk.content.title ?? blk.content.text
        : blk.type === "file"
        ? blk.style.fileName ?? blk.content.fileName ?? blk.content.text
        : blk.content.text
    ).trim();

    if (blk.type === "numbered") {
      lines.push(`${numberedIndex}. ${rawText}`);
      numberedIndex += 1;
      continue;
    }
    numberedIndex = 1;

    if (blk.type === "todo") {
      const state =
        blk.style.todoState ??
        blk.content.todoState ??
        (blk.content.checked ? "done" : "open");
      const prefix =
        state === "done" ? "[x] " : state === "cancelled" ? "[-] " : "[ ] ";
      lines.push(`${prefix}${rawText}`);
    } else if (blk.type === "bullet") {
      lines.push(`• ${rawText}`);
    } else if (rawText) {
      lines.push(rawText);
    }
  }

  return lines.join("\n").trim();
}

export function resolveGridSectionTitle(
  sidebarSelection: SidebarSelection,
  folders: FolderNode[]
): string {
  if (sidebarSelection.kind === "quick") {
    switch (sidebarSelection.key) {
      case "unsorted":
        return "Unsorted";
      case "daily":
        return "Daily Notes";
      case "calendar":
        return "Calendar";
      case "tasks":
        return "Tasks";
      case "tags":
        return "Tags";
      case "templates":
        return "Templates";
      case "starred":
        return "Starred";
      case "trash":
        return "Trash";
      case "all":
      default:
        return "All Documents";
    }
  }
  const f = folders.find((fl) => fl.id === sidebarSelection.folderId);
  return f ? f.name : "All Documents";
}

export function TopBar() {
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const isInspectorOpen = useAppStore((s) => s.isInspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const focusMode = useAppStore((s) => s.focusMode);
  const toggleFocusMode = useAppStore((s) => s.toggleFocusMode);
  const setFocusMode = useAppStore((s) => s.setFocusMode);
  const setAgentModalOpen = useAppStore((s) => s.setAgentModalOpen);
  const agentServerStatus = useAppStore((s) => s.agentServerStatus);
  const lastAgentSyncBanner = useAppStore((s) => s.lastAgentSyncBanner);
  const toast = useAppStore((s) => s.toast);
  const showToast = useAppStore((s) => s.showToast);
  const saveStatus = useAppStore((s) => s.saveStatus);

  const spaces = useAppStore((s) => s.spaces);
  const folders = useAppStore((s) => s.folders);
  const documents = useAppStore((s) => s.documents);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const selectedBlockId = useAppStore((s) => s.selectedBlockId);
  const openDocument = useAppStore((s) => s.openDocument);
  const toggleDocumentStar = useAppStore((s) => s.toggleDocumentStar);
  const toggleDocumentTrash = useAppStore((s) => s.toggleDocumentTrash);
  const duplicateDocument = useAppStore((s) => s.duplicateDocument);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const exportDocumentHtml = useAppStore((s) => s.exportDocumentHtml);
  const selectSidebarItem = useAppStore((s) => s.selectSidebarItem);

  const historyIndex = useAppStore((s) => s.historyIndex);
  const historyLength = useAppStore((s) => s.history.length);
  const navigateBack = useAppStore((s) => s.navigateBack);
  const navigateForward = useAppStore((s) => s.navigateForward);

  const activeSpace = spaces.find((sp) => sp.id === activeSpaceId);
  const activeDocument =
    documents.find((d) => d.id === activeDocumentId) ?? null;

  // Build hierarchical page/card breadcrumb trail: `[rootPage, ...nestedCards, activeDocument]`
  const ancestorDocs = useMemo(() => {
    if (!activeDocument) return [];
    const byId = new Map(documents.map((d) => [d.id, d]));
    const chain: DocumentPage[] = [];
    const visited = new Set<string>();
    let cur: DocumentPage | undefined = activeDocument;
    while (cur && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.push(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain.reverse();
  }, [activeDocument, documents]);

  const rootDoc = ancestorDocs[0] ?? activeDocument;
  const docFolder = rootDoc?.folderId
    ? folders.find((f) => f.id === rootDoc.folderId) ?? null
    : null;

  const canGoBack =
    historyIndex > 0 ||
    Boolean(viewMode === "document" && activeDocument?.parentId);
  const canGoForward = historyIndex < historyLength - 1;

  // Compute current collection title when in Grid View
  const sectionTitle = resolveGridSectionTitle(sidebarSelection, folders);

  const handleCopyMarkdown = async () => {
    if (!activeDocument) return;
    const md = await exportDocumentMarkdown(activeDocument.id);
    if (!md) return;
    const ok = await copyTextToClipboard(md);
    showToast(ok ? "已复制 Markdown 到剪贴板" : "Markdown 复制失败");
  };

  const handleCopyHtml = async () => {
    if (!activeDocument) return;
    const payload = await exportDocumentHtml(activeDocument.id);
    if (!payload) return;
    const ok = await copyTextToClipboard(payload.content);
    showToast(ok ? "已复制 HTML 到剪贴板" : "HTML 复制失败");
  };

  const handleCopyPlainText = async () => {
    if (!activeDocument) return;
    const plain = serializeDocumentToPlainText(activeDocument);
    const ok = await copyTextToClipboard(plain);
    showToast(ok ? "已复制纯文本到剪贴板" : "纯文本复制失败");
  };

  const handleCopyDeeplink = async (markdown: boolean) => {
    if (!activeDocument) return;
    const targetId = selectedBlockId ?? activeDocument.id;
    const payload = markdown
      ? buildMarkdownDeeplink(activeDocument.title, targetId)
      : buildCraftDeeplink(targetId);
    const ok = await copyTextToClipboard(payload);
    showToast(
      ok
        ? markdown
          ? "已复制 Markdown Deeplink"
          : "已复制 Deeplink"
        : "复制 Deeplink 失败"
    );
  };

  const handleDownloadMarkdown = async () => {
    if (!activeDocument) return;
    const md = await exportDocumentMarkdown(activeDocument.id);
    if (!md) return;
    downloadMarkdownFile(activeDocument.title, md);
    showToast(`已导出 ${activeDocument.title}.md`);
  };

  const handleDownloadHtml = async () => {
    if (!activeDocument) return;
    const payload = await exportDocumentHtml(activeDocument.id);
    if (!payload) return;
    const blob = new Blob([payload.content], {
      type: payload.mimeType || "text/html;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = payload.filename;
    document.body.append(link);
    link.click();
    link.remove();
    globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`已导出 ${payload.filename}`);
  };

  const handleExportTextBundle = () => {
    if (!activeDocument) return;
    window.dispatchEvent(
      new CustomEvent("xtcraft:open-modal", {
        detail: { modal: "export-textbundle" },
      })
    );
  };

  const handlePrintPdf = () => {
    window.print();
  };

  const showCollapsedSidebarButton = !isSidebarOpen || focusMode;

  return (
    <motion.header
      data-tauri-drag-region
      onDoubleClick={() => void toggleNativeWindowMaximize()}
      animate={{
        paddingLeft: isSidebarOpen && !focusMode ? 16 : 82,
      }}
      transition={CRAFT_SPRING}
      className="relative z-20 flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] pr-3.5 select-none"
    >
      {/* Left Navigation: Sidebar Expand (when collapsed or Focus Mode) + History + Multi-level Breadcrumbs */}
      <div className="flex min-w-0 items-center gap-1.5">
        {showCollapsedSidebarButton && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                onClick={() => {
                  if (focusMode) {
                    setFocusMode(false);
                    setSidebarOpen(true);
                  } else {
                    toggleSidebar();
                  }
                }}
                aria-label="展开侧边栏 (⌘\)"
                className="mr-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              >
                <PanelLeftOpen className="h-4 w-4 stroke-[1.85]" />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content
                sideOffset={6}
                className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
              >
                展开侧边栏 <span className="craft-shortcut-hint ml-1 opacity-60">⌘\</span>
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        )}

        {/* Back / Forward History Controls */}
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={!canGoBack}
            onClick={navigateBack}
            aria-label="后退或缩回父级卡片 (⌘[)"
            className="flex h-7 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronLeft className="h-4 w-4 stroke-[2]" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={navigateForward}
            aria-label="前进 (⌘])"
            className="flex h-7 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-30"
          >
            <ChevronRight className="h-4 w-4 stroke-[2]" />
          </button>
        </div>

        <div className="mx-1 h-3.5 w-[1px] shrink-0 bg-[var(--border-subtle)]" />

        {/* Hierarchical Craft Breadcrumb Trail (Space / Folder / Root Page / Card L1 / Card L2) */}
        <nav
          aria-label="页面层级面包屑"
          className="flex min-w-0 items-center gap-1 overflow-hidden text-[12.5px]"
        >
          <button
            type="button"
            onClick={() => selectSidebarItem({ kind: "quick", key: "all" })}
            className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)]"
          >
            {activeSpace?.name}
          </button>

          {viewMode === "grid" ? (
            <>
              <span className="shrink-0 text-[var(--text-faint)]">/</span>
              <span className="truncate px-1.5 py-0.5 font-medium text-[var(--text-primary)]">
                {sectionTitle}
              </span>
            </>
          ) : (
            <>
              {docFolder && (
                <>
                  <span className="shrink-0 text-[var(--text-faint)]">/</span>
                  <button
                    type="button"
                    onClick={() =>
                      selectSidebarItem({
                        kind: "folder",
                        folderId: docFolder.id,
                      })
                    }
                    className="max-w-[116px] shrink-0 truncate rounded-[5px] px-1.5 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)]"
                  >
                    {docFolder.name}
                  </button>
                </>
              )}

              {ancestorDocs.map((crumbDoc, idx) => {
                const isLast = idx === ancestorDocs.length - 1;
                return (
                  <div
                    key={crumbDoc.id}
                    className="flex min-w-0 items-center gap-1"
                  >
                    <span className="shrink-0 text-[var(--text-faint)]">/</span>
                    {isLast ? (
                      <span
                        aria-current="page"
                        className="flex min-w-0 max-w-[240px] items-center gap-1.5 rounded-[6px] bg-black/[0.03] px-1.5 py-0.5 font-medium text-[var(--text-primary)] dark:bg-white/[0.05]"
                      >
                        <span className="shrink-0 text-[13px]">
                          {crumbDoc.icon}
                        </span>
                        <span className="truncate">{crumbDoc.title}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openDocument(crumbDoc.id)}
                        title={`返回上级：${crumbDoc.title}`}
                        className="flex max-w-[150px] items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control)] hover:text-[var(--text-primary)]"
                      >
                        <span className="shrink-0 text-[12.5px]">
                          {crumbDoc.icon}
                        </span>
                        <span className="truncate">{crumbDoc.title}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </nav>
      </div>

      {/* Center Invisible Drag Spacer */}
      <div data-tauri-drag-region className="h-full min-w-[20px] flex-1" />

      {/* Right Action Bar: Live Agent Sync + Auto-save Badge + View Switcher + MCP + Star + Doc Actions + Theme + Inspector */}
      <div className="flex shrink-0 items-center gap-1.5">
        {/* Live Agent Sync / Save Status Pill */}
        <AnimatePresence mode="wait" initial={false}>
          {lastAgentSyncBanner ? (
            <motion.div
              key={lastAgentSyncBanner.nonce}
              initial={{ opacity: 0, y: -6, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.96 }}
              transition={CRAFT_SNAPPY_SPRING}
              className="hidden max-w-[260px] items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 md:flex dark:text-emerald-300"
            >
              <Sparkles aria-hidden="true" className="h-3 w-3 shrink-0" />
              <span className="truncate">{lastAgentSyncBanner.summary}</span>
            </motion.div>
          ) : (
            <motion.div
              key="sqlite-save-status"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={CRAFT_SNAPPY_SPRING}
              aria-hidden="true"
              className="hidden items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[var(--text-muted)] lg:flex"
            >
              {saveStatus === "saving" ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin text-[var(--craft-accent)]" />
                  <span>保存中…</span>
                </>
              ) : saveStatus === "saved" ? (
                <>
                  <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                  <span>已落盘</span>
                </>
              ) : null}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Local MCP / Agent Hub Trigger Pill */}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={() => setAgentModalOpen(true)}
              aria-label="打开本地 MCP Agent 接入配置"
              className="flex h-[28px] items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  agentServerStatus?.running !== false
                    ? "bg-emerald-500"
                    : "bg-amber-500"
                }`}
              />
              <Cpu aria-hidden="true" className="h-3.5 w-3.5 stroke-[1.9]" />
              <span className="hidden sm:inline">MCP</span>
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              sideOffset={6}
              className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
            >
              本地 Agent MCP 接入{" "}
              <span className="ml-1 font-craft-mono opacity-65">
                127.0.0.1:{agentServerStatus?.port ?? 27124}
              </span>
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>

        {/* Craft Segmented View Mode Switcher */}
        <div
          role="group"
          aria-label="切换画布视图"
          className="flex h-[28px] items-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5"
        >
          {(
            [
              { id: "grid", label: "卡片墙", icon: LayoutGrid },
              { id: "document", label: "文档页", icon: FileText },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = viewMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewMode(tab.id)}
                className={`relative flex h-full items-center gap-1.5 rounded-[6px] px-2.5 text-[11.5px] font-medium transition-colors ${
                  active
                    ? "text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                }`}
              >
                {active && (
                  <motion.div
                    layoutId="topbar-viewmode-pill"
                    transition={CRAFT_SNAPPY_SPRING}
                    className="absolute inset-0 rounded-[6px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                  />
                )}
                <Icon className="relative z-10 h-3.5 w-3.5 stroke-[1.9]" />
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Star Toggle & Document Actions Dropdown (active in Document View) */}
        {viewMode === "document" && activeDocument && (
          <>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <button
                  type="button"
                  onClick={() => toggleDocumentStar(activeDocument.id)}
                  aria-label="收藏星标"
                  className={`flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-[var(--bg-control-hover)] ${
                    activeDocument.starred
                      ? "text-amber-500"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Star
                    className="h-4 w-4 stroke-[1.85]"
                    fill={activeDocument.starred ? "currentColor" : "none"}
                  />
                </button>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content
                  sideOffset={6}
                  className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
                >
                  {activeDocument.starred ? "取消星标收藏" : "设为星标文档"}
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>

            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="页面更多操作"
                  title="导出与页面操作"
                  className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <MoreHorizontal className="h-4 w-4 stroke-[1.9]" />
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 w-[238px] rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-popover)] p-1.5 shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
                >
                  <div className="px-2 py-1 text-[10.5px] font-medium tracking-wide text-[var(--text-muted)]">
                    导出与复制
                  </div>
                  <DropdownMenu.Item
                    onSelect={() => void handleCopyMarkdown()}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <FileCode2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>复制为 Markdown</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => void handleCopyHtml()}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <Code2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>复制为 HTML</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => void handleCopyPlainText()}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <AlignLeft className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>复制为纯文本</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => void handleDownloadMarkdown()}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <Download className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>下载 .md 文件</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => void handleDownloadHtml()}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <Globe className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>导出 HTML (.html)</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={handleExportTextBundle}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <FileArchive className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>导出 TextBundle…</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={handlePrintPdf}
                    className="flex items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <span className="flex items-center gap-2">
                      <Printer className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>打印 / 导出 PDF…</span>
                    </span>
                    <span className="craft-shortcut-hint text-[10.5px] text-[var(--text-muted)]">
                      ⌘P
                    </span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Separator className="my-1.5 h-[1px] bg-[var(--border-subtle)]" />

                  <DropdownMenu.Item
                    onSelect={() => void handleCopyDeeplink(false)}
                    className="flex items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <span className="flex items-center gap-2">
                      <Link2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>复制 Deeplink</span>
                    </span>
                    <span className="craft-shortcut-hint text-[10.5px] text-[var(--text-muted)]">
                      ⌥⌘L
                    </span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => void handleCopyDeeplink(true)}
                    className="flex items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <span className="flex items-center gap-2">
                      <Link2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                      <span>复制 Markdown 链接</span>
                    </span>
                    <span className="craft-shortcut-hint text-[10.5px] text-[var(--text-muted)]">
                      ⌥⇧⌘L
                    </span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Separator className="my-1.5 h-[1px] bg-[var(--border-subtle)]" />

                  <DropdownMenu.Item
                    onSelect={() => duplicateDocument(activeDocument.id)}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-[var(--text-primary)] outline-none data-[highlighted]:bg-[var(--bg-sidebar-hover)]"
                  >
                    <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <span>复制页面副本</span>
                  </DropdownMenu.Item>

                  <DropdownMenu.Separator className="my-1.5 h-[1px] bg-[var(--border-subtle)]" />

                  <DropdownMenu.Item
                    onSelect={() => {
                      toggleDocumentTrash(activeDocument.id);
                      showToast(`已将「${activeDocument.title}」移入废纸篓`);
                    }}
                    className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12.5px] text-rose-600 outline-none data-[highlighted]:bg-rose-500/12 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>移入废纸篓</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </>
        )}

        {/* Focus Mode Toggle / Exit Pill (Cmd+.) */}
        {focusMode ? (
          <button
            type="button"
            onClick={toggleFocusMode}
            aria-label="退出专注模式 (⌘.)"
            className="flex h-[28px] items-center gap-1.5 rounded-full border border-[var(--craft-accent-border)] bg-[var(--craft-accent-soft)] px-2.5 text-[11.5px] font-medium text-[var(--craft-accent)] transition-colors hover:bg-[var(--craft-accent)] hover:text-white"
          >
            <Minimize2 className="h-3.5 w-3.5 stroke-[1.9]" />
            <span>
              退出专注模式 <span className="craft-shortcut-hint">(⌘.)</span>
            </span>
          </button>
        ) : (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                onClick={toggleFocusMode}
                aria-label="进入专注模式 (⌘.)"
                className="flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
              >
                <Maximize2 className="h-3.5 w-3.5 stroke-[1.9]" />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content
                sideOffset={6}
                className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
              >
                专注模式 <span className="craft-shortcut-hint ml-1 opacity-60">⌘.</span>
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        )}

        {/* Light / Dark Theme Switcher (Cmd+Shift+L) */}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="切换深浅色主题 (⌘⇧L)"
              className={`flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] ${
                focusMode ? "opacity-45 hover:opacity-100" : ""
              }`}
            >
              {theme === "light" ? (
                <Moon className="h-4 w-4 stroke-[1.85]" />
              ) : (
                <Sun className="h-4 w-4 stroke-[1.85]" />
              )}
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              sideOffset={6}
              className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
            >
              切换{theme === "light" ? "深色" : "浅色"}外观{" "}
              <span className="craft-shortcut-hint ml-1 opacity-60">⌘⇧L</span>
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>

        {/* Right Style Inspector Toggle (hidden when Focus Mode hides Inspector) */}
        {!focusMode && (
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <button
                type="button"
                onClick={toggleInspector}
                aria-label="展开或收起样式检查器 (⌘⌥I)"
                className={`flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors ${
                  isInspectorOpen
                    ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <SlidersHorizontal className="h-4 w-4 stroke-[1.9]" />
              </button>
            </Tooltip.Trigger>
            <Tooltip.Portal>
              <Tooltip.Content
                sideOffset={6}
                className="z-50 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl"
              >
                样式检查器 <span className="craft-shortcut-hint ml-1 opacity-60">⌘⌥I</span>
              </Tooltip.Content>
            </Tooltip.Portal>
          </Tooltip.Root>
        )}
      </div>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {toast && (
              <motion.output
                key={`toast-${toast.nonce}`}
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: -6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.96, pointerEvents: "none" }}
                transition={CRAFT_SNAPPY_SPRING}
                className="pointer-events-none fixed top-2.5 left-1/2 z-[110] flex max-w-[320px] -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--craft-accent)]/30 bg-[var(--bg-popover)] px-3 py-1 text-[11.5px] font-medium text-[var(--craft-accent)] shadow-[var(--shadow-popover)] backdrop-blur-xl select-none"
              >
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <p className="m-0 truncate">{toast.message}</p>
              </motion.output>
            )}
          </AnimatePresence>,
          document.body
        )}
    </motion.header>
  );
}
