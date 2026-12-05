import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/lib/tauri";
import type {
  InboxTriageProposal,
  MountedVault,
  TriageDecisionInput,
  UpdateVaultAgentConfigInput,
  VaultAgentConfigDto,
  VaultDetail,
  VaultHealth,
  VaultSearchHit,
  VaultSnapshot,
} from "@/types/vault";

export const vaultApi = {
  mounts: async (): Promise<MountedVault[]> => {
    return invoke<MountedVault[]>("get_mounted_vaults");
  },
  mount: async (rootPath: string): Promise<VaultSnapshot> => {
    return invoke<VaultSnapshot>("mount_local_vault", { rootPath });
  },
  unmount: async (vaultId: string): Promise<void> => {
    return invoke<void>("unmount_local_vault", { vaultId });
  },
  snapshot: async (vaultId: string): Promise<VaultSnapshot> => {
    return invoke<VaultSnapshot>("get_vault_snapshot", { vaultId });
  },
  detail: async (vaultId: string, noteId: string): Promise<VaultDetail> => {
    return invoke<VaultDetail>("get_vault_note_detail", { vaultId, noteId });
  },
  health: async (vaultId: string, refresh = false): Promise<VaultHealth> => {
    return invoke<VaultHealth>("get_vault_health", { vaultId, refresh });
  },
  search: async (vaultId: string, query: string): Promise<VaultSearchHit[]> => {
    return invoke<VaultSearchHit[]>("search_vault", { vaultId, query, limit: 30 });
  },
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
  kind: "CREATED" | "DUPLICATE" | "VERIFICATION_REQUIRED" | "FAILED" | "CANCELLED";
  noteId?: string;
  message?: string;
  detail?: string;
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
    return invoke<VaultDetail>("update_vault_frontmatter", input);
  },
  updateBody: async (input: {
    vaultId: string;
    noteId: string;
    expectedHash: string;
    body: string;
  }): Promise<VaultDetail> => {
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
    return invoke<{ moved: Record<string, string> }>("mark_package_published", input);
  },
  proposeTriage: async (vaultId: string, noteIds?: string[]): Promise<InboxTriageProposal[]> => {
    return invoke<InboxTriageProposal[]>("propose_vault_inbox_triage", { vaultId, noteIds });
  },
  executeTriage: async (
    vaultId: string,
    decisions: TriageDecisionInput[]
  ): Promise<{ movedNotes: string[]; createdCards: string[]; createdOutputs: string[] }> => {
    return invoke<{ movedNotes: string[]; createdCards: string[]; createdOutputs: string[] }>(
      "execute_vault_inbox_triage",
      { vaultId, plan: { decisions } }
    );
  },
  expandIdea: async (
    vaultId: string,
    ideaNoteId: string
  ): Promise<{ packageKey: string; wechatId: string; xhsId: string; generatedBy?: string; llmWarning?: string }> => {
    return invoke<{ packageKey: string; wechatId: string; xhsId: string; generatedBy?: string; llmWarning?: string }>(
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
    return invoke<{ jobId: string }>("quick_capture_to_inbox", { vaultId, input, extraTags, force });
  },
  cancelCapture: async (jobId: string): Promise<void> => {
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
    return invoke<VaultAgentConfigDto>("get_vault_agent_config");
  },
  saveAgentConfig: async (config: UpdateVaultAgentConfigInput): Promise<VaultAgentConfigDto> => {
    return invoke<VaultAgentConfigDto>("set_vault_agent_config", { config });
  },
  syncGit: async (
    vaultId: string,
    action: "status" | "pull" | "sync"
  ): Promise<{ branch: string; hasRemote: boolean; pulled?: boolean; committed?: boolean; pushed?: boolean; dirty?: boolean; changes?: number }> => {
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
