import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AppSettingsDto,
  AssetDataDto,
  AssetDto,
  BacklinkDto,
  BlockContent,
  BlockStyleConfig,
  BlockType,
  CreateTemplateRequest,
  ExportPayloadDto,
  FolderNode,
  KnowledgeSpace,
  SearchBlocksResult,
  SearchMode,
  SemanticSearchResult,
  TagSummaryDto,
  TaskItemDto,
  TemplateDto,
  ThemeMode,
  VectorIndexStatusDto,
} from "@/types/block";

export interface MenuActionEventPayload {
  action: string;
}

export interface RuntimeInfo {
  appName: string;
  version: string;
  platform: string;
  vibrancyEnabled: boolean;
  dbPath?: string;
  mcpUrl?: string;
  mcpPort?: number;
}

export interface AgentServerStatusDto {
  running: boolean;
  host: string;
  port: number;
  baseUrl: string;
  mcpStreamableUrl: string;
  mcpSseUrl: string;
  restBaseUrl: string;
  authEnabled: boolean;
  apiToken: string;
  configPath: string;
}

export interface UpdateMcpAuthPayload {
  authEnabled?: boolean;
  apiToken?: string;
  rotateToken?: boolean;
}

export interface BlocksChangedEventPayload {
  parentId: string | null;
  affectedPageIds: string[];
  source: string;
  action: string;
  summary: string;
  timestamp: number;
}

export interface BlockRecordDto {
  id: string;
  parentId: string | null;
  spaceId: string;
  folderId: string | null;
  type: BlockType;
  content: BlockContent;
  style: BlockStyleConfig;
  rank: string;
  createdAt: number;
  updatedAt: number;
  isDeleted: boolean;
}

export interface WorkspaceTreeDto {
  dbPath: string;
  spaces: KnowledgeSpace[];
  folders: FolderNode[];
  blocks: BlockRecordDto[];
}

export interface UpsertBlockPayload {
  id: string;
  parentId: string | null;
  spaceId?: string;
  folderId?: string | null;
  type: BlockType;
  content: BlockContent;
  style: BlockStyleConfig;
  rank?: string;
  isDeleted?: boolean;
}

export interface MoveBlockPayload {
  id: string;
  parentId: string | null;
  prevRank?: string | null;
  nextRank?: string | null;
  newRank?: string | null;
}

export interface MoveBlockResultDto {
  id: string;
  parentId: string | null;
  rank: string;
  updatedAt: number;
}

export interface DeleteBlockPayload {
  id: string;
  isDeleted?: boolean;
  permanent?: boolean;
}

export interface SearchBlocksPayload {
  query: string;
  spaceId?: string | null;
  limit?: number;
}

export interface SemanticSearchBlocksPayload {
  query: string;
  spaceId?: string | null;
  limit?: number;
  mode?: SearchMode;
}

export interface CreateSpacePayload {
  name: string;
  badge?: string;
  accentGradient?: string;
  roleLabel?: string;
}

export interface CreateFolderPayload {
  spaceId: string;
  parentId?: string | null;
  name: string;
  icon?: string;
  accentColor?: string;
}

export interface UpdateFolderPayload {
  id: string;
  name?: string;
  icon?: string;
  accentColor?: string;
  parentId?: string | null;
}

export interface DeleteFolderPayload {
  id: string;
}

export interface MovePageToFolderPayload {
  pageId: string;
  folderId: string | null;
}

export interface EmptyTrashPayload {
  spaceId: string;
}

export interface ExportPageMarkdownDto {
  pageId: string;
  title: string;
  markdown: string;
}

export interface ImportMarkdownPagePayload {
  spaceId: string;
  folderId?: string | null;
  title: string;
  markdownContent: string;
  icon?: string;
}

export interface ImportMarkdownPageResultDto {
  pageId: string;
  title: string;
  createdBlocks: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Synchronizes the native macOS NSWindow appearance so NSVisualEffectMaterial::Sidebar
 * switches cleanly between light and dark vibrancy alongside CSS tokens.
 */
export async function syncNativeWindowTheme(theme: ThemeMode): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await getCurrentWindow().setTheme(theme);
  } catch {
    // Gracefully ignore if window theme permission is unavailable in non-macOS environments
  }
}

export async function toggleNativeWindowMaximize(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  try {
    await getCurrentWindow().toggleMaximize();
  } catch {
    // Ignore outside desktop shell
  }
}

export async function fetchRuntimeInfo(): Promise<RuntimeInfo | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    return await invoke<RuntimeInfo>("get_runtime_info");
  } catch {
    return null;
  }
}

export async function invokeGetWorkspaceTree(): Promise<WorkspaceTreeDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<WorkspaceTreeDto>("get_workspace_tree");
}

export async function invokeGetPageBlocks(
  pageId: string
): Promise<BlockRecordDto[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<BlockRecordDto[]>("get_page_blocks", { pageId });
}

export async function invokeUpsertBlock(
  input: UpsertBlockPayload
): Promise<BlockRecordDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<BlockRecordDto>("upsert_block", { input });
}

export async function invokeDeleteBlock(
  input: DeleteBlockPayload
): Promise<number | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<number>("delete_block", { input });
}

export async function invokeMoveBlock(
  input: MoveBlockPayload
): Promise<MoveBlockResultDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<MoveBlockResultDto>("move_block", { input });
}

export async function invokeSearchBlocks(
  input: SearchBlocksPayload
): Promise<SearchBlocksResult | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<SearchBlocksResult>("search_blocks", { input });
}

export async function invokeSemanticSearchBlocks(
  input: SemanticSearchBlocksPayload
): Promise<SemanticSearchResult | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<SemanticSearchResult>("semantic_search_blocks", { input });
}

export async function invokeGetVectorIndexStatus(): Promise<VectorIndexStatusDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<VectorIndexStatusDto>("get_vector_index_status");
}

export async function invokeReindexVectorEmbeddings(): Promise<VectorIndexStatusDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<VectorIndexStatusDto>("reindex_vector_embeddings");
}

export async function invokeGetAgentServerStatus(): Promise<AgentServerStatusDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    return await invoke<AgentServerStatusDto>("get_agent_server_status");
  } catch (err) {
    console.error("[XT Craft MCP] Failed to fetch Agent server status:", err);
    return null;
  }
}

export async function invokeUpdateAgentAuthConfig(
  input: UpdateMcpAuthPayload
): Promise<AgentServerStatusDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<AgentServerStatusDto>("update_agent_auth_config", { input });
}

export async function invokeCreateSpace(
  input: CreateSpacePayload
): Promise<KnowledgeSpace | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<KnowledgeSpace>("create_space", { input });
}

export async function invokeCreateFolder(
  input: CreateFolderPayload
): Promise<FolderNode | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<FolderNode>("create_folder", { input });
}

export async function invokeUpdateFolder(
  input: UpdateFolderPayload
): Promise<FolderNode | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<FolderNode>("update_folder", { input });
}

export async function invokeDeleteFolder(
  input: DeleteFolderPayload
): Promise<number | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<number>("delete_folder", { input });
}

export async function invokeMovePageToFolder(
  input: MovePageToFolderPayload
): Promise<BlockRecordDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<BlockRecordDto>("move_page_to_folder", { input });
}

export async function invokeEmptyTrash(
  input: EmptyTrashPayload
): Promise<number | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<number>("empty_trash", { input });
}

export async function invokeExportPageMarkdown(
  pageId: string
): Promise<ExportPageMarkdownDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<ExportPageMarkdownDto>("export_page_markdown", { pageId });
}

export async function invokeImportMarkdownPage(
  input: ImportMarkdownPagePayload
): Promise<ImportMarkdownPageResultDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<ImportMarkdownPageResultDto>("import_markdown_page", { input });
}

/**
 * Subscribes to Tauri backend `db:blocks-changed` broadcasts emitted whenever an external Agent
 * creates or appends blocks via MCP / HTTP API.
 */
export async function subscribeBlocksChangedEvent(
  onChanged: (payload: BlocksChangedEventPayload) => void
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return listen<BlocksChangedEventPayload>("db:blocks-changed", (event) => {
    onChanged(event.payload);
  });
}

export async function listenMenuAction(
  onAction: (payload: MenuActionEventPayload) => void
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return listen<MenuActionEventPayload>("menu:action", (event) => {
    onAction(event.payload);
  });
}

export async function invokeGetAppSettings(): Promise<AppSettingsDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<AppSettingsDto>("get_app_settings");
}

export async function invokeUpdateAppSettings(
  settings: AppSettingsDto
): Promise<AppSettingsDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<AppSettingsDto>("update_app_settings", { settings });
}

export async function invokeGetBacklinks(
  blockId: string
): Promise<BacklinkDto[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<BacklinkDto[]>("get_backlinks", { blockId });
}

export async function invokeListAllTasks(
  spaceId: string
): Promise<TaskItemDto[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<TaskItemDto[]>("list_all_tasks", { spaceId });
}

export async function invokeListAllTags(
  spaceId: string
): Promise<TagSummaryDto[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<TagSummaryDto[]>("list_all_tags", { spaceId });
}

export async function invokeListTemplates(
  spaceId?: string | null
): Promise<TemplateDto[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<TemplateDto[]>("list_templates", {
    spaceId: spaceId ?? null,
  });
}

export async function invokeCreateTemplate(
  payload: CreateTemplateRequest
): Promise<TemplateDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<TemplateDto>("create_template", { payload });
}

export async function invokeDeleteTemplate(id: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await invoke<void>("delete_template", { id });
}

export async function invokeCreatePageFromTemplate(input: {
  templateId: string;
  spaceId: string;
  folderId?: string | null;
  title?: string | null;
}): Promise<BlockRecordDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<BlockRecordDto>("create_page_from_template", {
    templateId: input.templateId,
    spaceId: input.spaceId,
    folderId: input.folderId ?? null,
    title: input.title ?? null,
  });
}

export async function invokeSaveLocalAsset(input: {
  spaceId: string;
  filename: string;
  mimeType: string;
  base64Data: string;
}): Promise<AssetDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<AssetDto>("save_local_asset", {
    spaceId: input.spaceId,
    filename: input.filename,
    mimeType: input.mimeType,
    base64Data: input.base64Data,
  });
}

export async function invokeReadLocalAsset(
  assetId: string
): Promise<AssetDataDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<AssetDataDto>("read_local_asset", { assetId });
}

export async function invokeExportPageHtml(
  pageId: string
): Promise<ExportPayloadDto | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<ExportPayloadDto>("export_page_html", { pageId });
}

export async function invokeExportPageTextBundle(
  pageId: string,
  targetDir: string
): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return invoke<string>("export_page_textbundle", { pageId, targetDir });
}
