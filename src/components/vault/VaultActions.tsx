import { useEffect, useState } from "react";
import { Check, Cloud, HardDrive, Loader2, Sparkles, Terminal } from "lucide-react";
import { vaultError, vaultWrites } from "@/lib/vault";
import { useAppStore } from "@/store/useAppStore";
import { useVaultStore } from "@/store/useVaultStore";
import type {
  InboxTriageProposal,
  TriageDecisionInput,
  VaultConnectionMode,
  VaultNote,
  VaultPackage,
  VaultSnapshot,
  VaultTab,
} from "@/types/vault";
import { splitTags, VaultDialog } from "./VaultControls";

export type VaultAction =
  | { kind: "thought" | "idea" | "draft"; note?: VaultNote }
  | { kind: "publish"; package: VaultPackage }
  | { kind: "triage"; noteIds?: string[] }
  | { kind: "settings" };

export function VaultActionDialog({
  action,
  snapshot,
  close,
  open,
}: {
  action: VaultAction;
  snapshot: VaultSnapshot;
  close: () => void;
  open: (id: string) => void;
}) {
  if (action.kind === "settings") return <VaultMountDialog close={close} />;
  if (action.kind === "triage") {
    return (
      <VaultTriageModal
        snapshot={snapshot}
        noteIds={action.noteIds}
        close={close}
        open={open}
      />
    );
  }

  return <VaultDeriveOrPublishDialog action={action} snapshot={snapshot} close={close} open={open} />;
}

function VaultDeriveOrPublishDialog({
  action,
  snapshot,
  close,
  open,
}: {
  action: Exclude<VaultAction, { kind: "settings" | "triage" }>;
  snapshot: VaultSnapshot;
  close: () => void;
  open: (id: string) => void;
}) {
  const { vault, notes } = snapshot;
  const related = action.kind === "publish" ? null : action.note ?? null;
  const [title, setTitle] = useState(
    action.kind === "draft" && related ? related.title : ""
  );
  const [summary, setSummary] = useState(
    action.kind === "draft" && related ? related.summary : ""
  );
  const [tags, setTags] = useState(related?.tags.join(", ") ?? "");
  const [angle, setAngle] = useState(
    action.kind === "draft" && related?.angle ? related.angle : ""
  );
  const [wechat, setWechat] = useState(true);
  const [xhs, setXhs] = useState(true);
  const [relatedIds, setRelatedIds] = useState(related ? [related.id] : []);
  const [date, setDate] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [baseline] = useState(() =>
    action.kind === "publish"
      ? Object.fromEntries(
          notes
            .filter((note) => action.package.notes.includes(note.id))
            .map((note) => [note.id, note.contentHash])
        )
      : {}
  );

  const heading =
    action.kind === "publish"
      ? "登记发布"
      : action.kind === "idea"
      ? "立项选题"
      : action.kind === "draft"
      ? "新建双平台草稿包"
      : "记观点";

  return (
    <VaultDialog title={heading} close={() => { if (!busy) close(); }}>
      <form
        className="vault-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError("");
          void (async () => {
            if (action.kind === "publish") {
              const { moved } = await vaultWrites.publish({
                vaultId: vault.id,
                packageKey: action.package.key,
                expectedHashes: baseline,
                publishedAt: date,
                publishedUrl: url,
              });
              await useVaultStore.getState().reload(vault.id);
              const state = useAppStore.getState();
              const relocate = (value?: VaultTab): VaultTab | undefined => {
                if (!value || value.vaultId !== vault.id || value.target.type !== "note") return value;
                const next = moved[value.target.noteId];
                return next ? { ...value, target: { ...value.target, noteId: next } } : value;
              };
              useAppStore.setState({
                tabs: state.tabs.map((tab) => ({ ...tab, vault: relocate(tab.vault) })),
                closedTabs: state.closedTabs.map((tab) => ({ ...tab, vault: relocate(tab.vault) })),
                history: state.history.map((entry) => ({ ...entry, vault: relocate(entry.vault) })),
              });
              useAppStore.getState().showToast("已登记发布并归档至 published/");
            } else if (action.kind === "draft") {
              const created = await vaultWrites.createDraftPackage(vault.id, {
                title: title.trim(),
                summary: summary.trim(),
                tags: splitTags(tags),
                angle: angle.trim() || undefined,
                relatedNoteIds: relatedIds,
              });
              await useVaultStore.getState().reload(vault.id);
              open(created.wechatId);
              useAppStore.getState().showToast("双平台草稿包已创建");
            } else {
              const { noteId } = await vaultWrites.derive({
                vaultId: vault.id,
                kind: action.kind,
                title: title.trim(),
                summary: summary.trim(),
                tags: splitTags(tags),
                relatedNoteIds: relatedIds,
                angle: angle.trim() || undefined,
                platforms:
                  action.kind === "idea"
                    ? [wechat ? "wechat" : "", xhs ? "xhs" : ""].filter(Boolean)
                    : undefined,
              });
              await useVaultStore.getState().reload(vault.id);
              open(noteId);
            }
            close();
          })()
            .catch((reason: unknown) => setError(vaultError(reason)))
            .finally(() => setBusy(false));
        }}
      >
        {action.kind === "publish" ? (
          <>
            <p>
              {action.package.topic} · {action.package.notes.length} 篇稿件
            </p>
            <ul className="vault-publish-list">
              {action.package.notes.map((id) => (
                <li key={id}>{notes.find((note) => note.id === id)?.title ?? id}</li>
              ))}
            </ul>
            <label>
              发布日期
              <input required type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label>
              发布链接
              <input
                required
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
              />
            </label>
          </>
        ) : (
          <>
            <label>
              标题
              <input required autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              摘要
              <input required value={summary} onChange={(e) => setSummary(e.target.value)} />
            </label>
            <label>
              标签
              <input
                required
                value={tags}
                onChange={(e) => setTags(e.target.value)}
                placeholder="例如：AI/Agent, 创作/方法论（用逗号分隔）"
              />
            </label>
            <label>
              关联笔记
              <select
                multiple
                value={relatedIds}
                onChange={(e) =>
                  setRelatedIds([...e.target.selectedOptions].map((item) => item.value))
                }
              >
                {notes
                  .filter((n) => n.id !== "90_System/catalog.md")
                  .map((note) => (
                    <option key={note.id} value={note.id}>
                      {note.title} ({note.zone})
                    </option>
                  ))}
              </select>
            </label>
            {(action.kind === "idea" || action.kind === "draft") && (
              <label>
                切入角度
                <input value={angle} onChange={(e) => setAngle(e.target.value)} placeholder="一句话切入观点" />
              </label>
            )}
            {action.kind === "idea" && (
              <div className="vault-inline">
                <label>
                  <input type="checkbox" checked={wechat} onChange={(e) => setWechat(e.target.checked)} />
                  公众号
                </label>
                <label>
                  <input type="checkbox" checked={xhs} onChange={(e) => setXhs(e.target.checked)} />
                  小红书
                </label>
              </div>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="vault-error">
            {error}
          </p>
        )}
        <button className="vault-primary" type="submit" disabled={busy}>
          {busy ? "正在保存…" : heading}
        </button>
      </form>
    </VaultDialog>
  );
}

function VaultTriageModal({
  snapshot,
  noteIds,
  close,
  open,
}: {
  snapshot: VaultSnapshot;
  noteIds?: string[];
  close: () => void;
  open: (id: string) => void;
}) {
  const mocs = snapshot.notes.filter((n) => n.subZone === "moc");
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");
  const [proposals, setProposals] = useState<InboxTriageProposal[]>([]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    void vaultWrites
      .proposeTriage(snapshot.vault.id, noteIds)
      .then((list) => {
        if (active) setProposals(list);
      })
      .catch((err: unknown) => {
        if (active) setError(vaultError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [snapshot.vault.id, noteIds]);

  const updateProposal = (idx: number, patch: Partial<InboxTriageProposal>) => {
    setProposals((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)));
  };

  const handleExecute = async () => {
    if (executing || !proposals.length) return;
    setExecuting(true);
    setError("");
    try {
      const decisions: TriageDecisionInput[] = proposals.map((p) => ({
        sourceNoteId: p.sourceNoteId,
        expectedHash: p.expectedHash,
        action: p.recommendedAction,
        targetFolder: p.targetFolder,
        title: p.suggestedTitle.trim(),
        summary: p.suggestedSummary.trim(),
        tags: p.suggestedTags,
        status: p.suggestedStatus,
        related: [],
        distillCards: p.distillCards,
        derivedOutput: p.derivedOutput,
      }));
      const res = await vaultWrites.executeTriage(snapshot.vault.id, decisions);
      await useVaultStore.getState().reload(snapshot.vault.id);
      const createdTarget = res.createdCards[0] ?? res.movedNotes[0];
      useAppStore
        .getState()
        .showToast(
          `精读入库完成：归档 ${res.movedNotes.length} 篇素材，提炼 ${res.createdCards.length} 张常青卡`
        );
      if (createdTarget) open(createdTarget);
      close();
    } catch (err: unknown) {
      setError(vaultError(err));
    } finally {
      setExecuting(false);
    }
  };

  return (
    <VaultDialog
      title="AI 收件箱精读审批（inbox-triage）"
      close={() => {
        if (!executing) close();
      }}
      wide
    >
      {loading && (
        <div className="vault-triage-loading">
          <Loader2 size={18} className="animate-spin" />
          <span>正在结合 catalog.md、MOC 与个人档案执行 Phase 1 只读精读分析…</span>
        </div>
      )}
      {error && (
        <p role="alert" className="vault-error">
          {error}
        </p>
      )}
      {!loading && !proposals.length && !error && (
        <p className="vault-muted">收件箱暂无待精读笔记。</p>
      )}
      {!loading && proposals.length > 0 && (
        <div className="vault-triage-list craft-scroll">
          {proposals.map((p, idx) => (
            <section key={p.sourceNoteId} className="vault-triage-card">
              <header className="vault-inline vault-spread">
                <div>
                  <strong>{p.sourceTitle}</strong>
                  <span className="vault-muted" style={{ marginLeft: 8 }}>
                    {p.sourceNoteId}
                  </span>
                </div>
                <span className="vault-tag">
                  <Sparkles size={11} />
                  {p.generatedBy === "llm"
                    ? "AI 模型精读"
                    : p.generatedBy === "cli"
                    ? "CLI Agent 精读"
                    : "结构化预分析"}
                </span>
              </header>

              <div className="vault-triage-digest">
                <div>
                  <strong>核心论点</strong>
                  <ul>
                    {p.corePoints.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <strong>工程细节与个人契合度</strong>
                  <ul>
                    {p.engineeringDetails.map((pt, i) => (
                      <li key={i}>{pt}</li>
                    ))}
                  </ul>
                  <p className="vault-muted">{p.relevance}</p>
                </div>
              </div>

              <div className="vault-triage-controls">
                <label>
                  处置方案
                  <select
                    value={p.recommendedAction}
                    onChange={(e) =>
                      updateProposal(idx, {
                        recommendedAction: e.target.value as InboxTriageProposal["recommendedAction"],
                      })
                    }
                  >
                    <option value="distill_knowledge">归档素材 + 提炼常青知识卡</option>
                    <option value="keep_source">仅归档为素材</option>
                    <option value="archive">淘汰归档（90_System/archive）</option>
                    <option value="keep_inbox">暂留收件箱跳过</option>
                  </select>
                </label>

                {p.recommendedAction !== "keep_inbox" && p.recommendedAction !== "archive" && (
                  <>
                    <label>
                      目标素材分区
                      <select
                        value={p.targetFolder}
                        onChange={(e) =>
                          updateProposal(idx, {
                            targetFolder: e.target.value as InboxTriageProposal["targetFolder"],
                          })
                        }
                      >
                        <option value="10_Sources/articles">10_Sources/articles（文章/研报）</option>
                        <option value="10_Sources/media">10_Sources/media（推文/视频/播客）</option>
                        <option value="10_Sources/books">10_Sources/books（书籍/长文档）</option>
                      </select>
                    </label>
                    <label>
                      素材标题
                      <input
                        value={p.suggestedTitle}
                        onChange={(e) => updateProposal(idx, { suggestedTitle: e.target.value })}
                      />
                    </label>
                    <label>
                      一句话摘要
                      <input
                        value={p.suggestedSummary}
                        onChange={(e) => updateProposal(idx, { suggestedSummary: e.target.value })}
                      />
                    </label>
                    <label>
                      层级标签
                      <input
                        value={p.suggestedTags.join(", ")}
                        onChange={(e) => updateProposal(idx, { suggestedTags: splitTags(e.target.value) })}
                      />
                    </label>
                  </>
                )}
              </div>

              {p.recommendedAction === "distill_knowledge" && p.distillCards.length > 0 && (
                <div className="vault-triage-cards">
                  <strong>拟拆解的常青知识卡（20_Knowledge）</strong>
                  {p.distillCards.map((card, cIdx) => (
                    <div key={cIdx} className="vault-triage-subcard">
                      <div className="vault-inline vault-spread">
                        <label className="vault-inline">
                          <input
                            type="checkbox"
                            checked={card.enabled}
                            onChange={(e) => {
                              const next = [...p.distillCards];
                              next[cIdx] = { ...card, enabled: e.target.checked };
                              updateProposal(idx, { distillCards: next });
                            }}
                          />
                          创建常青知识卡
                        </label>
                        <select
                          value={card.kind}
                          onChange={(e) => {
                            const next = [...p.distillCards];
                            next[cIdx] = {
                              ...card,
                              kind: e.target.value as "concept" | "playbook" | "case",
                            };
                            updateProposal(idx, { distillCards: next });
                          }}
                        >
                          <option value="concept">概念卡（concepts）</option>
                          <option value="playbook">方法/SOP（playbooks）</option>
                          <option value="case">实战案例（cases）</option>
                        </select>
                        <select
                          value={card.mocId}
                          onChange={(e) => {
                            const next = [...p.distillCards];
                            next[cIdx] = { ...card, mocId: e.target.value };
                            updateProposal(idx, { distillCards: next });
                          }}
                        >
                          {mocs.map((m) => (
                            <option key={m.id} value={m.id}>
                              挂载 MOC：{m.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      {card.enabled && (
                        <div className="vault-triage-controls">
                          <label>
                            知识卡标题
                            <input
                              value={card.title}
                              onChange={(e) => {
                                const next = [...p.distillCards];
                                next[cIdx] = { ...card, title: e.target.value };
                                updateProposal(idx, { distillCards: next });
                              }}
                            />
                          </label>
                          <label>
                            知识卡摘要
                            <input
                              value={card.summary}
                              onChange={(e) => {
                                const next = [...p.distillCards];
                                next[cIdx] = { ...card, summary: e.target.value };
                                updateProposal(idx, { distillCards: next });
                              }}
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      <div className="vault-inline vault-spread" style={{ marginTop: 12 }}>
        <span className="vault-muted">执行 Phase 2 后将自动运行 validate_kb.py 并刷新 catalog.md</span>
        <div className="vault-inline">
          <button type="button" disabled={executing} onClick={close}>
            取消
          </button>
          <button
            type="button"
            className="vault-primary"
            disabled={loading || executing || !proposals.length}
            onClick={() => void handleExecute()}
          >
            <Check size={14} />
            {executing ? "正在原子落盘…" : "批准并执行入库"}
          </button>
        </div>
      </div>
    </VaultDialog>
  );
}

export function VaultMountDialog({ close }: { close: () => void }) {
  const mount = useVaultStore((state) => state.mount);
  const connection = useVaultStore((state) => state.connection);
  const [tab, setTab] = useState<"connection" | "agent" | "tools">("connection");

  const [mode, setMode] = useState<VaultConnectionMode>(connection.mode);
  const [serverUrl, setServerUrl] = useState(connection.serverUrl);
  const [apiToken, setApiToken] = useState(connection.apiToken);
  const [path, setPath] = useState(mount?.rootPath ?? "/Users/axiaotuo/AIProjects/Blog-Notes");

  const [provider, setProvider] = useState<"openai-compatible" | "anthropic" | "cli">("openai-compatible");
  const [aiBaseUrl, setAiBaseUrl] = useState("https://api.openai.com/v1");
  const [aiKey, setAiKey] = useState("");
  const [aiKeyPreview, setAiKeyPreview] = useState("");
  const [aiModel, setAiModel] = useState("gpt-4o-mini");
  const [cliCommand, setCliCommand] = useState("claude");
  const [autoGitSync, setAutoGitSync] = useState(false);

  const [tools, setTools] = useState<Awaited<ReturnType<typeof vaultWrites.toolPaths>> | null>(null);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (tab === "agent") {
      void useVaultStore.getState().loadAgentConfig().then((cfg) => {
        if (!cfg) return;
        setProvider(cfg.provider);
        setAiBaseUrl(cfg.apiBaseUrl);
        setAiModel(cfg.model);
        setCliCommand(cfg.cliCommand);
        setAutoGitSync(cfg.autoGitSync);
        setAiKeyPreview(cfg.hasApiKey ? cfg.apiKeyPreview : "");
      });
    }
    if (tab === "tools" && !tools) {
      void vaultWrites.toolPaths().then(setTools).catch(() => undefined);
    }
  }, [tab, tools]);

  const run = (action: () => Promise<void>) => {
    setError("");
    setStatusMsg("");
    setBusy(true);
    void action()
      .catch((reason: unknown) => setError(vaultError(reason)))
      .finally(() => setBusy(false));
  };

  return (
    <VaultDialog title="Blog-Notes 知识库与服务端设置" close={() => { if (!busy) close(); }} wide>
      <div className="vault-inline" style={{ marginBottom: 12 }}>
        <button
          type="button"
          className={tab === "connection" ? "vault-primary" : ""}
          onClick={() => setTab("connection")}
        >
          <Cloud size={14} /> 连接模式与服务端
        </button>
        <button
          type="button"
          className={tab === "agent" ? "vault-primary" : ""}
          onClick={() => setTab("agent")}
        >
          <Sparkles size={14} /> 内建 AI Agent
        </button>
        <button
          type="button"
          className={tab === "tools" ? "vault-primary" : ""}
          onClick={() => setTab("tools")}
        >
          <Terminal size={14} /> 本机采集工具
        </button>
      </div>

      {tab === "connection" && (
        <form
          className="vault-form"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              if (mode === "remote") {
                const bound = await useVaultStore.getState().setConnection({
                  mode: "remote",
                  serverUrl: serverUrl.trim(),
                  apiToken: apiToken.trim(),
                });
                if (!bound) {
                  setError("已切换到远程模式，但未能拉取服务端知识库快照，请检查服务器地址与 Token。");
                  return;
                }
                useAppStore.getState().clearVaultTabs(bound.id);
                useAppStore.getState().openVaultTab(bound.id, { type: "view", view: "desk" }, "主编台");
                useAppStore.getState().showToast("已连接到远程 kb-server");
                close();
              } else {
                await useVaultStore.getState().setConnection({
                  mode: "local",
                  serverUrl: serverUrl.trim(),
                  apiToken: apiToken.trim(),
                });
                const bound = await useVaultStore.getState().bind(path.trim());
                useAppStore.getState().clearVaultTabs(bound.id);
                useAppStore.getState().openVaultTab(bound.id, { type: "view", view: "desk" }, "主编台");
                useAppStore.getState().showToast("已切换到本地知识库直连");
                close();
              }
            });
          }}
        >
          <div className="vault-inline">
            <label className="vault-inline">
              <input
                type="radio"
                name="conn-mode"
                checked={mode === "local"}
                onChange={() => setMode("local")}
              />
              <HardDrive size={14} /> 本地目录直连（Tauri IPC）
            </label>
            <label className="vault-inline">
              <input
                type="radio"
                name="conn-mode"
                checked={mode === "remote"}
                onChange={() => setMode("remote")}
              />
              <Cloud size={14} /> 远程 kb-server（HTTP + SSE + 离线缓存）
            </label>
          </div>

          {mode === "local" ? (
            <label>
              本地 Blog-Notes 路径
              <input
                required
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="/Users/…/Blog-Notes"
              />
            </label>
          ) : (
            <>
              <label>
                服务器地址（kb-server URL）
                <input
                  required
                  type="url"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://kb.example.com 或 http://127.0.0.1:27125"
                />
              </label>
              <label>
                API Token（Bearer Token）
                <input
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder="kb-server 启动日志中的 API Token"
                />
              </label>
            </>
          )}

          <div className="vault-inline vault-spread">
            <div className="vault-inline">
              <button className="vault-primary" type="submit" disabled={busy}>
                {busy ? "正在连接…" : "保存并连接"}
              </button>
              {mount && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const msg = await useVaultStore.getState().syncGit("sync");
                      setStatusMsg(msg);
                    })
                  }
                >
                  立即 Git 同步
                </button>
              )}
            </div>
            {mode === "local" && mount && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await useVaultStore.getState().unbind();
                    useAppStore.getState().clearVaultTabs(mount.id);
                    close();
                  })
                }
              >
                卸载目录
              </button>
            )}
          </div>
        </form>
      )}

      {tab === "agent" && (
        <form
          className="vault-form"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              const saved = await useVaultStore.getState().saveAgentConfig({
                provider,
                apiBaseUrl: aiBaseUrl,
                ...(aiKey.trim() ? { apiKey: aiKey.trim() } : {}),
                model: aiModel,
                cliCommand,
                autoGitSync,
              });
              setAiKey("");
              setAiKeyPreview(saved.hasApiKey ? saved.apiKeyPreview : "");
              setStatusMsg("AI 引擎配置已保存");
            });
          }}
        >
          <label>
            执行引擎
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as "openai-compatible" | "anthropic" | "cli")}
            >
              <option value="openai-compatible">OpenAI 兼容接口（推荐）</option>
              <option value="anthropic">Anthropic Claude Messages API</option>
              <option value="cli">服务器 CLI Agent（claude / codex）</option>
            </select>
          </label>
          {provider !== "cli" ? (
            <>
              <label>
                API Base URL
                <input
                  value={aiBaseUrl}
                  onChange={(e) => setAiBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                />
              </label>
              <label>
                API Key {aiKeyPreview && <span className="vault-muted">（当前已配置：{aiKeyPreview}）</span>}
                <input
                  type="password"
                  value={aiKey}
                  onChange={(e) => setAiKey(e.target.value)}
                  placeholder={aiKeyPreview ? "留空则保留现有 Key" : "sk-..."}
                />
              </label>
              <label>
                模型名称
                <input value={aiModel} onChange={(e) => setAiModel(e.target.value)} placeholder="gpt-4o-mini" />
              </label>
            </>
          ) : (
            <label>
              CLI 命令名称或绝对路径
              <input value={cliCommand} onChange={(e) => setCliCommand(e.target.value)} placeholder="claude 或 codex" />
            </label>
          )}
          <label className="vault-inline">
            <input
              type="checkbox"
              checked={autoGitSync}
              onChange={(e) => setAutoGitSync(e.target.checked)}
            />
            服务端定时自动 Git pull / commit / push 同步
          </label>
          <button className="vault-primary" type="submit" disabled={busy}>
            {busy ? "保存中…" : "保存 AI 配置"}
          </button>
        </form>
      )}

      {tab === "tools" && tools && (
        <form
          className="vault-form"
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              await vaultWrites.saveToolPaths(tools);
              await useVaultStore.getState().refreshHealth();
              setStatusMsg("本机工具路径已保存");
            });
          }}
        >
          <p className="vault-muted">
            在 Mac 上使用双通道快采时，通过本机 Ego Browser 复用你的 X 登录态并交互完成微信验证。
          </p>
          {(
            [
              ["node", "Node.js"],
              ["python", "Python 3"],
              ["egoBrowser", "Ego Browser"],
            ] as const
          ).map(([key, title]) => (
            <label key={key}>
              {title}
              <input
                value={tools[key] ?? ""}
                placeholder="自动解析登录环境 PATH"
                onChange={(event) => setTools({ ...tools, [key]: event.target.value || null })}
              />
            </label>
          ))}
          <button className="vault-primary" disabled={busy} type="submit">
            保存路径
          </button>
        </form>
      )}

      {statusMsg && (
        <p role="status" className="vault-muted" style={{ marginTop: 8 }}>
          ✓ {statusMsg}
        </p>
      )}
      {error && (
        <p role="alert" className="vault-error" style={{ marginTop: 8 }}>
          {error}
        </p>
      )}
    </VaultDialog>
  );
}
