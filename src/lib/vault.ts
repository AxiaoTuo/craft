import { invoke } from "@tauri-apps/api/core";
import type { MountedVault, VaultDetail, VaultHealth, VaultSearchHit, VaultSnapshot } from "@/types/vault";

export const vaultApi = {
  mounts: () => invoke<MountedVault[]>("get_mounted_vaults"),
  mount: (rootPath: string) => invoke<VaultSnapshot>("mount_local_vault", { rootPath }),
  unmount: (vaultId: string) => invoke<void>("unmount_local_vault", { vaultId }),
  snapshot: (vaultId: string) => invoke<VaultSnapshot>("get_vault_snapshot", { vaultId }),
  detail: (vaultId: string, noteId: string) => invoke<VaultDetail>("get_vault_note_detail", { vaultId, noteId }),
  health: (vaultId: string, refresh = false) => invoke<VaultHealth>("get_vault_health", { vaultId, refresh }),
  search: (vaultId: string, query: string) => invoke<VaultSearchHit[]>("search_vault", { vaultId, query, limit: 30 }),
  editors: () => invoke<{ id: string; name: string }[]>("list_external_editors"),
  openExternal: (vaultId: string, relPath: string, editorId: string) =>
    invoke<void>("open_vault_path_external", { vaultId, relPath, editorId }),
};

export function vaultAssetUrl(path: string) {
  return "vault://localhost/" + path.split("/").map(encodeURIComponent).join("/");
}

export type VaultToolPaths = { node: string | null; python: string | null; egoBrowser: string | null };
export type CaptureResult = { kind: "CREATED" | "DUPLICATE" | "VERIFICATION_REQUIRED" | "FAILED" | "CANCELLED"; noteId?: string; message?: string; detail?: string };

export const vaultWrites = {
  update: (input: { vaultId: string; noteId: string; expectedHash: string; status?: string; summary?: string; tags?: string[] }) =>
    invoke<VaultDetail>("update_vault_frontmatter", input),
  derive: (input: { vaultId: string; kind: "thought" | "idea"; title: string; summary: string; tags: string[]; relatedNoteIds: string[]; angle?: string; platforms?: string[] }) =>
    invoke<{ noteId: string }>("create_vault_derived_note", input),
  publish: (input: { vaultId: string; packageKey: string; expectedHashes: Record<string, string>; publishedAt: string; publishedUrl: string }) =>
    invoke<{ moved: Record<string, string> }>("mark_package_published", input),
  capture: (vaultId: string, input: string, extraTags: string[], force = false) =>
    invoke<{ jobId: string }>("quick_capture_to_inbox", { vaultId, input, extraTags, force }),
  cancelCapture: (jobId: string) => invoke<void>("cancel_vault_capture", { jobId }),
  toolPaths: () => invoke<VaultToolPaths>("get_vault_tool_paths"),
  saveToolPaths: (tools: VaultToolPaths) => invoke<void>("set_vault_tool_paths", { tools }),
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

export function vaultError(error: unknown) {
  const details = faultDetails(error);
  return details.length ? details.join("\n") : String(error);
}
