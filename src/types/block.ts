import type { VaultTab } from "./vault";
import type { JSONContent } from "@tiptap/core";

export type ThemeMode = "light" | "dark";

export type SettingsThemeMode = "light" | "dark" | "system";

export type ViewMode = "grid" | "document";

export type SaveStatus = "hydrating" | "ready" | "saving" | "saved" | "error";

export type BlockType =
  | "page"
  | "card"
  | "heading"
  | "text"
  | "todo"
  | "bullet"
  | "numbered"
  | "toggle"
  | "quote"
  | "code"
  | "callout"
  | "image"
  | "divider"
  | "table"
  | "equation"
  | "mermaid"
  | "file"
  | "pagebreak";

export type TextHierarchy =
  | "title"
  | "subtitle"
  | "heading"
  | "strong"
  | "body"
  | "caption";

export type FontFamilyStyle = "sans" | "serif" | "mono" | "rounded";

export type PageWidthStyle = "standard" | "wide";

export type TodoState = "open" | "done" | "cancelled";

export type DividerLineWeight = "extralight" | "light" | "regular" | "strong";

export type CardLayoutStyle =
  | "wide"
  | "large"
  | "small-right"
  | "mini-right"
  | "subtle";

export type BlockSpacingStyle = "classic" | "dynamic";

export type CompletedTaskStyle = "strikethrough" | "faded" | "none";

export type PageBackdropId =
  | "default"
  | "morning"
  | "paper"
  | "sage"
  | "rose"
  | "slate";

export type CardCoverTheme =
  | "subtle"
  | "sunset"
  | "ocean"
  | "forest"
  | "lavender"
  | "rose"
  | "midnight";

export type BlockDecoration = "none" | "focus" | "block";

export type BlockAlignment = "left" | "center" | "right" | "justify";

export type ListStyleType = "none" | "bullet" | "numbered" | "todo" | "toggle";

export type BlockColorId =
  | "default"
  | "gray"
  | "blue"
  | "emerald"
  | "amber"
  | "rose"
  | "violet";

export type ImageWidthPreset = "narrow" | "standard" | "wide";

export interface TableCellData {
  text: string;
  align?: BlockAlignment;
  fillColor?: string;
  textColor?: string;
  format?: "text" | "number" | "percent" | "currency" | "decimals";
  formula?: string;
}

export interface TableBlockData {
  rows: TableCellData[][];
  hasHeaderRow: boolean;
  hasHeaderColumn: boolean;
  alternatingRows: boolean;
  colWidths?: number[];
}

export interface PageStyleConfig {
  fontFamily: FontFamilyStyle;
  backdrop: PageBackdropId;
  pageWidth: PageWidthStyle;
  showCoverBand: boolean;
  showSubtitleMeta: boolean;
  blockSpacing?: BlockSpacingStyle;
}

export interface BlockStyleConfig {
  hierarchy: TextHierarchy;
  decoration: BlockDecoration;
  align: BlockAlignment;
  listStyle: ListStyleType;
  color: BlockColorId;
  pageStyle?: PageStyleConfig;
  todoState?: TodoState;
  scheduleDate?: string;
  deadlineDate?: string;
  completedAt?: number;
  lineWeight?: DividerLineWeight;
  cardLayout?: CardLayoutStyle;
  blockSpacing?: BlockSpacingStyle;
  toggleOpen?: boolean;
  assetId?: string;
  fileName?: string;
  fileSize?: number;
  fileMime?: string;
  tableData?: TableBlockData;
}

export interface BlockContent {
  text: string;
  title?: string;
  subtitle?: string;
  icon?: string;
  starred?: boolean;
  dailyDate?: string;
  /** Preserves rich inline TipTap nodes (bold, italic, underline, strike, code, color, highlight, link) */
  inlineContent?: JSONContent[];
  secondaryText?: string;
  checked?: boolean;
  todoState?: TodoState;
  scheduleDate?: string;
  deadlineDate?: string;
  completedAt?: number;
  language?: string;
  cardBadge?: string;
  cardTheme?: CardCoverTheme;
  calloutIcon?: string;
  imageSrc?: string;
  imageAlt?: string;
  imageCaption?: string;
  imageWidth?: ImageWidthPreset;
  assetId?: string;
  fileName?: string;
  fileSize?: number;
  fileMime?: string;
  tableData?: TableBlockData;
}

/**
 * Canonical Block model aligned with docs/craft_clone_spec.md Section 4.1.
 * Shared across frontend TipTap editor, Rust SQLite `blocks` table, and future MCP/HTTP Agent APIs.
 */
export interface Block {
  id: string;
  parentId: string | null;
  type: BlockType;
  content: BlockContent;
  style: BlockStyleConfig;
  rank: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface DocumentPage {
  id: string;
  /** `null` for top-level Pages; parent Page or Card ID when this node is a nested Card subpage */
  parentId: string | null;
  isCardSubpage?: boolean;
  spaceId: string;
  folderId: string | null;
  title: string;
  subtitle: string;
  icon: string;
  rank: string;
  updatedAt: string;
  updatedAtMs?: number;
  dailyDate?: string;
  starred: boolean;
  trashed: boolean;
  cardTheme?: CardCoverTheme;
  cardColor?: BlockColorId;
  cardBadge?: string;
  pageStyle: PageStyleConfig;
  blocks: Block[];
}

export type FolderIconId =
  | "Layers"
  | "Sparkles"
  | "BookOpen"
  | "Compass"
  | "Cpu"
  | "Workflow"
  | "Folder";

export interface FolderNode {
  id: string;
  spaceId: string;
  parentId: string | null;
  name: string;
  icon: string;
  accentColor: string;
  rank?: string;
}

export interface KnowledgeSpace {
  id: string;
  name: string;
  badge: string;
  accentGradient: string;
  roleLabel: string;
  rank?: string;
}

export type SidebarSection =
  | "all"
  | "unsorted"
  | "daily"
  | "calendar"
  | "tasks"
  | "tags"
  | "templates"
  | "starred"
  | "trash";

export type QuickNavKey = SidebarSection;

export type SidebarSelection =
  | { kind: "quick"; key: QuickNavKey }
  | { kind: "folder"; folderId: string };

export interface WorkspaceTab {
  vault?: VaultTab;
  id: string;
  docId: string | null;
  viewMode: ViewMode;
  sidebarSection: SidebarSection;
  folderId?: string | null;
  title: string;
  icon: string;
  spaceId: string;
}

export interface AppSettingsDto {
  theme: SettingsThemeMode;
  accentColor: string;
  isSidebarOpen: boolean;
  isInspectorOpen: boolean;
  expandedFolderIds: Record<string, boolean>;
  defaultFont: FontFamilyStyle;
  defaultPageWidth: PageWidthStyle;
  completedTaskStyle: CompletedTaskStyle;
  showShortcutHints: boolean;
  dailyNoteTemplateId: string | null;
  blockSpacing: BlockSpacingStyle;
  updatedAt?: number;
}

export interface BacklinkDto {
  id: string;
  sourceBlockId: string;
  sourcePageId: string;
  sourcePageTitle: string;
  sourcePageIcon: string;
  targetBlockId: string;
  linkType: string;
  label: string;
  snippet: string;
  createdAt: number;
}

export interface TaskItemDto {
  blockId: string;
  pageId: string;
  pageTitle: string;
  pageIcon: string;
  folderId: string | null;
  spaceId: string;
  text: string;
  todoState: TodoState;
  scheduleDate: string | null;
  deadlineDate: string | null;
  completedAt: number | null;
  rank: string;
  updatedAt: number;
}

export interface TagOccurrenceDto {
  blockId: string;
  pageId: string;
  pageTitle: string;
  pageIcon: string;
  snippet: string;
  updatedAt: number;
}

export interface TagSummaryDto {
  tag: string;
  parentTag: string | null;
  count: number;
  occurrences: TagOccurrenceDto[];
}

export interface TemplateDto {
  id: string;
  spaceId: string | null;
  name: string;
  category: string;
  icon: string;
  description: string;
  contentMarkdown: string;
  isBuiltin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CreateTemplateRequest {
  spaceId?: string | null;
  name: string;
  category: string;
  icon?: string;
  description?: string;
  contentMarkdown: string;
}

export interface AssetDto {
  id: string;
  spaceId: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  relPath: string;
  createdAt: number;
}

export interface AssetDataDto extends AssetDto {
  base64Data: string;
  dataUrl: string;
}

export interface ExportPayloadDto {
  pageId: string;
  title: string;
  filename: string;
  mimeType: string;
  content: string;
}

export interface SearchHitItem {
  blockId: string;
  pageId: string;
  blockType: BlockType;
  spaceId: string;
  pageTitle: string;
  pageIcon: string;
  breadcrumb: string[];
  title: string;
  snippet: string;
  updatedAt: number;
}

export interface SearchBlocksResult {
  hits: SearchHitItem[];
  elapsedMs: number;
  totalIndexed: number;
}

export type SearchMode = "hybrid" | "semantic" | "fts";

export type SearchMatchSource = "hybrid" | "semantic" | "fts";

export interface VectorIndexStatusDto {
  totalActiveBlocks: number;
  indexedVectors: number;
  dimensions: number;
  modelName: string;
  coveragePercent: number;
}

export interface SemanticSearchHitItem extends SearchHitItem {
  score: number;
  matchSource: SearchMatchSource;
}

export interface SemanticSearchResult {
  hits: SemanticSearchHitItem[];
  elapsedMs: number;
  totalIndexed: number;
  indexedVectors: number;
  mode: SearchMode;
}
