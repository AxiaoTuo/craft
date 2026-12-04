import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { isTauriRuntime } from "@/lib/tauri";
import { useRemoteProtocol, vaultError, vaultWrites, type CaptureResult } from "@/lib/vault";
import { activeSurface, useAppStore } from "./useAppStore";
import { useVaultStore } from "./useVaultStore";

type Request = { vaultId: string; root: string; input: string; tags: string[] };
type ProgressEvent = { jobId: string; line: string };
type ResultEvent = { jobId: string; result: CaptureResult };

type CaptureState = {
  ready: boolean;
  request: Request | null;
  entered: string;
  tags: string;
  jobId: string | null;
  result: CaptureResult | null;
  lines: string[];
  openResult: (id: string) => void;
  submit: (force?: boolean) => Promise<void>;
  cancel: () => Promise<void>;
};

const pending = new Map<string, { lines: string[]; result?: CaptureResult }>();
let requesting = false;

function activeRoot(request: Request) {
  return useVaultStore.getState().mount?.rootPath === request.root;
}

export function finishCaptureResult(request: Request, result: CaptureResult) {
  if (!activeRoot(request)) return;
  const current = useVaultCapture.getState();
  const mayClear = result.kind === "CREATED" && current.entered === request.input;
  useVaultCapture.setState({ jobId: null, result, ...(mayClear ? { entered: "" } : {}) });
  if (result.kind !== "CREATED" || !result.noteId || !activeRoot(request)) return;
  const id = result.noteId;
  void useVaultStore.getState().reload(request.vaultId).then(() => {
    const app = useAppStore.getState();
    const surface = activeSurface(app);
    if (surface.kind === "vault" && surface.vaultId === request.vaultId && activeRoot(request)) current.openResult(id);
    else app.showToast("Blog-Notes 采集已完成");
  });
}

function editStillMatches(request: Request, entered: string, tags: string) {
  return request.input === entered && request.tags.join("\n") === parsedTags(tags).join("\n");
}

function parsedTags(values: string) {
  return [...new Set(values.split(/[,，\n]/u).map((tag) => tag.trim()).filter(Boolean))];
}

function isSupportedCaptureUrl(raw: string): boolean {
  try {
    const url = new URL(raw.trim());
    return ["mp.weixin.qq.com", "x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(url.hostname);
  } catch {
    return false;
  }
}

export const useVaultCapture = create<CaptureState>((set, get) => ({
  ready: false,
  request: null,
  entered: "",
  tags: "",
  jobId: null,
  result: null,
  lines: [],
  openResult(id) {
    const snapshot = useVaultStore.getState().snapshot;
    const mount = useVaultStore.getState().mount;
    if (!mount) return;
    const title = snapshot?.notes.find((note) => note.id === id)?.title ?? id.split("/").at(-1) ?? "笔记";
    useAppStore.getState().openVaultTab(mount.id, { type: "note", noteId: id }, title);
  },
  async submit(force = false) {
    const { ready, request, entered, tags, jobId, result } = get();
    const mount = useVaultStore.getState().mount;
    if (!ready || requesting || jobId || !entered.trim() || !mount) return;
    if (force && (!request || !activeRoot(request) || result?.kind !== "DUPLICATE" || !editStillMatches(request, entered, tags))) return;
    const current: Request = force && request ? request : { vaultId: mount.id, root: mount.rootPath, input: entered, tags: parsedTags(tags) };
    requesting = true;
    set({ request: current, jobId: "", lines: [], result: null });
    try {
      // 双通道协同采集：远程模式下在 Mac 本机用 Ego Browser 提取公众号/X，再上传服务端落盘校验
      if (useRemoteProtocol() && isTauriRuntime() && isSupportedCaptureUrl(current.input)) {
        set({ lines: ["正在通过本机 Ego Browser 提取链接内容…"] });
        try {
          const localRes = await vaultWrites.extractCaptureLocal(current.input, current.tags, force);
          if (localRes.kind === "EXTRACTED" && localRes.extractedNote) {
            set({ lines: ["本机提取完成，正在上传服务端校验入库…"] });
            const saved = await vaultWrites.saveExtractedCapture(current.vaultId, localRes.extractedNote);
            finishCaptureResult(current, saved);
            return;
          }
          if (localRes.kind === "VERIFICATION_REQUIRED" || localRes.kind === "DUPLICATE") {
            finishCaptureResult(current, localRes);
            return;
          }
        } catch {
          // 本机脚本或 ego-browser 不可用时，回退至服务端直抓通道
        }
      }

      const { jobId: newJobId } = await vaultWrites.capture(current.vaultId, current.input, current.tags, force);
      if (!activeRoot(current)) return;
      const queued = pending.get(newJobId);
      if (queued?.result) finishCaptureResult(current, queued.result);
      else set({ jobId: newJobId, lines: queued?.lines ?? [] });
    } catch (error) {
      if (activeRoot(current)) set({ jobId: null, result: { kind: "FAILED", message: vaultError(error) } });
    } finally {
      requesting = false;
      pending.clear();
    }
  },
  async cancel() {
    const id = get().jobId;
    if (!id) return;
    try {
      await vaultWrites.cancelCapture(id);
    } catch (error) {
      useAppStore.getState().showToast(vaultError(error));
    }
  },
}));

export function duplicateActionAvailable(state: CaptureState) {
  return Boolean(state.request && activeRoot(state.request) && editStillMatches(state.request, state.entered, state.tags));
}

export function handleVaultCaptureProgressEvent(payload: ProgressEvent) {
  const state = useVaultCapture.getState();
  if (state.jobId === payload.jobId) {
    useVaultCapture.setState({ lines: [...state.lines.slice(-19), payload.line] });
  } else if (requesting) {
    const buffered = pending.get(payload.jobId) ?? { lines: [] };
    pending.set(payload.jobId, { ...buffered, lines: [...buffered.lines.slice(-19), payload.line] });
  }
}

export function handleVaultCaptureFinishedEvent(payload: ResultEvent) {
  const state = useVaultCapture.getState();
  if (state.jobId === payload.jobId && state.request) {
    finishCaptureResult(state.request, payload.result);
  } else if (requesting) {
    pending.set(payload.jobId, { lines: pending.get(payload.jobId)?.lines ?? [], result: payload.result });
  }
}

export function subscribeVaultCapture() {
  const stopWatchingMount = useVaultStore.subscribe((state, previous) => {
    if (state.mount?.rootPath === previous.mount?.rootPath) return;
    useVaultCapture.setState({ entered: "", tags: "", request: null, jobId: null, result: null, lines: [] });
  });

  if (!isTauriRuntime()) {
    useVaultCapture.setState({ ready: true });
    return () => {
      stopWatchingMount();
      useVaultCapture.setState({ ready: false });
    };
  }

  const progress = listen<ProgressEvent>("vault:capture-progress", ({ payload }) => {
    handleVaultCaptureProgressEvent(payload);
  });
  const complete = listen<ResultEvent>("vault:capture-finished", ({ payload }) => {
    handleVaultCaptureFinishedEvent(payload);
  });
  let active = true;
  void Promise.all([progress, complete])
    .then(() => {
      if (active) useVaultCapture.setState({ ready: true });
    })
    .catch((error: unknown) => {
      if (active) useVaultCapture.setState({ result: { kind: "FAILED", message: vaultError(error) } });
    });
  return () => {
    active = false;
    stopWatchingMount();
    useVaultCapture.setState({ ready: false });
    void progress.then((stop) => stop()).catch(() => undefined);
    void complete.then((stop) => stop()).catch(() => undefined);
  };
}
