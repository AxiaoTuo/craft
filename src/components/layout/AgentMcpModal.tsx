import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Copy,
  Cpu,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { computeVectorIndexStatusFromDocuments } from "@/lib/localVector";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import {
  invokeGetVectorIndexStatus,
  invokeReindexVectorEmbeddings,
  isTauriRuntime,
} from "@/lib/tauri";
import { useAppStore } from "@/store/useAppStore";
import type { VectorIndexStatusDto } from "@/types/block";

type ConfigTabId = "cursor" | "claude" | "curl";

let lastAnnouncedCopyMsg = "";

function fallbackLegacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

interface AccessibleCopyButtonProps {
  targetElementId: string;
  ariaLabel: string;
  visibleLabel?: string;
}

/**
 * Accessible Copy Button following `modern-web-guidance` (`copy-button` & `accessibility`):
 * - Uses Invoker Commands (`command="--copy"` + `commandfor`) with single-path click fallback
 * - Keeps `role="status"` live region as a sibling outside `<button>` toggled via `opacity`
 * - Never disables the button while showing copy feedback; deduplicates repeated VoiceOver strings
 */
function AccessibleCopyButton({
  targetElementId,
  ariaLabel,
  visibleLabel,
}: AccessibleCopyButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle"
  );
  const [statusMessage, setStatusMessage] = useState("");

  const reportOutcome = useCallback((ok: boolean) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    setCopyState("idle");
    setStatusMessage("");

    let message = ok ? "已复制" : "复制失败";
    if (message === lastAnnouncedCopyMsg) {
      message += "\u00A0";
    }
    lastAnnouncedCopyMsg = message;

    window.requestAnimationFrame(() => {
      setCopyState(ok ? "copied" : "failed");
      setStatusMessage(message);
    });

    timerRef.current = window.setTimeout(() => {
      setCopyState("idle");
      setStatusMessage("");
    }, 2000);
  }, []);

  const executeCopyFromTarget = useCallback(async () => {
    const targetEl = document.getElementById(targetElementId);
    if (!targetEl) return;

    const text =
      targetEl instanceof HTMLInputElement ||
      targetEl instanceof HTMLTextAreaElement
        ? targetEl.value
        : (targetEl.innerText || targetEl.textContent || "").trim();

    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      reportOutcome(true);
    } catch {
      const ok = fallbackLegacyCopy(text);
      reportOutcome(ok);
    }
  }, [reportOutcome, targetElementId]);

  // Native Invoker Commands capture listener when `CommandEvent` is supported
  useEffect(() => {
    if (typeof window === "undefined" || !("CommandEvent" in window)) {
      return;
    }
    const onCommand = (event: Event) => {
      const cmdEvent = event as Event & {
        source?: Element | null;
        command?: string;
      };
      if (
        cmdEvent.source === btnRef.current &&
        cmdEvent.command === "--copy"
      ) {
        void executeCopyFromTarget();
      }
    };
    document.addEventListener("command", onCommand, true);
    return () => {
      document.removeEventListener("command", onCommand, true);
    };
  }, [executeCopyFromTarget]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const invokerAttrs: Record<string, string> = {
    command: "--copy",
    commandfor: targetElementId,
  };

  return (
    <span className="relative inline-flex items-center gap-1.5">
      <button
        ref={btnRef}
        type="button"
        {...invokerAttrs}
        {...(copyState === "copied" ? { "data-copied": "" } : {})}
        {...(copyState === "failed" ? { "data-failed": "" } : {})}
        aria-label={visibleLabel ? undefined : ariaLabel}
        onClick={(e) => {
          if (e.defaultPrevented) return;
          if (typeof window !== "undefined" && !("CommandEvent" in window)) {
            void executeCopyFromTarget();
          }
        }}
        className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center gap-1.5 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--craft-accent)] data-[copied]:border-emerald-500/35 data-[copied]:text-emerald-600 dark:data-[copied]:text-emerald-400"
      >
        {copyState === "copied" ? (
          <Check aria-hidden="true" className="h-3.5 w-3.5 stroke-[2.4]" />
        ) : (
          <Copy aria-hidden="true" className="h-3.5 w-3.5 stroke-[1.95]" />
        )}
        {visibleLabel && <span>{visibleLabel}</span>}
      </button>

      {/* Sibling live region kept in accessibility tree and toggled via opacity only */}
      <span
        role="status"
        className={`pointer-events-none rounded-[6px] bg-emerald-500/12 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-600 transition-opacity duration-150 dark:text-emerald-300 ${
          copyState === "idle" ? "opacity-0" : "opacity-100"
        }`}
      >
        {statusMessage}
      </span>
    </span>
  );
}

const CORE_TOOLS_META = [
  {
    name: "search_knowledge",
    sig: "(query, limit?)",
    desc: "SQLite FTS5 毫秒级检索页面与块",
  },
  {
    name: "semantic_search_knowledge",
    sig: "(query, limit?, space_id?, mode?)",
    desc: "本地 256d 向量 + FTS5 RRF 混合语义检索（RAG）",
  },
  {
    name: "get_page_markdown",
    sig: "(page_id)",
    desc: "将页面或子卡片无损导出为干净 Markdown",
  },
  {
    name: "create_page",
    sig: "(parent_id?, title, markdown_content)",
    desc: "解析 Markdown 为标准 Block 树创建页面/子卡片",
  },
  {
    name: "append_to_page",
    sig: '(page_id | "today", markdown_content)',
    desc: "向指定页面或今日 Daily Note 追加块并实时浮现",
  },
  {
    name: "list_workspace_structure",
    sig: "(space_id?)",
    desc: "读取空间、文件夹与页面/卡片层级拓扑结构",
  },
  {
    name: "update_page_markdown",
    sig: "(page_id, markdown_content, title?, subtitle?)",
    desc: "原子替换页面内容块并触发前台无感热刷新",
  },
  {
    name: "delete_page_or_block",
    sig: "(id, restore?)",
    desc: "软删除或一键恢复页面、子卡片与块子树",
  },
  {
    name: "create_folder",
    sig: "(name, space_id?, parent_id?, icon?, accent_color?)",
    desc: "创建本地知识库文件夹并同步侧边栏目录树",
  },
];

export function AgentMcpModal() {
  const isOpen = useAppStore((s) => s.isAgentModalOpen);
  const setOpen = useAppStore((s) => s.setAgentModalOpen);
  const documents = useAppStore((s) => s.documents);
  const agentStatus = useAppStore((s) => s.agentServerStatus);
  const refreshAgentServerStatus = useAppStore(
    (s) => s.refreshAgentServerStatus
  );
  const updateAgentAuthConfig = useAppStore((s) => s.updateAgentAuthConfig);

  const [activeTab, setActiveTab] = useState<ConfigTabId>("cursor");
  const [revealToken, setRevealToken] = useState(false);
  const [isRotating, setIsRotating] = useState(false);
  const [vectorStatus, setVectorStatus] = useState<VectorIndexStatusDto | null>(
    null
  );
  const [isReindexing, setIsReindexing] = useState(false);
  const [reindexNotice, setReindexNotice] = useState<string | null>(null);

  const tokenCodeId = useId();
  const snippetCodeId = useId();
  const reindexNoticeTimerRef = useRef<number | null>(null);

  const loadVectorStatus = useCallback(async () => {
    if (isTauriRuntime()) {
      try {
        const res = await invokeGetVectorIndexStatus();
        if (res) {
          setVectorStatus(res);
          return;
        }
      } catch (err) {
        console.error("[XT Craft Vector RAG] Failed to fetch index status:", err);
      }
    }
    setVectorStatus(computeVectorIndexStatusFromDocuments(documents));
  }, [documents]);

  useEffect(() => {
    if (isOpen) {
      void refreshAgentServerStatus();
      void loadVectorStatus();
    }
  }, [isOpen, loadVectorStatus, refreshAgentServerStatus]);

  useEffect(() => {
    return () => {
      if (reindexNoticeTimerRef.current !== null) {
        window.clearTimeout(reindexNoticeTimerRef.current);
      }
    };
  }, []);

  const resolvedVectorStatus = useMemo(
    () => vectorStatus ?? computeVectorIndexStatusFromDocuments(documents),
    [documents, vectorStatus]
  );

  const clampedCoverage = Math.max(
    0,
    Math.min(100, resolvedVectorStatus.coveragePercent)
  );

  const handleReindexVectors = async () => {
    setIsReindexing(true);
    setReindexNotice(null);
    if (reindexNoticeTimerRef.current !== null) {
      window.clearTimeout(reindexNoticeTimerRef.current);
    }

    try {
      const t0 = performance.now();
      if (isTauriRuntime()) {
        const updated = await invokeReindexVectorEmbeddings();
        if (updated) {
          setVectorStatus(updated);
          const ms = Math.max(1, Math.round(performance.now() - t0));
          setReindexNotice(`已完成 (${ms} ms)`);
        }
      } else {
        const updated = computeVectorIndexStatusFromDocuments(documents, true);
        setVectorStatus(updated);
        const ms = Math.max(1, Math.round(performance.now() - t0));
        setReindexNotice(`已重建 (${ms} ms)`);
      }
    } catch (err) {
      console.error("[XT Craft Vector RAG] Reindex failed:", err);
      setReindexNotice("重建失败");
    } finally {
      setIsReindexing(false);
      reindexNoticeTimerRef.current = window.setTimeout(() => {
        setReindexNotice(null);
      }, 2600);
    }
  };

  const port = agentStatus?.port ?? 27124;
  const mcpUrl =
    agentStatus?.mcpStreamableUrl ?? `http://127.0.0.1:${port}/mcp`;
  const sseUrl = agentStatus?.mcpSseUrl ?? `http://127.0.0.1:${port}/sse`;
  const restUrl =
    agentStatus?.restBaseUrl ?? `http://127.0.0.1:${port}/api/v1`;
  const apiToken = agentStatus?.apiToken ?? "xtc_local_preview_token";
  const authEnabled = agentStatus?.authEnabled ?? true;

  const maskedToken = useMemo(() => {
    if (revealToken) return apiToken;
    if (apiToken.length <= 10) return "••••••••••••";
    return `${apiToken.slice(0, 7)}••••••••••••••••${apiToken.slice(-4)}`;
  }, [apiToken, revealToken]);

  const configSnippet = useMemo(() => {
    if (activeTab === "cursor") {
      return JSON.stringify(
        {
          mcpServers: {
            "xt-craft": {
              url: mcpUrl,
              headers: authEnabled
                ? {
                    Authorization: `Bearer ${apiToken}`,
                  }
                : undefined,
            },
          },
        },
        null,
        2
      );
    }

    if (activeTab === "claude") {
      return JSON.stringify(
        {
          mcpServers: {
            "xt-craft": {
              command: "npx",
              args: authEnabled
                ? [
                    "-y",
                    "mcp-remote",
                    mcpUrl,
                    "--header",
                    `Authorization: Bearer ${apiToken}`,
                  ]
                : ["-y", "mcp-remote", mcpUrl],
            },
          },
        },
        null,
        2
      );
    }

    const authHeaderLine = authEnabled
      ? `  -H "Authorization: Bearer ${apiToken}" \\\n`
      : "";
    return `curl -X POST "${restUrl}/tools/append_to_page" \\\n${authHeaderLine}  -H "Content-Type: application/json" \\\n  -d '{\n    "page_id": "today",\n    "markdown_content": "## 🤖 Agent 实时速记\\n- [x] 通过本地 127.0.0.1 API 追加笔记，前台立即无感热刷新"\n  }'`;
  }, [activeTab, apiToken, authEnabled, mcpUrl, restUrl]);

  const handleRotateToken = async () => {
    setIsRotating(true);
    await updateAgentAuthConfig({ rotateToken: true });
    setRevealToken(true);
    setIsRotating(false);
  };

  return (
    <Dialog.Root open={isOpen} onOpenChange={setOpen}>
      <AnimatePresence>
        {isOpen && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0, pointerEvents: "auto" }}
                animate={{ opacity: 1, pointerEvents: "auto" }}
                exit={{ opacity: 0, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                className="fixed inset-0 z-50 bg-black/28 backdrop-blur-[3px] dark:bg-black/55"
              />
            </Dialog.Overlay>

            <Dialog.Content asChild>
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: -10, pointerEvents: "auto" }}
                animate={{ opacity: 1, scale: 1, y: 0, pointerEvents: "auto" }}
                exit={{ opacity: 0, scale: 0.97, y: -8, pointerEvents: "none", transition: { duration: 0.08 } }}
                transition={CRAFT_SNAPPY_SPRING}
                className="pointer-events-auto fixed left-1/2 top-[7%] z-50 flex max-h-[86vh] w-[660px] max-w-[94vw] -translate-x-1/2 flex-col overflow-hidden rounded-[18px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none"
              >
                {/* Modal Header */}
                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-9 w-9 items-center justify-center rounded-[11px] bg-gradient-to-br from-[#10B981] to-[#0EA5E9] text-white shadow-xs">
                      <Cpu aria-hidden="true" className="h-4.5 w-4.5" />
                    </div>
                    <div>
                      <Dialog.Title className="flex items-center gap-2 text-[15px] font-bold text-[var(--text-primary)]">
                        <span>Agent-Native 本地 MCP 接入中心</span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/25 bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          <span>127.0.0.1:{port}</span>
                        </span>
                      </Dialog.Title>
                      <Dialog.Description className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                        内嵌 Axum 服务仅监听本机回环地址，支持 Streamable HTTP、SSE、本地向量 RAG 与实时热同步
                      </Dialog.Description>
                    </div>
                  </div>

                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="关闭 MCP 接入面板"
                      className="flex min-h-[28px] min-w-[28px] items-center justify-center rounded-[8px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--craft-accent)]"
                    >
                      <X aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </Dialog.Close>
                </div>

                {/* Scrollable Body */}
                <div className="craft-scroll flex-1 space-y-4 overflow-y-auto px-5 py-4">
                  {/* 1. Loopback Endpoints & API Token Security */}
                  <div className="rounded-[13px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <ShieldCheck
                          aria-hidden="true"
                          className="h-4 w-4 text-emerald-500"
                        />
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          本地 API Token 访问鉴权
                        </span>
                      </div>

                      <label className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                        <span>{authEnabled ? "强制鉴权已开启" : "免鉴权模式"}</span>
                        <Switch.Root
                          checked={authEnabled}
                          onCheckedChange={(checked) => {
                            void updateAgentAuthConfig({ authEnabled: checked });
                          }}
                          className="relative h-[20px] w-[34px] rounded-full bg-black/15 transition-colors data-[state=checked]:bg-emerald-500 dark:bg-white/20"
                        >
                          <Switch.Thumb className="block h-[16px] w-[16px] translate-x-[2px] rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-[16px]" />
                        </Switch.Root>
                      </label>
                    </div>

                    {/* Hidden clean token node for Invoker `--copy` so copying always grabs the unmasked token */}
                    <span id={tokenCodeId} className="sr-only">
                      {apiToken}
                    </span>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-3 py-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <KeyRound
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 text-amber-500"
                        />
                        <code className="craft-selectable truncate font-craft-mono text-[12px] text-[var(--text-primary)]">
                          {maskedToken}
                        </code>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={revealToken ? "隐藏 API Token" : "显示完整 API Token"}
                          onClick={() => setRevealToken((v) => !v)}
                          className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--craft-accent)]"
                        >
                          {revealToken ? (
                            <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                          ) : (
                            <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleRotateToken()}
                          className="inline-flex min-h-[28px] items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--craft-accent)]"
                        >
                          <RefreshCw
                            aria-hidden="true"
                            className={`h-3 w-3 ${isRotating ? "animate-spin" : ""}`}
                          />
                          <span>轮换密钥</span>
                        </button>

                        <AccessibleCopyButton
                          targetElementId={tokenCodeId}
                          ariaLabel="复制本地 API Token"
                          visibleLabel="复制 Token"
                        />
                      </div>
                    </div>

                    <div className="mt-2.5 grid grid-cols-1 gap-1.5 text-[11px] text-[var(--text-muted)] sm:grid-cols-2">
                      <div className="truncate">
                        Streamable HTTP:{" "}
                        <code className="craft-selectable font-craft-mono text-[var(--text-secondary)]">
                          {mcpUrl}
                        </code>
                      </div>
                      <div className="truncate">
                        MCP over SSE:{" "}
                        <code className="craft-selectable font-craft-mono text-[var(--text-secondary)]">
                          {sseUrl}
                        </code>
                      </div>
                    </div>
                  </div>

                  {/* 2. Local Vector Index Status (SQLite Vector RAG) */}
                  <div className="rounded-[13px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Database
                          aria-hidden="true"
                          className="h-4 w-4 text-violet-500"
                        />
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                          本地向量索引 (SQLite Vector RAG)
                        </span>
                        <span className="rounded-full border border-violet-500/25 bg-violet-500/10 px-2 py-0.5 font-craft-mono text-[10px] font-medium text-violet-600 dark:border-violet-400/25 dark:bg-violet-400/15 dark:text-violet-300">
                          {resolvedVectorStatus.dimensions}d
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {reindexNotice && (
                          <span
                            role="status"
                            className="rounded-[6px] bg-emerald-500/12 px-2 py-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-300"
                          >
                            {reindexNotice}
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={isReindexing}
                          onClick={() => void handleReindexVectors()}
                          className="inline-flex min-h-[28px] items-center gap-1.5 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--craft-accent)] disabled:opacity-60"
                        >
                          <RefreshCw
                            aria-hidden="true"
                            className={`h-3 w-3 ${isReindexing ? "animate-spin text-[var(--craft-accent)]" : ""}`}
                          />
                          <span>{isReindexing ? "正在重建…" : "重建向量索引"}</span>
                        </button>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-secondary)]">
                      <div className="flex items-center gap-2">
                        <span className="text-[var(--text-muted)]">嵌入模型:</span>
                        <code className="rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-control)] px-1.5 py-0.5 font-craft-mono text-[11px] text-[var(--text-primary)]">
                          {resolvedVectorStatus.modelName}
                        </code>
                      </div>
                      <div className="font-craft-mono text-[11.5px] text-[var(--text-primary)]">
                        <span>
                          {resolvedVectorStatus.indexedVectors} /{" "}
                          {resolvedVectorStatus.totalActiveBlocks} 块
                        </span>
                        <span className="ml-1.5 text-emerald-600 dark:text-emerald-400">
                          ({clampedCoverage.toFixed(1)}%)
                        </span>
                      </div>
                    </div>

                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.08]">
                      <motion.div
                        initial={false}
                        animate={{ width: `${clampedCoverage}%` }}
                        transition={CRAFT_SPRING}
                        className="h-full rounded-full bg-gradient-to-r from-violet-500 via-sky-500 to-emerald-500"
                      />
                    </div>
                  </div>

                  {/* 3. Ready-to-Paste Client Config Snippets */}
                  <div>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--bg-control)] p-0.5">
                        {(
                          [
                            { id: "cursor", label: "Cursor 配置" },
                            { id: "claude", label: "Claude Desktop" },
                            { id: "curl", label: "HTTP API / cURL" },
                          ] as const
                        ).map((tab) => {
                          const active = activeTab === tab.id;
                          return (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setActiveTab(tab.id)}
                              className={`relative rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                                active
                                  ? "text-[var(--text-primary)]"
                                  : "text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                              }`}
                            >
                              {active && (
                                <motion.div
                                  layoutId="mcp-config-tab-pill"
                                  transition={CRAFT_SPRING}
                                  className="absolute inset-0 rounded-[7px] bg-[var(--bg-segment-active)] shadow-[var(--shadow-xs)]"
                                />
                              )}
                              <span className="relative z-10">{tab.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      <AccessibleCopyButton
                        targetElementId={snippetCodeId}
                        ariaLabel="复制当前客户端接入配置"
                        visibleLabel="复制配置代码"
                      />
                    </div>

                    <pre className="craft-scroll craft-selectable overflow-x-auto rounded-[12px] border border-[var(--border-subtle)] bg-black/[0.035] p-3.5 font-craft-mono text-[11.5px] leading-[1.55] text-[var(--text-primary)] dark:bg-white/[0.04]">
                      <code id={snippetCodeId}>{configSnippet}</code>
                    </pre>
                  </div>

                  {/* 4. Exposed Agent Tools Overview (All 9 Tools) */}
                  <div>
                    <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-muted)]">
                      <Terminal aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>
                        已暴露的 {CORE_TOOLS_META.length} 个核心 MCP Tools（含本地向量 RAG，写入后自动广播 db:blocks-changed）
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {CORE_TOOLS_META.map((tool) => (
                        <div
                          key={tool.name}
                          className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2"
                        >
                          <div className="font-craft-mono text-[11.5px] font-semibold text-[var(--craft-accent)]">
                            {tool.name}
                            <span className="font-normal text-[var(--text-muted)]">
                              {tool.sig}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
                            {tool.desc}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Modal Footer */}
                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-5 py-2.5 text-[11px] text-[var(--text-muted)]">
                  <span className="flex items-center gap-1.5">
                    <Sparkles
                      aria-hidden="true"
                      className="h-3 w-3 text-[var(--craft-accent)]"
                    />
                    <span>完整配置说明已同步生成于项目根目录 MCP_SETUP.md</span>
                  </span>
                  <span className="font-craft-mono text-[10.5px]">
                    Event: db:blocks-changed
                  </span>
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
