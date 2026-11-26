import type { JSONContent } from "@tiptap/core";

export type ThemeMode = "light" | "dark";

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
  | "quote"
  | "code"
  | "callout"
  | "image"
  | "divider";

export type TextHierarchy =
  | "title"
  | "subtitle"
  | "heading"
  | "strong"
  | "body"
  | "caption";

export type FontFamilyStyle = "sans" | "serif" | "mono";

export type PageWidthStyle = "standard" | "wide";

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

export type ListStyleType = "none" | "bullet" | "numbered" | "todo";

export type BlockColorId =
  | "default"
  | "gray"
  | "blue"
  | "emerald"
  | "amber"
  | "rose"
  | "violet";

export type ImageWidthPreset = "narrow" | "standard" | "wide";

export interface PageStyleConfig {
  fontFamily: FontFamilyStyle;
  backdrop: PageBackdropId;
  pageWidth: PageWidthStyle;
  showCoverBand: boolean;
  showSubtitleMeta: boolean;
}

export interface BlockStyleConfig {
  hierarchy: TextHierarchy;
  decoration: BlockDecoration;
  align: BlockAlignment;
  listStyle: ListStyleType;
  color: BlockColorId;
  pageStyle?: PageStyleConfig;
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
  language?: string;
  cardBadge?: string;
  cardTheme?: CardCoverTheme;
  calloutIcon?: string;
  imageSrc?: string;
  imageAlt?: string;
  imageCaption?: string;
  imageWidth?: ImageWidthPreset;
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

export type QuickNavKey = "all" | "daily" | "starred" | "trash";

export type SidebarSelection =
  | { kind: "quick"; key: QuickNavKey }
  | { kind: "folder"; folderId: string };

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
