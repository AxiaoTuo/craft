use std::collections::HashMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

fn deserialize_optional_nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceRecord {
    pub id: String,
    pub name: String,
    pub badge: String,
    pub accent_gradient: String,
    pub role_label: String,
    pub rank: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderRecord {
    pub id: String,
    pub space_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub icon: String,
    pub accent_color: String,
    pub rank: String,
}

/// Canonical unified Block row matching `blocks` SQLite table in `docs/craft_clone_spec.md`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockRecordDto {
    pub id: String,
    pub parent_id: Option<String>,
    pub space_id: String,
    pub folder_id: Option<String>,
    #[serde(rename = "type")]
    pub block_type: String,
    pub content: Value,
    pub style: Value,
    pub rank: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub is_deleted: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTreeDto {
    pub db_path: String,
    pub spaces: Vec<SpaceRecord>,
    pub folders: Vec<FolderRecord>,
    pub blocks: Vec<BlockRecordDto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertBlockInput {
    pub id: String,
    pub parent_id: Option<String>,
    pub space_id: Option<String>,
    pub folder_id: Option<String>,
    #[serde(rename = "type")]
    pub block_type: String,
    pub content: Value,
    pub style: Value,
    pub rank: Option<String>,
    pub is_deleted: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveBlockInput {
    pub id: String,
    pub parent_id: Option<String>,
    pub prev_rank: Option<String>,
    pub next_rank: Option<String>,
    pub new_rank: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveBlockResult {
    pub id: String,
    pub parent_id: Option<String>,
    pub rank: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteBlockInput {
    pub id: String,
    /// When `Some(false)`, restores a soft-deleted block subtree from Trash.
    pub is_deleted: Option<bool>,
    /// When `Some(true)`, permanently removes the block subtree from SQLite.
    pub permanent: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBlocksInput {
    pub query: String,
    pub space_id: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    pub block_id: String,
    pub page_id: String,
    pub block_type: String,
    pub space_id: String,
    pub page_title: String,
    pub page_icon: String,
    pub breadcrumb: Vec<String>,
    pub title: String,
    pub snippet: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBlocksResponse {
    pub hits: Vec<SearchHitDto>,
    pub elapsed_ms: f64,
    pub total_indexed: usize,
}

// ============================================================================
// Local Vector RAG (SQLite Embeddings + Hybrid FTS5/Vector RRF Search) DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorIndexStatusDto {
    pub total_active_blocks: usize,
    pub indexed_vectors: usize,
    pub dimensions: usize,
    pub model_name: String,
    pub coverage_percent: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchInput {
    pub query: String,
    pub space_id: Option<String>,
    pub limit: Option<usize>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchHitDto {
    pub block_id: String,
    pub page_id: String,
    pub block_type: String,
    pub space_id: String,
    pub page_title: String,
    pub page_icon: String,
    pub breadcrumb: Vec<String>,
    pub title: String,
    pub snippet: String,
    pub updated_at: i64,
    pub score: f64,
    pub match_source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchResponse {
    pub hits: Vec<SemanticSearchHitDto>,
    pub elapsed_ms: f64,
    pub total_indexed: usize,
    pub indexed_vectors: usize,
    pub mode: String,
}

// ============================================================================
// Workspace Organization, Trash & Markdown Export/Import IPC Models
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSpaceInput {
    pub name: String,
    pub badge: Option<String>,
    pub accent_gradient: Option<String>,
    pub role_label: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFolderInput {
    pub space_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub icon: Option<String>,
    pub accent_color: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFolderInput {
    pub id: String,
    pub name: Option<String>,
    pub icon: Option<String>,
    pub accent_color: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub parent_id: Option<Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFolderInput {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovePageToFolderInput {
    pub page_id: String,
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmptyTrashInput {
    pub space_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPageMarkdownDto {
    pub page_id: String,
    pub title: String,
    pub markdown: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMarkdownPageInput {
    pub space_id: String,
    pub folder_id: Option<String>,
    pub title: String,
    pub markdown_content: String,
    pub icon: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMarkdownPageResult {
    pub page_id: String,
    pub title: String,
    pub created_blocks: usize,
}

// ============================================================================
// Phase 4: Agent-Native Local MCP Server / HTTP API & Live Sync Models
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub port: u16,
    pub api_token: String,
    pub auth_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentServerStatusDto {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub base_url: String,
    pub mcp_streamable_url: String,
    pub mcp_sse_url: String,
    pub rest_base_url: String,
    pub auth_enabled: bool,
    pub api_token: String,
    pub config_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMcpAuthInput {
    pub auth_enabled: Option<bool>,
    pub api_token: Option<String>,
    pub rotate_token: Option<bool>,
}

/// Broadcast over Tauri Event `db:blocks-changed` whenever an external Agent mutates SQLite.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlocksChangedEventPayload {
    /// `None` when a root-level page is created/modified in the workspace tree;
    /// `Some(id)` when blocks inside a specific Page or Card container changed.
    pub parent_id: Option<String>,
    pub affected_page_ids: Vec<String>,
    pub source: String,
    pub action: String,
    pub summary: String,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SearchKnowledgeArgs {
    pub query: String,
    pub limit: Option<usize>,
    #[serde(alias = "spaceId")]
    pub space_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSearchHit {
    pub block_id: String,
    pub page_id: String,
    pub block_type: String,
    pub space_id: String,
    pub page_title: String,
    pub page_icon: String,
    pub breadcrumb: Vec<String>,
    pub title: String,
    pub snippet: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchKnowledgeOutput {
    pub query: String,
    pub elapsed_ms: f64,
    pub total_indexed: usize,
    pub hits: Vec<AgentSearchHit>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GetPageMarkdownArgs {
    #[serde(alias = "pageId")]
    pub page_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct GetPageMarkdownOutput {
    pub page_id: String,
    pub parent_id: Option<String>,
    pub space_id: String,
    pub folder_id: Option<String>,
    pub container_type: String,
    pub title: String,
    pub subtitle: String,
    pub icon: String,
    pub block_count: usize,
    pub updated_at: i64,
    pub markdown: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreatePageArgs {
    #[serde(default, alias = "parentId")]
    pub parent_id: Option<String>,
    pub title: String,
    #[serde(default, alias = "markdownContent")]
    pub markdown_content: String,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default, alias = "spaceId")]
    pub space_id: Option<String>,
    #[serde(default, alias = "folderId")]
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CreatePageOutput {
    pub page_id: String,
    pub parent_id: Option<String>,
    pub container_type: String,
    pub space_id: String,
    pub folder_id: Option<String>,
    pub title: String,
    pub created_blocks: usize,
    pub block_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AppendToPageArgs {
    #[serde(alias = "pageId")]
    pub page_id: String,
    #[serde(alias = "markdownContent")]
    pub markdown_content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppendToPageOutput {
    pub page_id: String,
    pub page_title: String,
    pub appended_blocks: usize,
    pub block_ids: Vec<String>,
    pub created_daily_note: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentPageSummary {
    pub page_id: String,
    pub parent_id: Option<String>,
    pub space_id: String,
    pub folder_id: Option<String>,
    pub container_type: String,
    pub title: String,
    pub subtitle: String,
    pub icon: String,
    pub daily_date: Option<String>,
    pub starred: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct ListWorkspaceStructureArgs {
    #[serde(default, alias = "spaceId")]
    pub space_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentFolderNode {
    pub id: String,
    pub space_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub icon: String,
    pub accent_color: String,
    pub rank: String,
    pub page_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentPageTreeNode {
    pub page_id: String,
    pub parent_id: Option<String>,
    pub space_id: String,
    pub folder_id: Option<String>,
    pub container_type: String,
    pub title: String,
    pub subtitle: String,
    pub icon: String,
    pub daily_date: Option<String>,
    pub starred: bool,
    pub block_count: usize,
    pub updated_at: i64,
    pub children: Vec<AgentPageTreeNode>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSpaceNode {
    pub id: String,
    pub name: String,
    pub badge: String,
    pub accent_gradient: String,
    pub role_label: String,
    pub rank: String,
    pub folders: Vec<AgentFolderNode>,
    pub root_pages: Vec<AgentPageTreeNode>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ListWorkspaceStructureOutput {
    pub filter_space_id: Option<String>,
    pub spaces: Vec<AgentSpaceNode>,
    pub folders: Vec<AgentFolderNode>,
    pub pages: Vec<AgentPageSummary>,
    pub total_spaces: usize,
    pub total_folders: usize,
    pub total_pages: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdatePageMarkdownArgs {
    #[serde(alias = "pageId")]
    pub page_id: String,
    #[serde(alias = "markdownContent")]
    pub markdown_content: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub subtitle: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdatePageMarkdownOutput {
    pub page_id: String,
    pub parent_id: Option<String>,
    pub container_type: String,
    pub space_id: String,
    pub title: String,
    pub subtitle: String,
    pub replaced_blocks: usize,
    pub created_blocks: usize,
    pub block_ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DeletePageOrBlockArgs {
    #[serde(alias = "blockId", alias = "pageId", alias = "page_id", alias = "block_id")]
    pub id: String,
    #[serde(default)]
    pub restore: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeletePageOrBlockOutput {
    pub id: String,
    pub parent_id: Option<String>,
    pub block_type: String,
    pub title: String,
    pub restored: bool,
    pub affected_blocks: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AgentCreateFolderArgs {
    pub name: String,
    #[serde(default, alias = "spaceId")]
    pub space_id: Option<String>,
    #[serde(default, alias = "parentId")]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default, alias = "accentColor")]
    pub accent_color: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentCreateFolderOutput {
    pub id: String,
    pub space_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub icon: String,
    pub accent_color: String,
    pub rank: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SemanticSearchKnowledgeArgs {
    pub query: String,
    pub limit: Option<usize>,
    #[serde(default, alias = "spaceId")]
    pub space_id: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSemanticSearchHit {
    pub block_id: String,
    pub page_id: String,
    pub block_type: String,
    pub space_id: String,
    pub page_title: String,
    pub page_icon: String,
    pub breadcrumb: Vec<String>,
    pub title: String,
    pub snippet: String,
    pub updated_at: i64,
    pub score: f64,
    pub match_source: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SemanticSearchKnowledgeOutput {
    pub query: String,
    pub mode: String,
    pub elapsed_ms: f64,
    pub total_indexed: usize,
    pub indexed_vectors: usize,
    pub model_name: String,
    pub dimensions: usize,
    pub hits: Vec<AgentSemanticSearchHit>,
}

// ============================================================================
// Milestone M2: Settings, Backlinks, Templates, Tasks/Tags, Assets & Export DTOs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettingsDto {
    pub theme: String,
    pub accent_color: String,
    pub is_sidebar_open: bool,
    pub is_inspector_open: bool,
    pub expanded_folder_ids: HashMap<String, bool>,
    pub default_font: String,
    pub default_page_width: String,
    pub completed_task_style: String,
    pub show_shortcut_hints: bool,
    pub daily_note_template_id: Option<String>,
    pub block_spacing: String,
    pub updated_at: i64,
}

impl Default for AppSettingsDto {
    fn default() -> Self {
        let mut expanded = HashMap::new();
        expanded.insert("folder-architecture".to_string(), true);
        expanded.insert("folder-design-system".to_string(), true);
        expanded.insert("folder-reading".to_string(), true);
        expanded.insert("folder-mcp".to_string(), true);

        Self {
            theme: "light".to_string(),
            accent_color: "#0087FF".to_string(),
            is_sidebar_open: true,
            is_inspector_open: true,
            expanded_folder_ids: expanded,
            default_font: "sans".to_string(),
            default_page_width: "standard".to_string(),
            completed_task_style: "strikethrough".to_string(),
            show_shortcut_hints: true,
            daily_note_template_id: None,
            block_spacing: "classic".to_string(),
            updated_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacklinkDto {
    pub id: String,
    pub source_block_id: String,
    pub source_page_id: String,
    pub source_page_title: String,
    pub source_page_icon: String,
    pub target_block_id: String,
    pub link_type: String,
    pub label: String,
    pub snippet: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItemDto {
    pub block_id: String,
    pub page_id: String,
    pub page_title: String,
    pub page_icon: String,
    pub folder_id: Option<String>,
    pub space_id: String,
    pub text: String,
    pub todo_state: String,
    pub schedule_date: Option<String>,
    pub deadline_date: Option<String>,
    pub completed_at: Option<i64>,
    pub rank: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagOccurrenceDto {
    pub block_id: String,
    pub page_id: String,
    pub page_title: String,
    pub page_icon: String,
    pub snippet: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagSummaryDto {
    pub tag: String,
    pub parent_tag: Option<String>,
    pub count: usize,
    pub occurrences: Vec<TagOccurrenceDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDto {
    pub id: String,
    pub space_id: Option<String>,
    pub name: String,
    pub category: String,
    pub icon: String,
    pub description: String,
    pub content_markdown: String,
    pub is_builtin: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTemplateRequest {
    pub space_id: Option<String>,
    pub name: String,
    pub category: Option<String>,
    pub icon: Option<String>,
    pub description: Option<String>,
    pub content_markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDto {
    pub id: String,
    pub space_id: String,
    pub filename: String,
    pub mime_type: String,
    pub byte_size: i64,
    pub rel_path: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetDataDto {
    pub id: String,
    pub space_id: String,
    pub filename: String,
    pub mime_type: String,
    pub byte_size: i64,
    pub rel_path: String,
    pub created_at: i64,
    pub base64_data: String,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPayloadDto {
    pub page_id: String,
    pub title: String,
    pub filename: String,
    pub mime_type: String,
    pub content: String,
}
