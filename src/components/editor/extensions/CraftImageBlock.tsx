import { mergeAttributes, Node, nodeInputRule } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { motion } from "framer-motion";
import {
  ImagePlus,
  Link2,
  Maximize2,
  Minimize2,
  RectangleHorizontal,
  Scaling,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BUILTIN_IMAGE_PRESETS } from "@/lib/imagePresets";
import { CRAFT_SPRING } from "@/lib/motion";
import { useAppStore } from "@/store/useAppStore";
import type { ImageWidthPreset } from "@/types/block";
import { saveFileAsLocalAsset, validateUploadFile } from "./CraftFileBlock";

const MARKDOWN_IMAGE_INPUT_REGEX =
  /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]+)")?\)$/;

const resolvedAssetUrlCache = new Map<string, string>();

function extractAssetRefId(src: string, assetId: string): string {
  if (assetId) return assetId;
  if (src.startsWith("asset://")) return src.slice("asset://".length);
  if (src.startsWith("craft-asset://")) return src.slice("craft-asset://".length);
  return "";
}

function CraftImageView({
  node,
  updateAttributes,
  deleteNode,
  editor,
  selected,
}: ReactNodeViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const [isEditingUrl, setIsEditingUrl] = useState(false);

  const isEditable = editor.isEditable;
  const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
  const assetId =
    typeof node.attrs.assetId === "string" ? node.attrs.assetId : "";
  const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
  const caption =
    typeof node.attrs.caption === "string" ? node.attrs.caption : "";
  const widthPreset = (node.attrs.widthPreset ?? "standard") as ImageWidthPreset;
  const vaultWidth = !isEditable && src.startsWith("vault://localhost/") &&
    typeof node.attrs.vaultImageWidth === "number" && Number.isFinite(node.attrs.vaultImageWidth) &&
    node.attrs.vaultImageWidth > 0 ? node.attrs.vaultImageWidth : undefined;
  const objectFit = node.attrs.objectFit === "contain" || vaultWidth ? "contain" : "cover";

  const effectiveAssetId = extractAssetRefId(src, assetId);
  const [resolvedAssetUrl, setResolvedAssetUrl] = useState<string>(() =>
    effectiveAssetId ? resolvedAssetUrlCache.get(effectiveAssetId) ?? "" : ""
  );

  useEffect(() => {
    if (!effectiveAssetId) {
      setResolvedAssetUrl("");
      return;
    }
    const cached = resolvedAssetUrlCache.get(effectiveAssetId);
    if (cached) {
      setResolvedAssetUrl(cached);
      return;
    }

    let cancelled = false;
    void useAppStore
      .getState()
      .readLocalAsset(effectiveAssetId)
      .then((asset) => {
        if (cancelled || !asset?.dataUrl) return;
        resolvedAssetUrlCache.set(effectiveAssetId, asset.dataUrl);
        setResolvedAssetUrl(asset.dataUrl);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveAssetId]);

  const displaySrc = effectiveAssetId ? resolvedAssetUrl : src;

  const handleFileSelect = async (file: File | undefined) => {
    if (!file || !file.type.startsWith("image/") || !isEditable) return;
    const validationError = validateUploadFile(file);
    if (validationError) {
      useAppStore.getState().showToast(validationError);
      return;
    }
    const cleanName = file.name
      .replace(/\.[^/.]+$/, "")
      .replace(/[_-]+/g, " ");

    try {
      const saved = await saveFileAsLocalAsset(file);
      if (saved) {
        updateAttributes({
          src: `asset://${saved.assetId}`,
          assetId: saved.assetId,
          alt: cleanName || "本地上传图片",
          caption: caption || cleanName,
        });
        return;
      }
    } catch {
      // Fallback handled below
    }

    if (file.size <= 5 * 1024 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          updateAttributes({
            src: reader.result,
            assetId: "",
            alt: cleanName || "本地上传图片",
            caption: caption || cleanName,
          });
        }
      };
      reader.readAsDataURL(file);
    } else {
      useAppStore
        .getState()
        .showToast("保存图片失败（可能超过 20 MiB 限制）");
    }
  };

  const applyUrl = () => {
    if (!isEditable) return;
    const trimmed = urlDraft.trim();
    if (!trimmed) return;
    updateAttributes({
      src: trimmed,
      assetId: extractAssetRefId(trimmed, ""),
      alt: alt || "外部链接插图",
    });
    setUrlDraft("");
    setIsEditingUrl(false);
  };

  const widthContainerClass =
    widthPreset === "narrow"
      ? "max-w-[440px] mx-auto"
      : widthPreset === "wide"
      ? "w-full"
      : "max-w-[620px] mx-auto";

  return (
    <NodeViewWrapper
      data-craft-image-block="true"
      className="craft-image-block my-3.5 select-none"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        aria-label="选择本地图片文件"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          void handleFileSelect(picked);
        }}
        className="hidden"
      />

      {!src ? (
        /* Empty Craft Frosted Image Picker Card */
        <motion.div
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={CRAFT_SPRING}
          className={`rounded-[14px] border bg-black/[0.02] p-4 transition-colors dark:bg-white/[0.03] ${
            selected
              ? "border-[var(--craft-accent)] ring-2 ring-[var(--craft-accent)]/20"
              : "border-dashed border-[var(--border-strong)]"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]">
                <ImagePlus aria-hidden="true" className="h-4.5 w-4.5" />
              </div>
              <div>
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  插入图片块
                </div>
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  选择本地图片、粘贴链接，或一键选用内置高清插画
                </div>
              </div>
            </div>

            {isEditable && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] bg-[var(--craft-accent)] px-3 text-[12px] font-medium text-white shadow-2xs transition-colors hover:bg-[var(--craft-accent-hover)]"
                >
                  <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>选择本地图片</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsEditingUrl((v) => !v)}
                  className="inline-flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <Link2 aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>图片链接</span>
                </button>

                <button
                  type="button"
                  aria-label="移除空白图片块"
                  onClick={() => deleteNode()}
                  className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-[8px] text-[var(--text-muted)] transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {isEditable && isEditingUrl && (
            <div className="mt-3 flex items-center gap-2">
              <label
                htmlFor={`img-url-${String(node.attrs.blockId)}`}
                className="sr-only"
              >
                图片 URL 地址
              </label>
              <input
                id={`img-url-${String(node.attrs.blockId)}`}
                type="url"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyUrl();
                  }
                }}
                placeholder="粘贴 https://... 图片地址后按回车"
                className="craft-selectable h-[32px] flex-1 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                onClick={applyUrl}
                className="h-[32px] rounded-[8px] bg-[var(--craft-accent)] px-3 text-[12px] font-medium text-white hover:bg-[var(--craft-accent-hover)]"
              >
                嵌入
              </button>
            </div>
          )}

          {/* Built-in Offline Craft Gallery Presets */}
          {isEditable && (
            <div className="mt-3.5 border-t border-[var(--border-subtle)] pt-3">
              <div className="mb-2 flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                <Sparkles
                  aria-hidden="true"
                  className="h-3 w-3 text-[var(--craft-accent)]"
                />
                <span>Craft 精选离线高清画廊（点击即用）</span>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                {BUILTIN_IMAGE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      updateAttributes({
                        src: preset.src,
                        assetId: "",
                        alt: preset.alt,
                        caption: preset.caption,
                      })
                    }
                    className="group/preset overflow-hidden rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-left transition-all hover:-translate-y-0.5 hover:border-[var(--craft-accent)] hover:shadow-sm"
                  >
                    <img
                      src={preset.src}
                      alt={preset.alt}
                      className="h-[58px] w-full object-cover"
                    />
                    <div className="truncate px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] group-hover/preset:text-[var(--craft-accent)]">
                      {preset.label}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </motion.div>
      ) : (
        /* Loaded Craft Image Figure */
        <figure
          className={`group/img relative transition-all duration-200 ${vaultWidth ? "mx-auto max-w-full" : widthContainerClass}`}
          style={vaultWidth ? { width: vaultWidth } : undefined}
        >
          <div
            className={`relative overflow-hidden rounded-[14px] border border-black/[0.06] bg-black/[0.02] shadow-[var(--shadow-card)] dark:border-white/[0.08] ${
              selected ? "ring-2 ring-[var(--craft-accent)]" : ""
            }`}
          >
            {displaySrc ? (
              <img
                src={displaySrc}
                alt={alt || caption || "文档插图"}
                className={`block max-h-[460px] w-full ${
                  objectFit === "contain" ? "object-contain bg-black/[0.03] dark:bg-white/[0.03]" : "object-cover"
                }`}
              />
            ) : (
              <div className="flex h-[180px] items-center justify-center text-[12px] text-[var(--text-muted)]">
                正在读取本地图片资源…
              </div>
            )}

            {/* Floating Image Controls Pill */}
            {isEditable && (
              <div className="absolute right-2.5 top-2.5 flex items-center gap-0.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-popover)] p-1 opacity-0 shadow-[var(--shadow-popover)] backdrop-blur-xl transition-opacity group-hover/img:opacity-100">
                {(
                  [
                    { id: "narrow", label: "紧凑窄图", icon: Minimize2 },
                    {
                      id: "standard",
                      label: "标准宽度",
                      icon: RectangleHorizontal,
                    },
                    { id: "wide", label: "满栏宽幅", icon: Maximize2 },
                  ] as Array<{
                    id: ImageWidthPreset;
                    label: string;
                    icon: typeof Minimize2;
                  }>
                ).map((opt) => {
                  const Icon = opt.icon;
                  const active = widthPreset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-label={opt.label}
                      aria-pressed={active}
                      title={opt.label}
                      onClick={() => updateAttributes({ widthPreset: opt.id })}
                      className={`flex h-6 w-6 items-center justify-center rounded-[6px] transition-colors ${
                        active
                          ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  );
                })}

                <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-subtle)]" />

                <button
                  type="button"
                  aria-label={
                    objectFit === "contain" ? "切换为填充裁剪" : "切换为完整适应"
                  }
                  aria-pressed={objectFit === "contain"}
                  title={objectFit === "contain" ? "适应 (Fit)" : "填充 (Fill)"}
                  onClick={() =>
                    updateAttributes({
                      objectFit: objectFit === "contain" ? "cover" : "contain",
                    })
                  }
                  className={`flex h-6 w-6 items-center justify-center rounded-[6px] transition-colors ${
                    objectFit === "contain"
                      ? "bg-[var(--craft-accent-soft)] text-[var(--craft-accent)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Scaling aria-hidden="true" className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  aria-label="更换本地图片"
                  title="更换图片"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)]"
                >
                  <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  aria-label="删除图片块"
                  title="删除图片"
                  onClick={() => deleteNode()}
                  className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-rose-500/15 hover:text-rose-500"
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          <figcaption className="mt-2 text-center">
            <input
              type="text"
              readOnly={!isEditable}
              aria-label="图片图注说明"
              value={caption}
              onChange={(e) => {
                if (!isEditable) return;
                updateAttributes({
                  caption: e.target.value,
                  alt: e.target.value || alt || "文档插图",
                });
              }}
              placeholder={isEditable ? "添加图片说明文字…" : ""}
              className="craft-selectable w-full bg-transparent text-center font-craft-sans text-[12.5px] text-[var(--text-muted)] placeholder:opacity-0 focus:placeholder:opacity-60 group-hover/img:placeholder:opacity-55"
            />
          </figcaption>
        </figure>
      )}
    </NodeViewWrapper>
  );
}

export const CraftImageBlock = Node.create({
  name: "craftImage",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: { default: "" },
      assetId: { default: "" },
      alt: { default: "" },
      caption: { default: "" },
      widthPreset: { default: "standard" },
      vaultImageWidth: { default: null, rendered: false },
      objectFit: { default: "cover" },
      textAlign: { default: "center" },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-craft-image-block="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-craft-image-block": "true" }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftImageView);
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: MARKDOWN_IMAGE_INPUT_REGEX,
        type: this.type,
        getAttributes: (match) => ({
          alt: match[1] ?? "",
          src: match[2] ?? "",
          assetId: extractAssetRefId(match[2] ?? "", ""),
          caption: match[3] ?? match[1] ?? "",
        }),
      }),
    ];
  },
});
