use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::{Datelike, Local, NaiveDate, Weekday};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::markdown::{parse_markdown_to_blocks, serialize_page_to_markdown, ParsedBlockSpec};
use crate::models::{
    AgentCreateFolderArgs, AgentCreateFolderOutput, AgentFolderNode, AgentPageSummary,
    AgentPageTreeNode, AgentSearchHit, AgentSemanticSearchHit, AgentSpaceNode, AppendToPageArgs,
    AppendToPageOutput, BlockRecordDto, BlocksChangedEventPayload, CreateFolderInput,
    CreatePageArgs, CreatePageOutput, CreateSpaceInput, DeleteBlockInput, DeleteFolderInput,
    DeletePageOrBlockArgs, DeletePageOrBlockOutput, EmptyTrashInput, ExportPageMarkdownDto,
    FolderRecord, GetPageMarkdownArgs, GetPageMarkdownOutput, ImportMarkdownPageInput,
    ImportMarkdownPageResult, ListWorkspaceStructureArgs, ListWorkspaceStructureOutput,
    MoveBlockInput, MoveBlockResult, MovePageToFolderInput, SearchBlocksInput,
    SearchBlocksResponse, SearchHitDto, SearchKnowledgeArgs, SearchKnowledgeOutput,
    SemanticSearchHitDto, SemanticSearchInput, SemanticSearchKnowledgeArgs,
    SemanticSearchKnowledgeOutput, SemanticSearchResponse, SpaceRecord, UpdateFolderInput,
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
"#;

pub fn init_database(db_file_path: &Path) -> Result<DbState, String> {
    if let Some(parent) = db_file_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create app data directory {}: {e}", parent.display()))?;
    }

    let mut conn = Connection::open(db_file_path)
        .map_err(|e| format!("Failed to open SQLite database {}: {e}", db_file_path.display()))?;

    conn.execute_batch(SCHEMA_SQL)
        .map_err(|e| format!("Failed to initialize SQLite schema & FTS5 triggers: {e}"))?;

    seed_initial_workspace_if_empty(&mut conn)
        .map_err(|e| format!("Failed to seed initial Craft workspace: {e}"))?;

    backfill_missing_embeddings(&conn)
        .map_err(|e| format!("Failed to backfill SQLite vector embeddings: {e}"))?;

    Ok(DbState {
        conn: Arc::new(Mutex::new(conn)),
        db_path: db_file_path.to_string_lossy().into_owned(),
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

    // Return root pages (including soft-deleted root pages for Trash view) + all non-deleted child blocks/cards
    let mut block_stmt = conn
        .prepare(
            "SELECT id, parent_id, space_id, folder_id, type,
                    content_json, style_json, rank, created_at, updated_at, is_deleted
             FROM blocks
             WHERE is_deleted = 0 OR parent_id IS NULL OR parent_id IN (
                 SELECT id FROM blocks WHERE parent_id IS NULL AND is_deleted = 1
             )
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

pub fn upsert_block_record(
    conn: &Connection,
    input: UpsertBlockInput,
) -> Result<BlockRecordDto, String> {
    let now_ms = chrono::Utc::now().timestamp_millis();

    // Inherit space_id / existing rank when omitted
    let existing: Option<(Option<String>, String, Option<String>, String, i64, i64)> = conn
        .query_row(
            "SELECT parent_id, space_id, folder_id, rank, created_at, is_deleted
             FROM blocks WHERE id = ?1",
            params![input.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let resolved_space_id = if let Some(sp) = input.space_id.clone().filter(|s| !s.is_empty()) {
        sp
    } else if let Some((_, ref existing_sp, _, _, _, _)) = existing {
        existing_sp.clone()
    } else if let Some(ref pid) = input.parent_id {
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
        let last_sibling_rank: Option<String> = match input.parent_id {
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
            input.id,
            input.parent_id,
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
        &input.id,
        &input.content,
        resolved_deleted != 0,
        now_ms,
    )?;

    conn.query_row(
        "SELECT id, parent_id, space_id, folder_id, type,
                content_json, style_json, rank, created_at, updated_at, is_deleted
         FROM blocks WHERE id = ?1",
        params![input.id],
        row_to_block_dto,
    )
    .map_err(|e| e.to_string())
}

/// O(1) single-row Fractional Indexing update (`UPDATE blocks SET parent_id = ?, rank = ?, updated_at = ? WHERE id = ?`).
pub fn move_block_record(conn: &Connection, input: MoveBlockInput) -> Result<MoveBlockResult, String> {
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
            params![input.parent_id, computed_rank, now_ms, input.id],
        )
        .map_err(|e| e.to_string())?;

    if affected == 0 {
        return Err(format!("Block '{}' not found for move_block", input.id));
    }

    Ok(MoveBlockResult {
        id: input.id,
        parent_id: input.parent_id,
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
                UNION ALL
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            DELETE FROM block_embeddings WHERE block_id IN (SELECT id FROM subtree)",
            params![input.id],
        )
        .map_err(|e| e.to_string())?;

        let deleted = tx
            .execute(
                "WITH RECURSIVE subtree(id) AS (
                    SELECT ?1
                    UNION ALL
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
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let updated = tx
        .execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION ALL
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            UPDATE blocks
            SET is_deleted = ?2, updated_at = ?3
            WHERE id IN (SELECT id FROM subtree)",
            params![input.id, flag, now_ms],
        )
        .map_err(|e| e.to_string())?;

    if flag != 0 {
        // Soft-deleted blocks are excluded from vector index immediately
        tx.execute(
            "WITH RECURSIVE subtree(id) AS (
                SELECT ?1
                UNION ALL
                SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
            )
            DELETE FROM block_embeddings WHERE block_id IN (SELECT id FROM subtree)",
            params![input.id],
        )
        .map_err(|e| e.to_string())?;
    } else {
        // Restored blocks are re-indexed into `block_embeddings` immediately
        let restored_rows: Vec<(String, String)> = {
            let mut stmt = tx
                .prepare(
                    "WITH RECURSIVE subtree(id) AS (
                        SELECT ?1
                        UNION ALL
                        SELECT b.id FROM blocks b JOIN subtree s ON b.parent_id = s.id
                    )
                    SELECT id, content_json FROM blocks
                    WHERE id IN (SELECT id FROM subtree) AND is_deleted = 0",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![input.id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            rows
        };

        for (bid, content_raw) in restored_rows {
            let content = parse_json_or_empty(&content_raw);
            sync_block_embedding(&tx, &bid, &content, false, now_ms)?;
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
                            UNION ALL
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
            UNION ALL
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
                UNION ALL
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
                UNION ALL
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
            UNION ALL
            SELECT b.id FROM blocks b JOIN trashed t ON b.parent_id = t.id
        )
        DELETE FROM block_embeddings WHERE block_id IN (SELECT id FROM trashed)",
        params![clean_space_id],
    )
    .map_err(|e| e.to_string())?;

    let deleted = tx
        .execute(
            "WITH RECURSIVE trashed(id) AS (
                SELECT id FROM blocks WHERE space_id = ?1 AND is_deleted = 1
                UNION ALL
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

    let mut out = Vec::with_capacity(raw_rows.len());

    for (block_id, parent_id, space_id, folder_id, block_type, content_raw, updated_at) in raw_rows
    {
        let content = parse_json_or_empty(&content_raw);
        let is_container = block_type == "page" || block_type == "card";

        let target_page_id = if is_container {
            block_id.clone()
        } else {
            parent_id.clone().unwrap_or_else(|| block_id.clone())
        };

        // Walk ancestor containers to verify none are soft-deleted and construct breadcrumb trail
        let mut chain_titles: Vec<String> = Vec::new();
        let mut root_folder_id = folder_id.clone();
        let mut cursor_opt = Some(target_page_id.clone());
        let mut ancestor_deleted = false;
        let mut guard = 0usize;

        while let Some(cid) = cursor_opt {
            guard += 1;
            if guard > 16 {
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

fn parse_daily_alias_date(raw: &str) -> Option<NaiveDate> {
    let lower = raw.trim().to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "today" | "daily" | "daily-note" | "daily_note" | "今日" | "今日随记"
    ) {
        return Some(Local::now().date_naive());
    }
    if let Some(iso_str) = lower.strip_prefix("daily:") {
        if let Ok(parsed) = NaiveDate::parse_from_str(iso_str.trim(), "%Y-%m-%d") {
            return Some(parsed);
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

    if let Some(target_date) = parse_daily_alias_date(trimmed) {
        let daily_label = format!("{}月{}日", target_date.month(), target_date.day());
        let iso_id = format!("doc-daily-{}", target_date.format("%Y-%m-%d"));

        let existing_daily: Option<BlockRecordDto> = conn
            .query_row(
                "SELECT id, parent_id, space_id, folder_id, type,
                        content_json, style_json, rank, created_at, updated_at, is_deleted
                 FROM blocks
                 WHERE is_deleted = 0 AND type = 'page'
                   AND (id = ?1 OR json_extract(content_json, '$.dailyDate') = ?2)
                 ORDER BY updated_at DESC
                 LIMIT 1",
                params![iso_id, daily_label],
                row_to_block_dto,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(found) = existing_daily {
            return Ok((found, false));
        }

        if !auto_create_daily {
            // For read-only `get_page_markdown("daily")`, fall back to the latest non-deleted Daily Note if today's hasn't been created yet
            let latest_daily: Option<BlockRecordDto> = conn
                .query_row(
                    "SELECT id, parent_id, space_id, folder_id, type,
                            content_json, style_json, rank, created_at, updated_at, is_deleted
                     FROM blocks
                     WHERE is_deleted = 0 AND type = 'page'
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

    // Exact lookup by ID (accepts Page ID, Card Subpage ID, or any child Block ID resolving up to its enclosing Page/Card)
    if let Some(row) = query_block_by_id(conn, trimmed)? {
        if row.is_deleted {
            return Err(format!("Page or block '{trimmed}' is in Trash (soft-deleted)"));
        }
        if row.block_type == "page" || row.block_type == "card" {
            return Ok((row, false));
        }
        if let Some(ref pid) = row.parent_id {
            if let Some(parent_row) = query_block_by_id(conn, pid)? {
                if !parent_row.is_deleted
                    && (parent_row.block_type == "page" || parent_row.block_type == "card")
                {
                    return Ok((parent_row, false));
                }
            }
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

pub fn agent_get_page_markdown(
    conn: &Connection,
    args: GetPageMarkdownArgs,
) -> Result<GetPageMarkdownOutput, String> {
    let (container, _) = resolve_target_container(conn, &args.page_id, false)?;
    let blocks = query_page_blocks(conn, &container.id)?;

    // Also load 1-level nested Card children so subpage cards render informative previews in Markdown
    let mut subcard_children_map: HashMap<String, Vec<BlockRecordDto>> = HashMap::new();
    for blk in &blocks {
        if blk.block_type == "card" {
            if let Ok(sub_children) = query_page_blocks(conn, &blk.id) {
                subcard_children_map.insert(blk.id.clone(), sub_children);
            }
        }
    }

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
    let (container, _) = resolve_target_container(&tx, &args.page_id, false)?;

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
    let replaced_blocks = tx
        .execute(
            "WITH RECURSIVE children(id) AS (
                SELECT id FROM blocks WHERE parent_id = ?1
                UNION ALL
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

    tx.commit().map_err(|e| e.to_string())?;

    let created_count = created_block_ids.len();
    let event = BlocksChangedEventPayload {
        parent_id: Some(container.id.clone()),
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn setup_memory_db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA_SQL).unwrap();
        seed_initial_workspace_if_empty(&mut conn).unwrap();
        backfill_missing_embeddings(&conn).unwrap();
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
}
