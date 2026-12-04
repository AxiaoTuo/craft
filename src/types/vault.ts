import type { BlockContent, BlockStyleConfig, BlockType } from "./block";

export type AppSurface = { kind: "space"; spaceId: string } | { kind: "vault"; vaultId: string };
export type VaultViewKind = "desk" | "studio" | "lineage" | "network" | "knowledge" | "tags";
export type VaultTabTarget =
  | { type: "view"; view: VaultViewKind; filter?: string }
  | { type: "note"; noteId: string; heading?: string; segment?: "wechat" | "xhs" | "gallery" };
export type VaultTab = { vaultId: string; target: VaultTabTarget };

export interface MountedVault {
  id: string;
  name: string;
  rootPath: string;
  obsidianVaultName: string;
  staleDays: number;
}

export interface VaultNote {
  id: string;
  stem: string;
  zone: string;
  subZone: string;
  role: "content" | "context";
  title: string;
  noteType: string;
  status: string;
  tags: string[];
  summary: string;
  summaryIsFallback: boolean;
  created: string;
  updated: string;
  outgoing: string[];
  incoming: string[];
  platforms: string[];
  angle: string | null;
  publishedAt: string | null;
  publishedUrl: string | null;
  packageKey: string | null;
  charCount: number;
  isUntappedGoldmine: boolean;
  contentHash: string;
  mtimeMs: number;
}

export interface VaultIssue {
  severity: "warning" | "error";
  code: string;
  path: string | null;
  message: string;
}
export interface VaultHealth {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  issues: VaultIssue[];
  ranAt: number;
  validatorAvailable: boolean;
  reason: string | null;
}
export interface VaultPackage {
  key: string;
  stage: "drafts" | "published";
  date: string;
  topic: string;
  wechat: string | null;
  xhs: string | null;
  assets: string[];
  idea: string | null;
  notes: string[];
}
export interface VaultEdge {
  from: string;
  to: string;
  kind: "source_to_knowledge" | "knowledge_to_output" | "source_to_output" | "moc_membership" | "peer_reference";
}
export interface VaultQueueItem {
  noteId: string;
  days: number;
  prompt: string | null;
  packageKey: string | null;
}
export interface VaultTrend {
  month: string;
  sourcesAdded: number;
  knowledgeAdded: number;
  thoughtsAdded: number;
  published: number;
}
export interface VaultSnapshot {
  vault: MountedVault;
  notes: VaultNote[];
  folderPaths: string[];
  packages: VaultPackage[];
  edges: VaultEdge[];
  zoneCounts: Record<string, number>;
  tagTree: Record<string, number>;
  queues: Record<"inboxPending" | "untappedGoldmines" | "ideasToDraft" | "packagesToPublish" | "staleSeeds", VaultQueueItem[]>;
  health: VaultHealth;
  generatedAt: number;
  trend: VaultTrend[];
}

export type VaultParsedBlock = { type: BlockType; content: BlockContent & { vaultImageWidth?: number }; style: BlockStyleConfig; children: VaultParsedBlock[] };
export interface VaultReference { raw: string; name: string; noteId: string | null; heading: string | null; asset: string | null }
export interface VaultDetail {
  note: VaultNote;
  body: string;
  blocks: VaultParsedBlock[];
  references: VaultReference[];
  outline: { index: number; title: string; level?: number }[];
  backlinks: { noteId: string; excerpt: string }[];
  package: VaultPackage | null;
  contentHash: string;
}
export interface VaultSearchHit { note: VaultNote; snippet: string }
