use super::{agent, reader, runner, search_notes_in_runtime, writer, VaultState};
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use std::net::{Ipv4Addr, TcpListener};

pub const DEFAULT_PORT: u16 = 27124;

pub fn bind_loopback() -> std::io::Result<TcpListener> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, DEFAULT_PORT))
        .or_else(|error| {
            if error.kind() == std::io::ErrorKind::AddrInUse {
                TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            } else {
                Err(error)
            }
        })
}

pub fn router(vault: VaultState) -> Router {
    Router::new().route("/mcp", post(mcp)).with_state(vault)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrontmatterRequest {
    vault_id: Option<String>,
    note_id: String,
    expected_hash: String,
    #[serde(flatten)]
    fields: writer::Fields,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BodyRequest {
    vault_id: Option<String>,
    note_id: String,
    expected_hash: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeriveRequest {
    vault_id: Option<String>,
    #[serde(flatten)]
    note: writer::Derived,
}

#[derive(Deserialize)]
struct SearchRequest {
    query: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteRequest {
    note_id: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct TriageRequest {
    note_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureRequest {
    input: String,
    extra_tags: Option<Vec<String>>,
}

fn parse<T: DeserializeOwned>(args: Value) -> Result<T, Value> {
    serde_json::from_value(args)
        .map_err(|error| json!({"code": "INVALID_INPUT", "message": error.to_string()}))
}

fn tool_error(message: String) -> Value {
    json!({"message": message})
}

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": required }
    })
}

fn tools() -> Value {
    let text = json!({"type": "string"});
    let strings = json!({"type": "array", "items": text});
    let note = json!({"noteId": text});
    json!({"tools": [
        tool("kb_snapshot", "Read the Blog-Notes vault snapshot", json!({}), &[]),
        tool("kb_search", "Search Blog-Notes", json!({"query": text}), &["query"]),
        tool("kb_get_note", "Read note detail, markdown and contentHash", note, &["noteId"]),
        tool("kb_propose_triage", "Analyze the inbox without writing", json!({"noteIds": strings}), &[]),
        tool("kb_capture_note", "Capture a URL or flash note into the inbox", json!({"input": text, "extraTags": strings}), &["input"]),
        tool("kb_update_body", "Update the Markdown body through vault validation", json!({
            "vaultId": text, "noteId": text, "expectedHash": text, "body": text
        }), &["noteId", "expectedHash", "body"]),
        tool("kb_update_frontmatter", "Update editable note properties through vault validation", json!({
            "vaultId": text, "noteId": text, "expectedHash": text, "status": text, "tags": strings, "summary": text
        }), &["noteId", "expectedHash"]),
        tool("kb_derive_note", "Create a validated thought or idea from related notes", json!({
            "vaultId": text, "kind": {"enum": ["thought", "idea"]}, "title": text, "summary": text,
            "tags": strings, "relatedNoteIds": strings, "angle": text, "platforms": strings
        }), &["kind", "title", "summary", "tags", "relatedNoteIds"])
    ]})
}

async fn call(vault: VaultState, name: &str, args: Value) -> Result<Value, Value> {
    match name {
        "kb_snapshot" => vault.run_blocking(|runtime| {
            runtime.ensure_index()?;
            let mounted = runtime.default_vault()?;
            Ok(runtime.index.snapshot(mounted))
        }).await.map_err(tool_error),
        "kb_search" => {
            let input: SearchRequest = parse(args)?;
            vault.run_blocking(move |runtime| {
                runtime.ensure_index()?;
                search_notes_in_runtime(runtime, None, &input.query, Some(30))
            }).await.map(|hits| json!(hits)).map_err(tool_error)
        }
        "kb_get_note" => {
            let input: NoteRequest = parse(args)?;
            vault.run_blocking(move |runtime| {
                runtime.ensure_index()?;
                runtime.default_vault()?;
                reader::detail(&runtime.index, &input.note_id)
            }).await.map_err(tool_error)
        }
        "kb_propose_triage" => {
            let input: TriageRequest = parse(args)?;
            let prepared = vault.run_blocking(move |runtime| {
                let id = runtime.resolve_vault_id(None)?;
                runtime.ensure_index()?;
                agent::prepare_inbox_triage(runtime, &id, input.note_ids).map_err(writer::text_error)
            }).await.map_err(tool_error)?;
            tokio::task::spawn_blocking(move || agent::run_prepared_inbox_triage(prepared))
                .await.map(|result| json!(result)).map_err(|error| tool_error(error.to_string()))
        }
        "kb_capture_note" => {
            let input: CaptureRequest = parse(args)?;
            let vault_state = vault.clone();
            tokio::task::spawn_blocking(move || {
                let id = vault_state.lock()?.resolve_vault_id(None)?;
                runner::start_capture_job(vault_state, id, input.input, input.extra_tags, None)
            })
            .await
            .map_err(|error| tool_error(error.to_string()))?
            .map_err(tool_error)
        }
        "kb_update_body" => {
            let input: BodyRequest = parse(args)?;
            vault.exec_write(input.vault_id, move |runtime, id| {
                writer::update_body(runtime, id, &input.note_id, &input.expected_hash, &input.body)
            }).await
        }
        "kb_update_frontmatter" => {
            let input: FrontmatterRequest = parse(args)?;
            vault.exec_write(input.vault_id, move |runtime, id| {
                writer::update(runtime, id, &input.note_id, &input.expected_hash, input.fields)
            }).await
        }
        "kb_derive_note" => {
            let input: DeriveRequest = parse(args)?;
            vault.exec_write(input.vault_id, move |runtime, id| writer::derived(runtime, id, input.note)).await
        }
        _ => Err(json!({"code": "INVALID_INPUT", "message": format!("Unknown tool: {name}")})),
    }
}

async fn mcp(
    State(vault): State<VaultState>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Response {
    // Local agents do not send a browser Origin. Restrict Host as well for local-only access.
    let local_host = headers.get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .and_then(|host| host.parse::<axum::http::uri::Authority>().ok())
        .is_some_and(|host| matches!(host.host(), "127.0.0.1" | "localhost"));
    if !local_host || headers.contains_key(header::ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }

    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request["method"].as_str().unwrap_or_default();
    if method.starts_with("notifications/") && id.is_null() {
        return StatusCode::ACCEPTED.into_response();
    }
    let result = match method {
        "ping" => json!({}),
        "initialize" => {
            let requested = request["params"]["protocolVersion"].as_str();
            let version = match requested {
                Some(version @ ("2025-03-26" | "2025-06-18" | "2025-11-25")) => version,
                _ => "2025-03-26",
            };
            json!({
                "protocolVersion": version,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "xt-craft-blog-notes", "version": env!("CARGO_PKG_VERSION")}
            })
        }
        "tools/list" => tools(),
        "tools/call" => {
            let params = &request["params"];
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match call(vault, params["name"].as_str().unwrap_or_default(), args).await {
                Ok(value) => json!({"content": [{"type": "text", "text": value.to_string()}]}),
                Err(error) => json!({"content": [{"type": "text", "text": error.to_string()}], "isError": true}),
            }
        }
        _ => return Json(json!({
            "jsonrpc": "2.0", "id": id,
            "error": {"code": -32601, "message": "Method not found"}
        })).into_response(),
    };
    Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
}
