use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::{DateTime, Datelike, Local, NaiveDate, Weekday};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::markdown::{
    is_safe_css_color, parse_markdown_to_blocks, render_page_to_html,
    rewrite_markdown_for_textbundle, serialize_page_to_markdown, ParsedBlockSpec,
};
use crate::models::{
    AgentCreateFolderArgs, AgentCreateFolderOutput, AgentFolderNode, AgentPageSummary,
    AgentPageTreeNode, AgentSearchHit, AgentSemanticSearchHit, AgentSpaceNode, AppSettingsDto,
    AppendToPageArgs, AppendToPageOutput, AssetDataDto, AssetDto, BacklinkDto, BlockRecordDto,
    BlocksChangedEventPayload, CreateFolderInput, CreatePageArgs, CreatePageOutput,
    CreateSpaceInput, CreateTemplateRequest, DeleteBlockInput, DeleteFolderInput,
    DeletePageOrBlockArgs, DeletePageOrBlockOutput, EmptyTrashInput, ExportPageMarkdownDto,
    ExportPayloadDto, FolderRecord, GetPageMarkdownArgs, GetPageMarkdownOutput,
    ImportMarkdownPageInput, ImportMarkdownPageResult, ListWorkspaceStructureArgs,
    ListWorkspaceStructureOutput, MoveBlockInput, MoveBlockResult, MovePageToFolderInput,
    SearchBlocksInput, SearchBlocksResponse, SearchHitDto, SearchKnowledgeArgs,
    SearchKnowledgeOutput, SemanticSearchHitDto, SemanticSearchInput,
    SemanticSearchKnowledgeArgs, SemanticSearchKnowledgeOutput, SemanticSearchResponse,
    SpaceRecord, TagOccurrenceDto, TagSummaryDto, TaskItemDto, TemplateDto, UpdateFolderInput,
    UpdatePageMarkdownArgs, UpdatePageMarkdownOutput, UpsertBlockInput, VectorIndexStatusDto,
    WorkspaceTreeDto,
};
use crate::rank::generate_rank_between;
use crate::seed::seed_initial_workspace_if_empty;
use crate::vector::{
    content_hash, cosine_similarity, decode_f32_le, embed_document, embed_query, encode_f32_le,
    extract_block_index_text, VECTOR_DIM, VECTOR_MODEL,
};

#[derive(Clone)]
pub struct DbState {
    pub conn: Arc<Mutex<Connection>>,
    pub db_path: String,
    pub assets_dir: PathBuf,
}

const SCHEMA_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS spaces (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    badge TEXT NOT NULL,
    accent_gradient TEXT NOT NULL,
    role_label TEXT NOT NULL,
    rank TEXT NOT NULL DEFAULT 'a1'
);

CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY NOT NULL,
    space_id TEXT NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    icon TEXT NOT NULL,
    accent_color TEXT NOT NULL,
    rank TEXT NOT NULL DEFAULT 'a1'
);

CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY NOT NULL,
    parent_id TEXT,
    space_id TEXT NOT NULL DEFAULT 'space-personal',
    folder_id TEXT,
    type TEXT NOT NULL,
    content_json TEXT NOT NULL DEFAULT '{}',
    style_json TEXT NOT NULL DEFAULT '{}',
    rank TEXT NOT NULL DEFAULT 'a1',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    is_deleted INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_blocks_parent_rank
    ON blocks(parent_id, is_deleted, rank);

CREATE INDEX IF NOT EXISTS idx_blocks_space_type
    ON blocks(space_id, type, is_deleted);

CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
    block_id UNINDEXED,
    title,
    body,
    tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_blocks_ai
AFTER INSERT ON blocks
WHEN NEW.is_deleted = 0
BEGIN
    INSERT INTO blocks_fts(rowid, block_id, title, body)
    VALUES (
        NEW.rowid,
        NEW.id,
        COALESCE(json_extract(NEW.content_json, '$.title'), json_extract(NEW.content_json, '$.text'), ''),
        TRIM(
            COALESCE(json_extract(NEW.content_json, '$.text'), '') || ' ' ||
            COALESCE(json_extract(NEW.content_json, '$.subtitle'), '') || ' ' ||
            COALESCE(json_extract(NEW.content_json, '$.secondaryText'), '') || ' ' ||
            COALESCE(json_extract(NEW.content_json, '$.imageCaption'), '')
        )
    );
END;

CREATE TRIGGER IF NOT EXISTS trg_blocks_au
AFTER UPDATE ON blocks
BEGIN
    DELETE FROM blocks_fts WHERE rowid = OLD.rowid;
    INSERT INTO blocks_fts(rowid, block_id, title, body)
    SELECT
        NEW.rowid,
        NEW.id,
        COALESCE(json_extract(NEW.content_json, '$.title'), json_extract(NEW.content_json, '$.text'), ''),
        TRIM(
            COALESCE(json_extract(NEW.content_json, '$.text'), '') || ' ' ||
            COALESCE(json_extract(NEW.content_json, '$.subtitle'), '') || ' ' ||
            COALESCE(json_extract(NEW.content_json, '$.secondaryText'), '') || ' ' ||
            COALESCE(json_extract(NEW.content_json, '$.imageCaption'), '')
        )
    WHERE NEW.is_deleted = 0;
END;

CREATE TRIGGER IF NOT EXISTS trg_blocks_ad
AFTER DELETE ON blocks
BEGIN
    DELETE FROM blocks_fts WHERE rowid = OLD.rowid;
END;

CREATE TABLE IF NOT EXISTS block_embeddings (
    block_id TEXT PRIMARY KEY NOT NULL,
    model TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vector BLOB NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_block_embeddings_model_dim
    ON block_embeddings(model, dim);

CREATE TRIGGER IF NOT EXISTS trg_blocks_ad_embed
AFTER DELETE ON blocks
BEGIN
    DELETE FROM block_embeddings WHERE block_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS block_links (
    id TEXT PRIMARY KEY NOT NULL,
    source_block_id TEXT NOT NULL,
    source_page_id TEXT NOT NULL,
    target_block_id TEXT NOT NULL,
    link_type TEXT NOT NULL,
    label TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_block_links_target
    ON block_links(target_block_id);
CREATE INDEX IF NOT EXISTS idx_block_links_source_page
    ON block_links(source_page_id);
CREATE INDEX IF NOT EXISTS idx_block_links_source_block
    ON block_links(source_block_id);

CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY NOT NULL,
    space_id TEXT,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    icon TEXT NOT NULL,
    description TEXT NOT NULL,
    content_markdown TEXT NOT NULL,
    is_builtin INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY NOT NULL,
    space_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    rel_path TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
"#;

pub fn init_database(db_file_path: &Path) -> Result<DbState, String> {
    let base_dir = db_file_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if db_file_path.parent().filter(|p| !p.as_os_str().is_empty()).is_some() {
        std::fs::create_dir_all(base_dir)
            .map_err(|e| format!("Failed to create app data directory {}: {e}", base_dir.display()))?;
    }
    let assets_dir = base_dir.join("assets");
    std::fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Failed to create assets directory {}: {e}", assets_dir.display()))?;

    let mut conn = Connection::open(db_file_path)
        .map_err(|e| format!("Failed to open SQLite database {}: {e}", db_file_path.display()))?;

    conn.execute_batch(SCHEMA_SQL)
        .map_err(|e| format!("Failed to initialize SQLite schema & FTS5 triggers: {e}"))?;

    seed_initial_workspace_if_empty(&mut conn)
        .map_err(|e| format!("Failed to seed initial Craft workspace: {e}"))?;

    seed_builtin_templates_if_missing(&conn)
        .map_err(|e| format!("Failed to seed builtin templates: {e}"))?;

    backfill_missing_embeddings(&conn)
        .map_err(|e| format!("Failed to backfill SQLite vector embeddings: {e}"))?;

    backfill_block_links_if_empty(&conn)
        .map_err(|e| format!("Failed to backfill SQLite block links: {e}"))?;

    Ok(DbState {
        conn: Arc::new(Mutex::new(conn)),
        db_path: db_file_path.to_string_lossy().into_owned(),
        assets_dir,
    })
}

fn parse_json_or_empty(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| serde_json::json!({}))
}

fn row_to_block_dto(row: &rusqlite::Row<'_>) -> rusqlite::Result<BlockRecordDto> {
    let content_raw: String = row.get(5)?;
    let style_raw: String = row.get(6)?;
    let is_deleted_int: i64 = row.get(10)?;
    Ok(BlockRecordDto {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        space_id: row.get(2)?,
        folder_id: row.get(3)?,
        block_type: row.get(4)?,
        content: parse_json_or_empty(&content_raw),
        style: parse_json_or_empty(&style_raw),
        rank: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        is_deleted: is_deleted_int != 0,
    })
}

pub fn query_workspace_tree(conn: &Connection, db_path: &str) -> Result<WorkspaceTreeDto, String> {
    let mut space_stmt = conn
        .prepare(
            "SELECT id, name, badge, accent_gradient, role_label, rank
             FROM spaces ORDER BY rank ASC",
        )
        .map_err(|e| e.to_string())?;

    let spaces = space_stmt
        .query_map([], |row| {
            Ok(SpaceRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                badge: row.get(2)?,
                accent_gradient: row.get(3)?,
                role_label: row.get(4)?,
                rank: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let mut folder_stmt = conn
        .prepare(
            "SELECT id, space_id, parent_id, name, icon, accent_color, rank
             FROM folders ORDER BY rank ASC",
        )
        .map_err(|e| e.to_string())?;

    let folders = folder_stmt
        .query_map([], |row| {
            Ok(FolderRecord {
                id: row.get(0)?,
                space_id: row.get(1)?,
                parent_id: row.get(2)?,
                name: row.get(3)?,
                icon: row.get(4)?,
                accent_color: row.get(5)?,
                rank: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    // Return all non-deleted blocks PLUS all descendant subtrees of trashed pages/cards
    // (while still excluding individually deleted non-container blocks inside active pages).
    let mut block_stmt = conn
        .prepare(
            "WITH RECURSIVE trashed_container_tree(id) AS (
                SELECT id FROM blocks WHERE is_deleted = 1 AND type IN ('page', 'card')
                UNION
                SELECT b.id FROM blocks b JOIN trashed_container_tree t ON b.parent_id = t.id
             )
             SELECT id, parent_id, space_id, folder_id, type,
                    content_json, style_json, rank, created_at, updated_at, is_deleted
             FROM blocks
             WHERE is_deleted = 0 OR id IN (SELECT id FROM trashed_container_tree)
             ORDER BY rank ASC, created_at ASC",
        )
        .map_err(|e| e.to_string())?;

    let blocks = block_stmt
        .query_map([], row_to_block_dto)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    Ok(WorkspaceTreeDto {
        db_path: db_path.to_string(),
        spaces,
        folders,
        blocks,
    })
}

pub fn query_page_blocks(conn: &Connection, page_id: &str) -> Result<Vec<BlockRecordDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, space_id, folder_id, type,
                    content_json, style_json, rank, created_at, updated_at, is_deleted
             FROM blocks
             WHERE parent_id = ?1 AND is_deleted = 0
             ORDER BY rank ASC, created_at ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![page_id], row_to_block_dto)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    Ok(rows)
}

pub fn is_block_or_ancestor_trashed(conn: &Connection, block_id: &str) -> Result<bool, String> {
    let mut cursor = Some(block_id.to_string());
    let mut visited = HashSet::new();
    for _ in 0..128 {
        let Some(id) = cursor else {
            return Ok(false);
        };
        if !visited.insert(id.clone()) {
            return Err(format!("Cycle detected in block ancestor chain at '{id}'"));
        }
        let row: Option<(Option<String>, i64)> = conn
            .query_row(
                "SELECT parent_id, is_deleted FROM blocks WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((next_parent, is_deleted)) = row else {
            return Ok(false);
        };
        if is_deleted != 0 {
            return Ok(true);
        }
        cursor = next_parent;
    }
    Err("Block ancestor chain exceeded maximum depth (128)".to_string())
}

fn is_valid_block_type(block_type: &str) -> bool {
    matches!(
        block_type,
        "page"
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
            | "pagebreak"
    )
}

fn validate_target_parent_for_block(
    conn: &Connection,
    block_id: &str,
    target_parent_id: &str,
    trashed_error: &str,
) -> Result<(), String> {
    if target_parent_id == block_id {
        return Err("Cannot move or nest a block into itself".to_string());
    }
    let mut cursor = Some(target_parent_id.to_string());
    let mut visited = HashSet::new();
    for step in 0..128 {
        let Some(cur_id) = cursor else {
            return Ok(());
        };
        if !visited.insert(cur_id.clone()) {
            return Err(format!("Cycle detected in target parent chain at '{cur_id}'"));
        }
        let row: Option<(Option<String>, i64)> = conn
            .query_row(
                "SELECT parent_id, is_deleted FROM blocks WHERE id = ?1",
                params![cur_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((next_parent, is_deleted)) = row else {
            if step == 0 {
                return Err(format!("Target parent block '{target_parent_id}' not found"));
            }
            return Ok(());
        };
        if is_deleted != 0 {
            return Err(trashed_error.to_string());
        }
        if next_parent.as_deref() == Some(block_id) {
            return Err("Cannot move a block into one of its own descendants".to_string());
        }
        cursor = next_parent;
    }
    Err("Target parent ancestor chain exceeded maximum depth (128)".to_string())
}

pub fn upsert_block_record(
    conn: &Connection,
    input: UpsertBlockInput,
) -> Result<BlockRecordDto, String> {
    let clean_id = input.id.trim().to_string();
    if clean_id.is_empty() {
        return Err("Block id must not be empty".to_string());
    }
    if !is_valid_block_type(&input.block_type) {
        return Err(format!("Unsupported block type '{}'", input.block_type));
    }

    let now_ms = chrono::Utc::now().timestamp_millis();

    // Inherit space_id / existing rank when omitted
    let existing: Option<(Option<String>, String, Option<String>, String, i64, i64)> = conn
        .query_row(
            "SELECT parent_id, space_id, folder_id, rank, created_at, is_deleted
             FROM blocks WHERE id = ?1",
            params![clean_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some((_, _, _, _, _, existing_deleted)) = existing {
        if existing_deleted != 0 {
            return Err("Cannot edit a trashed block or page; restore it from Trash first".to_string());
        }
    }

    let resolved_parent_id = match input.parent_id {
        Some(ref pid) => {
            let trimmed_pid = pid.trim();
            if trimmed_pid.is_empty() {
                return Err("parentId must not be empty".to_string());
            }
            validate_target_parent_for_block(
                conn,
                &clean_id,
                trimmed_pid,
                "Cannot insert or update blocks inside a trashed page",
            )?;
            Some(trimmed_pid.to_string())
        }
        None => {
            if input.block_type != "page" {
                return Err("Non-page blocks require a valid parentId".to_string());
            }
            None
        }
    };

    let resolved_space_id = if let Some(sp) = input.space_id.clone().filter(|s| !s.is_empty()) {
        sp
    } else if let Some((_, ref existing_sp, _, _, _, _)) = existing {
        existing_sp.clone()
    } else if let Some(ref pid) = resolved_parent_id {
        conn.query_row(
            "SELECT space_id FROM blocks WHERE id = ?1",
            params![pid],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| "space-personal".to_string())
    } else {
        "space-personal".to_string()
    };

    let resolved_rank = if let Some(rk) = input.rank.clone().filter(|s| !s.is_empty()) {
        rk
    } else if let Some((_, _, _, ref existing_rk, _, _)) = existing {
        existing_rk.clone()
    } else {
        // Place after the current last sibling under `parent_id`
        let last_sibling_rank: Option<String> = match resolved_parent_id {
            Some(ref pid) => conn
                .query_row(
                    "SELECT rank FROM blocks WHERE parent_id = ?1 AND is_deleted = 0 ORDER BY rank DESC LIMIT 1",
                    params![pid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?,
            None => conn
                .query_row(
                    "SELECT rank FROM blocks WHERE parent_id IS NULL AND is_deleted = 0 ORDER BY rank DESC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?,
        };
        generate_rank_between(last_sibling_rank.as_deref(), None)
    };

    let resolved_folder_id = if input.folder_id.is_some() {
        input.folder_id.clone()
    } else if let Some((_, _, ref existing_fid, _, _, _)) = existing {
        existing_fid.clone()
    } else {
        None
    };

    let resolved_deleted: i64 = match input.is_deleted {
        Some(flag) => i64::from(flag),
        None => existing.as_ref().map(|e| e.5).unwrap_or(0),
    };

    let created_at = existing.as_ref().map(|e| e.4).unwrap_or(now_ms);
    let content_str = serde_json::to_string(&input.content).map_err(|e| e.to_string())?;
    let style_str = serde_json::to_string(&input.style).map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT INTO blocks (
            id, parent_id, space_id, folder_id, type,
            content_json, style_json, rank, created_at, updated_at, is_deleted
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
        ON CONFLICT(id) DO UPDATE SET
            parent_id = excluded.parent_id,
            space_id = excluded.space_id,
            folder_id = excluded.folder_id,
            type = excluded.type,
            content_json = excluded.content_json,
            style_json = excluded.style_json,
            rank = excluded.rank,
            updated_at = excluded.updated_at,
            is_deleted = excluded.is_deleted",
        params![
            clean_id,
            resolved_parent_id,
            resolved_space_id,
            resolved_folder_id,
            input.block_type,
            content_str,
            style_str,
            resolved_rank,
            created_at,
            now_ms,
            resolved_deleted
        ],
    )
    .map_err(|e| e.to_string())?;

    sync_block_embedding(
        conn,
        &clean_id,
        &input.content,
        resolved_deleted != 0,
        now_ms,
    )?;

    sync_block_links_for_block(
        conn,
        &clean_id,
        &input.block_type,
        resolved_parent_id.as_deref(),
        &resolved_space_id,
        &input.content,
        resolved_deleted != 0,
        now_ms,
    )?;

    conn.query_row(
        "SELECT id, parent_id, space_id, folder_id, type,
                content_json, style_json, rank, created_at, updated_at, is_deleted
         FROM blocks WHERE id = ?1",
        params![clean_id],
        row_to_block_dto,
    )
    .map_err(|e| e.to_string())
}

/// O(1) single-row Fractional Indexing update (`UPDATE blocks SET parent_id = ?, rank = ?, updated_at = ? WHERE id = ?`).
pub fn move_block_record(conn: &Connection, input: MoveBlockInput) -> Result<MoveBlockResult, String> {
    let clean_id = input.id.trim().to_string();
    if clean_id.is_empty() {
        return Err("Block id must not be empty".to_string());
    }

    let moving_block: Option<(String, i64)> = conn
        .query_row(
            "SELECT type, is_deleted FROM blocks WHERE id = ?1",
            params![clean_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((moving_block_type, moving_deleted)) = moving_block else {
        return Err(format!("Block '{clean_id}' not found for move_block"));
    };
    if moving_deleted != 0 || is_block_or_ancestor_trashed(conn, &clean_id)? {
        return Err("Cannot move a trashed block; restore it from Trash first".to_string());
    }

    let clean_parent_id = match input.parent_id {
        Some(ref raw_pid) => {
            let pid = raw_pid.trim();
            if pid.is_empty() {
                return Err("parentId must not be empty".to_string());
            }
            validate_target_parent_for_block(
                conn,
                &clean_id,
                pid,
                "Cannot move a block into a trashed page",
            )?;
            Some(pid.to_string())
        }
        None => {
            if moving_block_type != "page" {
                return Err("Non-page blocks require a valid parentId".to_string());
            }
            None
        }
    };

    let now_ms = chrono::Utc::now().timestamp_millis();
    let computed_rank = input
        .new_rank
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            generate_rank_between(input.prev_rank.as_deref(), input.next_rank.as_deref())
        });

    let affected = conn
        .execute(
            "UPDATE blocks
             SET parent_id = ?1, rank = ?2, updated_at = ?3
             WHERE id = ?4",
            params![clean_parent_id, computed_rank, now_ms, clean_id],
        )
        .map_err(|e| e.to_string())?;

    if affected == 0 {
        return Err(format!("Block '{clean_id}' not found for move_block"));
    }

    Ok(MoveBlockResult {
        id: clean_id,
        parent_id: clean_parent_id,
        rank: computed_rank,
        updated_at: now_ms,
    })
}

/// Soft-deletes (or restores / permanently removes) a block and all of its nested descendants via Recursive CTE.
pub fn delete_block_subtree(conn: &Connection, input: DeleteBlockInput) -> Result<usize, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();

    if input.permanent.unwrap_or(false) {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            DELETE FROM block_embeddings WHERE block_id IN (SELECT id FROM subtree)",
            params![input.id],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            DELETE FROM block_links
            WHERE source_block_id IN (SELECT id FROM subtree)
               OR target_block_id IN (SELECT id FROM subtree)",
            params![input.id],
        )
        .map_err(|e| e.to_string())?;

        let deleted = tx
            .execute(
                "WITH RECURSIVE subtree(id) AS (
                    SELECT ?1
                    UNION
                    SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
                )
                DELETE FROM blocks WHERE id IN (SELECT id FROM subtree)",
                params![input.id],
            )
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(deleted);
    }

    let flag = i64::from(input.is_deleted.unwrap_or(true));
    if flag == 0 {
        let parent_id: Option<String> = conn
            .query_row(
                "SELECT parent_id FROM blocks WHERE id = ?1",
                params![input.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        if let Some(ref pid) = parent_id {
            if is_block_or_ancestor_trashed(conn, pid)? {
                return Err(
                    "Cannot restore block while an ancestor page or block is in Trash".to_string(),
                );
            }
        }
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let updated = tx
        .execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            UPDATE blocks
            SET is_deleted = ?2, updated_at = ?3
            WHERE id IN (SELECT id FROM subtree)",
            params![input.id, flag, now_ms],
        )
        .map_err(|e| e.to_string())?;

    if flag != 0 {
        // Soft-deleted blocks are excluded from vector index and outgoing block_links immediately
        tx.execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            DELETE FROM block_embeddings WHERE block_id IN (SELECT id FROM subtree)",
            params![input.id],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            DELETE FROM block_links WHERE source_block_id IN (SELECT id FROM subtree)",
            params![input.id],
        )
        .map_err(|e| e.to_string())?;
    } else {
        // Restored blocks are re-indexed into `block_embeddings` and `block_links` immediately
        let restored_rows: Vec<(String, String, Option<String>, String, String)> = {
            let mut stmt = tx
                .prepare(
                    "WITH RECURSIVE subtree(id) AS (
                        SELECT ?1
                        UNION
                        SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
                    )
                    SELECT id, type, parent_id, space_id, content_json FROM blocks
                    WHERE id IN (SELECT id FROM subtree) AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![input.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            rows
        };

        for (bid, btype, pid, sp_id, content_raw) in restored_rows {
            let content = parse_json_or_empty(&content_raw);
            sync_block_embedding(&tx, &bid, &content, false, now_ms)?;
            sync_block_links_for_block(
                &tx,
                &bid,
                &btype,
                pid.as_deref(),
                &sp_id,
                &content,
                false,
                now_ms,
            )?;
        }
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

// ============================================================================
// Workspace Organization, Trash & Markdown Export/Import Operations
// ============================================================================

fn derive_space_badge(name: &str) -> String {
    let words: Vec<&str> = name.split_whitespace().collect();
    if words.len() >= 2 {
        let initials: String = words
            .iter()
            .filter_map(|w| w.chars().next())
            .take(2)
            .collect();
        if !initials.is_empty() {
            return initials.to_uppercase();
        }
    }
    let chars: String = name
        .chars()
        .filter(|c| !c.is_whitespace())
        .take(2)
        .collect();
    if chars.is_empty() {
        "SP".to_string()
    } else {
        chars.to_uppercase()
    }
}

pub fn create_space_record(
    conn: &Connection,
    input: CreateSpaceInput,
) -> Result<SpaceRecord, String> {
    let clean_name = input.name.trim();
    if clean_name.is_empty() {
        return Err("Space name must not be empty".to_string());
    }

    let badge = input
        .badge
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| derive_space_badge(clean_name));

    let accent_gradient = input
        .accent_gradient
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("linear-gradient(135deg, #6366F1 0%, #0EA5E9 100%)")
        .to_string();

    let role_label = input
        .role_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Personal Space")
        .to_string();

    let last_rank: Option<String> = conn
        .query_row("SELECT rank FROM spaces ORDER BY rank DESC LIMIT 1", [], |r| {
            r.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    let rank = generate_rank_between(last_rank.as_deref(), None);
    let id = new_short_id("space");

    conn.execute(
        "INSERT INTO spaces (id, name, badge, accent_gradient, role_label, rank)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![id, clean_name, badge, accent_gradient, role_label, rank],
    )
    .map_err(|e| e.to_string())?;

    Ok(SpaceRecord {
        id,
        name: clean_name.to_string(),
        badge,
        accent_gradient,
        role_label,
        rank,
    })
}

pub fn create_folder_record(
    conn: &Connection,
    input: CreateFolderInput,
) -> Result<FolderRecord, String> {
    let clean_name = input.name.trim();
    if clean_name.is_empty() {
        return Err("Folder name must not be empty".to_string());
    }

    let clean_parent_id = input
        .parent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let mut resolved_space_id = input.space_id.trim().to_string();

    if let Some(ref pid) = clean_parent_id {
        let parent_space: Option<String> = conn
            .query_row(
                "SELECT space_id FROM folders WHERE id = ?1",
                params![pid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(p_space) = parent_space else {
            return Err(format!("Parent folder '{pid}' not found"));
        };
        if resolved_space_id.is_empty() {
            resolved_space_id = p_space;
        } else if resolved_space_id != p_space {
            return Err(format!(
                "Parent folder '{pid}' belongs to space '{p_space}', not '{resolved_space_id}'"
            ));
        }
    }

    if resolved_space_id.is_empty() {
        return Err("spaceId must not be empty".to_string());
    }

    let space_exists: bool = conn
        .query_row(
            "SELECT 1 FROM spaces WHERE id = ?1 LIMIT 1",
            params![resolved_space_id],
            |_| Ok(true),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(false);
    if !space_exists {
        return Err(format!("Space '{resolved_space_id}' not found"));
    }

    let icon = input
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Folder")
        .to_string();

    let accent_color = input
        .accent_color
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("#0087FF")
        .to_string();

    let last_rank: Option<String> = match clean_parent_id {
        Some(ref pid) => conn
            .query_row(
                "SELECT rank FROM folders WHERE space_id = ?1 AND parent_id = ?2 ORDER BY rank DESC LIMIT 1",
                params![resolved_space_id, pid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?,
        None => conn
            .query_row(
                "SELECT rank FROM folders WHERE space_id = ?1 AND parent_id IS NULL ORDER BY rank DESC LIMIT 1",
                params![resolved_space_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?,
    };
    let rank = generate_rank_between(last_rank.as_deref(), None);
    let id = new_short_id("folder");

    conn.execute(
        "INSERT INTO folders (id, space_id, parent_id, name, icon, accent_color, rank)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            resolved_space_id,
            clean_parent_id,
            clean_name,
            icon,
            accent_color,
            rank
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(FolderRecord {
        id,
        space_id: resolved_space_id,
        parent_id: clean_parent_id,
        name: clean_name.to_string(),
        icon,
        accent_color,
        rank,
    })
}

pub fn update_folder_record(
    conn: &Connection,
    input: UpdateFolderInput,
) -> Result<FolderRecord, String> {
    let clean_id = input.id.trim();
    if clean_id.is_empty() {
        return Err("Folder id must not be empty".to_string());
    }

    let existing: FolderRecord = conn
        .query_row(
            "SELECT id, space_id, parent_id, name, icon, accent_color, rank
             FROM folders WHERE id = ?1",
            params![clean_id],
            |row| {
                Ok(FolderRecord {
                    id: row.get(0)?,
                    space_id: row.get(1)?,
                    parent_id: row.get(2)?,
                    name: row.get(3)?,
                    icon: row.get(4)?,
                    accent_color: row.get(5)?,
                    rank: row.get(6)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Folder '{clean_id}' not found"))?;

    let next_name = match input.name {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err("Folder name must not be empty".to_string());
            }
            trimmed.to_string()
        }
        None => existing.name,
    };

    let next_icon = input
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or(existing.icon);

    let next_accent = input
        .accent_color
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or(existing.accent_color);

    let next_parent_id = match input.parent_id {
        None => existing.parent_id,
        Some(None) => None,
        Some(Some(raw_pid)) => {
            let trimmed_pid = raw_pid.trim();
            if trimmed_pid.is_empty() {
                None
            } else {
                if trimmed_pid == clean_id {
                    return Err("A folder cannot be its own parent".to_string());
                }
                let target_space: Option<String> = conn
                    .query_row(
                        "SELECT space_id FROM folders WHERE id = ?1",
                        params![trimmed_pid],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some(t_space) = target_space else {
                    return Err(format!("Parent folder '{trimmed_pid}' not found"));
                };
                if t_space != existing.space_id {
                    return Err("Cannot move folder to a parent in a different space".to_string());
                }
                // Prevent circular folder nesting (new parent cannot be a descendant of this folder)
                let is_descendant: bool = conn
                    .query_row(
                        "WITH RECURSIVE subtree(id) AS (
                            SELECT id FROM folders WHERE parent_id = ?1
                            UNION
                            SELECT f.id FROM folders f JOIN subtree s ON f.parent_id = s.id
                        )
                        SELECT 1 FROM subtree WHERE id = ?2 LIMIT 1",
                        params![clean_id, trimmed_pid],
                        |_| Ok(true),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .unwrap_or(false);
                if is_descendant {
                    return Err("Cannot move folder into one of its own subfolders".to_string());
                }
                Some(trimmed_pid.to_string())
            }
        }
    };

    conn.execute(
        "UPDATE folders
         SET name = ?1, icon = ?2, accent_color = ?3, parent_id = ?4
         WHERE id = ?5",
        params![next_name, next_icon, next_accent, next_parent_id, clean_id],
    )
    .map_err(|e| e.to_string())?;

    Ok(FolderRecord {
        id: existing.id,
        space_id: existing.space_id,
        parent_id: next_parent_id,
        name: next_name,
        icon: next_icon,
        accent_color: next_accent,
        rank: existing.rank,
    })
}

/// Recursively deletes a folder and all nested child folders, resetting `folder_id = NULL`
/// on every block referencing any deleted folder so no documents are lost or orphaned.
pub fn delete_folder_record(
    conn: &Connection,
    input: DeleteFolderInput,
) -> Result<usize, String> {
    let clean_id = input.id.trim();
    if clean_id.is_empty() {
        return Err("Folder id must not be empty".to_string());
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    tx.execute(
        "WITH RECURSIVE folder_tree(id) AS (
            SELECT id FROM folders WHERE id = ?1
            UNION
            SELECT f.id FROM folders f JOIN folder_tree ft ON f.parent_id = ft.id
        )
        UPDATE blocks
        SET folder_id = NULL, updated_at = ?2
        WHERE folder_id IN (SELECT id FROM folder_tree)",
        params![clean_id, now_ms],
    )
    .map_err(|e| e.to_string())?;

    let deleted = tx
        .execute(
            "WITH RECURSIVE folder_tree(id) AS (
                SELECT id FROM folders WHERE id = ?1
                UNION
                SELECT f.id FROM folders f JOIN folder_tree ft ON f.parent_id = ft.id
            )
            DELETE FROM folders WHERE id IN (SELECT id FROM folder_tree)",
            params![clean_id],
        )
        .map_err(|e| e.to_string())?;

    tx.commit().map_err(|e| e.to_string())?;
    Ok(deleted)
}

pub fn move_page_to_folder_record(
    conn: &Connection,
    input: MovePageToFolderInput,
) -> Result<BlockRecordDto, String> {
    let clean_page_id = input.page_id.trim();
    if clean_page_id.is_empty() {
        return Err("pageId must not be empty".to_string());
    }

    let existing = query_block_by_id(conn, clean_page_id)?
        .ok_or_else(|| format!("Page '{clean_page_id}' not found"))?;

    if existing.is_deleted || is_block_or_ancestor_trashed(conn, clean_page_id)? {
        return Err("Cannot move a trashed page; restore it from Trash first".to_string());
    }

    let clean_folder_id = input
        .folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let target_space_id = if let Some(ref fid) = clean_folder_id {
        conn.query_row(
            "SELECT space_id FROM folders WHERE id = ?1",
            params![fid],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Folder '{fid}' not found"))?
    } else {
        existing.space_id.clone()
    };

    let now_ms = chrono::Utc::now().timestamp_millis();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    tx.execute(
        "UPDATE blocks
         SET folder_id = ?1, space_id = ?2, updated_at = ?3
         WHERE id = ?4",
        params![clean_folder_id, target_space_id, now_ms, clean_page_id],
    )
    .map_err(|e| e.to_string())?;

    // Keep descendant blocks aligned with the target space if moved across spaces
    if target_space_id != existing.space_id {
        tx.execute(
            "WITH RECURSIVE descendants(id) AS (
                SELECT id FROM blocks WHERE parent_id = ?1
                UNION
                SELECT b.id FROM blocks b JOIN descendants d ON b.parent_id = d.id
            )
            UPDATE blocks SET space_id = ?2, updated_at = ?3
            WHERE id IN (SELECT id FROM descendants)",
            params![clean_page_id, target_space_id, now_ms],
        )
        .map_err(|e| e.to_string())?;
    }

    let updated = query_block_by_id(&tx, clean_page_id)?
        .ok_or_else(|| format!("Page '{clean_page_id}' vanished after update"))?;
    tx.commit().map_err(|e| e.to_string())?;

    Ok(updated)
}

/// Permanently deletes all `is_deleted = 1` blocks and their nested subtrees inside `spaceId`.
pub fn empty_trash_in_space(conn: &Connection, input: EmptyTrashInput) -> Result<usize, String> {
    let clean_space_id = input.space_id.trim();
    if clean_space_id.is_empty() {
        return Err("spaceId must not be empty".to_string());
    }

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "WITH RECURSIVE trashed(id) AS (
            SELECT id FROM blocks WHERE space_id = ?1 AND is_deleted = 1
            UNION
            SELECT b.id FROM blocks b JOIN trashed t ON b.parent_id = t.id
        )
        DELETE FROM block_embeddings WHERE block_id IN (SELECT id FROM trashed)",
        params![clean_space_id],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "WITH RECURSIVE trashed(id) AS (
            SELECT id FROM blocks WHERE space_id = ?1 AND is_deleted = 1
            UNION
            SELECT b.id FROM blocks b JOIN trashed t ON b.parent_id = t.id
        )
        DELETE FROM block_links
        WHERE source_block_id IN (SELECT id FROM trashed)
           OR target_block_id IN (SELECT id FROM trashed)",
        params![clean_space_id],
    )
    .map_err(|e| e.to_string())?;

    let deleted = tx
        .execute(
            "WITH RECURSIVE trashed(id) AS (
                SELECT id FROM blocks WHERE space_id = ?1 AND is_deleted = 1
                UNION
                SELECT b.id FROM blocks b JOIN trashed t ON b.parent_id = t.id
            )
            DELETE FROM blocks WHERE id IN (SELECT id FROM trashed)",
            params![clean_space_id],
        )
        .map_err(|e| e.to_string())?;

    tx.commit().map_err(|e| e.to_string())?;
    Ok(deleted)
}

pub fn export_page_markdown_record(
    conn: &Connection,
    page_id: &str,
) -> Result<ExportPageMarkdownDto, String> {
    let out = agent_get_page_markdown(
        conn,
        GetPageMarkdownArgs {
            page_id: page_id.to_string(),
        },
    )?;
    Ok(ExportPageMarkdownDto {
        page_id: out.page_id,
        title: out.title,
        markdown: out.markdown,
    })
}

pub fn import_markdown_page_record(
    conn: &Connection,
    input: ImportMarkdownPageInput,
) -> Result<ImportMarkdownPageResult, String> {
    let clean_title = input.title.trim();
    if clean_title.is_empty() {
        return Err("title must not be empty".to_string());
    }

    let clean_space_id = input.space_id.trim().to_string();
    let clean_folder_id = input
        .folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if let Some(ref fid) = clean_folder_id {
        let folder_exists: bool = conn
            .query_row(
                "SELECT 1 FROM folders WHERE id = ?1 LIMIT 1",
                params![fid],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);
        if !folder_exists {
            return Err(format!("Folder '{fid}' not found"));
        }
    } else if !clean_space_id.is_empty() {
        let space_exists: bool = conn
            .query_row(
                "SELECT 1 FROM spaces WHERE id = ?1 LIMIT 1",
                params![clean_space_id],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);
        if !space_exists {
            return Err(format!("Space '{clean_space_id}' not found"));
        }
    }

    let icon = input
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| Some("📄".to_string()));

    let (created, _event) = agent_create_page(
        conn,
        CreatePageArgs {
            parent_id: clean_folder_id.clone(),
            title: clean_title.to_string(),
            markdown_content: input.markdown_content,
            subtitle: None,
            icon,
            space_id: if clean_space_id.is_empty() {
                None
            } else {
                Some(clean_space_id)
            },
            folder_id: clean_folder_id,
        },
        "ipc-import",
    )?;

    Ok(ImportMarkdownPageResult {
        page_id: created.page_id,
        title: created.title,
        created_blocks: created.created_blocks,
    })
}

fn build_fts_match_expression(tokens: &[&str]) -> Option<String> {
    // FTS5 trigram tokenizer indexes substrings of >= 3 chars
    let trigram_tokens: Vec<String> = tokens
        .iter()
        .filter(|t| t.chars().count() >= 3)
        .map(|t| {
            let escaped = t.replace('"', "\"\"");
            format!("\"{escaped}\"")
        })
        .collect();

    if trigram_tokens.is_empty() {
        None
    } else {
        Some(trigram_tokens.join(" AND "))
    }
}

fn extract_contextual_snippet(text: &str, query: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= max_chars {
        return trimmed.to_string();
    }

    let lower_text = trimmed.to_lowercase();
    let first_term = query
        .split_whitespace()
        .next()
        .unwrap_or(query)
        .to_lowercase();

    if let Some(byte_pos) = lower_text.find(&first_term) {
        let char_pos = lower_text[..byte_pos].chars().count();
        let half = max_chars / 2;
        let start = char_pos.saturating_sub(half);
        let end = (start + max_chars).min(chars.len());
        let adjusted_start = end.saturating_sub(max_chars);
        let slice: String = chars[adjusted_start..end].iter().collect();
        let prefix = if adjusted_start > 0 { "…" } else { "" };
        let suffix = if end < chars.len() { "…" } else { "" };
        format!("{prefix}{slice}{suffix}")
    } else {
        let slice: String = chars[..max_chars].iter().collect();
        format!("{slice}…")
    }
}

/// Millisecond-grade FTS5 search with automatic short-CJK fallback (`< 3` chars) and ancestor breadcrumb resolution.
pub fn search_blocks_fts(
    conn: &Connection,
    input: SearchBlocksInput,
) -> Result<SearchBlocksResponse, String> {
    let started = Instant::now();
    let trimmed_query = input.query.trim();
    let limit = input.limit.unwrap_or(24).clamp(1, 80);

    let total_indexed: usize = conn
        .query_row("SELECT COUNT(*) FROM blocks_fts", [], |r| r.get::<_, i64>(0))
        .map(|n| n.max(0) as usize)
        .unwrap_or(0);

    if trimmed_query.is_empty() {
        // Return most recently updated pages & subpage cards when query is empty
        let mut recent_stmt = conn
            .prepare(
                "SELECT id, parent_id, space_id, folder_id, type, content_json, updated_at
                 FROM blocks
                 WHERE is_deleted = 0 AND type IN ('page', 'card')
                   AND (?1 IS NULL OR space_id = ?1)
                 ORDER BY updated_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;

        let raw_rows = recent_stmt
            .query_map(params![input.space_id, limit as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, i64>(6)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;

        let hits = hydrate_search_hits(conn, raw_rows, "")?;
        let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;
        return Ok(SearchBlocksResponse {
            hits,
            elapsed_ms,
            total_indexed,
        });
    }

    let tokens: Vec<&str> = trimmed_query.split_whitespace().collect();
    let short_tokens: Vec<&str> = tokens
        .iter()
        .copied()
        .filter(|t| t.chars().count() < 3)
        .collect();

    type RawCandidateRow = (
        String,
        Option<String>,
        String,
        Option<String>,
        String,
        String,
        i64,
    );

    let candidate_rows: Vec<RawCandidateRow> = if let Some(fts_expr) =
        build_fts_match_expression(&tokens)
    {
        let mut stmt = conn
            .prepare(
                "SELECT b.id, b.parent_id, b.space_id, b.folder_id, b.type, b.content_json, b.updated_at
                 FROM blocks_fts
                 JOIN blocks b ON b.rowid = blocks_fts.rowid
                 WHERE blocks_fts MATCH ?1
                   AND b.is_deleted = 0
                   AND b.type != 'divider'
                   AND (?2 IS NULL OR b.space_id = ?2)
                 ORDER BY CASE WHEN b.type IN ('page', 'card') THEN 0 ELSE 1 END,
                          bm25(blocks_fts, 2.5, 1.0),
                          b.updated_at DESC
                 LIMIT ?3",
            )
            .map_err(|e| e.to_string())?;

        let rows: Vec<RawCandidateRow> = stmt
            .query_map(params![fts_expr, input.space_id, (limit * 2) as i64], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<RawCandidateRow>>>()
            .map_err(|e| e.to_string())?;

        rows.into_iter()
            .filter(|r| {
                if short_tokens.is_empty() {
                    return true;
                }
                let lower = r.5.to_lowercase();
                short_tokens
                    .iter()
                    .all(|st| lower.contains(&st.to_lowercase()))
            })
            .take(limit)
            .collect()
    } else {
        // Pure 1-2 character query (e.g. "弹簧", "卡片", "AI"): query FTS5 virtual table columns directly
        let primary_like = format!("%{}%", tokens.first().copied().unwrap_or(trimmed_query));
        let mut stmt = conn
            .prepare(
                "SELECT b.id, b.parent_id, b.space_id, b.folder_id, b.type, b.content_json, b.updated_at
                 FROM blocks_fts
                 JOIN blocks b ON b.rowid = blocks_fts.rowid
                 WHERE (blocks_fts.title LIKE ?1 OR blocks_fts.body LIKE ?1)
                   AND b.is_deleted = 0
                   AND b.type != 'divider'
                   AND (?2 IS NULL OR b.space_id = ?2)
                 ORDER BY CASE WHEN b.type IN ('page', 'card') THEN 0 ELSE 1 END,
                          b.updated_at DESC
                 LIMIT ?3",
            )
            .map_err(|e| e.to_string())?;

        let rows: Vec<RawCandidateRow> = stmt
            .query_map(
                params![primary_like, input.space_id, (limit * 2) as i64],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<RawCandidateRow>>>()
            .map_err(|e| e.to_string())?;

        rows.into_iter()
            .filter(|r| {
                let lower = r.5.to_lowercase();
                tokens
                    .iter()
                    .all(|tk| lower.contains(&tk.to_lowercase()))
            })
            .take(limit)
            .collect()
    };

    let hits = hydrate_search_hits(conn, candidate_rows, trimmed_query)?;
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

    Ok(SearchBlocksResponse {
        hits,
        elapsed_ms,
        total_indexed,
    })
}

fn hydrate_search_hits(
    conn: &Connection,
    raw_rows: Vec<(
        String,
        Option<String>,
        String,
        Option<String>,
        String,
        String,
        i64,
    )>,
    query: &str,
) -> Result<Vec<SearchHitDto>, String> {
    if raw_rows.is_empty() {
        return Ok(Vec::new());
    }

    // Load lightweight lookup maps for spaces, folders, and page/card containers
    let mut space_names: HashMap<String, String> = HashMap::new();
    {
        let mut s = conn
            .prepare("SELECT id, name FROM spaces")
            .map_err(|e| e.to_string())?;
        let iter = s
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for pair in iter.flatten() {
            space_names.insert(pair.0, pair.1);
        }
    }

    let mut folder_names: HashMap<String, String> = HashMap::new();
    {
        let mut s = conn
            .prepare("SELECT id, name FROM folders")
            .map_err(|e| e.to_string())?;
        let iter = s
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for pair in iter.flatten() {
            folder_names.insert(pair.0, pair.1);
        }
    }

    // Container map: id -> (parent_id, folder_id, space_id, type, title, icon, is_deleted)
    let mut containers: HashMap<
        String,
        (
            Option<String>,
            Option<String>,
            String,
            String,
            String,
            String,
            bool,
        ),
    > = HashMap::new();
    {
        let mut s = conn
            .prepare(
                "SELECT id, parent_id, folder_id, space_id, type, content_json, is_deleted
                 FROM blocks WHERE type IN ('page', 'card')",
            )
            .map_err(|e| e.to_string())?;
        let iter = s
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let parent_id: Option<String> = r.get(1)?;
                let folder_id: Option<String> = r.get(2)?;
                let space_id: String = r.get(3)?;
                let btype: String = r.get(4)?;
                let cjson: String = r.get(5)?;
                let is_del: i64 = r.get(6)?;
                let parsed = parse_json_or_empty(&cjson);
                let title = parsed
                    .get("title")
                    .and_then(Value::as_str)
                    .or_else(|| parsed.get("text").and_then(Value::as_str))
                    .unwrap_or("未命名页面")
                    .to_string();
                let default_icon = if btype == "card" { "🗂️" } else { "📝" };
                let icon = parsed
                    .get("icon")
                    .and_then(Value::as_str)
                    .unwrap_or(default_icon)
                    .to_string();
                Ok((
                    id,
                    (parent_id, folder_id, space_id, btype, title, icon, is_del != 0),
                ))
            })
            .map_err(|e| e.to_string())?;
        for entry in iter.flatten() {
            containers.insert(entry.0, entry.1);
        }
    }

    // Non-container parent map: id -> (parent_id, is_deleted) for walking across toggles, callouts, etc.
    let mut non_containers: HashMap<String, (Option<String>, bool)> = HashMap::new();
    {
        let mut s = conn
            .prepare(
                "SELECT id, parent_id, is_deleted
                 FROM blocks WHERE type NOT IN ('page', 'card')",
            )
            .map_err(|e| e.to_string())?;
        let iter = s
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let parent_id: Option<String> = r.get(1)?;
                let is_del: i64 = r.get(2)?;
                Ok((id, (parent_id, is_del != 0)))
            })
            .map_err(|e| e.to_string())?;
        for entry in iter.flatten() {
            non_containers.insert(entry.0, entry.1);
        }
    }

    let mut out = Vec::with_capacity(raw_rows.len());

    for (block_id, parent_id, space_id, folder_id, block_type, content_raw, updated_at) in raw_rows
    {
        let content = parse_json_or_empty(&content_raw);
        let is_container = block_type == "page" || block_type == "card";

        let mut ancestor_deleted = false;
        let target_page_id = if is_container {
            block_id.clone()
        } else {
            // Walk up through non-container ancestors (`toggle`, `callout`, etc.) to find enclosing page/card
            let mut walk_opt = parent_id.clone();
            let mut visited_walk = HashSet::new();
            let mut resolved_container: Option<String> = None;
            for _ in 0..128 {
                let Some(wid) = walk_opt else {
                    break;
                };
                if !visited_walk.insert(wid.clone()) {
                    break;
                }
                if containers.contains_key(&wid) {
                    resolved_container = Some(wid);
                    break;
                }
                if let Some((next_pid, nc_del)) = non_containers.get(&wid) {
                    if *nc_del {
                        ancestor_deleted = true;
                        break;
                    }
                    walk_opt = next_pid.clone();
                } else {
                    break;
                }
            }
            resolved_container.unwrap_or_else(|| parent_id.clone().unwrap_or_else(|| block_id.clone()))
        };

        if ancestor_deleted {
            continue;
        }

        // Walk ancestor chain (containers + intermediate non-containers) to verify none are soft-deleted and build breadcrumb
        let mut chain_titles: Vec<String> = Vec::new();
        let mut root_folder_id = folder_id.clone();
        let mut cursor_opt = Some(target_page_id.clone());
        let mut visited_ancestors = HashSet::new();

        for _ in 0..128 {
            let Some(cid) = cursor_opt else {
                break;
            };
            if !visited_ancestors.insert(cid.clone()) {
                break;
            }
            if let Some((p_id, f_id, _sp_id, _tp, c_title, _c_icon, c_del)) = containers.get(&cid) {
                if *c_del {
                    ancestor_deleted = true;
                    break;
                }
                chain_titles.push(c_title.clone());
                if f_id.is_some() {
                    root_folder_id = f_id.clone();
                }
                cursor_opt = p_id.clone();
            } else if let Some((p_id, nc_del)) = non_containers.get(&cid) {
                if *nc_del {
                    ancestor_deleted = true;
                    break;
                }
                cursor_opt = p_id.clone();
            } else {
                break;
            }
        }

        if ancestor_deleted {
            continue;
        }

        chain_titles.reverse();

        let (page_title, page_icon) = containers
            .get(&target_page_id)
            .map(|c| (c.4.clone(), c.5.clone()))
            .unwrap_or_else(|| ("未命名文档".to_string(), "📝".to_string()));

        let mut breadcrumb = Vec::new();
        if let Some(sp_name) = space_names.get(&space_id) {
            breadcrumb.push(sp_name.clone());
        }
        if let Some(ref fid) = root_folder_id {
            if let Some(fname) = folder_names.get(fid) {
                breadcrumb.push(fname.clone());
            }
        }
        if is_container {
            // Exclude self from trail, keep parent ancestors
            if chain_titles.len() > 1 {
                breadcrumb.extend_from_slice(&chain_titles[..chain_titles.len() - 1]);
            }
        } else {
            breadcrumb.extend(chain_titles);
        }

        let raw_title = content
            .get("title")
            .and_then(Value::as_str)
            .or_else(|| content.get("text").and_then(Value::as_str))
            .unwrap_or("");

        let raw_subtitle = content
            .get("subtitle")
            .and_then(Value::as_str)
            .or_else(|| content.get("secondaryText").and_then(Value::as_str))
            .or_else(|| content.get("imageCaption").and_then(Value::as_str))
            .unwrap_or("");

        let display_title = if is_container {
            if raw_title.is_empty() {
                page_title.clone()
            } else {
                raw_title.to_string()
            }
        } else {
            page_title.clone()
        };

        let body_source = if is_container {
            raw_subtitle
        } else {
            raw_title
        };

        let snippet = if query.is_empty() {
            extract_contextual_snippet(body_source, "", 88)
        } else {
            extract_contextual_snippet(body_source, query, 96)
        };

        out.push(SearchHitDto {
            block_id,
            page_id: target_page_id,
            block_type,
            space_id,
            page_title,
            page_icon,
            breadcrumb,
            title: display_title,
            snippet,
            updated_at,
        });
    }

    Ok(out)
}

// ============================================================================
// Local Vector RAG Engine (SQLite `block_embeddings` + Hybrid FTS5/Vector RRF)
// ============================================================================

const MIN_SEMANTIC_COSINE: f32 = 0.12;
const RRF_K: f64 = 60.0;

#[inline]
fn round_score_4(val: f64) -> f64 {
    (val.clamp(0.0, 1.0) * 10000.0).round() / 10000.0
}

fn sync_block_embedding(
    conn: &Connection,
    block_id: &str,
    content: &Value,
    is_deleted: bool,
    now_ms: i64,
) -> Result<(), String> {
    if is_deleted {
        conn.execute(
            "DELETE FROM block_embeddings WHERE block_id = ?1",
            params![block_id],
        )
        .map_err(|e| e.to_string())?;
        return Ok(());
    }

    let (title, body) = extract_block_index_text(content);
    let hash = content_hash(&title, &body);

    let existing: Option<(String, i64, String)> = conn
        .query_row(
            "SELECT model, dim, content_hash FROM block_embeddings WHERE block_id = ?1",
            params![block_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some((model, dim, existing_hash)) = existing {
        if model == VECTOR_MODEL && dim == VECTOR_DIM as i64 && existing_hash == hash {
            return Ok(());
        }
    }

    let vec = embed_document(&title, &body);
    let blob = encode_f32_le(&vec);

    conn.execute(
        "INSERT INTO block_embeddings (block_id, model, dim, vector, content_hash, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(block_id) DO UPDATE SET
             model = excluded.model,
             dim = excluded.dim,
             vector = excluded.vector,
             content_hash = excluded.content_hash,
             updated_at = excluded.updated_at",
        params![
            block_id,
            VECTOR_MODEL,
            VECTOR_DIM as i64,
            blob,
            hash,
            now_ms
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Ensures every active non-deleted block has an up-to-date vector in `block_embeddings`
/// and removes stale embeddings belonging to soft-deleted or removed blocks.
pub fn backfill_missing_embeddings(conn: &Connection) -> Result<usize, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    // Remove embeddings for soft-deleted or orphaned blocks
    tx.execute(
        "DELETE FROM block_embeddings
         WHERE block_id NOT IN (SELECT id FROM blocks WHERE is_deleted = 0)",
        [],
    )
    .map_err(|e| e.to_string())?;

    let missing_rows: Vec<(String, String)> = {
        let mut stmt = tx
            .prepare(
                "SELECT b.id, b.content_json
                 FROM blocks b
                 LEFT JOIN block_embeddings be ON be.block_id = b.id
                 WHERE b.is_deleted = 0
                   AND (be.block_id IS NULL OR be.model != ?1 OR be.dim != ?2)",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![VECTOR_MODEL, VECTOR_DIM as i64], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        rows
    };

    let count = missing_rows.len();
    for (block_id, content_raw) in missing_rows {
        let content = parse_json_or_empty(&content_raw);
        let (title, body) = extract_block_index_text(&content);
        let hash = content_hash(&title, &body);
        let vec = embed_document(&title, &body);
        let blob = encode_f32_le(&vec);
        tx.execute(
            "INSERT INTO block_embeddings (block_id, model, dim, vector, content_hash, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(block_id) DO UPDATE SET
                 model = excluded.model,
                 dim = excluded.dim,
                 vector = excluded.vector,
                 content_hash = excluded.content_hash,
                 updated_at = excluded.updated_at",
            params![
                block_id,
                VECTOR_MODEL,
                VECTOR_DIM as i64,
                blob,
                hash,
                now_ms
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(count)
}

pub fn get_vector_index_status(conn: &Connection) -> Result<VectorIndexStatusDto, String> {
    let total_active_blocks: usize = conn
        .query_row(
            "SELECT COUNT(*) FROM blocks WHERE is_deleted = 0",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n.max(0) as usize)
        .map_err(|e| e.to_string())?;

    let indexed_vectors: usize = conn
        .query_row(
            "SELECT COUNT(*)
             FROM block_embeddings be
             JOIN blocks b ON b.id = be.block_id
             WHERE b.is_deleted = 0 AND be.model = ?1 AND be.dim = ?2",
            params![VECTOR_MODEL, VECTOR_DIM as i64],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n.max(0) as usize)
        .map_err(|e| e.to_string())?;

    let coverage_percent = if total_active_blocks == 0 {
        100.0
    } else {
        (((indexed_vectors as f64 / total_active_blocks as f64) * 1000.0).round() / 10.0)
            .clamp(0.0, 100.0)
    };

    Ok(VectorIndexStatusDto {
        total_active_blocks,
        indexed_vectors,
        dimensions: VECTOR_DIM,
        model_name: VECTOR_MODEL.to_string(),
        coverage_percent,
    })
}

pub fn reindex_all_embeddings(conn: &Connection) -> Result<VectorIndexStatusDto, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    tx.execute("DELETE FROM block_embeddings", [])
        .map_err(|e| e.to_string())?;

    let active_rows: Vec<(String, String)> = {
        let mut stmt = tx
            .prepare("SELECT id, content_json FROM blocks WHERE is_deleted = 0")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        rows
    };

    {
        let mut insert_stmt = tx
            .prepare(
                "INSERT INTO block_embeddings (block_id, model, dim, vector, content_hash, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(|e| e.to_string())?;

        for (block_id, content_raw) in active_rows {
            let content = parse_json_or_empty(&content_raw);
            let (title, body) = extract_block_index_text(&content);
            let hash = content_hash(&title, &body);
            let vec = embed_document(&title, &body);
            let blob = encode_f32_le(&vec);
            insert_stmt
                .execute(params![
                    block_id,
                    VECTOR_MODEL,
                    VECTOR_DIM as i64,
                    blob,
                    hash,
                    now_ms
                ])
                .map_err(|e| e.to_string())?;
        }
    }

    tx.commit().map_err(|e| e.to_string())?;
    get_vector_index_status(conn)
}

fn scan_semantic_candidates(
    conn: &Connection,
    query: &str,
    space_id: Option<&str>,
    candidate_limit: usize,
) -> Result<Vec<(SearchHitDto, f32)>, String> {
    let query_vec = embed_query(query);
    let query_norm_sq: f32 = query_vec.iter().map(|v| v * v).sum();
    if query_norm_sq <= 1e-12 {
        return Ok(Vec::new());
    }

    type RawScoredRow = (
        f32,
        bool,
        (
            String,
            Option<String>,
            String,
            Option<String>,
            String,
            String,
            i64,
        ),
    );

    let mut stmt = conn
        .prepare(
            "SELECT b.id, b.parent_id, b.space_id, b.folder_id, b.type, b.content_json, b.updated_at, be.vector
             FROM block_embeddings be
             JOIN blocks b ON b.id = be.block_id
             WHERE b.is_deleted = 0
               AND b.type != 'divider'
               AND be.model = ?1
               AND be.dim = ?2
               AND (?3 IS NULL OR b.space_id = ?3)",
        )
        .map_err(|e| e.to_string())?;

    let mut scored: Vec<RawScoredRow> = Vec::new();
    let rows = stmt
        .query_map(params![VECTOR_MODEL, VECTOR_DIM as i64, space_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, Vec<u8>>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for row_res in rows {
        let (id, parent_id, sp_id, folder_id, btype, content_json, updated_at, blob) =
            row_res.map_err(|e| e.to_string())?;
        let doc_vec = decode_f32_le(&blob);
        let sim = cosine_similarity(&query_vec, &doc_vec);
        if sim >= MIN_SEMANTIC_COSINE {
            let is_container = btype == "page" || btype == "card";
            scored.push((
                sim,
                is_container,
                (id, parent_id, sp_id, folder_id, btype, content_json, updated_at),
            ));
        }
    }

    scored.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2 .6.cmp(&a.2 .6))
    });

    scored.truncate(candidate_limit);

    let mut sim_by_id: HashMap<String, f32> = HashMap::with_capacity(scored.len());
    let mut raw_rows = Vec::with_capacity(scored.len());
    for (sim, _, raw) in scored {
        sim_by_id.insert(raw.0.clone(), sim);
        raw_rows.push(raw);
    }

    let hydrated = hydrate_search_hits(conn, raw_rows, query)?;
    let out = hydrated
        .into_iter()
        .map(|h| {
            let sim = *sim_by_id.get(&h.block_id).unwrap_or(&0.0);
            (h, sim)
        })
        .collect();
    Ok(out)
}

/// Hybrid FTS5 + SQLite Local Vector RRF search supporting `"hybrid"` (default), `"semantic"`, and `"fts"`.
pub fn search_blocks_hybrid(
    conn: &Connection,
    input: SemanticSearchInput,
) -> Result<SemanticSearchResponse, String> {
    let started = Instant::now();
    let trimmed_query = input.query.trim();
    let limit = input.limit.unwrap_or(24).clamp(1, 80);
    let clean_space_id = input
        .space_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let normalized_mode = match input
        .mode
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("semantic") => "semantic",
        Some("fts") => "fts",
        _ => "hybrid",
    };

    let total_indexed: usize = conn
        .query_row("SELECT COUNT(*) FROM blocks_fts", [], |r| r.get::<_, i64>(0))
        .map(|n| n.max(0) as usize)
        .unwrap_or(0);

    let indexed_vectors: usize = conn
        .query_row(
            "SELECT COUNT(*)
             FROM block_embeddings be
             JOIN blocks b ON b.id = be.block_id
             WHERE b.is_deleted = 0 AND be.model = ?1 AND be.dim = ?2",
            params![VECTOR_MODEL, VECTOR_DIM as i64],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n.max(0) as usize)
        .unwrap_or(0);

    if trimmed_query.is_empty() {
        let fts_recent = search_blocks_fts(
            conn,
            SearchBlocksInput {
                query: String::new(),
                space_id: clean_space_id,
                limit: Some(limit),
            },
        )?;
        let hits = fts_recent
            .hits
            .into_iter()
            .map(|h| SemanticSearchHitDto {
                block_id: h.block_id,
                page_id: h.page_id,
                block_type: h.block_type,
                space_id: h.space_id,
                page_title: h.page_title,
                page_icon: h.page_icon,
                breadcrumb: h.breadcrumb,
                title: h.title,
                snippet: h.snippet,
                updated_at: h.updated_at,
                score: 1.0,
                match_source: "fts".to_string(),
            })
            .collect();
        return Ok(SemanticSearchResponse {
            hits,
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            total_indexed,
            indexed_vectors,
            mode: normalized_mode.to_string(),
        });
    }

    if normalized_mode == "fts" {
        let fts_res = search_blocks_fts(
            conn,
            SearchBlocksInput {
                query: trimmed_query.to_string(),
                space_id: clean_space_id,
                limit: Some(limit),
            },
        )?;
        let hits = fts_res
            .hits
            .into_iter()
            .enumerate()
            .map(|(idx, h)| SemanticSearchHitDto {
                block_id: h.block_id,
                page_id: h.page_id,
                block_type: h.block_type,
                space_id: h.space_id,
                page_title: h.page_title,
                page_icon: h.page_icon,
                breadcrumb: h.breadcrumb,
                title: h.title,
                snippet: h.snippet,
                updated_at: h.updated_at,
                score: round_score_4(1.0 / (1.0 + (idx as f64) * 0.12)),
                match_source: "fts".to_string(),
            })
            .collect();
        return Ok(SemanticSearchResponse {
            hits,
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            total_indexed,
            indexed_vectors,
            mode: "fts".to_string(),
        });
    }

    if normalized_mode == "semantic" {
        let candidate_k = (limit * 2).clamp(24, 120);
        let semantic_hits =
            scan_semantic_candidates(conn, trimmed_query, clean_space_id.as_deref(), candidate_k)?;
        let hits = semantic_hits
            .into_iter()
            .take(limit)
            .map(|(h, sim)| SemanticSearchHitDto {
                block_id: h.block_id,
                page_id: h.page_id,
                block_type: h.block_type,
                space_id: h.space_id,
                page_title: h.page_title,
                page_icon: h.page_icon,
                breadcrumb: h.breadcrumb,
                title: h.title,
                snippet: h.snippet,
                updated_at: h.updated_at,
                score: round_score_4(f64::from(sim)),
                match_source: "semantic".to_string(),
            })
            .collect();
        return Ok(SemanticSearchResponse {
            hits,
            elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
            total_indexed,
            indexed_vectors,
            mode: "semantic".to_string(),
        });
    }

    // Hybrid mode: fuse FTS5 + SQLite Vector cosine via Reciprocal Rank Fusion (RRF, k = 60)
    let candidate_k = (limit * 3).clamp(32, 120);
    let fts_res = search_blocks_fts(
        conn,
        SearchBlocksInput {
            query: trimmed_query.to_string(),
            space_id: clean_space_id.clone(),
            limit: Some(candidate_k),
        },
    )?;
    let semantic_res =
        scan_semantic_candidates(conn, trimmed_query, clean_space_id.as_deref(), candidate_k)?;

    let mut hit_by_id: HashMap<String, SearchHitDto> = HashMap::new();
    let mut fts_ranks: HashMap<String, usize> = HashMap::new();
    let mut vec_ranks: HashMap<String, (usize, f32)> = HashMap::new();

    for (idx, h) in fts_res.hits.into_iter().enumerate() {
        fts_ranks.entry(h.block_id.clone()).or_insert(idx);
        hit_by_id.entry(h.block_id.clone()).or_insert(h);
    }

    for (idx, (h, sim)) in semantic_res.into_iter().enumerate() {
        vec_ranks.entry(h.block_id.clone()).or_insert((idx, sim));
        hit_by_id.entry(h.block_id.clone()).or_insert(h);
    }

    let has_fts = !fts_ranks.is_empty();
    let has_vec = !vec_ranks.is_empty();

    struct FusedEntry {
        hit: SearchHitDto,
        rrf_total: f64,
        cos_sim: f32,
        match_source: &'static str,
    }

    let mut fused: Vec<FusedEntry> = Vec::with_capacity(hit_by_id.len());
    for (block_id, hit) in hit_by_id {
        let fts_rank = fts_ranks.get(&block_id).copied();
        let vec_info = vec_ranks.get(&block_id).copied();

        let rrf_fts = fts_rank
            .map(|r| 1.0 / (RRF_K + (r + 1) as f64))
            .unwrap_or(0.0);
        let rrf_vec = vec_info
            .map(|(r, _)| 1.0 / (RRF_K + (r + 1) as f64))
            .unwrap_or(0.0);
        let rrf_total = rrf_fts + rrf_vec;
        let cos_sim = vec_info.map(|(_, s)| s).unwrap_or(0.0);

        let match_source = match (fts_rank.is_some(), vec_info.is_some()) {
            (true, true) => "hybrid",
            (false, true) => "semantic",
            _ => "fts",
        };

        fused.push(FusedEntry {
            hit,
            rrf_total,
            cos_sim,
            match_source,
        });
    }

    fused.sort_by(|a, b| {
        b.rrf_total
            .total_cmp(&a.rrf_total)
            .then_with(|| b.cos_sim.total_cmp(&a.cos_sim))
            .then_with(|| b.hit.updated_at.cmp(&a.hit.updated_at))
    });

    let hits: Vec<SemanticSearchHitDto> = fused
        .into_iter()
        .take(limit)
        .map(|entry| {
            let normalized_score = if has_fts && has_vec {
                let max_rrf = 2.0 / (RRF_K + 1.0);
                round_score_4(entry.rrf_total / max_rrf)
            } else if has_vec {
                round_score_4(f64::from(entry.cos_sim))
            } else {
                let max_rrf = 1.0 / (RRF_K + 1.0);
                round_score_4(entry.rrf_total / max_rrf)
            };

            SemanticSearchHitDto {
                block_id: entry.hit.block_id,
                page_id: entry.hit.page_id,
                block_type: entry.hit.block_type,
                space_id: entry.hit.space_id,
                page_title: entry.hit.page_title,
                page_icon: entry.hit.page_icon,
                breadcrumb: entry.hit.breadcrumb,
                title: entry.hit.title,
                snippet: entry.hit.snippet,
                updated_at: entry.hit.updated_at,
                score: normalized_score,
                match_source: entry.match_source.to_string(),
            }
        })
        .collect();

    Ok(SemanticSearchResponse {
        hits,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
        total_indexed,
        indexed_vectors,
        mode: "hybrid".to_string(),
    })
}

pub fn agent_semantic_search_knowledge(
    conn: &Connection,
    args: SemanticSearchKnowledgeArgs,
) -> Result<SemanticSearchKnowledgeOutput, String> {
    let limit = args.limit.unwrap_or(15).clamp(1, 60);
    let raw_query = args.query.clone();
    let res = search_blocks_hybrid(
        conn,
        SemanticSearchInput {
            query: args.query,
            space_id: args.space_id,
            limit: Some(limit),
            mode: args.mode,
        },
    )?;

    let hits = res
        .hits
        .into_iter()
        .map(|h| AgentSemanticSearchHit {
            block_id: h.block_id,
            page_id: h.page_id,
            block_type: h.block_type,
            space_id: h.space_id,
            page_title: h.page_title,
            page_icon: h.page_icon,
            breadcrumb: h.breadcrumb,
            title: h.title,
            snippet: h.snippet,
            updated_at: h.updated_at,
            score: h.score,
            match_source: h.match_source,
        })
        .collect();

    Ok(SemanticSearchKnowledgeOutput {
        query: raw_query,
        mode: res.mode,
        elapsed_ms: res.elapsed_ms,
        total_indexed: res.total_indexed,
        indexed_vectors: res.indexed_vectors,
        model_name: VECTOR_MODEL.to_string(),
        dimensions: VECTOR_DIM,
        hits,
    })
}

// ============================================================================
// Phase 4: Agent-Native Core Tools (SQLite FTS5 Search / Markdown Read & Write)
// ============================================================================

fn new_short_id(prefix: &str) -> String {
    let simple = Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &simple[..12])
}

fn chinese_weekday(weekday: Weekday) -> &'static str {
    match weekday {
        Weekday::Mon => "星期一",
        Weekday::Tue => "星期二",
        Weekday::Wed => "星期三",
        Weekday::Thu => "星期四",
        Weekday::Fri => "星期五",
        Weekday::Sat => "星期六",
        Weekday::Sun => "星期日",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DailyAliasKind {
    Today,
    LatestOrToday,
    ExactDate,
}

fn parse_daily_alias_target(raw: &str) -> Option<(NaiveDate, DailyAliasKind)> {
    let lower = raw.trim().to_ascii_lowercase();
    if matches!(lower.as_str(), "today" | "今日" | "今日随记") {
        return Some((Local::now().date_naive(), DailyAliasKind::Today));
    }
    if matches!(lower.as_str(), "daily" | "daily-note" | "daily_note") {
        return Some((Local::now().date_naive(), DailyAliasKind::LatestOrToday));
    }
    if let Some(iso_str) = lower.strip_prefix("daily:") {
        if let Ok(parsed) = NaiveDate::parse_from_str(iso_str.trim(), "%Y-%m-%d") {
            return Some((parsed, DailyAliasKind::ExactDate));
        }
    }
    None
}

fn query_block_by_id(conn: &Connection, id: &str) -> Result<Option<BlockRecordDto>, String> {
    conn.query_row(
        "SELECT id, parent_id, space_id, folder_id, type,
                content_json, style_json, rank, created_at, updated_at, is_deleted
         FROM blocks WHERE id = ?1",
        params![id],
        row_to_block_dto,
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn extract_year_tokens(raw: &str) -> Vec<i32> {
    let bytes = raw.as_bytes();
    let mut years = Vec::new();
    let mut i = 0usize;
    while i + 4 <= bytes.len() {
        let prev_is_digit = i > 0 && bytes[i - 1].is_ascii_digit();
        let next_is_digit = i + 4 < bytes.len() && bytes[i + 4].is_ascii_digit();
        if !prev_is_digit
            && !next_is_digit
            && bytes[i] == b'2'
            && bytes[i + 1] == b'0'
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3].is_ascii_digit()
        {
            if let Ok(y) = raw[i..i + 4].parse::<i32>() {
                years.push(y);
            }
            i += 4;
            continue;
        }
        i += 1;
    }
    years
}

fn daily_note_matches_target_year(doc: &BlockRecordDto, target_year: i32) -> bool {
    let id_years = extract_year_tokens(&doc.id);
    if !id_years.is_empty() {
        return id_years.iter().all(|&y| y == target_year);
    }

    let daily_date_str = doc
        .content
        .get("dailyDate")
        .and_then(Value::as_str)
        .unwrap_or("");
    let dd_years = extract_year_tokens(daily_date_str);
    if !dd_years.is_empty() {
        return dd_years.iter().all(|&y| y == target_year);
    }

    let subtitle_str = doc
        .content
        .get("subtitle")
        .and_then(Value::as_str)
        .or_else(|| doc.content.get("secondaryText").and_then(Value::as_str))
        .unwrap_or("");
    let sub_years = extract_year_tokens(subtitle_str);
    if !sub_years.is_empty() {
        return sub_years.iter().all(|&y| y == target_year);
    }

    let title_str = doc
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| doc.content.get("text").and_then(Value::as_str))
        .unwrap_or("");
    let title_years = extract_year_tokens(title_str);
    if !title_years.is_empty() {
        return title_years.iter().all(|&y| y == target_year);
    }

    DateTime::from_timestamp_millis(doc.updated_at)
        .map(|dt| dt.with_timezone(&Local).year() == target_year)
        .unwrap_or(false)
}

/// Resolves a Page or Card container by exact `page_id`, enclosing `block_id`, or Daily Note alias (`"today"` / `"daily"`).
fn resolve_target_container(
    conn: &Connection,
    page_id_or_alias: &str,
    auto_create_daily: bool,
) -> Result<(BlockRecordDto, bool), String> {
    let trimmed = page_id_or_alias.trim();
    if trimmed.is_empty() {
        return Err("page_id must not be empty".to_string());
    }

    if let Some((target_date, alias_kind)) = parse_daily_alias_target(trimmed) {
        let daily_label = format!("{}月{}日", target_date.month(), target_date.day());
        let iso_str = target_date.format("%Y-%m-%d").to_string();
        let iso_id = format!("doc-daily-{iso_str}");
        let target_year = target_date.year();
        let year_prefixed_label = format!("{target_year}年{daily_label}");

        // 1. Exact daily note ID or ISO date in `space-personal`
        let exact_daily: Option<BlockRecordDto> = conn
            .query_row(
                "SELECT id, parent_id, space_id, folder_id, type,
                        content_json, style_json, rank, created_at, updated_at, is_deleted
                 FROM blocks
                 WHERE is_deleted = 0 AND type = 'page' AND space_id = 'space-personal'
                   AND (id = ?1 OR json_extract(content_json, '$.dailyDate') = ?2)
                 ORDER BY updated_at DESC
                 LIMIT 1",
                params![iso_id, iso_str],
                row_to_block_dto,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(found) = exact_daily {
            return Ok((found, false));
        }

        // 2. Match `M月D日` / `YYYY年M月D日` within `space-personal` with year-awareness
        let mut daily_stmt = conn
            .prepare(
                "SELECT id, parent_id, space_id, folder_id, type,
                        content_json, style_json, rank, created_at, updated_at, is_deleted
                 FROM blocks
                 WHERE is_deleted = 0 AND type = 'page' AND space_id = 'space-personal'
                   AND json_extract(content_json, '$.dailyDate') IN (?1, ?2)
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let candidates = daily_stmt
            .query_map(params![daily_label, year_prefixed_label], row_to_block_dto)
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;

        if let Some(matched) = candidates
            .into_iter()
            .find(|doc| daily_note_matches_target_year(doc, target_year))
        {
            return Ok((matched, false));
        }

        if !auto_create_daily {
            // Only bare `"daily"` / `"daily-note"` / `"daily_note"` on read-only paths may fall back
            // to the latest non-deleted Daily Note in `space-personal`.
            // Explicit `"today"` and `"daily:YYYY-MM-DD"` MUST NEVER resolve to an older/different date.
            if alias_kind == DailyAliasKind::LatestOrToday {
                let latest_daily: Option<BlockRecordDto> = conn
                    .query_row(
                        "SELECT id, parent_id, space_id, folder_id, type,
                                content_json, style_json, rank, created_at, updated_at, is_deleted
                         FROM blocks
                         WHERE is_deleted = 0 AND type = 'page' AND space_id = 'space-personal'
                           AND json_extract(content_json, '$.dailyDate') IS NOT NULL
                         ORDER BY updated_at DESC
                         LIMIT 1",
                        [],
                        row_to_block_dto,
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;

                if let Some(fallback) = latest_daily {
                    return Ok((fallback, false));
                }
            }
            return Err(format!(
                "No Daily Note found for {} yet; use append_to_page(\"today\", ...) to create it automatically.",
                target_date.format("%Y-%m-%d")
            ));
        }

        // Auto-create today's Craft Daily Note at the top of `space-personal`
        let has_life_folder: bool = conn
            .query_row(
                "SELECT 1 FROM folders WHERE id = 'folder-life' LIMIT 1",
                [],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);

        let first_root_rank: Option<String> = conn
            .query_row(
                "SELECT rank FROM blocks WHERE parent_id IS NULL AND is_deleted = 0 ORDER BY rank ASC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let rank = generate_rank_between(None, first_root_rank.as_deref());
        let title = format!(
            "{} 年 {} 月 {} 日 · 今日随记",
            target_date.year(),
            target_date.month(),
            target_date.day()
        );
        let subtitle = format!(
            "{} · Daily Note · Agent 自动同步记录",
            chinese_weekday(target_date.weekday())
        );

        let created = upsert_block_record(
            conn,
            UpsertBlockInput {
                id: iso_id,
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: if has_life_folder {
                    Some("folder-life".to_string())
                } else {
                    None
                },
                block_type: "page".to_string(),
                content: json!({
                    "title": title,
                    "text": title,
                    "subtitle": subtitle,
                    "icon": "📅",
                    "dailyDate": daily_label,
                    "starred": false
                }),
                style: json!({
                    "hierarchy": "title",
                    "decoration": "none",
                    "align": "left",
                    "listStyle": "none",
                    "color": "default",
                    "pageStyle": {
                        "fontFamily": "sans",
                        "backdrop": "paper",
                        "pageWidth": "standard",
                        "showCoverBand": false,
                        "showSubtitleMeta": true
                    }
                }),
                rank: Some(rank),
                is_deleted: Some(false),
            },
        )?;

        return Ok((created, true));
    }

    // Exact lookup by ID (accepts Page ID, Card Subpage ID, or any child Block ID walking up across non-container blocks)
    if let Some(row) = query_block_by_id(conn, trimmed)? {
        if row.is_deleted || is_block_or_ancestor_trashed(conn, &row.id)? {
            return Err(format!("Page or block '{trimmed}' is in Trash (soft-deleted)"));
        }
        if row.block_type == "page" || row.block_type == "card" {
            return Ok((row, false));
        }
        let mut cursor = row.parent_id.clone();
        let mut visited = HashSet::new();
        for _ in 0..128 {
            let Some(pid) = cursor else {
                break;
            };
            if !visited.insert(pid.clone()) {
                break;
            }
            let Some(parent_row) = query_block_by_id(conn, &pid)? else {
                break;
            };
            if parent_row.is_deleted {
                return Err(format!("Page or block '{trimmed}' is in Trash (soft-deleted)"));
            }
            if parent_row.block_type == "page" || parent_row.block_type == "card" {
                return Ok((parent_row, false));
            }
            cursor = parent_row.parent_id;
        }
    }

    Err(format!(
        "Page '{trimmed}' not found. Call `search_knowledge` first to look up a valid `page_id`, or pass \"today\" for today's Daily Note."
    ))
}

fn insert_parsed_blocks_recursive(
    conn: &Connection,
    parent_id: &str,
    space_id: &str,
    specs: &[ParsedBlockSpec],
    starting_prev_rank: Option<String>,
    created_block_ids: &mut Vec<String>,
    affected_page_ids: &mut Vec<String>,
) -> Result<(), String> {
    let mut prev_rank = starting_prev_rank;

    for spec in specs {
        let rank = generate_rank_between(prev_rank.as_deref(), None);
        let is_card = spec.block_type == "card";
        let blk_id = if is_card {
            new_short_id("card")
        } else {
            new_short_id("blk")
        };

        upsert_block_record(
            conn,
            UpsertBlockInput {
                id: blk_id.clone(),
                parent_id: Some(parent_id.to_string()),
                space_id: Some(space_id.to_string()),
                folder_id: None,
                block_type: spec.block_type.clone(),
                content: spec.content.clone(),
                style: spec.style.clone(),
                rank: Some(rank.clone()),
                is_deleted: Some(false),
            },
        )?;

        created_block_ids.push(blk_id.clone());
        prev_rank = Some(rank);

        if is_card {
            affected_page_ids.push(blk_id.clone());
            if !spec.children.is_empty() {
                insert_parsed_blocks_recursive(
                    conn,
                    &blk_id,
                    space_id,
                    &spec.children,
                    None,
                    created_block_ids,
                    affected_page_ids,
                )?;
            }
        }
    }

    Ok(())
}

pub fn list_agent_pages(conn: &Connection) -> Result<Vec<AgentPageSummary>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, space_id, folder_id, type, content_json, updated_at
             FROM blocks
             WHERE is_deleted = 0 AND type IN ('page', 'card')
             ORDER BY CASE WHEN type = 'page' THEN 0 ELSE 1 END, updated_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |r| {
            let id: String = r.get(0)?;
            let parent_id: Option<String> = r.get(1)?;
            let space_id: String = r.get(2)?;
            let folder_id: Option<String> = r.get(3)?;
            let btype: String = r.get(4)?;
            let cjson: String = r.get(5)?;
            let updated_at: i64 = r.get(6)?;
            let content = parse_json_or_empty(&cjson);

            let title = content
                .get("title")
                .and_then(Value::as_str)
                .or_else(|| content.get("text").and_then(Value::as_str))
                .unwrap_or("未命名文档")
                .to_string();
            let subtitle = content
                .get("subtitle")
                .and_then(Value::as_str)
                .or_else(|| content.get("secondaryText").and_then(Value::as_str))
                .unwrap_or("")
                .to_string();
            let default_icon = if btype == "card" { "🗂️" } else { "📝" };
            let icon = content
                .get("icon")
                .and_then(Value::as_str)
                .unwrap_or(default_icon)
                .to_string();
            let daily_date = content
                .get("dailyDate")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            let starred = content
                .get("starred")
                .and_then(Value::as_bool)
                .unwrap_or(false);

            Ok(AgentPageSummary {
                page_id: id,
                parent_id,
                space_id,
                folder_id,
                container_type: btype,
                title,
                subtitle,
                icon,
                daily_date,
                starred,
                updated_at,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    Ok(rows)
}

pub fn agent_search_knowledge(
    conn: &Connection,
    args: SearchKnowledgeArgs,
) -> Result<SearchKnowledgeOutput, String> {
    let limit = args.limit.unwrap_or(15).clamp(1, 60);
    let raw_query = args.query.clone();
    let res = search_blocks_fts(
        conn,
        SearchBlocksInput {
            query: args.query,
            space_id: args.space_id,
            limit: Some(limit),
        },
    )?;

    let hits = res
        .hits
        .into_iter()
        .map(|h| AgentSearchHit {
            block_id: h.block_id,
            page_id: h.page_id,
            block_type: h.block_type,
            space_id: h.space_id,
            page_title: h.page_title,
            page_icon: h.page_icon,
            breadcrumb: h.breadcrumb,
            title: h.title,
            snippet: h.snippet,
            updated_at: h.updated_at,
        })
        .collect();

    Ok(SearchKnowledgeOutput {
        query: raw_query,
        elapsed_ms: res.elapsed_ms,
        total_indexed: res.total_indexed,
        hits,
    })
}

fn collect_nested_children_recursive(
    conn: &Connection,
    blocks: &[BlockRecordDto],
    out: &mut HashMap<String, Vec<BlockRecordDto>>,
    visited: &mut HashSet<String>,
) {
    for blk in blocks {
        if matches!(blk.block_type.as_str(), "card" | "toggle") && visited.insert(blk.id.clone()) {
            if let Ok(sub_children) = query_page_blocks(conn, &blk.id) {
                if !sub_children.is_empty() {
                    collect_nested_children_recursive(conn, &sub_children, out, visited);
                    out.insert(blk.id.clone(), sub_children);
                } else {
                    out.insert(blk.id.clone(), Vec::new());
                }
            }
        }
    }
}

fn collect_nested_children_map(
    conn: &Connection,
    blocks: &[BlockRecordDto],
) -> HashMap<String, Vec<BlockRecordDto>> {
    let mut map = HashMap::new();
    let mut visited = HashSet::new();
    collect_nested_children_recursive(conn, blocks, &mut map, &mut visited);
    map
}

pub fn agent_get_page_markdown(
    conn: &Connection,
    args: GetPageMarkdownArgs,
) -> Result<GetPageMarkdownOutput, String> {
    let (container, _) = resolve_target_container(conn, &args.page_id, false)?;
    let blocks = query_page_blocks(conn, &container.id)?;

    // Also load nested Card & Toggle children so subpage cards and DB-nested toggle rows render completely
    let subcard_children_map = collect_nested_children_map(conn, &blocks);

    let markdown = serialize_page_to_markdown(&container, &blocks, &subcard_children_map);

    let title = container
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("text").and_then(Value::as_str))
        .unwrap_or("未命名文档")
        .to_string();
    let subtitle = container
        .content
        .get("subtitle")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("secondaryText").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();
    let default_icon = if container.block_type == "card" {
        "🗂️"
    } else {
        "📝"
    };
    let icon = container
        .content
        .get("icon")
        .and_then(Value::as_str)
        .unwrap_or(default_icon)
        .to_string();

    Ok(GetPageMarkdownOutput {
        page_id: container.id,
        parent_id: container.parent_id,
        space_id: container.space_id,
        folder_id: container.folder_id,
        container_type: container.block_type,
        title,
        subtitle,
        icon,
        block_count: blocks.len(),
        updated_at: container.updated_at,
        markdown,
    })
}

pub fn agent_create_page(
    conn: &Connection,
    args: CreatePageArgs,
    source: &str,
) -> Result<(CreatePageOutput, BlocksChangedEventPayload), String> {
    let clean_title = args.title.trim();
    if clean_title.is_empty() {
        return Err("title must not be empty".to_string());
    }

    // Resolve optional `parent_id`:
    // - Matches `spaces.id` -> root `page` in that Space
    // - Matches `folders.id` -> root `page` inside that Folder
    // - Matches `blocks.id` (Page or Card) -> nested Craft `card` subpage under that Page/Card
    let raw_parent = args
        .parent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut resolved_block_parent_id: Option<String> = None;
    let mut resolved_space_id = args
        .space_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "space-personal".to_string());
    let mut resolved_folder_id = args.folder_id.clone().filter(|s| !s.trim().is_empty());
    let mut container_type = "page".to_string();

    if let Some(pid) = raw_parent {
        // 1) Is `pid` a Space ID?
        let matched_space: Option<String> = conn
            .query_row("SELECT id FROM spaces WHERE id = ?1", params![pid], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(sp_id) = matched_space {
            resolved_space_id = sp_id;
        } else {
            // 2) Is `pid` a Folder ID?
            let matched_folder: Option<(String, String)> = conn
                .query_row(
                    "SELECT id, space_id FROM folders WHERE id = ?1",
                    params![pid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            if let Some((f_id, sp_id)) = matched_folder {
                resolved_folder_id = Some(f_id);
                resolved_space_id = sp_id;
            } else {
                // 3) Resolve `pid` as a parent Page or Card block!
                let (parent_container, _) = resolve_target_container(conn, pid, false)?;
                resolved_block_parent_id = Some(parent_container.id);
                resolved_space_id = parent_container.space_id;
                resolved_folder_id = None;
                container_type = "card".to_string();
            }
        }
    }

    if resolved_block_parent_id.is_none() {
        let space_exists: bool = conn
            .query_row(
                "SELECT 1 FROM spaces WHERE id = ?1 LIMIT 1",
                params![resolved_space_id],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);
        if !space_exists {
            return Err(format!("Space '{resolved_space_id}' not found"));
        }

        if let Some(ref fid) = resolved_folder_id {
            let folder_space: Option<String> = conn
                .query_row(
                    "SELECT space_id FROM folders WHERE id = ?1 LIMIT 1",
                    params![fid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some(f_space) = folder_space else {
                return Err(format!("Folder '{fid}' not found"));
            };
            if f_space != resolved_space_id {
                return Err(format!(
                    "Folder '{fid}' belongs to space '{f_space}', not '{resolved_space_id}'"
                ));
            }
        }
    }

    let parsed_specs = parse_markdown_to_blocks(&args.markdown_content, Some(clean_title));

    let subtitle = args
        .subtitle
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            parsed_specs
                .iter()
                .find(|s| s.block_type != "heading" && s.block_type != "divider")
                .and_then(|s| s.content.get("text").and_then(Value::as_str))
                .map(|txt| {
                    let single_line = txt.lines().next().unwrap_or("").trim();
                    let chars: Vec<char> = single_line.chars().collect();
                    if chars.len() > 76 {
                        format!("{}…", chars[..76].iter().collect::<String>())
                    } else {
                        single_line.to_string()
                    }
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    if source == "ipc-import" {
                        "从 Markdown 导入的文档".to_string()
                    } else {
                        "由 AI Agent 通过本地 MCP 写入".to_string()
                    }
                })
        });

    let icon = args
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if container_type == "card" { "🗂️" } else { "🤖" })
        .to_string();

    let page_id = if container_type == "card" {
        new_short_id("card")
    } else {
        new_short_id("doc")
    };

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    // Compute rank: root pages go to the top of the workspace; child subpage cards append at bottom of parent page
    let container_rank = if let Some(ref p_id) = resolved_block_parent_id {
        let last_rank: Option<String> = tx
            .query_row(
                "SELECT rank FROM blocks WHERE parent_id = ?1 AND is_deleted = 0 ORDER BY rank DESC LIMIT 1",
                params![p_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        generate_rank_between(last_rank.as_deref(), None)
    } else {
        let first_root_rank: Option<String> = tx
            .query_row(
                "SELECT rank FROM blocks WHERE parent_id IS NULL AND is_deleted = 0 ORDER BY rank ASC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        generate_rank_between(None, first_root_rank.as_deref())
    };

    let container_content = if container_type == "card" {
        json!({
            "title": clean_title,
            "text": clean_title,
            "subtitle": subtitle,
            "secondaryText": subtitle,
            "icon": icon,
            "cardBadge": "Agent Card",
            "cardTheme": "ocean",
            "starred": false
        })
    } else {
        json!({
            "title": clean_title,
            "text": clean_title,
            "subtitle": subtitle,
            "icon": icon,
            "starred": false
        })
    };

    let container_style = if container_type == "card" {
        json!({
            "hierarchy": "strong",
            "decoration": "block",
            "align": "left",
            "listStyle": "none",
            "color": "blue",
            "pageStyle": {
                "fontFamily": "sans",
                "backdrop": "slate",
                "pageWidth": "standard",
                "showCoverBand": true,
                "showSubtitleMeta": true
            }
        })
    } else {
        json!({
            "hierarchy": "title",
            "decoration": "none",
            "align": "left",
            "listStyle": "none",
            "color": "default",
            "pageStyle": {
                "fontFamily": "sans",
                "backdrop": "default",
                "pageWidth": "standard",
                "showCoverBand": true,
                "showSubtitleMeta": true
            }
        })
    };

    upsert_block_record(
        &tx,
        UpsertBlockInput {
            id: page_id.clone(),
            parent_id: resolved_block_parent_id.clone(),
            space_id: Some(resolved_space_id.clone()),
            folder_id: resolved_folder_id.clone(),
            block_type: container_type.clone(),
            content: container_content,
            style: container_style,
            rank: Some(container_rank),
            is_deleted: Some(false),
        },
    )?;

    let mut created_block_ids = Vec::new();
    let mut affected_page_ids = vec![page_id.clone()];
    if let Some(ref p_id) = resolved_block_parent_id {
        affected_page_ids.push(p_id.clone());
        let now_ms = chrono::Utc::now().timestamp_millis();
        tx.execute(
            "UPDATE blocks SET updated_at = ?1 WHERE id = ?2",
            params![now_ms, p_id],
        )
        .map_err(|e| e.to_string())?;
    }

    insert_parsed_blocks_recursive(
        &tx,
        &page_id,
        &resolved_space_id,
        &parsed_specs,
        None,
        &mut created_block_ids,
        &mut affected_page_ids,
    )?;

    tx.commit().map_err(|e| e.to_string())?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let kind_cn = if container_type == "card" {
        "嵌套卡片"
    } else {
        "页面"
    };
    let event = BlocksChangedEventPayload {
        parent_id: resolved_block_parent_id.clone(),
        affected_page_ids,
        source: source.to_string(),
        action: "create_page".to_string(),
        summary: format!("Agent 创建了{kind_cn}「{clean_title}」"),
        timestamp: now_ms,
    };

    Ok((
        CreatePageOutput {
            page_id,
            parent_id: resolved_block_parent_id,
            container_type,
            space_id: resolved_space_id,
            folder_id: resolved_folder_id,
            title: clean_title.to_string(),
            created_blocks: created_block_ids.len(),
            block_ids: created_block_ids,
        },
        event,
    ))
}

pub fn agent_append_to_page(
    conn: &Connection,
    args: AppendToPageArgs,
    source: &str,
) -> Result<(AppendToPageOutput, BlocksChangedEventPayload), String> {
    let parsed_specs = parse_markdown_to_blocks(&args.markdown_content, None);
    if parsed_specs.is_empty() {
        return Err("markdown_content must contain at least one non-empty block".to_string());
    }

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let (container, created_daily_note) = resolve_target_container(&tx, &args.page_id, true)?;

    let last_rank: Option<String> = tx
        .query_row(
            "SELECT rank FROM blocks WHERE parent_id = ?1 AND is_deleted = 0 ORDER BY rank DESC LIMIT 1",
            params![container.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let mut created_block_ids = Vec::new();
    let mut affected_page_ids = vec![container.id.clone()];

    insert_parsed_blocks_recursive(
        &tx,
        &container.id,
        &container.space_id,
        &parsed_specs,
        last_rank,
        &mut created_block_ids,
        &mut affected_page_ids,
    )?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    tx.execute(
        "UPDATE blocks SET updated_at = ?1 WHERE id = ?2",
        params![now_ms, container.id],
    )
    .map_err(|e| e.to_string())?;

    tx.commit().map_err(|e| e.to_string())?;

    let page_title = container
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("text").and_then(Value::as_str))
        .unwrap_or("未命名文档")
        .to_string();

    let appended_count = created_block_ids.len();
    let event = BlocksChangedEventPayload {
        parent_id: if created_daily_note {
            None
        } else {
            Some(container.id.clone())
        },
        affected_page_ids,
        source: source.to_string(),
        action: "append_to_page".to_string(),
        summary: format!("Agent 向「{page_title}」追加了 {appended_count} 个块"),
        timestamp: now_ms,
    };

    Ok((
        AppendToPageOutput {
            page_id: container.id,
            page_title,
            appended_blocks: appended_count,
            block_ids: created_block_ids,
            created_daily_note,
        },
        event,
    ))
}

fn build_page_tree_node(
    summary: &AgentPageSummary,
    children_by_parent: &HashMap<String, Vec<AgentPageSummary>>,
    block_counts: &HashMap<String, usize>,
    depth: usize,
) -> AgentPageTreeNode {
    let children = if depth >= 12 {
        Vec::new()
    } else {
        children_by_parent
            .get(&summary.page_id)
            .map(|kids| {
                kids.iter()
                    .map(|k| build_page_tree_node(k, children_by_parent, block_counts, depth + 1))
                    .collect()
            })
            .unwrap_or_default()
    };

    AgentPageTreeNode {
        page_id: summary.page_id.clone(),
        parent_id: summary.parent_id.clone(),
        space_id: summary.space_id.clone(),
        folder_id: summary.folder_id.clone(),
        container_type: summary.container_type.clone(),
        title: summary.title.clone(),
        subtitle: summary.subtitle.clone(),
        icon: summary.icon.clone(),
        daily_date: summary.daily_date.clone(),
        starred: summary.starred,
        block_count: *block_counts.get(&summary.page_id).unwrap_or(&0),
        updated_at: summary.updated_at,
        children,
    }
}

pub fn agent_list_workspace_structure(
    conn: &Connection,
    args: ListWorkspaceStructureArgs,
) -> Result<ListWorkspaceStructureOutput, String> {
    let filter_space = args
        .space_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let mut space_stmt = conn
        .prepare(
            "SELECT id, name, badge, accent_gradient, role_label, rank
             FROM spaces
             WHERE (?1 IS NULL OR id = ?1)
             ORDER BY rank ASC",
        )
        .map_err(|e| e.to_string())?;
    let raw_spaces = space_stmt
        .query_map(params![filter_space], |row| {
            Ok(SpaceRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                badge: row.get(2)?,
                accent_gradient: row.get(3)?,
                role_label: row.get(4)?,
                rank: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    if let Some(ref sp_id) = filter_space {
        if raw_spaces.is_empty() {
            return Err(format!("Space '{sp_id}' not found"));
        }
    }

    let mut folder_stmt = conn
        .prepare(
            "SELECT id, space_id, parent_id, name, icon, accent_color, rank
             FROM folders
             WHERE (?1 IS NULL OR space_id = ?1)
             ORDER BY rank ASC",
        )
        .map_err(|e| e.to_string())?;
    let raw_folders = folder_stmt
        .query_map(params![filter_space], |row| {
            Ok(FolderRecord {
                id: row.get(0)?,
                space_id: row.get(1)?,
                parent_id: row.get(2)?,
                name: row.get(3)?,
                icon: row.get(4)?,
                accent_color: row.get(5)?,
                rank: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let all_pages = list_agent_pages(conn)?;
    let pages: Vec<AgentPageSummary> = all_pages
        .into_iter()
        .filter(|p| {
            filter_space
                .as_deref()
                .map(|sp| p.space_id == sp)
                .unwrap_or(true)
        })
        .collect();

    // Count active direct child blocks per container
    let mut block_counts: HashMap<String, usize> = HashMap::new();
    {
        let mut count_stmt = conn
            .prepare(
                "SELECT parent_id, COUNT(*) FROM blocks
                 WHERE is_deleted = 0 AND parent_id IS NOT NULL
                 GROUP BY parent_id",
            )
            .map_err(|e| e.to_string())?;
        let rows = count_stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .map_err(|e| e.to_string())?;
        for pair in rows.flatten() {
            block_counts.insert(pair.0, pair.1.max(0) as usize);
        }
    }

    let mut folder_page_ids: HashMap<String, Vec<String>> = HashMap::new();
    let mut children_by_parent: HashMap<String, Vec<AgentPageSummary>> = HashMap::new();
    let mut root_pages_by_space: HashMap<String, Vec<AgentPageSummary>> = HashMap::new();

    for page in &pages {
        if let Some(ref fid) = page.folder_id {
            if page.parent_id.is_none() {
                folder_page_ids
                    .entry(fid.clone())
                    .or_default()
                    .push(page.page_id.clone());
            }
        }
        if let Some(ref pid) = page.parent_id {
            children_by_parent
                .entry(pid.clone())
                .or_default()
                .push(page.clone());
        } else {
            root_pages_by_space
                .entry(page.space_id.clone())
                .or_default()
                .push(page.clone());
        }
    }

    let folders: Vec<AgentFolderNode> = raw_folders
        .into_iter()
        .map(|f| {
            let page_ids = folder_page_ids.remove(&f.id).unwrap_or_default();
            AgentFolderNode {
                id: f.id,
                space_id: f.space_id,
                parent_id: f.parent_id,
                name: f.name,
                icon: f.icon,
                accent_color: f.accent_color,
                rank: f.rank,
                page_ids,
            }
        })
        .collect();

    let spaces: Vec<AgentSpaceNode> = raw_spaces
        .into_iter()
        .map(|sp| {
            let sp_folders: Vec<AgentFolderNode> = folders
                .iter()
                .filter(|f| f.space_id == sp.id)
                .cloned()
                .collect();
            let sp_roots: Vec<AgentPageTreeNode> = root_pages_by_space
                .get(&sp.id)
                .map(|roots| {
                    roots
                        .iter()
                        .map(|r| build_page_tree_node(r, &children_by_parent, &block_counts, 0))
                        .collect()
                })
                .unwrap_or_default();
            AgentSpaceNode {
                id: sp.id,
                name: sp.name,
                badge: sp.badge,
                accent_gradient: sp.accent_gradient,
                role_label: sp.role_label,
                rank: sp.rank,
                folders: sp_folders,
                root_pages: sp_roots,
            }
        })
        .collect();

    let total_spaces = spaces.len();
    let total_folders = folders.len();
    let total_pages = pages.len();

    Ok(ListWorkspaceStructureOutput {
        filter_space_id: filter_space,
        spaces,
        folders,
        pages,
        total_spaces,
        total_folders,
        total_pages,
    })
}

/// Atomically replaces a page/card's child blocks with freshly parsed Markdown blocks while
/// preserving page ID, parent/folder/space binding, and page style.
pub fn agent_update_page_markdown(
    conn: &Connection,
    args: UpdatePageMarkdownArgs,
    source: &str,
) -> Result<(UpdatePageMarkdownOutput, BlocksChangedEventPayload), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let allow_auto_create_today = matches!(
        parse_daily_alias_target(&args.page_id),
        Some((_, DailyAliasKind::Today | DailyAliasKind::LatestOrToday))
    );
    let (container, created_daily_note) =
        resolve_target_container(&tx, &args.page_id, allow_auto_create_today)?;

    let mut next_content = container.content.clone();
    if !next_content.is_object() {
        next_content = json!({});
    }

    let existing_title = next_content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| next_content.get("text").and_then(Value::as_str))
        .unwrap_or("未命名文档")
        .to_string();

    let effective_title = match args.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(new_t) => {
            next_content["title"] = Value::String(new_t.to_string());
            next_content["text"] = Value::String(new_t.to_string());
            new_t.to_string()
        }
        None => existing_title,
    };

    let effective_subtitle = match args.subtitle {
        Some(raw_sub) => {
            let clean_sub = raw_sub.trim().to_string();
            next_content["subtitle"] = Value::String(clean_sub.clone());
            if container.block_type == "card" {
                next_content["secondaryText"] = Value::String(clean_sub.clone());
            }
            clean_sub
        }
        None => next_content
            .get("subtitle")
            .and_then(Value::as_str)
            .or_else(|| next_content.get("secondaryText").and_then(Value::as_str))
            .unwrap_or("")
            .to_string(),
    };

    // Permanently replace all descendant blocks of this container (preserving container itself)
    tx.execute(
        "WITH RECURSIVE children(id) AS (
            SELECT id FROM blocks WHERE parent_id = ?1
            UNION
            SELECT b.id FROM blocks b JOIN children c ON b.parent_id = c.id
        )
        DELETE FROM block_links
        WHERE source_block_id IN (SELECT id FROM children)
           OR target_block_id IN (SELECT id FROM children)",
        params![container.id],
    )
    .map_err(|e| e.to_string())?;

    let replaced_blocks = tx
        .execute(
            "WITH RECURSIVE children(id) AS (
                SELECT id FROM blocks WHERE parent_id = ?1
                UNION
                SELECT b.id FROM blocks b JOIN children c ON b.parent_id = c.id
            )
            DELETE FROM blocks WHERE id IN (SELECT id FROM children)",
            params![container.id],
        )
        .map_err(|e| e.to_string())?;

    let parsed_specs = parse_markdown_to_blocks(&args.markdown_content, Some(&effective_title));
    let mut created_block_ids = Vec::new();
    let mut affected_page_ids = vec![container.id.clone()];
    if let Some(ref pid) = container.parent_id {
        affected_page_ids.push(pid.clone());
    }

    insert_parsed_blocks_recursive(
        &tx,
        &container.id,
        &container.space_id,
        &parsed_specs,
        None,
        &mut created_block_ids,
        &mut affected_page_ids,
    )?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let content_str = serde_json::to_string(&next_content).map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE blocks SET content_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![content_str, now_ms, container.id],
    )
    .map_err(|e| e.to_string())?;

    sync_block_embedding(&tx, &container.id, &next_content, false, now_ms)?;
    sync_block_links_for_block(
        &tx,
        &container.id,
        &container.block_type,
        container.parent_id.as_deref(),
        &container.space_id,
        &next_content,
        false,
        now_ms,
    )?;

    tx.commit().map_err(|e| e.to_string())?;

    let created_count = created_block_ids.len();
    let event = BlocksChangedEventPayload {
        parent_id: if created_daily_note {
            None
        } else {
            Some(container.id.clone())
        },
        affected_page_ids,
        source: source.to_string(),
        action: "update_page_markdown".to_string(),
        summary: format!("Agent 更新了「{effective_title}」（写入 {created_count} 个块）"),
        timestamp: now_ms,
    };

    Ok((
        UpdatePageMarkdownOutput {
            page_id: container.id,
            parent_id: container.parent_id,
            container_type: container.block_type,
            space_id: container.space_id,
            title: effective_title,
            subtitle: effective_subtitle,
            replaced_blocks,
            created_blocks: created_count,
            block_ids: created_block_ids,
        },
        event,
    ))
}

/// Soft-deletes (or restores when `restore == Some(true)`) a page, card, or block subtree and emits live sync event.
pub fn agent_delete_page_or_block(
    conn: &Connection,
    args: DeletePageOrBlockArgs,
    source: &str,
) -> Result<(DeletePageOrBlockOutput, BlocksChangedEventPayload), String> {
    let clean_id = args.id.trim();
    if clean_id.is_empty() {
        return Err("id must not be empty".to_string());
    }

    let target = query_block_by_id(conn, clean_id)?
        .ok_or_else(|| format!("Page or block '{clean_id}' not found"))?;

    let restore = args.restore.unwrap_or(false);
    let affected_blocks = delete_block_subtree(
        conn,
        DeleteBlockInput {
            id: target.id.clone(),
            is_deleted: Some(!restore),
            permanent: Some(false),
        },
    )?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    if let Some(ref pid) = target.parent_id {
        let _ = conn.execute(
            "UPDATE blocks SET updated_at = ?1 WHERE id = ?2",
            params![now_ms, pid],
        );
    }

    let title = target
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| target.content.get("text").and_then(Value::as_str))
        .map(|s| {
            let trimmed = s.trim();
            let chars: Vec<char> = trimmed.chars().collect();
            if chars.len() > 40 {
                format!("{}…", chars[..40].iter().collect::<String>())
            } else {
                trimmed.to_string()
            }
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| target.id.clone());

    let mut affected_page_ids = Vec::new();
    if target.block_type == "page" || target.block_type == "card" {
        affected_page_ids.push(target.id.clone());
    }
    if let Some(ref pid) = target.parent_id {
        affected_page_ids.push(pid.clone());
    }

    let action = if restore {
        "restore_page_or_block"
    } else {
        "delete_page_or_block"
    };
    let summary = if restore {
        format!("Agent 从废纸篓恢复了「{title}」")
    } else {
        format!("Agent 将「{title}」移入了废纸篓")
    };

    let event = BlocksChangedEventPayload {
        parent_id: target.parent_id.clone(),
        affected_page_ids,
        source: source.to_string(),
        action: action.to_string(),
        summary,
        timestamp: now_ms,
    };

    Ok((
        DeletePageOrBlockOutput {
            id: target.id,
            parent_id: target.parent_id,
            block_type: target.block_type,
            title,
            restored: restore,
            affected_blocks,
        },
        event,
    ))
}

/// Creates a folder via MCP/REST Agent API and emits `db:blocks-changed` so Sidebar updates live.
pub fn agent_create_folder(
    conn: &Connection,
    args: AgentCreateFolderArgs,
    source: &str,
) -> Result<(AgentCreateFolderOutput, BlocksChangedEventPayload), String> {
    let clean_parent_id = args
        .parent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let resolved_space_id = if let Some(ref sp) = args
        .space_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        (*sp).to_string()
    } else if clean_parent_id.is_some() {
        // Let `create_folder_record` inherit `space_id` from parent folder
        String::new()
    } else {
        conn.query_row(
            "SELECT id FROM spaces ORDER BY rank ASC LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| "space-personal".to_string())
    };

    let folder = create_folder_record(
        conn,
        CreateFolderInput {
            space_id: resolved_space_id,
            parent_id: clean_parent_id,
            name: args.name,
            icon: args.icon,
            accent_color: args.accent_color,
        },
    )?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let event = BlocksChangedEventPayload {
        parent_id: None,
        affected_page_ids: Vec::new(),
        source: source.to_string(),
        action: "create_folder".to_string(),
        summary: format!("Agent 创建了文件夹「{}」", folder.name),
        timestamp: now_ms,
    };

    Ok((
        AgentCreateFolderOutput {
            id: folder.id,
            space_id: folder.space_id,
            parent_id: folder.parent_id,
            name: folder.name,
            icon: folder.icon,
            accent_color: folder.accent_color,
            rank: folder.rank,
        },
        event,
    ))
}

// ============================================================================
// Milestone M2: Settings, Backlinks, Templates, Tasks/Tags, Assets & Export
// ============================================================================

const APP_SETTINGS_GLOBAL_KEY: &str = "global";
const MAX_ASSET_BYTES: usize = 20 * 1024 * 1024; // 20 MiB

fn normalize_app_settings(mut settings: AppSettingsDto, updated_at: i64) -> AppSettingsDto {
    settings.theme = match settings.theme.trim() {
        "light" | "dark" | "system" => settings.theme.trim().to_string(),
        _ => "light".to_string(),
    };
    let trimmed_accent = settings.accent_color.trim();
    if trimmed_accent.is_empty() || !is_safe_css_color(trimmed_accent) {
        settings.accent_color = "#0087FF".to_string();
    } else {
        settings.accent_color = trimmed_accent.to_string();
    }
    settings.default_font = match settings.default_font.trim() {
        "sans" | "serif" | "mono" | "rounded" => settings.default_font.trim().to_string(),
        _ => "sans".to_string(),
    };
    settings.default_page_width = match settings.default_page_width.trim() {
        "standard" | "wide" => settings.default_page_width.trim().to_string(),
        _ => "standard".to_string(),
    };
    settings.completed_task_style = match settings.completed_task_style.trim() {
        "strikethrough" | "faded" | "none" => settings.completed_task_style.trim().to_string(),
        _ => "strikethrough".to_string(),
    };
    settings.block_spacing = match settings.block_spacing.trim() {
        "classic" | "dynamic" => settings.block_spacing.trim().to_string(),
        _ => "classic".to_string(),
    };
    settings.daily_note_template_id = settings
        .daily_note_template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    settings.updated_at = updated_at;
    settings
}

fn validate_and_normalize_app_settings(
    mut settings: AppSettingsDto,
    updated_at: i64,
) -> Result<AppSettingsDto, String> {
    let theme = settings.theme.trim();
    if !matches!(theme, "light" | "dark" | "system") {
        return Err(format!("Invalid theme '{theme}'"));
    }
    settings.theme = theme.to_string();

    let font = settings.default_font.trim();
    if !matches!(font, "sans" | "serif" | "mono" | "rounded") {
        return Err(format!("Invalid defaultFont '{font}'"));
    }
    settings.default_font = font.to_string();

    let width = settings.default_page_width.trim();
    if !matches!(width, "standard" | "wide") {
        return Err(format!("Invalid defaultPageWidth '{width}'"));
    }
    settings.default_page_width = width.to_string();

    let task_style = settings.completed_task_style.trim();
    if !matches!(task_style, "strikethrough" | "faded" | "none") {
        return Err(format!("Invalid completedTaskStyle '{task_style}'"));
    }
    settings.completed_task_style = task_style.to_string();

    let spacing = settings.block_spacing.trim();
    if !matches!(spacing, "classic" | "dynamic") {
        return Err(format!("Invalid blockSpacing '{spacing}'"));
    }
    settings.block_spacing = spacing.to_string();

    let accent = settings.accent_color.trim();
    if accent.is_empty() {
        settings.accent_color = "#0087FF".to_string();
    } else if is_safe_css_color(accent) {
        settings.accent_color = accent.to_string();
    } else {
        return Err(format!("Invalid accentColor '{accent}'"));
    }
    settings.daily_note_template_id = settings
        .daily_note_template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    settings.updated_at = updated_at;
    Ok(settings)
}

pub fn get_app_settings_record(conn: &Connection) -> Result<AppSettingsDto, String> {
    let existing: Option<(String, i64)> = conn
        .query_row(
            "SELECT value_json, updated_at FROM app_settings WHERE key = ?1",
            params![APP_SETTINGS_GLOBAL_KEY],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some((raw_json, updated_at)) = existing {
        let parsed: AppSettingsDto = serde_json::from_str(&raw_json).unwrap_or_default();
        return Ok(normalize_app_settings(parsed, updated_at));
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    let defaults = normalize_app_settings(AppSettingsDto::default(), now_ms);
    let value_json = serde_json::to_string(&defaults).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO app_settings (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)",
        params![APP_SETTINGS_GLOBAL_KEY, value_json, now_ms],
    )
    .map_err(|e| e.to_string())?;
    Ok(defaults)
}

pub fn update_app_settings_record(
    conn: &Connection,
    settings: AppSettingsDto,
) -> Result<AppSettingsDto, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let normalized = validate_and_normalize_app_settings(settings, now_ms)?;
    let value_json = serde_json::to_string(&normalized).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at",
        params![APP_SETTINGS_GLOBAL_KEY, value_json, now_ms],
    )
    .map_err(|e| e.to_string())?;
    Ok(normalized)
}

fn resolve_enclosing_page_id(
    conn: &Connection,
    block_id: &str,
    block_type: &str,
    parent_id: Option<&str>,
) -> Result<Option<String>, String> {
    if block_type == "page" || block_type == "card" {
        return Ok(Some(block_id.to_string()));
    }
    let mut cursor = parent_id.map(ToOwned::to_owned);
    let mut visited = HashSet::new();
    for _ in 0..128 {
        let Some(pid) = cursor else {
            return Ok(None);
        };
        if !visited.insert(pid.clone()) {
            return Ok(None);
        }
        let row: Option<(Option<String>, String, i64)> = conn
            .query_row(
                "SELECT parent_id, type, is_deleted FROM blocks WHERE id = ?1",
                params![pid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((next_pid, btype, is_del)) = row else {
            return Ok(None);
        };
        if is_del != 0 {
            return Ok(None);
        }
        if btype == "page" || btype == "card" {
            return Ok(Some(pid));
        }
        cursor = next_pid;
    }
    Ok(None)
}

fn is_valid_id_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-' || c == '_'
}

fn parse_link_href_target(href: &str) -> Option<(String, &'static str)> {
    let trimmed = href.trim();
    if let Some(rest) = trimmed.strip_prefix("craft://block/") {
        let id: String = rest.chars().take_while(|&c| is_valid_id_char(c)).collect();
        if !id.is_empty() {
            return Some((id, "deeplink"));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("craftdocs://open?blockId=") {
        let id: String = rest.chars().take_while(|&c| is_valid_id_char(c)).collect();
        if !id.is_empty() {
            return Some((id, "deeplink"));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("#block:") {
        let id: String = rest.chars().take_while(|&c| is_valid_id_char(c)).collect();
        if !id.is_empty() {
            return Some((id, "inline_link"));
        }
    }
    None
}

fn resolve_wikilink_token(
    conn: &Connection,
    token: &str,
    preferred_space_id: &str,
) -> Result<Option<(String, String)>, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    // 1. Exact block ID match
    let by_id: Option<(String, String)> = conn
        .query_row(
            "SELECT id, COALESCE(json_extract(content_json, '$.title'), json_extract(content_json, '$.text'), id)
             FROM blocks WHERE id = ?1 AND is_deleted = 0 LIMIT 1",
            params![trimmed],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if by_id.is_some() {
        return Ok(by_id);
    }

    // 2. Case-insensitive page/card title match (preferring same space_id)
    let by_title: Option<(String, String)> = conn
        .query_row(
            "SELECT id, COALESCE(json_extract(content_json, '$.title'), json_extract(content_json, '$.text'), id)
             FROM blocks
             WHERE is_deleted = 0
               AND type IN ('page', 'card')
               AND (
                   LOWER(TRIM(COALESCE(json_extract(content_json, '$.title'), ''))) = LOWER(?1)
                   OR LOWER(TRIM(COALESCE(json_extract(content_json, '$.text'), ''))) = LOWER(?1)
               )
             ORDER BY CASE WHEN space_id = ?2 THEN 0 ELSE 1 END, updated_at DESC
             LIMIT 1",
            params![trimmed, preferred_space_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(by_title)
}

fn scan_raw_text_for_links(
    conn: &Connection,
    raw: &str,
    preferred_space_id: &str,
    out: &mut Vec<(String, String, String)>,
) -> Result<(), String> {
    // 1. Scan `[[...]]`
    let mut pos = 0usize;
    while let Some(open_rel) = raw[pos..].find("[[") {
        let start = pos + open_rel + 2;
        if let Some(close_rel) = raw[start..].find("]]") {
            let inside = &raw[start..start + close_rel];
            if !inside.contains('\n') && !inside.trim().is_empty() {
                let (token_part, alias_part) = match inside.split_once('|') {
                    Some((left, right)) => (left.trim(), Some(right.trim())),
                    None => (inside.trim(), None),
                };
                if let Some((target_id, resolved_label)) =
                    resolve_wikilink_token(conn, token_part, preferred_space_id)?
                {
                    let label = alias_part
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&resolved_label)
                        .to_string();
                    out.push((target_id, "wikilink".to_string(), label));
                }
            }
            pos = start + close_rel + 2;
        } else {
            break;
        }
    }

    // 2. Scan `craft://block/<id>`, `craftdocs://open?blockId=<id>`, `@block:<id>`
    for (prefix, link_type) in [
        ("craft://block/", "deeplink"),
        ("craftdocs://open?blockId=", "deeplink"),
        ("@block:", "mention"),
    ] {
        let mut s_pos = 0usize;
        while let Some(found) = raw[s_pos..].find(prefix) {
            let id_start = s_pos + found + prefix.len();
            let id: String = raw[id_start..]
                .chars()
                .take_while(|&c| is_valid_id_char(c))
                .collect();
            if !id.is_empty() {
                out.push((id.clone(), link_type.to_string(), id));
            }
            s_pos = id_start;
        }
    }

    Ok(())
}

pub fn sync_block_links_for_block(
    conn: &Connection,
    block_id: &str,
    block_type: &str,
    parent_id: Option<&str>,
    space_id: &str,
    content: &Value,
    is_deleted: bool,
    now_ms: i64,
) -> Result<(), String> {
    conn.execute(
        "DELETE FROM block_links WHERE source_block_id = ?1",
        params![block_id],
    )
    .map_err(|e| e.to_string())?;

    if is_deleted {
        return Ok(());
    }

    let Some(source_page_id) = resolve_enclosing_page_id(conn, block_id, block_type, parent_id)?
    else {
        return Ok(());
    };

    let mut raw_links: Vec<(String, String, String)> = Vec::new();

    let has_inline_content = content
        .get("inlineContent")
        .and_then(Value::as_array)
        .is_some_and(|nodes| !nodes.is_empty());

    if has_inline_content {
        if let Some(nodes) = content.get("inlineContent").and_then(Value::as_array) {
            for node in nodes {
                let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
                if matches!(ntype, "wikiLink" | "blockLink" | "mention") {
                    if let Some(attrs) = node.get("attrs") {
                        let target = attrs
                            .get("targetId")
                            .or_else(|| attrs.get("blockId"))
                            .or_else(|| attrs.get("id"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        if !target.is_empty() {
                            let label = attrs
                                .get("label")
                                .or_else(|| attrs.get("text"))
                                .and_then(Value::as_str)
                                .unwrap_or(target)
                                .to_string();
                            let ltype = if ntype == "mention" {
                                "mention"
                            } else {
                                "wikilink"
                            };
                            raw_links.push((target.to_string(), ltype.to_string(), label));
                        }
                    }
                    continue;
                }
                if ntype == "text" {
                    let marks = node
                        .get("marks")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    let is_code = marks
                        .iter()
                        .any(|m| m.get("type").and_then(Value::as_str) == Some("code"));
                    if is_code {
                        continue;
                    }
                    let text_val = node.get("text").and_then(Value::as_str).unwrap_or("");
                    for m in &marks {
                        if m.get("type").and_then(Value::as_str) == Some("link") {
                            if let Some(href) = m
                                .get("attrs")
                                .and_then(|a| a.get("href"))
                                .and_then(Value::as_str)
                            {
                                if let Some((target_id, ltype)) = parse_link_href_target(href) {
                                    let label = if text_val.is_empty() {
                                        target_id.clone()
                                    } else {
                                        text_val.to_string()
                                    };
                                    raw_links.push((target_id, ltype.to_string(), label));
                                }
                            }
                        }
                    }
                    if !text_val.is_empty() {
                        scan_raw_text_for_links(conn, text_val, space_id, &mut raw_links)?;
                    }
                }
            }
        }
        for field in ["title", "subtitle"] {
            if let Some(s) = content.get(field).and_then(Value::as_str) {
                if !s.is_empty() {
                    scan_raw_text_for_links(conn, s, space_id, &mut raw_links)?;
                }
            }
        }
    } else {
        for field in ["text", "title", "subtitle"] {
            if let Some(s) = content.get(field).and_then(Value::as_str) {
                if !s.is_empty() {
                    scan_raw_text_for_links(conn, s, space_id, &mut raw_links)?;
                }
            }
        }
    }

    let mut seen: HashSet<(String, String)> = HashSet::new();
    for (target_block_id, link_type, label) in raw_links {
        if target_block_id.is_empty() || target_block_id == block_id {
            continue;
        }
        if !seen.insert((target_block_id.clone(), link_type.clone())) {
            continue;
        }
        let link_id = new_short_id("lnk");
        conn.execute(
            "INSERT INTO block_links (
                id, source_block_id, source_page_id, target_block_id, link_type, label, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                link_id,
                block_id,
                source_page_id,
                target_block_id,
                link_type,
                label,
                now_ms
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

pub fn backfill_block_links_if_empty(conn: &Connection) -> Result<(), String> {
    let link_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM block_links", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if link_count > 0 {
        return Ok(());
    }

    let mut stmt = conn
        .prepare(
            "SELECT id, type, parent_id, space_id, content_json, updated_at
             FROM blocks WHERE is_deleted = 0",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    for (bid, btype, pid, sp_id, content_raw, updated_at) in rows {
        let content = parse_json_or_empty(&content_raw);
        sync_block_links_for_block(
            conn,
            &bid,
            &btype,
            pid.as_deref(),
            &sp_id,
            &content,
            false,
            updated_at,
        )?;
    }

    Ok(())
}

pub fn get_backlinks_record(conn: &Connection, block_id: &str) -> Result<Vec<BacklinkDto>, String> {
    let clean_id = block_id.trim();
    if clean_id.is_empty() {
        return Ok(Vec::new());
    }

    let mut stmt = conn
        .prepare(
            "SELECT bl.id, bl.source_block_id, bl.source_page_id, bl.target_block_id,
                    bl.link_type, bl.label, bl.created_at,
                    src.content_json, pg.type, pg.content_json
             FROM block_links bl
             JOIN blocks src ON src.id = bl.source_block_id
             JOIN blocks pg ON pg.id = bl.source_page_id
             WHERE bl.target_block_id = ?1
               AND src.is_deleted = 0
               AND pg.is_deleted = 0
             ORDER BY bl.created_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let raw_rows = stmt
        .query_map(params![clean_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for (id, src_blk_id, src_pg_id, tgt_id, link_type, label, created_at, src_cjson, pg_type, pg_cjson) in raw_rows {
        if is_block_or_ancestor_trashed(conn, &src_pg_id)? {
            continue;
        }
        let pg_content = parse_json_or_empty(&pg_cjson);
        let source_page_title = pg_content
            .get("title")
            .and_then(Value::as_str)
            .or_else(|| pg_content.get("text").and_then(Value::as_str))
            .unwrap_or("未命名文档")
            .to_string();
        let default_icon = if pg_type == "card" { "🗂️" } else { "📝" };
        let source_page_icon = pg_content
            .get("icon")
            .and_then(Value::as_str)
            .unwrap_or(default_icon)
            .to_string();

        let src_content = parse_json_or_empty(&src_cjson);
        let raw_text = src_content
            .get("text")
            .and_then(Value::as_str)
            .or_else(|| src_content.get("title").and_then(Value::as_str))
            .unwrap_or("");
        let snippet = extract_contextual_snippet(raw_text, &label, 120);

        out.push(BacklinkDto {
            id,
            source_block_id: src_blk_id,
            source_page_id: src_pg_id,
            source_page_title,
            source_page_icon,
            target_block_id: tgt_id,
            link_type,
            label,
            snippet,
            created_at,
        });
    }

    Ok(out)
}

pub fn seed_builtin_templates_if_missing(conn: &Connection) -> Result<(), String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let builtins: [(&str, &str, &str, &str, &str, &str); 7] = [
        (
            "tpl-daily-note",
            "Daily Note",
            "Calendar",
            "📅",
            "今日核心聚焦、待办清单、日程会议与灵感随记",
            "# {{title}}\n\n> 📅 {{date}} · {{weekday}}\n\n## 今日核心聚焦\n- [ ] 完成今天最重要的一件事\n\n## 日程与会议记录\n+ 晨会同步与关键结论\n\n## 灵感与随记\n记录今天的想法、摘录或由 Agent 追加的内容。",
        ),
        (
            "tpl-meeting-notes",
            "Meeting Notes",
            "Meetings",
            "🤝",
            "参会人、议程、核心讨论结论与 Action Items",
            "# {{title}}\n\n> 🤝 {{date}} {{weekday}} · 会议纪要\n\n## 参会人员与背景\n- 主持人：\n- 参会人：\n\n## 议程与讨论要点\n+ 议题一：现状同步\n+ 议题二：关键决策与方案对比\n\n## Action Items\n- [ ] 明确负责人与截止时间",
        ),
        (
            "tpl-weekly-review",
            "Weekly Review",
            "Personal",
            "🧭",
            "本周成果、关键指标、复盘反思与下周优先事项",
            "# {{title}}\n\n> 🧭 周度复盘 · {{date}}\n\n## 本周核心成果\n- \n\n## 关键指标快照\n| 维度 | 目标 | 实际完成 |\n| :--- | :--- | :--- |\n| 交付进度 | 100% | — |\n\n## 反思与改进\n+ 什么做得好？\n+ 下周需要停止或调整的事？\n\n## 下周 Top 3 优先级\n- [ ] 优先级 1",
        ),
        (
            "tpl-project-brief",
            "Project Brief",
            "Work & Product",
            "🚀",
            "背景目标、成功指标、里程碑表格与风险清单",
            "# {{title}}\n\n> 🚀 项目立项书 · {{date}}\n\n## 背景与目标\n阐述核心用户痛点与预期收益。\n\n## 里程碑规划\n| 阶段 | 交付物 | 状态 |\n| :--- | :--- | :--- |\n| M1 | 需求与架构确认 | 进行中 |\n| M2 | 核心功能上线 | 待开始 |\n\n## 风险与应对\n- [ ] 梳理外部依赖与回滚预案",
        ),
        (
            "tpl-technical-spec",
            "Technical Spec",
            "Documentation",
            "📐",
            "架构背景、接口契约、数据模型、安全边界与验证方案",
            "# {{title}}\n\n> 📐 技术规格书 · {{date}}\n\n## 1. 架构概述\n描述模块职责与数据流。\n\n## 2. 接口与数据模型\n```ts\nexport interface SpecContract {\n  id: string;\n}\n```\n\n## 3. 安全边界与验证\n- [ ] 单元测试覆盖边界条件\n- [ ] 类型检查与构建通过",
        ),
        (
            "tpl-reading-note",
            "Reading Note",
            "Personal",
            "📖",
            "核心论点、金句摘录、批判性思考与行动迁移",
            "# {{title}}\n\n> 📖 深度阅读笔记 · {{date}}\n\n## 核心论点\n用三句话概括作者想解决的核心问题。\n\n## 金句与结构摘录\n> 原文摘录与页码标注\n\n## 迁移与行动\n- [ ] 将书中方法论应用到当前项目",
        ),
        (
            "tpl-decision-log",
            "Decision Log (ADR)",
            "Documentation",
            "⚖️",
            "决策背景、备选方案对比表、最终取舍与影响范围",
            "# {{title}}\n\n> ⚖️ Architecture Decision Record · {{date}}\n\n## 决策背景\n说明需要做出技术或产品取舍的上下文。\n\n## 备选方案对比\n| 方案 | 优势 | 劣势 |\n| :--- | :--- | :--- |\n| 方案 A | 简单可控 | 扩展受限 |\n| 方案 B | 长期收益高 | 初期成本高 |\n\n## 最终决定与影响\n记录最终选型、豁免边界及后续验证项。",
        ),
    ];

    for (id, name, category, icon, desc, content_md) in builtins {
        conn.execute(
            "INSERT OR IGNORE INTO templates (
                id, space_id, name, category, icon, description, content_markdown,
                is_builtin, created_at, updated_at
             ) VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)",
            params![id, name, category, icon, desc, content_md, now_ms],
        )
        .map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn row_to_template_dto(row: &rusqlite::Row<'_>) -> rusqlite::Result<TemplateDto> {
    let is_builtin_int: i64 = row.get(7)?;
    Ok(TemplateDto {
        id: row.get(0)?,
        space_id: row.get(1)?,
        name: row.get(2)?,
        category: row.get(3)?,
        icon: row.get(4)?,
        description: row.get(5)?,
        content_markdown: row.get(6)?,
        is_builtin: is_builtin_int != 0,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

pub fn list_templates_record(
    conn: &Connection,
    space_id: Option<String>,
) -> Result<Vec<TemplateDto>, String> {
    let clean_space = space_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let mut stmt = conn
        .prepare(
            "SELECT id, space_id, name, category, icon, description, content_markdown,
                    is_builtin, created_at, updated_at
             FROM templates
             WHERE is_builtin = 1 OR space_id IS NULL OR (?1 IS NULL OR space_id = ?1)
             ORDER BY is_builtin DESC, category ASC, updated_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![clean_space], row_to_template_dto)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    Ok(rows)
}

pub fn create_template_record(
    conn: &Connection,
    payload: CreateTemplateRequest,
) -> Result<TemplateDto, String> {
    let name = payload.name.trim();
    if name.is_empty() {
        return Err("Template name must not be empty".to_string());
    }
    let category = payload
        .category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Custom")
        .to_string();
    let icon = payload
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("📄")
        .to_string();
    let description = payload
        .description
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let space_id = payload
        .space_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let now_ms = chrono::Utc::now().timestamp_millis();
    let id = new_short_id("tpl");

    conn.execute(
        "INSERT INTO templates (
            id, space_id, name, category, icon, description, content_markdown,
            is_builtin, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?8)",
        params![
            id,
            space_id,
            name,
            category,
            icon,
            description,
            payload.content_markdown,
            now_ms
        ],
    )
    .map_err(|e| e.to_string())?;

    conn.query_row(
        "SELECT id, space_id, name, category, icon, description, content_markdown,
                is_builtin, created_at, updated_at
         FROM templates WHERE id = ?1",
        params![id],
        row_to_template_dto,
    )
    .map_err(|e| e.to_string())
}

pub fn delete_template_record(conn: &Connection, id: &str) -> Result<(), String> {
    let clean_id = id.trim();
    if clean_id.is_empty() {
        return Err("Template id must not be empty".to_string());
    }

    let is_builtin: Option<i64> = conn
        .query_row(
            "SELECT is_builtin FROM templates WHERE id = ?1",
            params![clean_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let Some(builtin_flag) = is_builtin else {
        return Err(format!("Template '{clean_id}' not found"));
    };

    if builtin_flag != 0 {
        return Err("Built-in templates cannot be deleted".to_string());
    }

    conn.execute("DELETE FROM templates WHERE id = ?1", params![clean_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn create_page_from_template_record(
    conn: &Connection,
    template_id: &str,
    space_id: &str,
    folder_id: Option<String>,
    title: Option<String>,
) -> Result<BlockRecordDto, String> {
    let clean_tpl_id = template_id.trim();
    if clean_tpl_id.is_empty() {
        return Err("templateId must not be empty".to_string());
    }

    let tpl: TemplateDto = conn
        .query_row(
            "SELECT id, space_id, name, category, icon, description, content_markdown,
                    is_builtin, created_at, updated_at
             FROM templates WHERE id = ?1",
            params![clean_tpl_id],
            row_to_template_dto,
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Template '{clean_tpl_id}' not found"))?;

    let clean_space_id = space_id.trim().to_string();
    let clean_folder_id = folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if let Some(ref fid) = clean_folder_id {
        let folder_space: Option<String> = conn
            .query_row(
                "SELECT space_id FROM folders WHERE id = ?1",
                params![fid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(f_space) = folder_space else {
            return Err(format!("Folder '{fid}' not found"));
        };
        if !clean_space_id.is_empty() && f_space != clean_space_id {
            return Err(format!(
                "Folder '{fid}' belongs to space '{f_space}', not '{clean_space_id}'"
            ));
        }
    } else if !clean_space_id.is_empty() {
        let space_exists: bool = conn
            .query_row(
                "SELECT 1 FROM spaces WHERE id = ?1 LIMIT 1",
                params![clean_space_id],
                |_| Ok(true),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(false);
        if !space_exists {
            return Err(format!("Space '{clean_space_id}' not found"));
        }
    }

    let resolved_title = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&tpl.name)
        .to_string();

    let today = Local::now().date_naive();
    let date_iso = today.format("%Y-%m-%d").to_string();
    let cn_date = format!("{}月{}日", today.month(), today.day());
    let weekday = chinese_weekday(today.weekday());

    let expanded_md = tpl
        .content_markdown
        .replace("{{date}}", &date_iso)
        .replace("{{cn_date}}", &cn_date)
        .replace("{{weekday}}", weekday)
        .replace("{{title}}", &resolved_title);

    let (created, _event) = agent_create_page(
        conn,
        CreatePageArgs {
            parent_id: clean_folder_id.clone(),
            title: resolved_title,
            markdown_content: expanded_md,
            subtitle: if tpl.description.is_empty() {
                None
            } else {
                Some(tpl.description)
            },
            icon: Some(tpl.icon),
            space_id: if clean_space_id.is_empty() {
                None
            } else {
                Some(clean_space_id)
            },
            folder_id: clean_folder_id,
        },
        "template",
    )?;

    query_block_by_id(conn, &created.page_id)?
        .ok_or_else(|| format!("Created page '{}' not found", created.page_id))
}

struct ContainerNodeInfo {
    parent_id: Option<String>,
    folder_id: Option<String>,
    title: String,
    icon: String,
    is_deleted: bool,
}

struct SpaceBlockHierarchy {
    containers: HashMap<String, ContainerNodeInfo>,
    non_containers: HashMap<String, (Option<String>, bool)>,
}

fn load_space_block_hierarchy(
    conn: &Connection,
    space_id: &str,
) -> Result<SpaceBlockHierarchy, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, folder_id, type, content_json, is_deleted
             FROM blocks
             WHERE space_id = ?1",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![space_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let mut containers = HashMap::new();
    let mut non_containers = HashMap::new();
    for (id, parent_id, folder_id, btype, cjson, is_del) in rows {
        if btype == "page" || btype == "card" {
            let content = parse_json_or_empty(&cjson);
            let title = content
                .get("title")
                .and_then(Value::as_str)
                .or_else(|| content.get("text").and_then(Value::as_str))
                .unwrap_or("未命名文档")
                .to_string();
            let default_icon = if btype == "card" { "🗂️" } else { "📝" };
            let icon = content
                .get("icon")
                .and_then(Value::as_str)
                .unwrap_or(default_icon)
                .to_string();
            containers.insert(
                id,
                ContainerNodeInfo {
                    parent_id,
                    folder_id,
                    title,
                    icon,
                    is_deleted: is_del != 0,
                },
            );
        } else {
            non_containers.insert(id, (parent_id, is_del != 0));
        }
    }

    Ok(SpaceBlockHierarchy {
        containers,
        non_containers,
    })
}

fn resolve_container_and_folder(
    parent_id: Option<&str>,
    hierarchy: &SpaceBlockHierarchy,
) -> Option<(String, String, String, Option<String>)> {
    let mut cursor = parent_id;
    let mut visited: HashSet<&str> = HashSet::new();
    let mut depth = 0usize;

    // Step 1: Walk across non-container blocks (`toggle`, `callout`, `quote`, etc.) to the enclosing `page`/`card`
    let enclosing_id: &str = loop {
        let cur_id = cursor?;
        if depth >= 64 || !visited.insert(cur_id) {
            return None;
        }
        depth += 1;
        if hierarchy.containers.contains_key(cur_id) {
            break cur_id;
        }
        let (next_parent, is_deleted) = hierarchy.non_containers.get(cur_id)?;
        if *is_deleted {
            return None;
        }
        cursor = next_parent.as_deref();
    };

    let enclosing = hierarchy.containers.get(enclosing_id)?;
    if enclosing.is_deleted {
        return None;
    }

    // Step 2: Walk ancestors of the enclosing container to verify none are trashed & inherit root folder_id
    let mut root_folder = enclosing.folder_id.clone();
    let mut anc_cursor = enclosing.parent_id.as_deref();
    while let Some(anc_id) = anc_cursor {
        if depth >= 64 || !visited.insert(anc_id) {
            return None;
        }
        depth += 1;
        if let Some(anc) = hierarchy.containers.get(anc_id) {
            if anc.is_deleted {
                return None;
            }
            if root_folder.is_none() && anc.folder_id.is_some() {
                root_folder = anc.folder_id.clone();
            }
            anc_cursor = anc.parent_id.as_deref();
        } else if let Some((next_parent, is_deleted)) = hierarchy.non_containers.get(anc_id) {
            if *is_deleted {
                return None;
            }
            anc_cursor = next_parent.as_deref();
        } else {
            return None;
        }
    }

    Some((
        enclosing_id.to_string(),
        enclosing.title.clone(),
        enclosing.icon.clone(),
        root_folder,
    ))
}

fn extract_plain_text_from_content(content: &Value) -> String {
    if let Some(t) = content.get("text").and_then(Value::as_str) {
        if !t.is_empty() {
            return t.to_string();
        }
    }
    if let Some(nodes) = content.get("inlineContent").and_then(Value::as_array) {
        let mut buf = String::new();
        for n in nodes {
            if let Some(txt) = n.get("text").and_then(Value::as_str) {
                buf.push_str(txt);
            }
        }
        return buf;
    }
    content
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub fn list_all_tasks_record(conn: &Connection, space_id: &str) -> Result<Vec<TaskItemDto>, String> {
    let clean_space = space_id.trim();
    if clean_space.is_empty() {
        return Err("spaceId must not be empty".to_string());
    }

    let hierarchy = load_space_block_hierarchy(conn, clean_space)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, content_json, style_json, rank, updated_at
             FROM blocks
             WHERE space_id = ?1
               AND is_deleted = 0
               AND (type = 'todo' OR json_extract(style_json, '$.listStyle') = 'todo')
             ORDER BY updated_at DESC, rank ASC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![clean_space], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let mut tasks = Vec::new();
    for (block_id, parent_id, cjson, sjson, rank, updated_at) in rows {
        let Some((page_id, page_title, page_icon, folder_id)) =
            resolve_container_and_folder(parent_id.as_deref(), &hierarchy)
        else {
            continue;
        };

        let content = parse_json_or_empty(&cjson);
        let style = parse_json_or_empty(&sjson);

        let raw_state = style
            .get("todoState")
            .and_then(Value::as_str)
            .or_else(|| content.get("todoState").and_then(Value::as_str));
        let todo_state = match raw_state {
            Some("open" | "done" | "cancelled") => raw_state.unwrap().to_string(),
            _ => {
                if content.get("checked").and_then(Value::as_bool) == Some(true) {
                    "done".to_string()
                } else {
                    "open".to_string()
                }
            }
        };

        let schedule_date = style
            .get("scheduleDate")
            .and_then(Value::as_str)
            .or_else(|| content.get("scheduleDate").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        let deadline_date = style
            .get("deadlineDate")
            .and_then(Value::as_str)
            .or_else(|| content.get("deadlineDate").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        let completed_at = style
            .get("completedAt")
            .and_then(Value::as_i64)
            .or_else(|| content.get("completedAt").and_then(Value::as_i64));

        let text = extract_plain_text_from_content(&content);

        tasks.push(TaskItemDto {
            block_id,
            page_id,
            page_title,
            page_icon,
            folder_id,
            space_id: clean_space.to_string(),
            text,
            todo_state,
            schedule_date,
            deadline_date,
            completed_at,
            rank,
            updated_at,
        });
    }

    Ok(tasks)
}

fn is_valid_tag_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_' || ch == '-' || ch == '/'
}

fn is_valid_tag_preceder(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '(' | ')'
                | '['
                | ']'
                | '「'
                | '」'
                | '【'
                | '】'
                | '（'
                | '）'
                | ','
                | ';'
                | ':'
                | '*'
                | '_'
                | '~'
                | '='
                | '，'
                | '。'
                | '；'
                | '：'
                | '！'
                | '？'
        )
}

fn strip_urls_and_inline_code(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<(usize, char)> = raw.char_indices().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let (bpos, ch) = chars[i];
        let rest = &raw[bpos..];
        if ch == '`' {
            if let Some(end_rel) = rest[1..].find('`') {
                let consumed = 1 + end_rel + 1;
                while i < chars.len() && chars[i].0 < bpos + consumed {
                    i += 1;
                }
                out.push('\u{FFFC}');
                continue;
            }
        }
        if rest.starts_with("http://") || rest.starts_with("https://") {
            while i < chars.len() && !chars[i].1.is_whitespace() {
                i += 1;
            }
            out.push(' ');
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

fn extract_valid_tags_with_offsets(raw: &str) -> Vec<(usize, String)> {
    let cleaned = strip_urls_and_inline_code(raw);
    let chars: Vec<(usize, char)> = cleaned.char_indices().collect();
    let mut tags = Vec::new();
    let mut i = 0usize;

    while i < chars.len() {
        if chars[i].1 == '#' {
            let valid_start = i == 0 || is_valid_tag_preceder(chars[i - 1].1);
            if valid_start {
                let mut j = i + 1;
                let mut candidate = String::new();
                while j < chars.len() && is_valid_tag_char(chars[j].1) {
                    candidate.push(chars[j].1);
                    j += 1;
                }
                let valid = !candidate.is_empty()
                    && candidate.chars().any(|c| c.is_alphanumeric())
                    && !candidate.starts_with('/')
                    && !candidate.ends_with('/')
                    && !candidate.contains("//")
                    && candidate.matches('/').count() <= 1
                    && !candidate.chars().all(|c| c.is_ascii_digit())
                    && !(!candidate.contains('/')
                        && matches!(candidate.len(), 3 | 4 | 6 | 8)
                        && candidate.chars().all(|c| c.is_ascii_hexdigit()));
                if valid {
                    tags.push((i, candidate));
                }
                i = j;
                continue;
            }
        }
        i += 1;
    }
    tags
}

pub fn extract_valid_tags_from_str(raw: &str) -> Vec<String> {
    extract_valid_tags_with_offsets(raw)
        .into_iter()
        .map(|(_, tag)| tag)
        .collect()
}

fn extract_valid_tags_from_content(content: &Value) -> Vec<String> {
    let mut tags = Vec::new();
    if let Some(nodes) = content.get("inlineContent").and_then(Value::as_array) {
        if !nodes.is_empty() {
            let mut prev_char: Option<char> = None;
            for node in nodes {
                let ntype = node.get("type").and_then(Value::as_str).unwrap_or("");
                if ntype != "text" {
                    prev_char = Some(if ntype == "hardBreak" { '\n' } else { ' ' });
                    continue;
                }
                let Some(t) = node.get("text").and_then(Value::as_str) else {
                    prev_char = None;
                    continue;
                };
                if t.is_empty() {
                    prev_char = None;
                    continue;
                }
                let has_code_or_link = node
                    .get("marks")
                    .and_then(Value::as_array)
                    .map(|marks| {
                        marks.iter().any(|m| {
                            matches!(
                                m.get("type").and_then(Value::as_str),
                                Some("code" | "link")
                            )
                        })
                    })
                    .unwrap_or(false);
                if !has_code_or_link {
                    for (start_char_idx, tag) in extract_valid_tags_with_offsets(t) {
                        if start_char_idx == 0
                            && prev_char.is_some_and(|ch| !is_valid_tag_preceder(ch))
                        {
                            continue;
                        }
                        tags.push(tag);
                    }
                }
                prev_char = t.chars().last();
            }
            return tags;
        }
    }

    for field in ["text", "title", "subtitle"] {
        if let Some(t) = content.get(field).and_then(Value::as_str) {
            tags.extend(extract_valid_tags_from_str(t));
        }
    }
    tags
}

pub fn list_all_tags_record(
    conn: &Connection,
    space_id: &str,
) -> Result<Vec<TagSummaryDto>, String> {
    let clean_space = space_id.trim();
    if clean_space.is_empty() {
        return Err("spaceId must not be empty".to_string());
    }

    let hierarchy = load_space_block_hierarchy(conn, clean_space)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, parent_id, type, content_json, updated_at
             FROM blocks
             WHERE space_id = ?1
               AND is_deleted = 0
               AND type NOT IN ('code', 'divider', 'image', 'file', 'mermaid', 'equation')
             ORDER BY updated_at DESC",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(params![clean_space], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let mut by_key: HashMap<String, (String, Vec<TagOccurrenceDto>, HashSet<String>)> =
        HashMap::new();

    for (block_id, parent_id, btype, cjson, updated_at) in rows {
        let (page_id, page_title, page_icon) = if btype == "page" || btype == "card" {
            let Some(info) = hierarchy.containers.get(&block_id) else {
                continue;
            };
            if info.is_deleted {
                continue;
            }
            if info.parent_id.is_some()
                && resolve_container_and_folder(info.parent_id.as_deref(), &hierarchy).is_none()
            {
                continue;
            }
            (block_id.clone(), info.title.clone(), info.icon.clone())
        } else {
            let Some((pid, ptitle, picon, _)) =
                resolve_container_and_folder(parent_id.as_deref(), &hierarchy)
            else {
                continue;
            };
            (pid, ptitle, picon)
        };

        let content = parse_json_or_empty(&cjson);
        let tags = extract_valid_tags_from_content(&content);
        if tags.is_empty() {
            continue;
        }
        let plain = extract_plain_text_from_content(&content);

        for raw_tag in tags {
            let key = raw_tag.to_ascii_lowercase();
            let entry = by_key
                .entry(key)
                .or_insert_with(|| (raw_tag.clone(), Vec::new(), HashSet::new()));
            if !entry.2.insert(block_id.clone()) {
                continue;
            }
            let snippet = extract_contextual_snippet(&plain, &format!("#{raw_tag}"), 120);
            entry.1.push(TagOccurrenceDto {
                block_id: block_id.clone(),
                page_id: page_id.clone(),
                page_title: page_title.clone(),
                page_icon: page_icon.clone(),
                snippet,
                updated_at,
            });
        }
    }

    let mut summaries: Vec<TagSummaryDto> = by_key
        .into_values()
        .map(|(tag, occurrences, _)| {
            let parent_tag = tag.split_once('/').map(|(p, _)| p.to_string());
            let count = occurrences.len();
            TagSummaryDto {
                tag,
                parent_tag,
                count,
                occurrences,
            }
        })
        .collect();

    summaries.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
    Ok(summaries)
}

// Pure-Rust RFC 4648 Base64 codec (no Cargo.toml additions)
fn decode_base64_value(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    let payload = if let Some(comma_pos) = trimmed.find(";base64,") {
        if trimmed.starts_with("data:") {
            &trimmed[comma_pos + 8..]
        } else {
            trimmed
        }
    } else {
        trimmed
    };

    let clean: Vec<u8> = payload
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();

    if clean.len() % 4 != 0 {
        return Err("Invalid base64 length".to_string());
    }
    if clean.is_empty() {
        return Err("Base64 payload must not be empty".to_string());
    }
    // Pre-check decoded upper bound against 20 MiB
    let estimated_max = (clean.len() / 4) * 3;
    if estimated_max > MAX_ASSET_BYTES + 3 {
        return Err("Asset exceeds 20 MiB limit".to_string());
    }

    let mut out = Vec::with_capacity(estimated_max);
    for (chunk_idx, chunk) in clean.chunks_exact(4).enumerate() {
        let is_last = (chunk_idx + 1) * 4 == clean.len();
        if chunk[0] == b'=' || chunk[1] == b'=' {
            return Err("Invalid base64 padding".to_string());
        }
        if chunk[2] == b'=' && chunk[3] != b'=' {
            return Err("Invalid base64 padding".to_string());
        }
        if (chunk[2] == b'=' || chunk[3] == b'=') && !is_last {
            return Err("Invalid base64 padding".to_string());
        }
        let pad_count = chunk.iter().rev().take_while(|&&b| b == b'=').count();
        if pad_count > 2 || (pad_count > 0 && !is_last) {
            return Err("Invalid base64 padding".to_string());
        }
        let v0 = decode_base64_value(chunk[0]).ok_or("Invalid base64 character")?;
        let v1 = decode_base64_value(chunk[1]).ok_or("Invalid base64 character")?;
        let v2 = if chunk[2] == b'=' {
            0
        } else {
            decode_base64_value(chunk[2]).ok_or("Invalid base64 character")?
        };
        let v3 = if chunk[3] == b'=' {
            0
        } else {
            decode_base64_value(chunk[3]).ok_or("Invalid base64 character")?
        };

        out.push((v0 << 2) | (v1 >> 4));
        if chunk[2] != b'=' {
            out.push((v1 << 4) | (v2 >> 2));
        }
        if chunk[3] != b'=' {
            out.push((v2 << 6) | v3);
        }
    }

    if out.len() > MAX_ASSET_BYTES {
        return Err("Asset exceeds 20 MiB limit".to_string());
    }
    Ok(out)
}

pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };

        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn sanitize_asset_filename(raw_name: &str) -> String {
    let base = raw_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw_name)
        .trim();
    let mut cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    while cleaned.contains("..") {
        cleaned = cleaned.replace("..", "_");
    }
    let trimmed = cleaned.trim_matches(['.', ' ']).to_string();
    if trimmed.is_empty() {
        "attachment.bin".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn validate_asset_filename(raw_name: &str) -> Result<String, String> {
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return Err("Asset filename must not be empty".to_string());
    }
    if raw_name.chars().any(|c| c.is_control()) {
        return Err("Asset filename must not contain control or NUL characters".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(
            "Asset filename must not contain path separators or traversal sequences".to_string(),
        );
    }
    if trimmed == "." || trimmed == ".." || trimmed.trim_matches(['.', ' ']).is_empty() {
        return Err("Asset filename must not be empty or dot-only".to_string());
    }
    let safe = sanitize_asset_filename(trimmed);
    if safe == "attachment.bin" && !trimmed.eq_ignore_ascii_case("attachment.bin") {
        return Err("Asset filename contains no valid characters".to_string());
    }
    Ok(safe)
}

pub fn save_local_asset_record(
    conn: &Connection,
    assets_dir: &Path,
    space_id: &str,
    filename: &str,
    mime_type: &str,
    base64_data: &str,
) -> Result<AssetDto, String> {
    let clean_space = space_id.trim();
    if clean_space.is_empty() {
        return Err("spaceId must not be empty".to_string());
    }
    let space_exists: bool = conn
        .query_row(
            "SELECT 1 FROM spaces WHERE id = ?1 LIMIT 1",
            params![clean_space],
            |_| Ok(true),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(false);
    if !space_exists {
        return Err(format!("Space '{clean_space}' not found"));
    }

    let safe_filename = validate_asset_filename(filename)?;
    let bytes = decode_base64(base64_data)?;
    let clean_mime = if mime_type.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        mime_type.trim().to_string()
    };

    std::fs::create_dir_all(assets_dir)
        .map_err(|e| format!("Failed to prepare assets directory: {e}"))?;

    let id = new_short_id("asset");
    let rel_path = format!("{id}_{safe_filename}");
    if rel_path.contains("..") || rel_path.contains('/') || rel_path.contains('\\') {
        return Err("Invalid asset relative path".to_string());
    }

    let target_path = assets_dir.join(&rel_path);
    std::fs::write(&target_path, &bytes)
        .map_err(|e| format!("Failed to write local asset file: {e}"))?;

    let byte_size = bytes.len() as i64;
    let created_at = chrono::Utc::now().timestamp_millis();

    conn.execute(
        "INSERT INTO assets (id, space_id, filename, mime_type, byte_size, rel_path, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            id,
            clean_space,
            safe_filename,
            clean_mime,
            byte_size,
            rel_path,
            created_at
        ],
    )
    .map_err(|e| e.to_string())?;

    Ok(AssetDto {
        id,
        space_id: clean_space.to_string(),
        filename: safe_filename,
        mime_type: clean_mime,
        byte_size,
        rel_path,
        created_at,
    })
}

pub fn read_local_asset_record(
    conn: &Connection,
    assets_dir: &Path,
    asset_id: &str,
) -> Result<AssetDataDto, String> {
    let clean_id = asset_id.trim();
    if clean_id.is_empty()
        || clean_id.contains("..")
        || clean_id.contains('/')
        || clean_id.contains('\\')
    {
        return Err("Invalid assetId".to_string());
    }

    let row: Option<(String, String, String, String, i64, String, i64)> = conn
        .query_row(
            "SELECT id, space_id, filename, mime_type, byte_size, rel_path, created_at
             FROM assets WHERE id = ?1",
            params![clean_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let Some((id, space_id, filename, mime_type, byte_size, rel_path, created_at)) = row else {
        return Err(format!("Asset '{clean_id}' not found"));
    };

    if rel_path.is_empty()
        || rel_path.contains("..")
        || rel_path.contains('/')
        || rel_path.contains('\\')
    {
        return Err("Path traversal rejected in asset rel_path".to_string());
    }

    let canonical_dir = std::fs::canonicalize(assets_dir)
        .map_err(|e| format!("Failed to canonicalize assets directory: {e}"))?;
    let target_file = assets_dir.join(&rel_path);
    let canonical_file = std::fs::canonicalize(&target_file)
        .map_err(|e| format!("Asset file missing or unreadable: {e}"))?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err("Path traversal rejected: asset escapes assets directory".to_string());
    }

    let bytes = std::fs::read(&canonical_file)
        .map_err(|e| format!("Failed to read local asset file: {e}"))?;
    let base64_data = encode_base64(&bytes);
    let data_url = format!("data:{mime_type};base64,{base64_data}");

    Ok(AssetDataDto {
        id,
        space_id,
        filename,
        mime_type,
        byte_size,
        rel_path,
        created_at,
        base64_data,
        data_url,
    })
}

pub fn export_page_html_record(
    conn: &Connection,
    page_id: &str,
) -> Result<ExportPayloadDto, String> {
    let (container, _) = resolve_target_container(conn, page_id, false)?;
    let blocks = query_page_blocks(conn, &container.id)?;
    let subcard_children_map = collect_nested_children_map(conn, &blocks);

    let title = container
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("text").and_then(Value::as_str))
        .unwrap_or("未命名文档")
        .trim()
        .to_string();
    let safe_title = sanitize_asset_filename(&title);
    let html = render_page_to_html(&container, &blocks, &subcard_children_map);

    Ok(ExportPayloadDto {
        page_id: container.id,
        title,
        filename: format!("{safe_title}.html"),
        mime_type: "text/html;charset=utf-8".to_string(),
        content: html,
    })
}

fn collect_asset_ids_from_blocks(blocks: &[BlockRecordDto], out: &mut HashSet<String>) {
    for blk in blocks {
        if let Some(aid) = blk
            .style
            .get("assetId")
            .and_then(Value::as_str)
            .or_else(|| blk.content.get("assetId").and_then(Value::as_str))
        {
            if !aid.trim().is_empty() {
                out.insert(aid.trim().to_string());
            }
        }
        if let Some(src) = blk.content.get("imageSrc").and_then(Value::as_str) {
            if let Some(aid) = src
                .strip_prefix("asset://")
                .or_else(|| src.strip_prefix("craft-asset://"))
            {
                if !aid.trim().is_empty() {
                    out.insert(aid.trim().to_string());
                }
            }
        }
    }
}

pub fn export_page_textbundle_record(
    conn: &Connection,
    assets_dir: &Path,
    page_id: &str,
    target_dir: &str,
) -> Result<String, String> {
    let clean_target_dir = target_dir.trim();
    if clean_target_dir.is_empty() || clean_target_dir.chars().any(|c| c.is_control()) {
        return Err("targetDir must not be empty or contain control characters".to_string());
    }
    let target_base = Path::new(clean_target_dir);
    if target_base
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("targetDir must not contain parent directory traversal ('..')".to_string());
    }
    if target_base.exists() && !target_base.is_dir() {
        return Err("targetDir must be an existing or creatable directory".to_string());
    }

    let (container, _) = resolve_target_container(conn, page_id, false)?;
    std::fs::create_dir_all(target_base)
        .map_err(|e| format!("Failed to prepare target directory: {e}"))?;
    let blocks = query_page_blocks(conn, &container.id)?;
    let subcard_children_map = collect_nested_children_map(conn, &blocks);

    let title = container
        .content
        .get("title")
        .and_then(Value::as_str)
        .or_else(|| container.content.get("text").and_then(Value::as_str))
        .unwrap_or("untitled")
        .trim();
    let safe_title = if title.is_empty() {
        "untitled".to_string()
    } else {
        let sanitized = sanitize_asset_filename(title);
        if sanitized == "attachment.bin" && !title.eq_ignore_ascii_case("attachment.bin") {
            "untitled".to_string()
        } else {
            sanitized
        }
    };
    let bundle_dir = target_base.join(format!("{safe_title}.textbundle"));
    let bundle_assets_dir = bundle_dir.join("assets");
    std::fs::create_dir_all(&bundle_assets_dir)
        .map_err(|e| format!("Failed to create textbundle assets directory: {e}"))?;

    let mut asset_ids = HashSet::new();
    collect_asset_ids_from_blocks(&blocks, &mut asset_ids);
    for kids in subcard_children_map.values() {
        collect_asset_ids_from_blocks(kids, &mut asset_ids);
    }

    let mut asset_rel_names: HashMap<String, String> = HashMap::new();
    for aid in asset_ids {
        if let Ok(asset) = read_local_asset_record(conn, assets_dir, &aid) {
            let safe_bundle_name = format!("{}_{}", asset.id, sanitize_asset_filename(&asset.filename));
            let src_file = assets_dir.join(&asset.rel_path);
            let dst_file = bundle_assets_dir.join(&safe_bundle_name);
            if std::fs::copy(&src_file, &dst_file).is_ok() {
                asset_rel_names.insert(aid, safe_bundle_name);
            }
        }
    }

    let raw_md = serialize_page_to_markdown(&container, &blocks, &subcard_children_map);
    let rewritten_md = rewrite_markdown_for_textbundle(&raw_md, &asset_rel_names);

    let info_json = serde_json::to_string_pretty(&json!({
        "version": 2,
        "type": "net.daringfireball.markdown",
        "transient": false,
        "creatorIdentifier": "com.xtcraft.desktop"
    }))
    .map_err(|e| e.to_string())?;

    std::fs::write(bundle_dir.join("info.json"), info_json)
        .map_err(|e| format!("Failed to write textbundle info.json: {e}"))?;
    std::fs::write(bundle_dir.join("text.markdown"), rewritten_md)
        .map_err(|e| format!("Failed to write textbundle text.markdown: {e}"))?;

    Ok(bundle_dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn setup_memory_db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA_SQL).unwrap();
        seed_initial_workspace_if_empty(&mut conn).unwrap();
        seed_builtin_templates_if_missing(&conn).unwrap();
        backfill_missing_embeddings(&conn).unwrap();
        backfill_block_links_if_empty(&conn).unwrap();
        conn
    }

    #[test]
    fn seeds_and_queries_workspace_and_nested_cards() {
        let conn = setup_memory_db();
        let tree = query_workspace_tree(&conn, ":memory:").unwrap();
        assert_eq!(tree.spaces.len(), 2);
        assert_eq!(tree.folders.len(), 6);

        // Verify Card `blk-arch-9` has seeded child blocks
        let card_children = query_page_blocks(&conn, "blk-arch-9").unwrap();
        assert_eq!(card_children.len(), 5);
        assert_eq!(card_children[0].id, "blk-hero-1");
        assert_eq!(card_children[4].block_type, "card");
    }

    #[test]
    fn move_block_updates_single_row_fractional_rank() {
        let conn = setup_memory_db();
        let res = move_block_record(
            &conn,
            MoveBlockInput {
                id: "blk-arch-8".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                prev_rank: Some("a1".to_string()),
                next_rank: Some("a2".to_string()),
                new_rank: None,
            },
        )
        .unwrap();

        assert!(res.rank.as_str() > "a1" && res.rank.as_str() < "a2");

        let children = query_page_blocks(&conn, "doc-craft-architecture").unwrap();
        assert_eq!(children[0].id, "blk-arch-1");
        assert_eq!(children[1].id, "blk-arch-8");
        assert_eq!(children[2].id, "blk-arch-2");
    }

    #[test]
    fn fts5_searches_chinese_and_english_and_respects_soft_delete() {
        let conn = setup_memory_db();

        // 3+ char CJK trigram search
        let r1 = search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "毛玻璃".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap();
        assert!(!r1.hits.is_empty());

        // 2-char CJK search ("弹簧")
        let r2 = search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "弹簧".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap();
        assert!(!r2.hits.is_empty());

        // Upsert new block -> FTS5 trigger indexes immediately
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-test-fts".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "QuantumVibrancyUniqueToken42 量子毛玻璃测试" }),
                style: json!({ "hierarchy": "body" }),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let r3 = search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "quantumvibrancy".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap();
        assert_eq!(r3.hits.len(), 1);
        assert_eq!(r3.hits[0].block_id, "blk-test-fts");

        // Soft delete -> FTS5 trigger removes immediately
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "blk-test-fts".to_string(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();

        let r4 = search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "quantumvibrancy".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap();
        assert!(r4.hits.is_empty());
    }

    #[test]
    fn agent_tools_roundtrip_create_append_markdown_and_fts() {
        let conn = setup_memory_db();

        // 1. Create a new root page inside `folder-mcp`
        let (created_root, evt_root) = agent_create_page(
            &conn,
            CreatePageArgs {
                parent_id: Some("folder-mcp".to_string()),
                title: "Phase 4 Agent 同步协议实测".to_string(),
                markdown_content: "# Phase 4 Agent 同步协议实测\n\n> [!IMPORTANT]\n> 仅监听 `127.0.0.1` 并强制校验 API Token。\n\n- [x] 支持 **Streamable HTTP** 与 SSE\n- [ ] 验证实时热刷新".to_string(),
                subtitle: None,
                icon: None,
                space_id: None,
                folder_id: None,
            },
            "agent-mcp",
        )
        .unwrap();

        assert_eq!(created_root.container_type, "page");
        assert_eq!(created_root.space_id, "space-agent");
        assert_eq!(created_root.folder_id.as_deref(), Some("folder-mcp"));
        assert_eq!(created_root.created_blocks, 3);
        assert!(evt_root.parent_id.is_none());

        // 2. Create a nested Card subpage under that page
        let (created_card, evt_card) = agent_create_page(
            &conn,
            CreatePageArgs {
                parent_id: Some(created_root.page_id.clone()),
                title: "MCP JSON-RPC 载荷示例".to_string(),
                markdown_content: "```json\n{\"method\": \"tools/list\"}\n```".to_string(),
                subtitle: None,
                icon: None,
                space_id: None,
                folder_id: None,
            },
            "agent-mcp",
        )
        .unwrap();

        assert_eq!(created_card.container_type, "card");
        assert_eq!(
            evt_card.parent_id.as_deref(),
            Some(created_root.page_id.as_str())
        );

        // 3. Append blocks to today's Daily Note via `"today"` alias
        let (appended_daily, _evt_daily) = agent_append_to_page(
            &conn,
            AppendToPageArgs {
                page_id: "today".to_string(),
                markdown_content: "## Agent 晚间小结\n- 已完成 HyperLocalUniqueTag88 归档".to_string(),
            },
            "agent-mcp",
        )
        .unwrap();
        assert_eq!(appended_daily.appended_blocks, 2);

        // 4. FTS5 search finds newly appended Daily Note block immediately
        let search_out = agent_search_knowledge(
            &conn,
            SearchKnowledgeArgs {
                query: "HyperLocalUniqueTag88".to_string(),
                limit: Some(5),
                space_id: None,
            },
        )
        .unwrap();
        assert_eq!(search_out.hits.len(), 1);
        assert_eq!(search_out.hits[0].page_id, appended_daily.page_id);

        // 5. Read back Markdown cleanly (including nested subcard preview & inline marks)
        let md_out = agent_get_page_markdown(
            &conn,
            GetPageMarkdownArgs {
                page_id: created_root.page_id,
            },
        )
        .unwrap();
        assert!(md_out.markdown.contains("**Streamable HTTP**"));
        assert!(md_out.markdown.contains("`127.0.0.1`"));
        assert!(md_out.markdown.contains("MCP JSON-RPC 载荷示例"));
    }

    #[test]
    fn space_and_folder_crud_and_doc_preserving_recursive_delete() {
        let conn = setup_memory_db();

        // 1. Create a new Space
        let space = create_space_record(
            &conn,
            CreateSpaceInput {
                name: "Design Studio".to_string(),
                badge: None,
                accent_gradient: None,
                role_label: None,
            },
        )
        .unwrap();
        assert_eq!(space.badge, "DS");
        assert_eq!(space.name, "Design Studio");

        // 2. Create parent folder and nested child folder
        let parent_folder = create_folder_record(
            &conn,
            CreateFolderInput {
                space_id: space.id.clone(),
                parent_id: None,
                name: "Parent Projects".to_string(),
                icon: Some("Folder".to_string()),
                accent_color: Some("#0EA5E9".to_string()),
            },
        )
        .unwrap();
        let child_folder = create_folder_record(
            &conn,
            CreateFolderInput {
                space_id: space.id.clone(),
                parent_id: Some(parent_folder.id.clone()),
                name: "Sub Specs".to_string(),
                icon: None,
                accent_color: None,
            },
        )
        .unwrap();
        assert_eq!(child_folder.parent_id.as_deref(), Some(parent_folder.id.as_str()));

        // 3. Rename folder without wiping its parent_id, and reject circular re-parenting
        let renamed = update_folder_record(
            &conn,
            UpdateFolderInput {
                id: child_folder.id.clone(),
                name: Some("Sub Specs v2".to_string()),
                icon: None,
                accent_color: None,
                parent_id: None, // omitted -> keep existing parent_id
            },
        )
        .unwrap();
        assert_eq!(renamed.name, "Sub Specs v2");
        assert_eq!(renamed.parent_id.as_deref(), Some(parent_folder.id.as_str()));

        let cycle_err = update_folder_record(
            &conn,
            UpdateFolderInput {
                id: parent_folder.id.clone(),
                name: None,
                icon: None,
                accent_color: None,
                parent_id: Some(Some(child_folder.id.clone())),
            },
        );
        assert!(cycle_err.is_err());

        // 4. Import a page into child_folder, then move another page into parent_folder
        let imported = import_markdown_page_record(
            &conn,
            ImportMarkdownPageInput {
                space_id: space.id.clone(),
                folder_id: Some(child_folder.id.clone()),
                title: "Spec Alpha".to_string(),
                markdown_content: "## Overview\n- Preserved after folder delete".to_string(),
                icon: None,
            },
        )
        .unwrap();
        assert_eq!(imported.created_blocks, 2);

        let moved_page = move_page_to_folder_record(
            &conn,
            MovePageToFolderInput {
                page_id: imported.page_id.clone(),
                folder_id: Some(parent_folder.id.clone()),
            },
        )
        .unwrap();
        assert_eq!(moved_page.folder_id.as_deref(), Some(parent_folder.id.as_str()));

        // Move back into child_folder to test recursive folder deletion
        move_page_to_folder_record(
            &conn,
            MovePageToFolderInput {
                page_id: imported.page_id.clone(),
                folder_id: Some(child_folder.id.clone()),
            },
        )
        .unwrap();

        // 5. Delete parent_folder recursively: both folders removed, document preserved with folder_id = NULL
        let deleted_folders = delete_folder_record(
            &conn,
            DeleteFolderInput {
                id: parent_folder.id.clone(),
            },
        )
        .unwrap();
        assert_eq!(deleted_folders, 2);

        let preserved = query_block_by_id(&conn, &imported.page_id)
            .unwrap()
            .expect("document must remain after folder deletion");
        assert!(!preserved.is_deleted);
        assert!(preserved.folder_id.is_none());
    }

    #[test]
    fn empty_trash_and_markdown_export_import_roundtrip() {
        let conn = setup_memory_db();

        // Import page in space-personal, export Markdown, verify roundtrip
        let imported = import_markdown_page_record(
            &conn,
            ImportMarkdownPageInput {
                space_id: "space-personal".to_string(),
                folder_id: Some("folder-architecture".to_string()),
                title: "Markdown Roundtrip Note".to_string(),
                markdown_content: "## Key Points\n- **Local SQLite**\n- [x] Export verified".to_string(),
                icon: Some("🧪".to_string()),
            },
        )
        .unwrap();
        assert_eq!(imported.title, "Markdown Roundtrip Note");
        assert_eq!(imported.created_blocks, 3);

        let exported = export_page_markdown_record(&conn, &imported.page_id).unwrap();
        assert_eq!(exported.page_id, imported.page_id);
        assert_eq!(exported.title, "Markdown Roundtrip Note");
        assert!(exported.markdown.contains("**Local SQLite**"));
        assert!(exported.markdown.contains("- [x] Export verified"));

        // Soft-delete the imported page and also soft-delete a page in space-agent
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: imported.page_id.clone(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();

        let (agent_page, _) = agent_create_page(
            &conn,
            CreatePageArgs {
                parent_id: Some("space-agent".to_string()),
                title: "Agent Trash Survivor".to_string(),
                markdown_content: "Still in agent trash".to_string(),
                subtitle: None,
                icon: None,
                space_id: None,
                folder_id: None,
            },
            "agent-mcp",
        )
        .unwrap();
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: agent_page.page_id.clone(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();

        // Empty trash in space-personal only
        let removed_count = empty_trash_in_space(
            &conn,
            EmptyTrashInput {
                space_id: "space-personal".to_string(),
            },
        )
        .unwrap();
        assert!(removed_count >= 4); // page + 3 child blocks (plus any seeded trash in space-personal)
        assert!(query_block_by_id(&conn, &imported.page_id).unwrap().is_none());

        // space-agent's soft-deleted page must remain untouched
        let still_in_agent_trash = query_block_by_id(&conn, &agent_page.page_id)
            .unwrap()
            .expect("other space trash must not be touched");
        assert!(still_in_agent_trash.is_deleted);
    }

    #[test]
    fn agent_workspace_structure_update_delete_restore_and_folder_tools() {
        let conn = setup_memory_db();

        // 1. list_workspace_structure
        let structure = agent_list_workspace_structure(
            &conn,
            ListWorkspaceStructureArgs {
                space_id: Some("space-personal".to_string()),
            },
        )
        .unwrap();
        assert_eq!(structure.total_spaces, 1);
        assert!(structure.total_folders >= 4);
        assert!(structure.total_pages >= 1);

        // 2. create_folder via Agent tool
        let (created_folder, folder_evt) = agent_create_folder(
            &conn,
            AgentCreateFolderArgs {
                name: "Agent Inbox".to_string(),
                space_id: Some("space-agent".to_string()),
                parent_id: None,
                icon: Some("Sparkles".to_string()),
                accent_color: Some("#10B981".to_string()),
            },
            "agent-mcp",
        )
        .unwrap();
        assert_eq!(created_folder.space_id, "space-agent");
        assert_eq!(folder_evt.action, "create_folder");
        assert!(folder_evt.parent_id.is_none());

        // 3. update_page_markdown preserves page id & style, replaces children atomically
        let original_page = query_block_by_id(&conn, "doc-craft-architecture")
            .unwrap()
            .unwrap();
        let (updated, update_evt) = agent_update_page_markdown(
            &conn,
            UpdatePageMarkdownArgs {
                page_id: "doc-craft-architecture".to_string(),
                markdown_content: "## Replaced Section\n- Fresh block Alpha99\n- [x] Done".to_string(),
                title: Some("Craft Architecture Updated".to_string()),
                subtitle: Some("Freshly rewritten by Agent".to_string()),
            },
            "agent-mcp",
        )
        .unwrap();
        assert_eq!(updated.page_id, "doc-craft-architecture");
        assert_eq!(updated.title, "Craft Architecture Updated");
        assert!(updated.replaced_blocks > 0);
        assert_eq!(updated.created_blocks, 3);
        assert_eq!(update_evt.action, "update_page_markdown");
        assert_eq!(update_evt.parent_id.as_deref(), Some("doc-craft-architecture"));

        let after_update = query_block_by_id(&conn, "doc-craft-architecture")
            .unwrap()
            .unwrap();
        assert_eq!(after_update.style, original_page.style);
        let md_after = agent_get_page_markdown(
            &conn,
            GetPageMarkdownArgs {
                page_id: "doc-craft-architecture".to_string(),
            },
        )
        .unwrap();
        assert!(md_after.markdown.contains("Fresh block Alpha99"));

        // 4. delete_page_or_block soft-deletes and restores subtree
        let (del_out, del_evt) = agent_delete_page_or_block(
            &conn,
            DeletePageOrBlockArgs {
                id: "doc-craft-architecture".to_string(),
                restore: Some(false),
            },
            "agent-mcp",
        )
        .unwrap();
        assert!(!del_out.restored);
        assert!(del_out.affected_blocks >= 4);
        assert_eq!(del_evt.action, "delete_page_or_block");
        assert!(query_block_by_id(&conn, "doc-craft-architecture")
            .unwrap()
            .unwrap()
            .is_deleted);

        let (restore_out, restore_evt) = agent_delete_page_or_block(
            &conn,
            DeletePageOrBlockArgs {
                id: "doc-craft-architecture".to_string(),
                restore: Some(true),
            },
            "agent-mcp",
        )
        .unwrap();
        assert!(restore_out.restored);
        assert_eq!(restore_evt.action, "restore_page_or_block");
        assert!(!query_block_by_id(&conn, "doc-craft-architecture")
            .unwrap()
            .unwrap()
            .is_deleted);
    }

    #[test]
    fn vector_embeddings_auto_sync_across_upsert_delete_restore_and_reindex() {
        let conn = setup_memory_db();

        // 1. Seeded DB starts at 100% vector coverage
        let initial_status = get_vector_index_status(&conn).unwrap();
        assert!(initial_status.total_active_blocks > 20);
        assert_eq!(initial_status.indexed_vectors, initial_status.total_active_blocks);
        assert_eq!(initial_status.dimensions, VECTOR_DIM);
        assert_eq!(initial_status.model_name, VECTOR_MODEL);
        assert!((initial_status.coverage_percent - 100.0).abs() < 1e-6);

        // 2. Upsert a new block -> automatically indexed in block_embeddings
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-vec-sync-1".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "本地向量检索与混合语义召回引擎测试" }),
                style: json!({ "hierarchy": "body" }),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let after_upsert = get_vector_index_status(&conn).unwrap();
        assert_eq!(
            after_upsert.total_active_blocks,
            initial_status.total_active_blocks + 1
        );
        assert_eq!(after_upsert.indexed_vectors, after_upsert.total_active_blocks);

        // 3. Soft-delete removes its embedding row immediately
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "blk-vec-sync-1".to_string(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();

        let embed_exists_after_soft_del: bool = conn
            .query_row(
                "SELECT 1 FROM block_embeddings WHERE block_id = 'blk-vec-sync-1'",
                [],
                |_| Ok(true),
            )
            .optional()
            .unwrap()
            .unwrap_or(false);
        assert!(!embed_exists_after_soft_del);

        // 4. Restore re-creates its embedding row immediately
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "blk-vec-sync-1".to_string(),
                is_deleted: Some(false),
                permanent: Some(false),
            },
        )
        .unwrap();

        let embed_exists_after_restore: bool = conn
            .query_row(
                "SELECT 1 FROM block_embeddings WHERE block_id = 'blk-vec-sync-1'",
                [],
                |_| Ok(true),
            )
            .optional()
            .unwrap()
            .unwrap_or(false);
        assert!(embed_exists_after_restore);

        // 5. Simulate legacy/incomplete embeddings and verify reindex_all_embeddings restores 100%
        conn.execute("DELETE FROM block_embeddings", []).unwrap();
        let wiped = get_vector_index_status(&conn).unwrap();
        assert_eq!(wiped.indexed_vectors, 0);
        assert_eq!(wiped.coverage_percent, 0.0);

        let rebuilt = reindex_all_embeddings(&conn).unwrap();
        assert_eq!(rebuilt.indexed_vectors, rebuilt.total_active_blocks);
        assert!((rebuilt.coverage_percent - 100.0).abs() < 1e-6);

        // 6. Agent mutations (update_page_markdown) update container + children embeddings cleanly
        agent_update_page_markdown(
            &conn,
            UpdatePageMarkdownArgs {
                page_id: "doc-craft-architecture".to_string(),
                markdown_content: "## 新向量章节\n- 量子神经网络检索优化测试".to_string(),
                title: Some("量子向量架构笔记".to_string()),
                subtitle: None,
            },
            "agent-mcp",
        )
        .unwrap();

        let after_agent_update = get_vector_index_status(&conn).unwrap();
        assert_eq!(
            after_agent_update.indexed_vectors,
            after_agent_update.total_active_blocks
        );
    }

    #[test]
    fn hybrid_rrf_search_fuses_fts5_and_semantic_vectors_cleanly() {
        let conn = setup_memory_db();

        // Insert a dedicated bilingual knowledge block
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-rag-hybrid-target".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({
                    "text": "Hybrid Reciprocal Rank Fusion combines SQLite FTS5 keyword search with local vector embeddings for bilingual 语义检索与知识库问答"
                }),
                style: json!({ "hierarchy": "body" }),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        // 1. Query matching BOTH FTS5 and Vector -> top hit should be "hybrid" with high normalized score
        let hybrid_res = search_blocks_hybrid(
            &conn,
            SemanticSearchInput {
                query: "Reciprocal Rank Fusion 语义检索".to_string(),
                space_id: Some("space-personal".to_string()),
                limit: Some(10),
                mode: Some("hybrid".to_string()),
            },
        )
        .unwrap();
        assert_eq!(hybrid_res.mode, "hybrid");
        assert!(hybrid_res.indexed_vectors > 0);
        assert!(!hybrid_res.hits.is_empty());
        assert_eq!(hybrid_res.hits[0].block_id, "blk-rag-hybrid-target");
        assert_eq!(hybrid_res.hits[0].match_source, "hybrid");
        assert!(hybrid_res.hits[0].score > 0.5 && hybrid_res.hits[0].score <= 1.0);

        // 2. Semantic paraphrase query (FTS5 AND-match fails because word forms/order differ, Vector succeeds!)
        let semantic_res = search_blocks_hybrid(
            &conn,
            SemanticSearchInput {
                query: "vectorized embedding 知识库语义问答".to_string(),
                space_id: Some("space-personal".to_string()),
                limit: Some(10),
                mode: Some("semantic".to_string()),
            },
        )
        .unwrap();
        assert_eq!(semantic_res.mode, "semantic");
        assert!(
            semantic_res
                .hits
                .iter()
                .any(|h| h.block_id == "blk-rag-hybrid-target" && h.match_source == "semantic"),
            "Expected semantic search to recall blk-rag-hybrid-target"
        );
        for hit in &semantic_res.hits {
            assert!(hit.score >= 0.12 && hit.score <= 1.0);
        }

        // 3. Pure FTS mode returns match_source == "fts"
        let fts_res = search_blocks_hybrid(
            &conn,
            SemanticSearchInput {
                query: "Reciprocal Rank Fusion".to_string(),
                space_id: None,
                limit: Some(10),
                mode: Some("fts".to_string()),
            },
        )
        .unwrap();
        assert_eq!(fts_res.mode, "fts");
        assert!(!fts_res.hits.is_empty());
        assert!(fts_res.hits.iter().all(|h| h.match_source == "fts"));
    }

    #[test]
    fn app_settings_defaults_migration_and_validation() {
        let conn = setup_memory_db();
        let initial = get_app_settings_record(&conn).unwrap();
        assert_eq!(initial.theme, "light");
        assert_eq!(initial.default_font, "sans");
        assert_eq!(initial.default_page_width, "standard");
        assert_eq!(initial.completed_task_style, "strikethrough");
        assert_eq!(initial.block_spacing, "classic");
        assert!(initial.updated_at > 0);

        // Partial legacy JSON should backfill missing fields cleanly
        conn.execute(
            "UPDATE app_settings SET value_json = '{\"theme\":\"dark\"}' WHERE key = 'global'",
            [],
        )
        .unwrap();
        let migrated = get_app_settings_record(&conn).unwrap();
        assert_eq!(migrated.theme, "dark");
        assert_eq!(migrated.accent_color, "#0087FF");
        assert_eq!(migrated.default_font, "sans");

        let updated = update_app_settings_record(
            &conn,
            AppSettingsDto {
                theme: "system".to_string(),
                default_font: "rounded".to_string(),
                default_page_width: "wide".to_string(),
                completed_task_style: "faded".to_string(),
                block_spacing: "dynamic".to_string(),
                show_shortcut_hints: false,
                daily_note_template_id: Some("tpl-daily-note".to_string()),
                ..migrated
            },
        )
        .unwrap();
        assert_eq!(updated.theme, "system");
        assert_eq!(updated.default_font, "rounded");
        assert_eq!(updated.default_page_width, "wide");
        assert_eq!(updated.completed_task_style, "faded");
        assert_eq!(updated.block_spacing, "dynamic");
        assert!(!updated.show_shortcut_hints);
        assert_eq!(
            updated.daily_note_template_id.as_deref(),
            Some("tpl-daily-note")
        );
    }

    #[test]
    fn block_links_extraction_backlinks_trash_filtering_and_cleanup() {
        let conn = setup_memory_db();

        // Create a block referencing `doc-craft-architecture` via [[id]], [[title]], craft://block/<id>, and TipTap mention
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-link-src-1".to_string(),
                parent_id: Some("doc-mcp-spec".to_string()),
                space_id: Some("space-agent".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({
                    "text": "参考 [[doc-craft-architecture]] 以及 craft://block/blk-arch-1",
                    "inlineContent": [
                        {
                            "type": "wikiLink",
                            "attrs": { "targetId": "doc-craft-architecture", "label": "架构设计" }
                        },
                        {
                            "type": "text",
                            "text": " 查看细节",
                            "marks": [{ "type": "link", "attrs": { "href": "craft://block/blk-arch-1" } }]
                        }
                    ]
                }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let bl_page = get_backlinks_record(&conn, "doc-craft-architecture").unwrap();
        assert!(!bl_page.is_empty());
        assert_eq!(bl_page[0].source_block_id, "blk-link-src-1");
        assert_eq!(bl_page[0].source_page_id, "doc-mcp-spec");

        let bl_block = get_backlinks_record(&conn, "blk-arch-1").unwrap();
        assert_eq!(bl_block.len(), 1);
        assert_eq!(bl_block[0].link_type, "deeplink");

        // Soft-deleting source page removes outgoing links & excludes from get_backlinks; restore brings them back
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "doc-mcp-spec".to_string(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();
        assert!(get_backlinks_record(&conn, "blk-arch-1").unwrap().is_empty());

        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "doc-mcp-spec".to_string(),
                is_deleted: Some(false),
                permanent: Some(false),
            },
        )
        .unwrap();
        assert_eq!(get_backlinks_record(&conn, "blk-arch-1").unwrap().len(), 1);

        // agent_update_page_markdown cleans stale block_links of replaced child blocks
        agent_update_page_markdown(
            &conn,
            UpdatePageMarkdownArgs {
                page_id: "doc-mcp-spec".to_string(),
                markdown_content: "Updated content without links".to_string(),
                title: None,
                subtitle: None,
            },
            "agent-mcp",
        )
        .unwrap();
        assert!(get_backlinks_record(&conn, "blk-arch-1").unwrap().is_empty());
    }

    #[test]
    fn templates_seeding_crud_protection_and_placeholder_expansion() {
        let conn = setup_memory_db();
        let builtins = list_templates_record(&conn, None).unwrap();
        assert_eq!(builtins.len(), 7);
        assert!(builtins.iter().all(|t| t.is_builtin));

        // Cannot delete built-in template
        let del_builtin_err = delete_template_record(&conn, "tpl-daily-note");
        assert!(del_builtin_err.is_err());

        // Create and delete custom template
        let custom = create_template_record(
            &conn,
            CreateTemplateRequest {
                space_id: Some("space-personal".to_string()),
                name: "Sprint Kickoff".to_string(),
                category: Some("Engineering".to_string()),
                icon: Some("🏁".to_string()),
                description: Some("Sprint goals".to_string()),
                content_markdown: "# {{title}}\n\nDate: {{date}} ({{weekday}})\n- [ ] Ship M2".to_string(),
            },
        )
        .unwrap();
        assert!(!custom.is_builtin);

        let created_page = create_page_from_template_record(
            &conn,
            &custom.id,
            "space-personal",
            Some("folder-architecture".to_string()),
            Some("M2 Launch".to_string()),
        )
        .unwrap();
        assert_eq!(created_page.folder_id.as_deref(), Some("folder-architecture"));
        let children = query_page_blocks(&conn, &created_page.id).unwrap();
        let today_iso = Local::now().date_naive().format("%Y-%m-%d").to_string();
        assert!(children[0].content["text"]
            .as_str()
            .unwrap()
            .contains(&today_iso));
        assert_eq!(children[1].block_type, "todo");

        delete_template_record(&conn, &custom.id).unwrap();
        assert!(delete_template_record(&conn, &custom.id).is_err());
    }

    #[test]
    fn tasks_and_tags_queries_follow_craft_rules_and_exclude_trash() {
        let conn = setup_memory_db();

        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-task-cancelled".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "todo".to_string(),
                content: json!({
                    "text": "Cancelled item #work/design #fff #0087FF #123 `ignore #codeTag` https://example.com/#anchor",
                    "checked": false
                }),
                style: json!({
                    "listStyle": "todo",
                    "todoState": "cancelled",
                    "scheduleDate": "2026-11-27",
                    "deadlineDate": "2026-11-30"
                }),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let tasks = list_all_tasks_record(&conn, "space-personal").unwrap();
        let cancelled = tasks
            .iter()
            .find(|t| t.block_id == "blk-task-cancelled")
            .expect("cancelled task must be listed");
        assert_eq!(cancelled.todo_state, "cancelled");
        assert_eq!(cancelled.schedule_date.as_deref(), Some("2026-11-27"));
        assert_eq!(cancelled.deadline_date.as_deref(), Some("2026-11-30"));
        assert_eq!(
            cancelled.folder_id.as_deref(),
            Some("folder-architecture"),
            "child todo must inherit root page folder_id"
        );

        let tags = list_all_tags_record(&conn, "space-personal").unwrap();
        assert!(tags.iter().any(|t| {
            t.tag == "work/design" && t.parent_tag.as_deref() == Some("work")
        }));
        assert!(!tags.iter().any(|t| t.tag.eq_ignore_ascii_case("fff")));
        assert!(!tags.iter().any(|t| t.tag.eq_ignore_ascii_case("0087FF")));
        assert!(!tags.iter().any(|t| t.tag == "123"));
        assert!(!tags.iter().any(|t| t.tag.eq_ignore_ascii_case("codeTag")));
        assert!(!tags.iter().any(|t| t.tag.eq_ignore_ascii_case("anchor")));

        // Trashed page tasks & tags must be excluded
        assert!(!tasks.iter().any(|t| t.page_id == "doc-legacy-draft"));
    }

    #[test]
    fn local_assets_traversal_safety_and_textbundle_export() {
        let conn = setup_memory_db();
        let tmp_root = std::env::temp_dir().join(format!("xt_craft_m2_test_{}", Uuid::new_v4().simple()));
        let assets_dir = tmp_root.join("assets");
        let export_dir = tmp_root.join("exports");

        let raw_payload = b"Craft local PDF payload bytes";
        let b64 = encode_base64(raw_payload);
        // Traversal, NUL/control, empty filenames must be rejected cleanly before writing
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "../../evil/report?.pdf",
            "application/pdf",
            &b64,
        )
        .is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "bad\0.png",
            "image/png",
            &b64,
        )
        .is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "",
            "image/png",
            &b64,
        )
        .is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "..",
            "image/png",
            &b64,
        )
        .is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            " . ",
            "image/png",
            &b64,
        )
        .is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "a/../b",
            "image/png",
            &b64,
        )
        .is_err());

        let benign_dots = save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "my..file.png",
            "image/png",
            &b64,
        )
        .unwrap();
        assert!(!benign_dots.rel_path.contains(".."));
        assert!(!benign_dots.rel_path.contains('/'));
        assert!(!benign_dots.rel_path.contains('\\'));

        let asset = save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "report?.pdf",
            "application/pdf",
            &b64,
        )
        .unwrap();
        assert_eq!(asset.filename, "report_.pdf");
        assert!(!asset.rel_path.contains(".."));
        assert!(!asset.rel_path.contains('/'));
        assert!(!asset.rel_path.contains('\\'));

        let loaded = read_local_asset_record(&conn, &assets_dir, &asset.id).unwrap();
        assert_eq!(loaded.base64_data, b64);
        assert!(loaded.data_url.starts_with("data:application/pdf;base64,"));

        // Path traversal assetId rejected
        assert!(read_local_asset_record(&conn, &assets_dir, "../etc/passwd").is_err());

        // Attach file block to page and export TextBundle + HTML
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-file-attach".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "file".to_string(),
                content: json!({
                    "text": asset.filename,
                    "assetId": asset.id,
                    "fileName": asset.filename
                }),
                style: json!({
                    "assetId": asset.id,
                    "fileName": asset.filename
                }),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let html_payload = export_page_html_record(&conn, "doc-craft-architecture").unwrap();
        assert!(html_payload.content.contains("<!DOCTYPE html>"));
        assert!(html_payload.filename.ends_with(".html"));

        let bundle_path = export_page_textbundle_record(
            &conn,
            &assets_dir,
            "doc-craft-architecture",
            export_dir.to_str().unwrap(),
        )
        .unwrap();
        let bundle_p = Path::new(&bundle_path);
        assert!(bundle_p.join("info.json").exists());
        let md_text = std::fs::read_to_string(bundle_p.join("text.markdown")).unwrap();
        assert!(md_text.contains("assets/"));
        assert!(!md_text.contains("asset://"));

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn trash_read_only_guards_block_edits_and_moves_while_allowing_restore() {
        let conn = setup_memory_db();

        // `doc-legacy-draft` is seeded as trashed (`is_deleted = 1`)
        let edit_err = upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-trash-1".to_string(),
                parent_id: Some("doc-legacy-draft".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "Illegal edit in trash" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        );
        assert!(edit_err.is_err());

        let insert_err = upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-trash-new".to_string(),
                parent_id: Some("doc-legacy-draft".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "Illegal insert into trashed doc" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        );
        assert!(insert_err.is_err());

        let move_blk_err = move_block_record(
            &conn,
            MoveBlockInput {
                id: "blk-trash-1".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                prev_rank: None,
                next_rank: None,
                new_rank: Some("a9".to_string()),
            },
        );
        assert!(move_blk_err.is_err());

        let move_page_err = move_page_to_folder_record(
            &conn,
            MovePageToFolderInput {
                page_id: "doc-legacy-draft".to_string(),
                folder_id: Some("folder-architecture".to_string()),
            },
        );
        assert!(move_page_err.is_err());

        // Restore via `delete_block_subtree` succeeds, then editing works again
        let restored = delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "doc-legacy-draft".to_string(),
                is_deleted: Some(false),
                permanent: Some(false),
            },
        )
        .unwrap();
        assert!(restored >= 1);

        let moved_ok = move_page_to_folder_record(
            &conn,
            MovePageToFolderInput {
                page_id: "doc-legacy-draft".to_string(),
                folder_id: Some("folder-architecture".to_string()),
            },
        );
        assert!(moved_ok.is_ok());
    }

    #[test]
    fn seeds_active_unsorted_root_document_matching_frontend() {
        let conn = setup_memory_db();
        let unsorted_ids: Vec<String> = conn
            .prepare(
                "SELECT id FROM blocks
                 WHERE space_id = 'space-personal'
                   AND parent_id IS NULL
                   AND type = 'page'
                   AND folder_id IS NULL
                   AND is_deleted = 0",
            )
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(
            unsorted_ids.iter().any(|id| id == "doc-unsorted-inbox"),
            "Expected active Unsorted root document doc-unsorted-inbox in seeded SQLite DB"
        );
        let children = query_page_blocks(&conn, "doc-unsorted-inbox").unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].id, "blk-unsorted-1");
        assert_eq!(children[0].block_type, "todo");
    }

    #[test]
    fn sync_block_links_ignores_inline_code_nodes_when_inline_content_present() {
        let conn = setup_memory_db();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "blk-code-link-ignore".to_string(),
                parent_id: Some("doc-mcp-spec".to_string()),
                space_id: Some("space-agent".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({
                    "text": "Example `craft://block/blk-arch-2` and `[[doc-craft-architecture]]` inside code",
                    "inlineContent": [
                        { "type": "text", "text": "Example " },
                        {
                            "type": "text",
                            "text": "craft://block/blk-arch-2",
                            "marks": [{ "type": "code" }]
                        },
                        { "type": "text", "text": " and " },
                        {
                            "type": "text",
                            "text": "[[doc-craft-architecture]]",
                            "marks": [{ "type": "code" }]
                        },
                        { "type": "text", "text": " inside code" }
                    ]
                }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let blk_arch2_links = get_backlinks_record(&conn, "blk-arch-2").unwrap();
        assert!(
            !blk_arch2_links
                .iter()
                .any(|l| l.source_block_id == "blk-code-link-ignore"),
            "Inline code craft://block link must not be indexed as a backlink"
        );
        let doc_links = get_backlinks_record(&conn, "doc-craft-architecture").unwrap();
        assert!(
            !doc_links
                .iter()
                .any(|l| l.source_block_id == "blk-code-link-ignore"),
            "Inline code [[id]] link must not be indexed as a backlink"
        );
    }

    #[test]
    fn upsert_rejects_already_trashed_block_even_with_is_deleted_true() {
        let conn = setup_memory_db();
        let before = query_block_by_id(&conn, "doc-legacy-draft").unwrap().unwrap();
        let err = upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "doc-legacy-draft".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({ "title": "OVERWRITTEN IN TRASH" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(true),
            },
        );
        assert!(err.is_err());
        let after = query_block_by_id(&conn, "doc-legacy-draft").unwrap().unwrap();
        assert_eq!(after.content["title"], before.content["title"]);
    }

    #[test]
    fn decode_base64_rejects_non_trailing_padding_and_empty_title_textbundle_uses_untitled() {
        assert!(decode_base64("AA=A").is_err());
        assert!(decode_base64("=AAA").is_err());
        assert!(decode_base64("AA==AAAA").is_err());
        assert_eq!(decode_base64("SGVsbG8=").unwrap(), b"Hello");

        let conn = setup_memory_db();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "doc-empty-title".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({ "title": "   ", "text": "" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let tmp_root = std::env::temp_dir().join(format!("xt_craft_empty_tb_{}", Uuid::new_v4().simple()));
        let assets_dir = tmp_root.join("assets");
        let export_dir = tmp_root.join("exports");
        let bundle_path = export_page_textbundle_record(
            &conn,
            &assets_dir,
            "doc-empty-title",
            export_dir.to_str().unwrap(),
        )
        .unwrap();
        assert!(bundle_path.ends_with("untitled.textbundle"));
        assert!(!bundle_path.contains("attachment.bin"));
        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn tag_rules_reject_punctuation_only_and_allow_markdown_emphasis_preceders() {
        assert!(extract_valid_tags_from_str("#- #_ #--- #___").is_empty());
        assert_eq!(
            extract_valid_tags_from_str("**#boldtag** ~~#striketag~~ ==#hilite=="),
            vec!["boldtag", "striketag", "hilite"]
        );
        assert_eq!(
            extract_valid_tags_from_str("#标签1，#标签2。#work!"),
            vec!["标签1", "标签2", "work"]
        );
        assert!(extract_valid_tags_from_str("`code`#bar").is_empty());
        assert_eq!(extract_valid_tags_from_str("`code` #bar"), vec!["bar"]);
        assert_eq!(extract_valid_tags_from_str("#foo`code`"), vec!["foo"]);

        let split_mark_content = json!({
            "inlineContent": [
                { "type": "text", "text": "foo" },
                { "type": "text", "text": "#bar", "marks": [{ "type": "bold" }] },
                { "type": "text", "text": " and " },
                { "type": "text", "text": "#ok", "marks": [{ "type": "bold" }] },
                { "type": "text", "text": "code", "marks": [{ "type": "code" }] },
                { "type": "text", "text": "#nope" },
                { "type": "text", "text": " (#paren)" }
            ]
        });
        assert_eq!(
            extract_valid_tags_from_content(&split_mark_content),
            vec!["ok", "paren"]
        );
    }

    #[test]
    fn m6_boundary_guards_reject_cycles_invalid_types_assets_settings_and_walk_nested_containers() {
        let conn = setup_memory_db();

        // FA2-B5 & FA3-B5: move_block rejects self-parenting, descendant cycles, missing parent, and non-page None
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-card-1".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "card".to_string(),
                content: json!({ "title": "Card 1", "text": "Card 1" }),
                style: json!({}),
                rank: Some("z1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-card-2".to_string(),
                parent_id: Some("m6-card-1".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "card".to_string(),
                content: json!({ "title": "Card 2", "text": "Card 2" }),
                style: json!({}),
                rank: Some("z1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();

        assert!(move_block_record(
            &conn,
            MoveBlockInput {
                id: "m6-card-1".to_string(),
                parent_id: Some("m6-card-1".to_string()),
                prev_rank: None,
                next_rank: None,
                new_rank: Some("z2".to_string()),
            },
        )
        .is_err());
        assert!(move_block_record(
            &conn,
            MoveBlockInput {
                id: "m6-card-1".to_string(),
                parent_id: Some("m6-card-2".to_string()),
                prev_rank: None,
                next_rank: None,
                new_rank: Some("z2".to_string()),
            },
        )
        .is_err());
        assert!(move_block_record(
            &conn,
            MoveBlockInput {
                id: "m6-card-1".to_string(),
                parent_id: Some("missing-parent-xyz".to_string()),
                prev_rank: None,
                next_rank: None,
                new_rank: Some("z2".to_string()),
            },
        )
        .is_err());
        assert!(move_block_record(
            &conn,
            MoveBlockInput {
                id: "m6-card-1".to_string(),
                parent_id: None,
                prev_rank: None,
                next_rank: None,
                new_rank: Some("z2".to_string()),
            },
        )
        .is_err());

        // Inject synthetic cycle in DB to confirm is_block_or_ancestor_trashed terminates cleanly without hang
        conn.execute(
            "INSERT INTO blocks (id, parent_id, space_id, folder_id, type, content_json, style_json, rank, created_at, updated_at, is_deleted)
             VALUES ('cyc-a', 'cyc-b', 'space-personal', NULL, 'card', '{}', '{}', 'z8', 1, 1, 0),
                    ('cyc-b', 'cyc-a', 'space-personal', NULL, 'card', '{}', '{}', 'z9', 1, 1, 0)",
            [],
        )
        .unwrap();
        assert!(is_block_or_ancestor_trashed(&conn, "cyc-a").is_err());

        assert!(upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-orphan-text".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "Orphan" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .is_err());
        assert!(upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-orphan-card".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "card".to_string(),
                content: json!({ "title": "Orphan Card", "text": "Orphan Card" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .is_err());

        // FA3-B6: reject non-canonical BlockType
        assert!(upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-bad-type".to_string(),
                parent_id: Some("doc-craft-architecture".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "bogus_block_type".to_string(),
                content: json!({ "text": "Bad" }),
                style: json!({}),
                rank: None,
                is_deleted: Some(false),
            },
        )
        .is_err());

        // FA4-B2 & FA4-B4: empty base64 and missing spaceId rejected without writing files
        let tmp_root = std::env::temp_dir().join(format!("xt_craft_m6_b_{}", Uuid::new_v4().simple()));
        let assets_dir = tmp_root.join("assets");
        let valid_b64 = encode_base64(b"ok");
        assert!(decode_base64("").is_err());
        assert!(decode_base64("data:image/png;base64,").is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "space-personal",
            "empty.png",
            "image/png",
            "",
        )
        .is_err());
        assert!(save_local_asset_record(
            &conn,
            &assets_dir,
            "missing-space-m6",
            "ok.png",
            "image/png",
            &valid_b64,
        )
        .is_err());
        assert!(!assets_dir.exists());

        // FA12-B1: export_page_textbundle rejects `..`, empty, control chars, and non-directory targets
        assert!(export_page_textbundle_record(
            &conn,
            &assets_dir,
            "doc-craft-architecture",
            &format!("{}/../escape", tmp_root.display()),
        )
        .is_err());
        assert!(export_page_textbundle_record(&conn, &assets_dir, "doc-craft-architecture", "").is_err());
        std::fs::create_dir_all(&tmp_root).unwrap();
        let file_target = tmp_root.join("not-a-dir.txt");
        std::fs::write(&file_target, "x").unwrap();
        assert!(export_page_textbundle_record(
            &conn,
            &assets_dir,
            "doc-craft-architecture",
            file_target.to_str().unwrap(),
        )
        .is_err());

        // FA5-B5: tasks & tags nested inside non-container `toggle` blocks resolve unless toggle is trashed
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-toggle-active".to_string(),
                parent_id: Some("m6-card-2".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "toggle".to_string(),
                content: json!({ "text": "Toggle container" }),
                style: json!({ "toggleOpen": true }),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-todo-in-toggle".to_string(),
                parent_id: Some("m6-toggle-active".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "todo".to_string(),
                content: json!({ "text": "Nested toggle task #nested-tag" }),
                style: json!({ "listStyle": "todo", "todoState": "open" }),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-toggle-trashed".to_string(),
                parent_id: Some("m6-card-2".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "toggle".to_string(),
                content: json!({ "text": "Deleted toggle" }),
                style: json!({}),
                rank: Some("a2".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "m6-todo-under-trashed-toggle".to_string(),
                parent_id: Some("m6-toggle-trashed".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "todo".to_string(),
                content: json!({ "text": "Hidden toggle task #hidden-toggle-tag" }),
                style: json!({ "listStyle": "todo", "todoState": "open" }),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        conn.execute(
            "UPDATE blocks SET is_deleted = 1 WHERE id = 'm6-toggle-trashed'",
            [],
        )
        .unwrap();

        let tasks = list_all_tasks_record(&conn, "space-personal").unwrap();
        let active_nested = tasks
            .iter()
            .find(|t| t.block_id == "m6-todo-in-toggle")
            .expect("task inside active toggle must resolve");
        assert_eq!(active_nested.page_id, "m6-card-2");
        assert_eq!(
            active_nested.folder_id.as_deref(),
            Some("folder-architecture")
        );
        assert!(!tasks.iter().any(|t| t.block_id == "m6-todo-under-trashed-toggle"));

        let tags = list_all_tags_record(&conn, "space-personal").unwrap();
        assert!(tags.iter().any(|t| t.tag == "nested-tag"));
        assert!(!tags.iter().any(|t| t.tag == "hidden-toggle-tag"));

        // FA14-B1: update_app_settings strictly rejects invalid enums while preserving legacy migration on get
        let baseline = get_app_settings_record(&conn).unwrap();
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                theme: "neon-invalid".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                default_font: "comic-sans".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                default_page_width: "ultra".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                completed_task_style: "rainbow".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                block_spacing: "compact".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());

        // T5-09: accentColor rejects CSS injection payloads while allowing valid CSS colors
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                accent_color: "red; background: url(javascript:alert(1))".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());
        assert!(update_app_settings_record(
            &conn,
            AppSettingsDto {
                accent_color: "rgb(1,2) url(evil)".to_string(),
                ..baseline.clone()
            },
        )
        .is_err());
        let ok_rgb = update_app_settings_record(
            &conn,
            AppSettingsDto {
                accent_color: "rgb(16, 185, 129)".to_string(),
                ..baseline
            },
        )
        .unwrap();
        assert_eq!(ok_rgb.accent_color, "rgb(16, 185, 129)");

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_tier5_search_and_resolve_nested_inside_toggle_and_callout() {
        let conn = setup_memory_db();

        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "p-outer-t5".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: Some("folder-architecture".to_string()),
                block_type: "page".to_string(),
                content: json!({ "title": "Outer Real Page", "text": "Outer Real Page", "icon": "📘" }),
                style: json!({}),
                rank: Some("z1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "t-nested-t5".to_string(),
                parent_id: Some("p-outer-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "toggle".to_string(),
                content: json!({ "text": "Outer Toggle" }),
                style: json!({ "listStyle": "toggle", "toggleOpen": true }),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "c-callout-t5".to_string(),
                parent_id: Some("t-nested-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "callout".to_string(),
                content: json!({ "text": "Nested Callout", "calloutIcon": "💡" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "b-in-callout-t5".to_string(),
                parent_id: Some("c-callout-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "UniqueToggleCalloutTokenAlpha" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "c-in-toggle-t5".to_string(),
                parent_id: Some("t-nested-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "card".to_string(),
                content: json!({ "title": "Card Inside Toggle", "text": "Card Inside Toggle" }),
                style: json!({}),
                rank: Some("a2".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "b-in-card-in-toggle-t5".to_string(),
                parent_id: Some("c-in-toggle-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "UniqueCardInToggleTokenBeta" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let fts_callout = search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "UniqueToggleCalloutTokenAlpha".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap();
        assert_eq!(fts_callout.hits.len(), 1);
        assert_eq!(fts_callout.hits[0].page_id, "p-outer-t5");
        assert_eq!(fts_callout.hits[0].page_title, "Outer Real Page");
        assert!(fts_callout.hits[0].breadcrumb.contains(&"Outer Real Page".to_string()));

        let hybrid_callout = search_blocks_hybrid(
            &conn,
            SemanticSearchInput {
                query: "UniqueToggleCalloutTokenAlpha".to_string(),
                space_id: None,
                limit: Some(10),
                mode: Some("hybrid".to_string()),
            },
        )
        .unwrap();
        let h_hit = hybrid_callout
            .hits
            .iter()
            .find(|h| h.block_id == "b-in-callout-t5")
            .unwrap();
        assert_eq!(h_hit.page_id, "p-outer-t5");
        assert_eq!(h_hit.page_title, "Outer Real Page");
        assert!(h_hit.breadcrumb.contains(&"Outer Real Page".to_string()));

        let fts_card = search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "UniqueCardInToggleTokenBeta".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap();
        assert_eq!(fts_card.hits.len(), 1);
        assert_eq!(fts_card.hits[0].page_id, "c-in-toggle-t5");
        assert_eq!(fts_card.hits[0].page_title, "Card Inside Toggle");
        assert!(fts_card.hits[0].breadcrumb.contains(&"Outer Real Page".to_string()));
        assert!(fts_card.hits[0].breadcrumb.contains(&"Card Inside Toggle".to_string()));

        // resolve_target_container traverses toggle -> callout -> enclosing page
        let (appended, _) = agent_append_to_page(
            &conn,
            AppendToPageArgs {
                page_id: "b-in-callout-t5".to_string(),
                markdown_content: "Appended via nested block".to_string(),
            },
            "test",
        )
        .unwrap();
        assert_eq!(appended.page_id, "p-outer-t5");

        // Trashing outer page suppresses all nested hits and blocks resolve_target_container
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "p-outer-t5".to_string(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();
        assert!(search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "UniqueToggleCalloutTokenAlpha".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap()
        .hits
        .is_empty());
        assert!(search_blocks_fts(
            &conn,
            SearchBlocksInput {
                query: "UniqueCardInToggleTokenBeta".to_string(),
                space_id: None,
                limit: Some(10),
            },
        )
        .unwrap()
        .hits
        .is_empty());
        assert!(resolve_target_container(&conn, "b-in-callout-t5", false).is_err());
    }

    #[test]
    fn test_tier5_rejects_child_restore_under_trashed_ancestor_and_hydrates_trashed_cte() {
        let conn = setup_memory_db();

        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "p-z-t5".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({ "title": "Trashed Parent T5", "text": "Trashed Parent T5" }),
                style: json!({}),
                rank: Some("z2".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "c-z-t5".to_string(),
                parent_id: Some("p-z-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "card".to_string(),
                content: json!({ "title": "Nested Card T5", "text": "Nested Card T5" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "b-z-grandchild-t5".to_string(),
                parent_id: Some("c-z-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "Grandchild inside trashed card" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();

        // Also create an active page with an individually deleted child block to confirm active pages exclude deleted children
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "p-active-t5".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({ "title": "Active Host T5", "text": "Active Host T5" }),
                style: json!({}),
                rank: Some("z3".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "b-del-in-active-t5".to_string(),
                parent_id: Some("p-active-t5".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "Individually deleted block" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "b-del-in-active-t5".to_string(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();

        // Trash p-z-t5 subtree
        delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "p-z-t5".to_string(),
                is_deleted: Some(true),
                permanent: Some(false),
            },
        )
        .unwrap();

        // T5-02: Restoring c-z-t5 or b-z-grandchild-t5 while p-z-t5 is trashed must fail
        assert!(delete_block_subtree(
            &conn,
            DeleteBlockInput {
                id: "c-z-t5".to_string(),
                is_deleted: Some(false),
                permanent: Some(false),
            },
        )
        .is_err());
        assert!(agent_delete_page_or_block(
            &conn,
            DeletePageOrBlockArgs {
                id: "c-z-t5".to_string(),
                restore: Some(true),
            },
            "test",
        )
        .is_err());
        assert!(!list_agent_pages(&conn)
            .unwrap()
            .iter()
            .any(|p| p.page_id == "c-z-t5"));

        // T5-03: query_workspace_tree recursive CTE returns multi-level trashed descendants,
        // while excluding individually deleted non-container block inside active page
        let tree = query_workspace_tree(&conn, ":memory:").unwrap();
        assert!(tree.blocks.iter().any(|b| b.id == "p-z-t5" && b.is_deleted));
        assert!(tree.blocks.iter().any(|b| b.id == "c-z-t5" && b.is_deleted));
        assert!(tree
            .blocks
            .iter()
            .any(|b| b.id == "b-z-grandchild-t5" && b.is_deleted));
        assert!(!tree.blocks.iter().any(|b| b.id == "b-del-in-active-t5"));
    }

    #[test]
    fn test_tier5_agent_create_page_validates_space_folder_and_daily_scope() {
        let conn = setup_memory_db();

        // Reject nonexistent space_id
        assert!(agent_create_page(
            &conn,
            CreatePageArgs {
                parent_id: None,
                space_id: Some("nonexistent-space-999".to_string()),
                folder_id: None,
                title: "Orphan Space".to_string(),
                subtitle: None,
                icon: None,
                markdown_content: "Body".to_string(),
            },
            "test",
        )
        .is_err());

        // Reject nonexistent folder_id
        assert!(agent_create_page(
            &conn,
            CreatePageArgs {
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: Some("nonexistent-folder-999".to_string()),
                title: "Orphan Folder".to_string(),
                subtitle: None,
                icon: None,
                markdown_content: "Body".to_string(),
            },
            "test",
        )
        .is_err());

        // Reject folder belonging to a different space
        let work_space = create_space_record(
            &conn,
            CreateSpaceInput {
                name: "Work Space".to_string(),
                badge: None,
                accent_gradient: None,
                role_label: None,
            },
        )
        .unwrap();
        let work_folder = create_folder_record(
            &conn,
            CreateFolderInput {
                space_id: work_space.id.clone(),
                parent_id: None,
                name: "Work Only Folder".to_string(),
                icon: None,
                accent_color: None,
            },
        )
        .unwrap();
        assert!(agent_create_page(
            &conn,
            CreatePageArgs {
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: Some(work_folder.id.clone()),
                title: "Cross Space Folder".to_string(),
                subtitle: None,
                icon: None,
                markdown_content: "Body".to_string(),
            },
            "test",
        )
        .is_err());

        // Daily alias scoping: a page in space-work or prior year in space-personal must not hijack "today"
        let today = Local::now().date_naive();
        let today_label = format!("{}月{}日", today.month(), today.day());
        let expected_id = format!("doc-daily-{}", today.format("%Y-%m-%d"));
        let prior_year = today.year() - 1;

        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "work-daily-collision".to_string(),
                parent_id: None,
                space_id: Some(work_space.id.clone()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({
                    "title": format!("Work Daily {today_label}"),
                    "text": format!("Work Daily {today_label}"),
                    "dailyDate": today_label,
                }),
                style: json!({}),
                rank: Some("z8".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();

        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: format!("doc-daily-{prior_year}-{:02}-{:02}", today.month(), today.day()),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({
                    "title": format!("{prior_year} 年 {today_label}"),
                    "text": format!("{prior_year} 年 {today_label}"),
                    "dailyDate": today_label,
                }),
                style: json!({}),
                rank: Some("z9".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let (resolved_today, created) = resolve_target_container(&conn, "today", true).unwrap();
        assert!(created);
        assert_eq!(resolved_today.id, expected_id);
        assert_eq!(resolved_today.space_id, "space-personal");
    }

    #[test]
    fn test_tier5_db_exports_include_toggle_nested_children() {
        let conn = setup_memory_db();
        let tmp_root = std::env::temp_dir().join(format!("xt_t5_exp_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp_root).unwrap();

        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "p-toggle-exp".to_string(),
                parent_id: None,
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "page".to_string(),
                content: json!({ "title": "Toggle DB Export", "text": "Toggle DB Export" }),
                style: json!({}),
                rank: Some("z7".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "tog-exp-1".to_string(),
                parent_id: Some("p-toggle-exp".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "toggle".to_string(),
                content: json!({
                    "text": "Parent Toggle",
                    "secondaryText": "[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"SecBodyText\"}]}]"
                }),
                style: json!({ "listStyle": "toggle", "toggleOpen": true }),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();
        upsert_block_record(
            &conn,
            UpsertBlockInput {
                id: "tog-exp-child".to_string(),
                parent_id: Some("tog-exp-1".to_string()),
                space_id: Some("space-personal".to_string()),
                folder_id: None,
                block_type: "text".to_string(),
                content: json!({ "text": "DbChildInsideToggle" }),
                style: json!({}),
                rank: Some("a1".to_string()),
                is_deleted: Some(false),
            },
        )
        .unwrap();

        let md_res = export_page_markdown_record(&conn, "p-toggle-exp").unwrap();
        assert!(md_res.markdown.contains("SecBodyText"));
        assert!(md_res.markdown.contains("DbChildInsideToggle"));

        let html_res = export_page_html_record(&conn, "p-toggle-exp").unwrap();
        assert!(html_res.content.contains("SecBodyText"));
        assert!(html_res.content.contains("DbChildInsideToggle"));

        let tb_path =
            export_page_textbundle_record(&conn, &tmp_root, "p-toggle-exp", tmp_root.to_str().unwrap())
                .unwrap();
        let tb_md = std::fs::read_to_string(Path::new(&tb_path).join("text.markdown")).unwrap();
        assert!(tb_md.contains("SecBodyText"));
        assert!(tb_md.contains("DbChildInsideToggle"));

        let _ = std::fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn test_tier5_daily_alias_does_not_overwrite_seeded_daily_or_mismatch_explicit_date() {
        let conn = setup_memory_db();
        let today = Local::now().date_naive();
        let expected_today_id = format!("doc-daily-{}", today.format("%Y-%m-%d"));

        // Seeded `doc-daily-today` is `11月25日` (unless system clock happens to be Nov 25).
        let before_seeded = agent_get_page_markdown(
            &conn,
            GetPageMarkdownArgs {
                page_id: "doc-daily-today".to_string(),
            },
        )
        .unwrap();

        // Explicit missing `daily:YYYY-MM-DD` MUST return Err, never fall back to `doc-daily-today`
        let missing_explicit = agent_get_page_markdown(
            &conn,
            GetPageMarkdownArgs {
                page_id: "daily:2099-01-01".to_string(),
            },
        );
        assert!(
            missing_explicit.is_err(),
            "Expected Err for missing daily:2099-01-01, got {missing_explicit:?}"
        );

        let update_missing_explicit = agent_update_page_markdown(
            &conn,
            UpdatePageMarkdownArgs {
                page_id: "daily:2099-01-01".to_string(),
                markdown_content: "Should not overwrite seeded daily".to_string(),
                title: None,
                subtitle: None,
            },
            "test",
        );
        assert!(
            update_missing_explicit.is_err(),
            "Expected Err for update_page_markdown('daily:2099-01-01'), got {update_missing_explicit:?}"
        );

        // If today != 2026-11-25, read-only `get_page_markdown("today")` before creation MUST fail rather than returning `doc-daily-today`
        if expected_today_id != "doc-daily-2026-11-25" {
            let missing_today = agent_get_page_markdown(
                &conn,
                GetPageMarkdownArgs {
                    page_id: "today".to_string(),
                },
            );
            assert!(
                missing_today.is_err(),
                "Expected Err for missing today's note, got {missing_today:?}"
            );
        }

        // `agent_update_page_markdown("today", ...)` creates/updates today's note WITHOUT overwriting `doc-daily-today`
        let (updated, evt) = agent_update_page_markdown(
            &conn,
            UpdatePageMarkdownArgs {
                page_id: "today".to_string(),
                markdown_content: "## Today Plan\n- Isolated Today Entry".to_string(),
                title: None,
                subtitle: None,
            },
            "test",
        )
        .unwrap();

        assert_eq!(updated.page_id, expected_today_id);
        assert!(evt.parent_id.is_none());

        let today_md = agent_get_page_markdown(
            &conn,
            GetPageMarkdownArgs {
                page_id: "today".to_string(),
            },
        )
        .unwrap();
        assert_eq!(today_md.page_id, expected_today_id);
        assert!(today_md.markdown.contains("Isolated Today Entry"));

        if expected_today_id != "doc-daily-2026-11-25" {
            let after_seeded = agent_get_page_markdown(
                &conn,
                GetPageMarkdownArgs {
                    page_id: "doc-daily-today".to_string(),
                },
            )
            .unwrap();
            assert_eq!(after_seeded.markdown, before_seeded.markdown);
            assert!(!after_seeded.markdown.contains("Isolated Today Entry"));
        }
    }
}
