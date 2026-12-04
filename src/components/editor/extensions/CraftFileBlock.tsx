import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { Download, FileText, Paperclip, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useAppStore } from "@/store/useAppStore";

export function formatHumanFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(val)} B` : `${val.toFixed(1)} ${units[idx]}`;
}

export function extractFileExtensionBadge(fileName: string): string {
  const clean = fileName.trim();
  const dotIdx = clean.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === clean.length - 1) return "FILE";
  return clean.slice(dotIdx + 1, dotIdx + 6).toUpperCase();
}

export const ZERO_BYTE_FILE_ERROR =
  "无法上传空文件（0 bytes）：文件内容无效";

export function validateUploadFile(file: Pick<File, "size">): string | null {
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return ZERO_BYTE_FILE_ERROR;
  }
  return null;
}

export async function fileToBase64Payload(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("无法读取文件内容"));
        return;
      }
      const commaIdx = reader.result.indexOf(",");
      resolve(commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result);
    };
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export async function saveFileAsLocalAsset(file: File): Promise<{
  assetId: string;
  fileName: string;
  fileSize: number;
  fileMime: string;
} | null> {
  const validationError = validateUploadFile(file);
  if (validationError) {
    throw new Error(validationError);
  }
  const base64Data = await fileToBase64Payload(file);
  const store = useAppStore.getState();
  const saved = await store.saveLocalAsset({
    spaceId: store.activeSpaceId,
    filename: file.name || "attachment.bin",
    mimeType: file.type || "application/octet-stream",
    base64Data,
  });
  if (!saved) return null;
  return {
    assetId: saved.id,
    fileName: saved.filename,
    fileSize: saved.byteSize || file.size,
    fileMime: saved.mimeType,
  };
}

function CraftFileView({
  node,
  updateAttributes,
  deleteNode,
  editor,
  selected,
}: ReactNodeViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const isEditable = editor.isEditable;
  const assetId = typeof node.attrs.assetId === "string" ? node.attrs.assetId : "";
  const fileName = typeof node.attrs.fileName === "string" ? node.attrs.fileName : "";
  const fileSize = typeof node.attrs.fileSize === "number" ? node.attrs.fileSize : 0;
  const fileMime =
    typeof node.attrs.fileMime === "string"
      ? node.attrs.fileMime
      : "application/octet-stream";

  const handlePickFile = async (file: File | undefined) => {
    if (!file || !isEditable) return;
    const validationError = validateUploadFile(file);
    if (validationError) {
      setUploadError(validationError);
      useAppStore.getState().showToast(validationError);
      return;
    }
    setUploadError(null);
    setIsBusy(true);
    try {
      const saved = await saveFileAsLocalAsset(file);
      if (saved) {
        updateAttributes(saved);
      } else {
        const msg = "保存附件失败（可能超过 20 MiB 限制）";
        setUploadError(msg);
        useAppStore.getState().showToast(msg);
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : "读取或保存附件失败";
      setUploadError(msg);
      useAppStore.getState().showToast(msg);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownload = async () => {
    if (!assetId) return;
    setIsBusy(true);
    try {
      const asset = await useAppStore.getState().readLocalAsset(assetId);
      if (!asset) {
        useAppStore.getState().showToast("未找到该本地附件数据");
        return;
      }
      const binaryStr = atob(asset.base64Data);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i += 1) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      const blob = new Blob([bytes], {
        type: asset.mimeType || fileMime || "application/octet-stream",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = asset.filename || fileName || "attachment";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setIsBusy(false);
    }
  };

  const extBadge = extractFileExtensionBadge(fileName || "file");

  return (
    <NodeViewWrapper
      data-craft-file-block="true"
      data-type="file"
      className="craft-file-block my-3 select-none"
    >
      <input
        ref={fileInputRef}
        type="file"
        aria-label="选择本地附件文件"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          void handlePickFile(picked);
        }}
        className="hidden"
      />

      {!assetId ? (
        <div
          className={`flex items-center justify-between gap-3 rounded-[12px] border border-dashed bg-black/[0.02] px-4 py-3 dark:bg-white/[0.03] ${
            selected
              ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/20"
              : "border-[var(--border-strong)]"
          }`}
        >
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-[9px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
              <Paperclip aria-hidden="true" className="h-4 w-4" />
            </div>
            <div>
              <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                添加本地文件附件
              </div>
              <div className="text-[11.5px] text-[var(--text-muted)]">
                支持拖放任意文件或点击选择本地文件（≤ 20 MiB）
              </div>
              {uploadError && (
                <div
                  role="alert"
                  className="mt-1 text-[11.5px] font-medium text-rose-500"
                >
                  {uploadError}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {isEditable && (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1.5 rounded-[8px] bg-[var(--craft-accent)] px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[var(--craft-accent-hover)] disabled:opacity-50"
                >
                  <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>{isBusy ? "上传中…" : "选择文件"}</span>
                </button>
                <button
                  type="button"
                  aria-label="删除附件块"
                  onClick={() => deleteNode()}
                  className="rounded-[8px] p-1.5 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div
          className={`group/file flex items-center justify-between gap-3 rounded-[12px] border bg-[var(--bg-elevated)] px-3.5 py-2.5 shadow-2xs transition-shadow ${
            selected
              ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/20"
              : "border-[var(--border-card)] hover:shadow-xs"
          }`}
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-[8px] border border-[var(--border-subtle)] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
              <FileText aria-hidden="true" className="h-3.5 w-3.5" />
              <span className="mt-0.5 font-craft-mono text-[8px] font-bold leading-none">
                {extBadge}
              </span>
            </div>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                {fileName || "未命名附件"}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                <span>{formatHumanFileSize(fileSize)}</span>
                <span>·</span>
                <span className="truncate">{fileMime}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleDownload()}
              className="flex items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-control-hover)]"
            >
              <Download aria-hidden="true" className="h-3 w-3" />
              <span>下载</span>
            </button>
            {isEditable && (
              <>
                <button
                  type="button"
                  title="替换文件"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-[7px] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] opacity-0 transition-opacity hover:bg-[var(--bg-control-hover)] group-hover/file:opacity-100"
                >
                  替换
                </button>
                <button
                  type="button"
                  aria-label="删除附件块"
                  onClick={() => deleteNode()}
                  className="rounded-[7px] p-1.5 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-rose-500/12 hover:text-rose-500 group-hover/file:opacity-100"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const CraftFileBlock = Node.create({
  name: "craftFile",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      assetId: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-asset-id") ?? "",
        renderHTML: (attrs) =>
          attrs.assetId ? { "data-asset-id": String(attrs.assetId) } : {},
      },
      fileName: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-file-name") ?? "",
        renderHTML: (attrs) =>
          attrs.fileName ? { "data-file-name": String(attrs.fileName) } : {},
      },
      fileSize: {
        default: 0,
        parseHTML: (el) => Number(el.getAttribute("data-file-size") ?? 0) || 0,
        renderHTML: (attrs) =>
          attrs.fileSize ? { "data-file-size": String(attrs.fileSize) } : {},
      },
      fileMime: {
        default: "application/octet-stream",
        parseHTML: (el) =>
          el.getAttribute("data-file-mime") ?? "application/octet-stream",
        renderHTML: (attrs) =>
          attrs.fileMime ? { "data-file-mime": String(attrs.fileMime) } : {},
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-craft-file-block="true"]' },
      { tag: 'div[data-type="file"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-craft-file-block": "true",
        "data-type": "file",
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftFileView);
  },
});
