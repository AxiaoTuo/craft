import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen,
  Check,
  ChevronRight,
  Compass,
  Copy,
  Cpu,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  Pencil,
  Sparkles,
  Star,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  openCraftContextMenu,
  type CraftContextMenuItem,
} from "@/hooks/useContextMenu";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { copyTextToClipboard } from "@/lib/persistence";
import { useAppStore } from "@/store/useAppStore";
import type { DocumentPage, FolderNode } from "@/types/block";

const FOLDER_ICONS = {
  Layers,
  Sparkles,
  BookOpen,
  Compass,
  Cpu,
  Workflow,
  Folder,
} as const;

interface FolderTreeItemProps {
  folder: FolderNode;
  allFolders: FolderNode[];
  documents: DocumentPage[];
  depth?: number;
}

export function FolderTreeItem({
  folder,
  allFolders,
  documents,
  depth = 0,
}: FolderTreeItemProps) {
  const sidebarSelection = useAppStore((s) => s.sidebarSelection);
  const viewMode = useAppStore((s) => s.viewMode);
  const activeDocumentId = useAppStore((s) => s.activeDocumentId);
  const expandedFolderIds = useAppStore((s) => s.expandedFolderIds);
  const toggleFolderExpanded = useAppStore((s) => s.toggleFolderExpanded);
  const selectSidebarItem = useAppStore((s) => s.selectSidebarItem);
  const openDocument = useAppStore((s) => s.openDocument);
  const openTab = useAppStore((s) => s.openTab);
  const createFolder = useAppStore((s) => s.createFolder);
  const renameFolder = useAppStore((s) => s.renameFolder);
  const deleteFolder = useAppStore((s) => s.deleteFolder);
  const toggleDocumentStar = useAppStore((s) => s.toggleDocumentStar);
  const duplicateDocument = useAppStore((s) => s.duplicateDocument);
  const toggleDocumentTrash = useAppStore((s) => s.toggleDocumentTrash);
  const exportDocumentMarkdown = useAppStore((s) => s.exportDocumentMarkdown);
  const showToast = useAppStore((s) => s.showToast);

  const [isRenaming, setIsRenaming] = useState(false);
  const [draftName, setDraftName] = useState(folder.name);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const [isAddingSubfolder, setIsAddingSubfolder] = useState(false);
  const [subfolderName, setSubfolderName] = useState("");
  const subfolderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftName(folder.name);
  }, [folder.name]);

  useEffect(() => {
    if (isRenaming) {
      window.requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [isRenaming]);

  useEffect(() => {
    if (isAddingSubfolder) {
      window.requestAnimationFrame(() => {
        subfolderInputRef.current?.focus();
      });
    }
  }, [isAddingSubfolder]);

  const isExpanded = Boolean(expandedFolderIds[folder.id]);
  const isSelectedFolder =
    viewMode === "grid" &&
    sidebarSelection.kind === "folder" &&
    sidebarSelection.folderId === folder.id;

  const childFolders = allFolders.filter((f) => f.parentId === folder.id);
  const childDocs = documents.filter(
    (d) => d.folderId === folder.id && !d.isCardSubpage && !d.trashed
  );
  const hasChildren = childFolders.length > 0 || childDocs.length > 0;

  // Walk activeDocumentId's parentId chain so sidebar highlights the owning root page even inside a nested Card subpage
  const isRootAncestorOfActive = (rootDocId: string): boolean => {
    if (activeDocumentId === rootDocId) return true;
    const byId = new Map(documents.map((d) => [d.id, d]));
    let cur = activeDocumentId ? byId.get(activeDocumentId) : undefined;
    let guard = 0;
    while (cur && guard < 16) {
      guard += 1;
      if (cur.id === rootDocId) return true;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return false;
  };

  const IconComponent =
    FOLDER_ICONS[folder.icon as keyof typeof FOLDER_ICONS] ?? Folder;

  const paddingLeft = 10 + depth * 14;

  const startRename = () => {
    setDraftName(folder.name);
    setIsRenaming(true);
  };

  const commitRename = async () => {
    const trimmed = draftName.trim();
    setIsRenaming(false);
    if (trimmed && trimmed !== folder.name) {
      await renameFolder(folder.id, trimmed);
    } else {
      setDraftName(folder.name);
    }
  };

  const startAddSubfolder = () => {
    if (!isExpanded) {
      toggleFolderExpanded(folder.id);
    }
    setSubfolderName("");
    setIsAddingSubfolder(true);
  };

  const commitAddSubfolder = async () => {
    const trimmed = subfolderName.trim();
    setIsAddingSubfolder(false);
    setSubfolderName("");
    if (trimmed) {
      await createFolder(trimmed, folder.id);
    }
  };

  const handleFolderContextMenu = (e: React.MouseEvent) => {
    const items: CraftContextMenuItem[] = [
      {
        type: "item",
        id: `open-folder-${folder.id}`,
        label: "打开文件夹",
        icon: FolderOpen,
        onSelect: () =>
          selectSidebarItem({ kind: "folder", folderId: folder.id }),
      },
      {
        type: "item",
        id: `new-subfolder-${folder.id}`,
        label: "新建子文件夹",
        icon: FolderPlus,
        onSelect: startAddSubfolder,
      },
      {
        type: "item",
        id: `rename-folder-${folder.id}`,
        label: "重命名文件夹",
        icon: Pencil,
        onSelect: startRename,
      },
      { type: "separator", id: `sep-folder-${folder.id}` },
      {
        type: "item",
        id: `delete-folder-${folder.id}`,
        label: "删除文件夹",
        icon: Trash2,
        destructive: true,
        onSelect: () => {
          void deleteFolder(folder.id);
        },
      },
    ];
    openCraftContextMenu(e, items);
  };

  const handleDocContextMenu = (e: React.MouseEvent, doc: DocumentPage) => {
    const items: CraftContextMenuItem[] = [
      {
        type: "item",
        id: `open-doc-${doc.id}`,
        label: "打开",
        icon: FileText,
        onSelect: () => openDocument(doc.id),
      },
      {
        type: "item",
        id: `open-tab-doc-${doc.id}`,
        label: "在新标签页中打开",
        icon: Copy,
        onSelect: () => openTab({ viewMode: "document", docId: doc.id }),
      },
      {
        type: "item",
        id: `star-doc-${doc.id}`,
        label: doc.starred ? "取消星标" : "设为星标",
        icon: Star,
        checked: doc.starred,
        onSelect: () => toggleDocumentStar(doc.id),
      },
      {
        type: "item",
        id: `dup-doc-${doc.id}`,
        label: "复制副本",
        icon: Copy,
        onSelect: () => duplicateDocument(doc.id),
      },
      {
        type: "item",
        id: `export-md-doc-${doc.id}`,
        label: "导出 Markdown",
        icon: FileCode2,
        onSelect: () => {
          void (async () => {
            const md = await exportDocumentMarkdown(doc.id);
            if (!md) return;
            const ok = await copyTextToClipboard(md);
            showToast(ok ? "已复制 Markdown 到剪贴板" : "Markdown 复制失败");
          })();
        },
      },
      { type: "separator", id: `sep-doc-${doc.id}` },
      {
        type: "item",
        id: `trash-doc-${doc.id}`,
        label: "移入废纸篓",
        icon: Trash2,
        destructive: true,
        onSelect: () => {
          toggleDocumentTrash(doc.id);
          showToast(`已将「${doc.title}」移入废纸篓`);
        },
      },
    ];
    openCraftContextMenu(e, items);
  };

  return (
    <div className="select-none">
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          if (!isRenaming) {
            selectSidebarItem({ kind: "folder", folderId: folder.id });
          }
        }}
        onContextMenu={handleFolderContextMenu}
        onKeyDown={(e) => {
          if (isRenaming) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectSidebarItem({ kind: "folder", folderId: folder.id });
          }
        }}
        style={{ paddingLeft: `${paddingLeft}px` }}
        className={`group flex h-[30px] items-center gap-1.5 rounded-[8px] pr-1.5 text-[13px] font-medium transition-colors ${
          isSelectedFolder
            ? "bg-[var(--bg-sidebar-active)] text-[var(--text-primary)]"
            : "text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
        }`}
      >
        <button
          type="button"
          aria-label={isExpanded ? "折叠文件夹" : "展开文件夹"}
          onClick={(e) => {
            e.stopPropagation();
            if (hasChildren || isAddingSubfolder) {
              toggleFolderExpanded(folder.id);
            }
          }}
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-black/5 dark:hover:bg-white/10 ${
            hasChildren || isAddingSubfolder
              ? "opacity-100"
              : "pointer-events-none opacity-0"
          }`}
        >
          <motion.span
            animate={{ rotate: isExpanded ? 90 : 0 }}
            transition={CRAFT_SPRING}
            className="flex items-center justify-center"
          >
            <ChevronRight className="h-3 w-3 stroke-[2.2]" />
          </motion.span>
        </button>

        <IconComponent
          className="h-3.5 w-3.5 shrink-0"
          style={{ color: folder.accentColor }}
        />

        {isRenaming ? (
          <input
            ref={renameInputRef}
            type="text"
            value={draftName}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraftName(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                void commitRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDraftName(folder.name);
                setIsRenaming(false);
              }
            }}
            className="craft-selectable min-w-0 flex-1 rounded-[5px] border border-[var(--craft-accent)]/50 bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[12.5px] font-medium text-[var(--text-primary)] outline-none"
          />
        ) : (
          <span className="truncate flex-1">{folder.name}</span>
        )}

        {!isRenaming && (
          <div className="flex shrink-0 items-center">
            {/* Hover Quick Folder Actions */}
            <div className="hidden items-center gap-0.5 group-hover:flex">
              <button
                type="button"
                aria-label="新建子文件夹"
                title="新建子文件夹"
                onClick={(e) => {
                  e.stopPropagation();
                  startAddSubfolder();
                }}
                className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/10"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="重命名文件夹"
                title="重命名文件夹"
                onClick={(e) => {
                  e.stopPropagation();
                  startRename();
                }}
                className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/10"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label="删除文件夹"
                title="删除文件夹"
                onClick={(e) => {
                  e.stopPropagation();
                  void deleteFolder(folder.id);
                }}
                className="flex h-5 w-5 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>

            {childDocs.length > 0 && (
              <span className="px-1 text-[11px] tabular-nums text-[var(--text-muted)] opacity-75 group-hover:hidden">
                {childDocs.length}
              </span>
            )}
          </div>
        )}
      </div>

      <AnimatePresence initial={false}>
        {(isExpanded && (hasChildren || isAddingSubfolder)) && (
          <motion.div
            key={`children-${folder.id}`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={CRAFT_SPRING}
            className="overflow-hidden"
          >
            <div className="mt-0.5 space-y-0.5">
              {isAddingSubfolder && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={CRAFT_SNAPPY_SPRING}
                  style={{ paddingLeft: `${paddingLeft + 16}px` }}
                  className="pr-1.5"
                >
                  <div className="flex items-center gap-1 rounded-[7px] border border-[var(--craft-accent)]/45 bg-[var(--bg-elevated)] px-2 py-1 shadow-2xs">
                    <FolderPlus className="h-3 w-3 shrink-0 text-[var(--craft-accent)]" />
                    <input
                      ref={subfolderInputRef}
                      type="text"
                      value={subfolderName}
                      onChange={(e) => setSubfolderName(e.target.value)}
                      placeholder="子文件夹名称…"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void commitAddSubfolder();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setSubfolderName("");
                          setIsAddingSubfolder(false);
                        }
                      }}
                      className="craft-selectable min-w-0 flex-1 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                    />
                    <button
                      type="button"
                      aria-label="确认创建子文件夹"
                      onClick={() => void commitAddSubfolder()}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--craft-accent)] hover:bg-[var(--craft-accent-soft)]"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="取消创建子文件夹"
                      onClick={() => {
                        setSubfolderName("");
                        setIsAddingSubfolder(false);
                      }}
                      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--bg-sidebar-hover)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </motion.div>
              )}

              {childFolders.map((sub) => (
                <FolderTreeItem
                  key={sub.id}
                  folder={sub}
                  allFolders={allFolders}
                  documents={documents}
                  depth={depth + 1}
                />
              ))}

              {childDocs.map((doc) => {
                const isDocActive =
                  viewMode === "document" && isRootAncestorOfActive(doc.id);
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) {
                        e.preventDefault();
                        openTab({ viewMode: "document", docId: doc.id });
                      } else {
                        openDocument(doc.id);
                      }
                    }}
                    onContextMenu={(e) => handleDocContextMenu(e, doc)}
                    style={{ paddingLeft: `${paddingLeft + 22}px` }}
                    className={`flex h-[28px] w-full items-center gap-2 rounded-[7px] pr-2 text-left text-[12.5px] transition-colors ${
                      isDocActive
                        ? "bg-[var(--craft-accent-soft)] font-medium text-[var(--craft-accent)]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-sidebar-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="shrink-0 text-[13px] leading-none">
                      {doc.icon}
                    </span>
                    <span className="truncate flex-1">{doc.title}</span>
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
