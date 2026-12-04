import { motion } from "framer-motion";
import { BookOpen, ChevronRight, Compass, FileText, Folder, Inbox, Layers, PenLine, Settings2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CRAFT_SPRING } from "@/lib/motion";
import { vaultFolderName } from "@/lib/vaultNavigation";
import type { VaultNote, VaultSnapshot } from "@/types/vault";

const folderStyles = new Map([
  ["00_Inbox", { icon: Inbox, color: "amber" }],
  ["10_Sources", { icon: BookOpen, color: "amber" }],
  ["20_Knowledge", { icon: Layers, color: "blue" }],
  ["30_Me", { icon: Compass, color: "green" }],
  ["40_Content", { icon: PenLine, color: "violet" }],
  ["90_System", { icon: Settings2, color: "neutral" }],
]);

type FolderNode = {
  path: string;
  folders: Map<string, FolderNode>;
  notes: VaultNote[];
  count: number;
};

function buildTree(snapshot: VaultSnapshot) {
  const root: FolderNode = { path: "", folders: new Map(), notes: [], count: 0 };
  function visit(parts: string[], note?: VaultNote) {
    let node = root;
    for (const part of parts) {
      let folder = node.folders.get(part);
      if (!folder) {
        const path = node.path ? node.path + "/" + part : part;
        folder = { path, folders: new Map(), notes: [], count: 0 };
        node.folders.set(part, folder);
      }
      if (note) folder.count++;
      node = folder;
    }
    if (note) node.notes.push(note);
  }

  for (const path of snapshot.folderPaths) visit(path.split("/"));
  for (const note of snapshot.notes) visit(note.id.split("/").slice(0, -1), note);
  return root;
}

type TreeProps = {
  snapshot: VaultSnapshot;
  activeFolder?: string;
  activeNote?: string;
  openFolder: (path: string) => void;
  openNote: (note: VaultNote) => void;
};

export function VaultFolderTree({ snapshot, activeFolder, activeNote, openFolder, openNote }: TreeProps) {
  const tree = useMemo(() => buildTree(snapshot), [snapshot]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const activePath = activeFolder ?? activeNote?.split("/").slice(0, -1).join("/");
    if (!activePath) return;
    setExpanded((current) => {
      const paths = new Set(current);
      const parts = activePath.split("/");
      for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join("/"));
      return paths.size === current.size ? current : paths;
    });
  }, [activeFolder, activeNote]);

  function renderNotes(notes: VaultNote[]) {
    return notes.map((note) => <motion.li key={note.id} layout="position" transition={CRAFT_SPRING}>
      <button className="vault-folder-note" type="button" title={note.title}
        aria-current={activeNote === note.id ? "page" : undefined} onClick={() => openNote(note)}>
        <FileText size={14} aria-hidden="true" /><span className="vault-folder-name">{note.title}</span>
      </button>
    </motion.li>);
  }

  function renderFolders(folders: Map<string, FolderNode>) {
    return [...folders.values()].map((node) => {
      const name = vaultFolderName(node.path);
      const style = folderStyles.get(node.path);
      const Icon = style?.icon ?? Folder;
      const hasChildren = node.folders.size > 0 || node.notes.length > 0;
      const isExpanded = hasChildren && expanded.has(node.path);
      return <motion.li key={node.path} layout="position" transition={CRAFT_SPRING}>
        <div className="vault-folder-row">
          {hasChildren ? <button type="button" className="vault-folder-toggle"
            aria-label={`${isExpanded ? "折叠" : "展开"}${name}`} aria-expanded={isExpanded}
            onClick={() => setExpanded((current) => {
              const paths = new Set(current);
              if (paths.has(node.path)) paths.delete(node.path);
              else paths.add(node.path);
              return paths;
            })}>
            <motion.span animate={{ rotate: isExpanded ? 90 : 0 }} transition={CRAFT_SPRING}>
              <ChevronRight size={13} aria-hidden="true" />
            </motion.span>
          </button> : <span aria-hidden="true" />}
          <button type="button" className="vault-folder-link" title={name}
            aria-current={activeFolder === node.path ? "page" : undefined} onClick={() => openFolder(node.path)}>
            <Icon size={16} className="vault-folder-icon" data-color={style?.color} aria-hidden="true" />
            <span className="vault-folder-name">{name}</span>
            <span className="vault-folder-count" aria-label={`${node.count} 篇笔记`}>{node.count}</span>
          </button>
        </div>
        {isExpanded && <motion.ul className="vault-folder-children"
          initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} transition={CRAFT_SPRING}>
          {renderFolders(node.folders)}
          {renderNotes(node.notes)}
        </motion.ul>}
      </motion.li>;
    });
  }

  return <nav aria-label="文件夹" className="vault-folder-nav">
    <h2>文件夹</h2>
    <ul>{renderFolders(tree.folders)}</ul>
    {tree.notes.length > 0 && <>
      <motion.h2 className="vault-folder-heading" layout="position" transition={CRAFT_SPRING}>
        {vaultFolderName("root")}<span className="vault-folder-count">{tree.notes.length}</span>
      </motion.h2>
      <ul>{renderNotes(tree.notes)}</ul>
    </>}
  </nav>;
}
