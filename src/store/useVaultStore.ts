import { create } from "zustand";
import { vaultApi } from "@/lib/vault";
import type { MountedVault, VaultSnapshot } from "@/types/vault";

type VaultState = {
  mount: MountedVault | null;
  snapshot: VaultSnapshot | null;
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
};

const initialExploration: VaultState["exploration"] = {
  focus: "", networkBy: "moc", networkGroup: "", matrixBy: "kind", goldOnly: false,
};
let revision = 0;
export function updateVaultExploration(update: Partial<VaultState["exploration"]>) {
  useVaultStore.setState((state) => ({ exploration: { ...state.exploration, ...update } }));
}
export const useVaultStore = create<VaultState>((set, get) => ({
  mount: null,
  snapshot: null,
  error: null,
  exploration: initialExploration,
  async loadMount() {
    const ticket = ++revision;
    try {
      const [mount] = await vaultApi.mounts();
      if (revision === ticket) set({ mount: mount ?? null, error: null });
      return mount ?? null;
    } catch (error) {
      if (revision === ticket) set({ error: String(error) });
      return null;
    }
  },
  async reload(vaultId) {
    if (get().mount?.id !== vaultId) return;
    const ticket = ++revision;
    try {
      const snapshot = await vaultApi.snapshot(vaultId);
      if (revision === ticket) set({ snapshot, error: null });
    } catch (error) {
      if (revision === ticket) set({ error: String(error) });
    }
  },
  async bind(path) {
    const snapshot = await vaultApi.mount(path);
    ++revision;
    set({ mount: snapshot.vault, snapshot, error: null, exploration: initialExploration });
    return snapshot.vault;
  },
  async unbind() {
    const mount = get().mount;
    if (!mount) return;
    await vaultApi.unmount(mount.id);
    ++revision;
    set({ mount: null, snapshot: null, error: null, exploration: initialExploration });
  },
  async refreshHealth() {
    const mount = get().mount;
    if (!mount) return;
    await vaultApi.health(mount.id, true);
    await get().reload(mount.id);
  },
}));
