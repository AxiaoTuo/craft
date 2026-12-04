import { create } from "zustand";
import {
  loadCachedVaultSnapshot,
  loadVaultConnectionConfig,
  saveVaultConnectionConfig,
  useRemoteProtocol,
  vaultApi,
  vaultError,
  vaultWrites,
} from "@/lib/vault";
import type {
  MountedVault,
  UpdateVaultAgentConfigInput,
  VaultAgentConfigDto,
  VaultConnectionConfig,
  VaultSnapshot,
} from "@/types/vault";

type VaultState = {
  connection: VaultConnectionConfig;
  isOfflineCache: boolean;
  mount: MountedVault | null;
  snapshot: VaultSnapshot | null;
  agentConfig: VaultAgentConfigDto | null;
  error: string | null;
  exploration: {
    focus: string;
    networkBy: "moc" | "tag";
    networkGroup: string;
    matrixBy: string;
    goldOnly: boolean;
  };
  loadMount: () => Promise<MountedVault | null>;
  reload: (vaultId: string) => Promise<void>;
  bind: (path: string) => Promise<MountedVault>;
  unbind: () => Promise<void>;
  refreshHealth: () => Promise<void>;
  setConnection: (next: VaultConnectionConfig) => Promise<MountedVault | null>;
  loadAgentConfig: () => Promise<VaultAgentConfigDto | null>;
  saveAgentConfig: (patch: UpdateVaultAgentConfigInput) => Promise<VaultAgentConfigDto>;
  syncGit: (action: "status" | "pull" | "sync") => Promise<string>;
};

const initialExploration: VaultState["exploration"] = {
  focus: "",
  networkBy: "moc",
  networkGroup: "",
  matrixBy: "kind",
  goldOnly: false,
};

let revision = 0;

export function updateVaultExploration(update: Partial<VaultState["exploration"]>) {
  useVaultStore.setState((state) => ({ exploration: { ...state.exploration, ...update } }));
}

export const useVaultStore = create<VaultState>((set, get) => ({
  connection: loadVaultConnectionConfig(),
  isOfflineCache: false,
  mount: null,
  snapshot: null,
  agentConfig: null,
  error: null,
  exploration: initialExploration,
  async loadMount() {
    const ticket = ++revision;
    try {
      const [mount] = await vaultApi.mounts();
      if (revision === ticket) {
        set({ mount: mount ?? null, error: null, isOfflineCache: false });
      }
      return mount ?? null;
    } catch (error) {
      if (useRemoteProtocol()) {
        const cached = loadCachedVaultSnapshot();
        if (cached && revision === ticket) {
          set({
            mount: cached.vault,
            snapshot: cached,
            isOfflineCache: true,
            error: null,
          });
          return cached.vault;
        }
      }
      if (revision === ticket) set({ error: vaultError(error) });
      return null;
    }
  },
  async reload(vaultId) {
    if (get().mount?.id !== vaultId) return;
    const ticket = ++revision;
    try {
      const snapshot = await vaultApi.snapshot(vaultId);
      if (revision === ticket) {
        set({ snapshot, mount: snapshot.vault, error: null, isOfflineCache: false });
      }
    } catch (error) {
      if (useRemoteProtocol()) {
        const cached = loadCachedVaultSnapshot();
        if (cached && cached.vault.id === vaultId && revision === ticket) {
          set({ snapshot: cached, isOfflineCache: true, error: null });
          return;
        }
      }
      if (revision === ticket) set({ error: vaultError(error) });
    }
  },
  async bind(path) {
    const snapshot = await vaultApi.mount(path);
    ++revision;
    set({
      mount: snapshot.vault,
      snapshot,
      isOfflineCache: false,
      error: null,
      exploration: initialExploration,
    });
    return snapshot.vault;
  },
  async unbind() {
    const mount = get().mount;
    if (!mount) return;
    await vaultApi.unmount(mount.id);
    ++revision;
    set({
      mount: null,
      snapshot: null,
      isOfflineCache: false,
      error: null,
      exploration: initialExploration,
    });
  },
  async refreshHealth() {
    const mount = get().mount;
    if (!mount) return;
    await vaultApi.health(mount.id, true);
    await get().reload(mount.id);
  },
  async setConnection(next) {
    saveVaultConnectionConfig(next);
    ++revision;
    set({
      connection: next,
      mount: null,
      snapshot: null,
      agentConfig: null,
      isOfflineCache: false,
      error: null,
      exploration: initialExploration,
    });
    const mount = await get().loadMount();
    if (mount) {
      await get().reload(mount.id);
      void get().loadAgentConfig();
    }
    return mount;
  },
  async loadAgentConfig() {
    try {
      const cfg = await vaultWrites.getAgentConfig();
      set({ agentConfig: cfg });
      return cfg;
    } catch {
      return null;
    }
  },
  async saveAgentConfig(patch) {
    const cfg = await vaultWrites.saveAgentConfig(patch);
    set({ agentConfig: cfg });
    return cfg;
  },
  async syncGit(action) {
    const mount = get().mount;
    if (!mount) throw new Error("尚未连接知识库");
    const res = await vaultWrites.syncGit(mount.id, action);
    if (action !== "status") {
      await get().reload(mount.id);
    }
    if (action === "status") {
      return `${res.branch} · ${res.dirty ? `${res.changes ?? 0} 项未提交变更` : "工作区干净"}`;
    }
    const parts = [];
    if (res.pulled) parts.push("已拉取远端");
    if (res.committed) parts.push("已提交");
    if (res.pushed) parts.push("已推送");
    return parts.length ? parts.join(" · ") : "Git 仓库已是最新";
  },
}));
