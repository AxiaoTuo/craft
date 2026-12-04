import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/tauri";
import type {
  InboxTriageProposal,
  MountedVault,
  TriageDecisionInput,
  UpdateVaultAgentConfigInput,
  VaultAgentConfigDto,
  VaultConnectionConfig,
  VaultDetail,
  VaultHealth,
  VaultSearchHit,
  VaultServerStatus,
  VaultSnapshot,
  ExtractedCapturePayload,
} from "@/types/vault";

export const VAULT_CONNECTION_KEY = "xt-craft:kb-connection:v1";
export const VAULT_SNAPSHOT_CACHE_KEY = "xt-craft:kb-snapshot-cache:v1";

const DEFAULT_CONNECTION: VaultConnectionConfig = {
  mode: "local",
  serverUrl: "http://127.0.0.1:27125",
  apiToken: "",
};

export function loadVaultConnectionConfig(): VaultConnectionConfig {
  try {
    if (typeof globalThis.localStorage === "undefined") return { ...DEFAULT_CONNECTION };
    const raw = globalThis.localStorage.getItem(VAULT_CONNECTION_KEY);
    if (!raw) return { ...DEFAULT_CONNECTION };
    const parsed = JSON.parse(raw) as Partial<VaultConnectionConfig>;
    return {
      mode: parsed.mode === "remote" ? "remote" : "local",
      serverUrl: typeof parsed.serverUrl === "string" && parsed.serverUrl.trim() ? parsed.serverUrl.trim() : DEFAULT_CONNECTION.serverUrl,
      apiToken: typeof parsed.apiToken === "string" ? parsed.apiToken : "",
    };
  } catch {
    return { ...DEFAULT_CONNECTION };
  }
}

export function saveVaultConnectionConfig(cfg: VaultConnectionConfig): void {
  try {
    if (typeof globalThis.localStorage === "undefined") return;
    globalThis.localStorage.setItem(VAULT_CONNECTION_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCachedVaultSnapshot(): VaultSnapshot | null {
  try {
    if (typeof globalThis.localStorage === "undefined") return null;
    const raw = globalThis.localStorage.getItem(VAULT_SNAPSHOT_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as VaultSnapshot;
  } catch {
    return null;
  }
}

export function saveCachedVaultSnapshot(snapshot: VaultSnapshot): void {
  try {
    if (typeof globalThis.localStorage === "undefined") return;
    globalThis.localStorage.setItem(VAULT_SNAPSHOT_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function useRemoteProtocol(): boolean {
  const cfg = loadVaultConnectionConfig();
  if (cfg.mode === "remote") return true;
  return !isTauriRuntime();
}

function remoteBaseUrl(cfg = loadVaultConnectionConfig()): string {
  return cfg.serverUrl.replace(/\/+$/u, "");
}

async function remoteRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const cfg = loadVaultConnectionConfig();
  const base = remoteBaseUrl(cfg);
  if (!base) throw new Error("请先配置 kb-server 服务器地址");
  const headers = new Headers(init?.headers);
  if (!headers.has("Content-Type") && init?.body) {
    headers.set("Content-Type", "application/json");
  }
  if (cfg.apiToken.trim()) {
    headers.set("Authorization", `Bearer ${cfg.apiToken.trim()}`);
  }
  const response = await fetch(`${base}/api/v1/kb${path}`, { ...init, headers });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!response.ok) {
    if (parsed && typeof parsed === "object") throw parsed;
    throw new Error(typeof parsed === "string" && parsed ? parsed : `HTTP ${response.status}`);
  }
  return parsed as T;
}

export function vaultEventsUrl(): string | null {
  const cfg = loadVaultConnectionConfig();
  if (cfg.mode !== "remote" && isTauriRuntime()) return null;
  const base = remoteBaseUrl(cfg);
  if (!base) return null;
  const tokenParam = cfg.apiToken.trim() ? `?token=${encodeURIComponent(cfg.apiToken.trim())}` : "";
  return `${base}/api/v1/kb/events${tokenParam}`;
}

export const vaultApi = {
  mounts: async (): Promise<MountedVault[]> => {
    if (useRemoteProtocol()) {
      const status = await remoteRequest<VaultServerStatus>("/status");
      return status.mounted ? [status.mounted] : [];
    }
    return invoke<MountedVault[]>("get_mounted_vaults");
  },
  mount: async (rootPath: string): Promise<VaultSnapshot> => {
    if (useRemoteProtocol()) {
      const snap = await remoteRequest<VaultSnapshot>("/mount", {
        method: "POST",
        body: JSON.stringify({ rootPath }),
      });
      saveCachedVaultSnapshot(snap);
      return snap;
    }
    const snap = await invoke<VaultSnapshot>("mount_local_vault", { rootPath });
    saveCachedVaultSnapshot(snap);
    return snap;
  },
  unmount: async (vaultId: string): Promise<void> => {
    if (useRemoteProtocol()) return;
    return invoke<void>("unmount_local_vault", { vaultId });
  },
  snapshot: async (vaultId: string): Promise<VaultSnapshot> => {
    if (useRemoteProtocol()) {
      const snap = await remoteRequest<VaultSnapshot>(`/snapshot?vaultId=${encodeURIComponent(vaultId)}`);
      saveCachedVaultSnapshot(snap);
      return snap;
    }
    const snap = await invoke<VaultSnapshot>("get_vault_snapshot", { vaultId });
    saveCachedVaultSnapshot(snap);
    return snap;
  },
  detail: async (vaultId: string, noteId: string): Promise<VaultDetail> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultDetail>(
        `/notes/detail?vaultId=${encodeURIComponent(vaultId)}&noteId=${encodeURIComponent(noteId)}`
      );
    }
    return invoke<VaultDetail>("get_vault_note_detail", { vaultId, noteId });
  },
  health: async (vaultId: string, refresh = false): Promise<VaultHealth> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultHealth>(
        `/health?vaultId=${encodeURIComponent(vaultId)}&refresh=${refresh ? "true" : "false"}`
      );
    }
    return invoke<VaultHealth>("get_vault_health", { vaultId, refresh });
  },
  search: async (vaultId: string, query: string): Promise<VaultSearchHit[]> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultSearchHit[]>(
        `/search?vaultId=${encodeURIComponent(vaultId)}&q=${encodeURIComponent(query)}&limit=30`
      );
    }
    return invoke<VaultSearchHit[]>("search_vault", { vaultId, query, limit: 30 });
  },
  serverStatus: async (): Promise<VaultServerStatus> => remoteRequest<VaultServerStatus>("/status"),
  editors: async (): Promise<{ id: string; name: string }[]> => {
    if (!isTauriRuntime()) return [];
    return invoke<{ id: string; name: string }[]>("list_external_editors");
  },
  openExternal: async (vaultId: string, relPath: string, editorId: string): Promise<void> => {
    if (!isTauriRuntime()) return;
    return invoke<void>("open_vault_path_external", { vaultId, relPath, editorId });
  },
};

export function vaultAssetUrl(path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  if (useRemoteProtocol()) {
    const cfg = loadVaultConnectionConfig();
    const base = remoteBaseUrl(cfg);
    const token = cfg.apiToken.trim() ? `?token=${encodeURIComponent(cfg.apiToken.trim())}` : "";
    return `${base}/api/v1/kb/assets/${encoded}${token}`;
  }
  return "vault://localhost/" + encoded;
}

export function resolveVaultImageSrc(raw: string): string {
  if (!raw.startsWith("vault://localhost/")) return raw;
  const rel = raw
    .slice("vault://localhost/".length)
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join("/");
  return vaultAssetUrl(rel);
}

export type VaultToolPaths = { node: string | null; python: string | null; egoBrowser: string | null };
export type CaptureResult = {
  kind: "CREATED" | "DUPLICATE" | "VERIFICATION_REQUIRED" | "FAILED" | "CANCELLED" | "EXTRACTED";
  noteId?: string;
  message?: string;
  detail?: string;
  extractedNote?: ExtractedCapturePayload;
};

export const vaultWrites = {
  update: async (input: {
    vaultId: string;
    noteId: string;
    expectedHash: string;
    status?: string;
    summary?: string;
    tags?: string[];
  }): Promise<VaultDetail> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultDetail>("/notes/frontmatter", { method: "POST", body: JSON.stringify(input) });
    }
    return invoke<VaultDetail>("update_vault_frontmatter", input);
  },
  updateBody: async (input: {
    vaultId: string;
    noteId: string;
    expectedHash: string;
    body: string;
  }): Promise<VaultDetail> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultDetail>("/notes/body", { method: "POST", body: JSON.stringify(input) });
    }
    return invoke<VaultDetail>("update_vault_note_body", input);
  },
  derive: async (input: {
    vaultId: string;
    kind: "thought" | "idea";
    title: string;
    summary: string;
    tags: string[];
    relatedNoteIds: string[];
    angle?: string;
    platforms?: string[];
  }): Promise<{ noteId: string }> => {
    if (useRemoteProtocol()) {
      return remoteRequest<{ noteId: string }>("/notes/derive", { method: "POST", body: JSON.stringify(input) });
    }
    return invoke<{ noteId: string }>("create_vault_derived_note", input);
  },
  createDraftPackage: async (
    vaultId: string,
    input: {
      title: string;
      summary: string;
      tags: string[];
      angle?: string;
      relatedNoteIds: string[];
      sourceNoteIds?: string[];
      wechatBody?: string;
      xhsBody?: string;
    }
  ): Promise<{ packageKey: string; wechatId: string; xhsId: string }> => {
    if (useRemoteProtocol()) {
      return remoteRequest<{ packageKey: string; wechatId: string; xhsId: string }>("/packages/draft", {
        method: "POST",
        body: JSON.stringify({ vaultId, ...input }),
      });
    }
    return invoke<{ packageKey: string; wechatId: string; xhsId: string }>("create_vault_draft_package", {
      vaultId,
      input,
    });
  },
  publish: async (input: {
    vaultId: string;
    packageKey: string;
    expectedHashes: Record<string, string>;
    publishedAt: string;
    publishedUrl: string;
  }): Promise<{ moved: Record<string, string> }> => {
    if (useRemoteProtocol()) {
      return remoteRequest<{ moved: Record<string, string> }>("/packages/publish", {
        method: "POST",
        body: JSON.stringify(input),
      });
    }
    return invoke<{ moved: Record<string, string> }>("mark_package_published", input);
  },
  proposeTriage: async (vaultId: string, noteIds?: string[]): Promise<InboxTriageProposal[]> => {
    if (useRemoteProtocol()) {
      return remoteRequest<InboxTriageProposal[]>("/agent/triage-propose", {
        method: "POST",
        body: JSON.stringify({ vaultId, noteIds }),
      });
    }
    return invoke<InboxTriageProposal[]>("propose_vault_inbox_triage", { vaultId, noteIds });
  },
  executeTriage: async (
    vaultId: string,
    decisions: TriageDecisionInput[]
  ): Promise<{ movedNotes: string[]; createdCards: string[]; createdOutputs: string[] }> => {
    if (useRemoteProtocol()) {
      return remoteRequest<{ movedNotes: string[]; createdCards: string[]; createdOutputs: string[] }>(
        "/agent/triage-execute",
        {
          method: "POST",
          body: JSON.stringify({ vaultId, decisions }),
        }
      );
    }
    return invoke<{ movedNotes: string[]; createdCards: string[]; createdOutputs: string[] }>(
      "execute_vault_inbox_triage",
      { vaultId, plan: { decisions } }
    );
  },
  expandIdea: async (
    vaultId: string,
    ideaNoteId: string
  ): Promise<{ packageKey: string; wechatId: string; xhsId: string; generatedBy?: string }> => {
    if (useRemoteProtocol()) {
      return remoteRequest<{ packageKey: string; wechatId: string; xhsId: string; generatedBy?: string }>(
        "/agent/expand-idea",
        {
          method: "POST",
          body: JSON.stringify({ vaultId, ideaNoteId }),
        }
      );
    }
    return invoke<{ packageKey: string; wechatId: string; xhsId: string; generatedBy?: string }>(
      "expand_vault_idea_package",
      { vaultId, ideaNoteId }
    );
  },
  capture: async (
    vaultId: string,
    input: string,
    extraTags: string[],
    force = false
  ): Promise<{ jobId: string }> => {
    if (useRemoteProtocol()) {
      return remoteRequest<{ jobId: string }>("/capture", {
        method: "POST",
        body: JSON.stringify({ vaultId, input, extraTags, force }),
      });
    }
    return invoke<{ jobId: string }>("quick_capture_to_inbox", { vaultId, input, extraTags, force });
  },
  extractCaptureLocal: async (
    input: string,
    extraTags: string[],
    force = false
  ): Promise<CaptureResult> => {
    return invoke<CaptureResult>("extract_vault_capture_local", { input, extraTags, force });
  },
  saveExtractedCapture: async (
    vaultId: string,
    extractedNote: ExtractedCapturePayload
  ): Promise<CaptureResult> => {
    if (useRemoteProtocol()) {
      return remoteRequest<CaptureResult>("/capture", {
        method: "POST",
        body: JSON.stringify({ vaultId, extractedNote }),
      });
    }
    return invoke<CaptureResult>("save_vault_extracted_capture", { vaultId, input: extractedNote });
  },
  cancelCapture: async (jobId: string): Promise<void> => {
    if (useRemoteProtocol()) {
      await remoteRequest("/capture/cancel", { method: "POST", body: JSON.stringify({ jobId }) });
      return;
    }
    return invoke<void>("cancel_vault_capture", { jobId });
  },
  toolPaths: async (): Promise<VaultToolPaths> => {
    if (!isTauriRuntime()) return { node: null, python: null, egoBrowser: null };
    return invoke<VaultToolPaths>("get_vault_tool_paths");
  },
  saveToolPaths: async (tools: VaultToolPaths): Promise<void> => {
    if (!isTauriRuntime()) return;
    return invoke<void>("set_vault_tool_paths", { tools });
  },
  getAgentConfig: async (): Promise<VaultAgentConfigDto> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultAgentConfigDto>("/agent/config");
    }
    return invoke<VaultAgentConfigDto>("get_vault_agent_config");
  },
  saveAgentConfig: async (config: UpdateVaultAgentConfigInput): Promise<VaultAgentConfigDto> => {
    if (useRemoteProtocol()) {
      return remoteRequest<VaultAgentConfigDto>("/agent/config", {
        method: "POST",
        body: JSON.stringify(config),
      });
    }
    return invoke<VaultAgentConfigDto>("set_vault_agent_config", { config });
  },
  syncGit: async (
    vaultId: string,
    action: "status" | "pull" | "sync"
  ): Promise<{ branch: string; hasRemote: boolean; pulled?: boolean; committed?: boolean; pushed?: boolean; dirty?: boolean; changes?: number }> => {
    if (useRemoteProtocol()) {
      return remoteRequest("/git/sync", { method: "POST", body: JSON.stringify({ vaultId, action }) });
    }
    return invoke("sync_vault_git", { vaultId, action });
  },
};

function faultDetails(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object" || depth > 3) return [];
  const fields = value as Record<string, unknown>;
  const result = typeof fields.message === "string" ? [fields.message] : [];
  for (const key of ["issues", "conflicts"] as const) {
    if (!Array.isArray(fields[key])) continue;
    for (const item of fields[key]) {
      if (!item || typeof item !== "object") continue;
      const detail = item as Record<string, unknown>;
      const label = [detail.code, detail.path].filter((field) => typeof field === "string" && field).join(" · ");
      const description = faultDetails(detail.error ?? detail.message, depth + 1).join(" · ");
      if (label || description) result.push([label, description].filter(Boolean).join(" · "));
    }
  }
  return [...result, ...faultDetails(fields.cause, depth + 1), ...faultDetails(fields.rollback, depth + 1)];
}

export function vaultError(error: unknown): string {
  const details = faultDetails(error);
  return details.length ? details.join("\n") : String(error);
}
