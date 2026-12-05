import { invoke } from "@tauri-apps/api/core";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function loadUiPrefs<T>(): Promise<T> {
  return invoke<T>("load_ui_prefs");
}

export function saveUiPrefs<T>(prefs: T): Promise<void> {
  return invoke<void>("save_ui_prefs", { prefs });
}

export function getAgentMcpAddress(): Promise<string | null> {
  return invoke<string | null>("get_agent_server_status");
}
