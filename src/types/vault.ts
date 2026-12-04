import type { BlockContent, BlockStyleConfig, BlockType } from "./block";

export type AppSurface = { kind: "space"; spaceId: string } | { kind: "vault"; vaultId: string };

export type VaultViewKind =
  | "desk"
  | "all-notes"
  | "studio"
  | "calendar"
  | "tasks"
  | "tags"
  | "templates"
  | "lineage"
  | "network"
  | "knowledge";

export type VaultTabTarget =
  | { type: "view"; view: VaultViewKind; filter?: string }
  | { type: "note"; noteId: string; heading?: string; segment?: "wechat" | "xhs" | "gallery" };

export type VaultTab = { vaultId: string; target: VaultTabTarget };

export type VaultConnectionMode = "local" | "remote";

export interface VaultConnectionConfig {
  mode: VaultConnectionMode;
  serverUrl: string;
  apiToken: string;
}

export interface VaultZoneEditPolicy {
  zone: string;
  role: "creation" | "protected" | "readonly";
  editableByDefault: boolean;
  canUnlock: boolean;
  label: string;
}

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

export type VaultParsedBlock = {
  type: BlockType;
  content: BlockContent & { vaultImageWidth?: number };
  style: BlockStyleConfig;
  children: VaultParsedBlock[];
};

export interface VaultReference {
  raw: string;
  name: string;
  noteId: string | null;
  heading: string | null;
  asset: string | null;
}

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

export interface VaultSearchHit {
  note: VaultNote;
  snippet: string;
}

export interface VaultAgentConfigDto {
  provider: "openai-compatible" | "anthropic" | "cli";
  apiBaseUrl: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  model: string;
  cliCommand: string;
  autoGitSync: boolean;
}

export interface UpdateVaultAgentConfigInput {
  provider?: "openai-compatible" | "anthropic" | "cli";
  apiBaseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model?: string;
  cliCommand?: string;
  autoGitSync?: boolean;
}

export interface DistillCardProposal {
  enabled: boolean;
  kind: "concept" | "playbook" | "case";
  title: string;
  summary: string;
  tags: string[];
  mocId: string;
  bodyMarkdown: string;
}

export interface DerivedOutputProposal {
  enabled: boolean;
  kind: "thought" | "idea";
  title: string;
  summary: string;
  angle: string;
  platforms: string[];
}

export interface InboxTriageProposal {
  sourceNoteId: string;
  sourceTitle: string;
  expectedHash: string;
  corePoints: string[];
  engineeringDetails: string[];
  limitations: string[];
  relevance: string;
  recommendedAction: "keep_source" | "distill_knowledge" | "archive" | "keep_inbox";
  targetFolder: "10_Sources/articles" | "10_Sources/books" | "10_Sources/media" | "90_System/archive";
  suggestedTitle: string;
  suggestedSummary: string;
  suggestedTags: string[];
  suggestedStatus: "seed" | "evergreen";
  distillCards: DistillCardProposal[];
  derivedOutput: DerivedOutputProposal | null;
  generatedBy: string;
}

export interface TriageDecisionInput {
  sourceNoteId: string;
  expectedHash: string;
  action: "keep_source" | "distill_knowledge" | "archive" | "keep_inbox";
  targetFolder: string;
  title: string;
  summary: string;
  tags: string[];
  status: "seed" | "evergreen" | "archived";
  related: string[];
  distillCards: DistillCardProposal[];
  derivedOutput: DerivedOutputProposal | null;
}

export interface ExtractedCaptureAsset {
  filename: string;
  base64Data: string;
}

export interface ExtractedCapturePayload {
  filename: string;
  markdown: string;
  sourceUrl?: string;
  assets: ExtractedCaptureAsset[];
  force?: boolean;
}

export interface VaultServerStatus {
  ok: boolean;
  mounted: MountedVault | null;
  validatorAvailable: boolean;
  agentConfigured: boolean;
  git: {
    branch: string;
    hasRemote: boolean;
    dirty: boolean;
    changes: number;
  } | null;
  generatedAt: number;
}
