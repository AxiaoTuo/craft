import {
  Download,
  ExternalLink,
  Eye,
  GitBranch,
  Loader2,
  Lock,
  PenLine,
  Save,
  Send,
  Sparkles,
  Unlock,
} from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { downloadMarkdownFile } from "@/lib/browserFiles";
import { CRAFT_SNAPPY_SPRING, CRAFT_SPRING } from "@/lib/motion";
import { vaultApi, vaultAssetUrl, vaultError, vaultWrites } from "@/lib/vault";
import {
  getVaultZoneEditPolicy,
  normalizeVaultBody,
} from "@/lib/vaultWorkspaceBridge";
import { useShellStore } from "@/store/useShellStore";
import { useVaultStore } from "@/store/useVaultStore";
import type { VaultDetail, VaultSnapshot, VaultTabTarget } from "@/types/vault";
import { VaultMarkdownPreview, scrollVaultHeading, vaultOutline } from "./VaultMarkdownPreview";
import { VaultMarkdownEditor } from "./VaultMarkdownEditor";
import { parseVaultMarkdown } from "@/lib/vaultMarkdown";
import type { VaultAction } from "./VaultActions";
import { copyInstruction, splitTags } from "./VaultControls";

export type OpenNote = (id: string, background?: boolean, heading?: string) => void;
export { normalizeVaultBody };

export function VaultReader({
  snapshot,
  target,
  open,
  action,
}: {
  snapshot: VaultSnapshot;
  target: Extract<VaultTabTarget, { type: "note" }>;
  open: OpenNote;
  action: (action: VaultAction) => void;
}) {
  const origin = snapshot.notes.find((note) => note.id === target.noteId);
  const pack = snapshot.packages.find((candidate) => candidate.key === origin?.packageKey);
  const displayed =
    target.segment === "wechat"
      ? pack?.wechat ?? target.noteId
      : target.segment === "xhs"
      ? pack?.xhs ?? target.noteId
      : target.noteId;
  const version = snapshot.notes.find((note) => note.id === displayed)?.contentHash;

  const [loaded, setLoaded] = useState<{ id: string; root: string; detail: VaultDetail } | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const [editState, setEditState] = useState<{
    noteId: string;
    editing: boolean;
    unlocked: boolean;
    draft: string;
    saving: boolean;
    saveError: string;
    baseline: string;
    expectedHash: string;
    mode: "source" | "visual";
    epoch: number;
    representable: boolean;
    forcedSource: boolean;
  } | null>(null);

  const body = useRef<HTMLDivElement>(null);
  const source = useRef<HTMLTextAreaElement>(null);
  const [findSource, setFindSource] = useState(false);
  const [needle, setNeedle] = useState("");
  const [replacement, setReplacement] = useState("");
  const displayedRef = useRef(displayed);
  displayedRef.current = displayed;
  const rootRef = useRef(snapshot.vault.rootPath);
  rootRef.current = snapshot.vault.rootPath;
  const showInspector = useShellStore((state) => state.isInspectorOpen && !state.focusMode);
  const root = snapshot.vault.rootPath;

  useEffect(() => {
    if (!version) return;
    let current = true;
    setError(null);
    void vaultApi
      .detail(snapshot.vault.id, displayed)
      .then((detail) => {
        if (!current) return;
        setLoaded({ id: displayed, root, detail });
        const policy = getVaultZoneEditPolicy(detail.note);
        setEditState((prev) => {
          if (prev?.noteId === displayed && (prev.expectedHash === detail.contentHash ||
            prev.draft !== prev.baseline || prev.saving || !prev.representable)) return prev;
          const draft = normalizeVaultBody(detail.body);
          return {
            noteId: displayed,
            editing: policy.editableByDefault,
            unlocked: policy.editableByDefault,
            draft,
            baseline: draft,
            expectedHash: detail.contentHash,
            mode: (prev?.noteId === displayed && prev.mode === "source") || !parseVaultMarkdown(draft).safe ? "source" : "visual",
            epoch: (prev?.epoch ?? 0) + 1,
            representable: true,
            forcedSource: false,
            saving: false,
            saveError: "",
          };
        });
      })
      .catch((err: unknown) => {
        if (current) setError({ id: displayed, message: vaultError(err) });
      });
    return () => {
      current = false;
    };
  }, [displayed, root, snapshot.vault.id, snapshot.generatedAt, version]);

  useEffect(() => {
    const openFind = (event: Event) => {
      if (!source.current) return;
      event.preventDefault();
      setFindSource(true);
    };
    window.addEventListener("edit.find", openFind);
    return () => window.removeEventListener("edit.find", openFind);
  }, []);

  useEffect(() => {
    if (!loaded || loaded.id !== displayed || loaded.root !== root) return;
    const download = (event: Event) => {
      event.preventDefault();
      downloadMarkdownFile(loaded.detail.note.stem, loaded.detail.body);
    };
    window.addEventListener("file.export_md", download);
    return () => window.removeEventListener("file.export_md", download);
  }, [displayed, loaded, root]);

  if (!origin) {
    const stem = target.noteId.split("/").at(-1)?.replace(/\.md$/iu, "");
    const found = snapshot.notes.filter((note) => note.stem === stem);
    return (
      <section className="vault-center">
        <h2>文件已移动或删除</h2>
        {found.map((note) => (
          <button key={note.id} onClick={() => open(note.id)}>
            打开 {note.title}
          </button>
        ))}
        {!found.length && (
          <button onClick={() => useShellStore.getState().setQuickSearchOpen(true)}>搜索笔记</button>
        )}
      </section>
    );
  }

  if (error?.id === displayed) {
    return (
      <div role="alert" className="vault-center vault-error">
        {error.message}
      </div>
    );
  }

  const detail = loaded?.id === displayed && loaded.root === root ? loaded.detail : null;
  const setSegment = (segment: "wechat" | "xhs" | "gallery") =>
    useShellStore
      .getState()
      .openVaultTab(snapshot.vault.id, { type: "note", noteId: origin.id, segment }, origin.title);

  if (!detail) {
    return (
      <div className="vault-center" role="status">
        正在读取笔记…
      </div>
    );
  }

  const policy = getVaultZoneEditPolicy(detail.note);
  const currentEdit =
    editState && editState.noteId === detail.note.id
      ? editState
      : {
          noteId: detail.note.id,
          editing: policy.editableByDefault,
          unlocked: policy.editableByDefault,
          draft: normalizeVaultBody(detail.body),
          baseline: normalizeVaultBody(detail.body),
          expectedHash: detail.contentHash,
          mode: parseVaultMarkdown(normalizeVaultBody(detail.body)).safe ? "visual" as const : "source" as const,
          epoch: 0,
          representable: true,
          forcedSource: false,
          saving: false,
          saveError: "",
        };
  const isDirty = currentEdit.draft !== currentEdit.baseline || !currentEdit.representable;
  const isStale = currentEdit.expectedHash !== detail.contentHash;
  const visualSafe = !currentEdit.forcedSource && (currentEdit.mode === "visual" || parseVaultMarkdown(currentEdit.draft).safe);
  const resetDraft = () => {
    const draft = normalizeVaultBody(detail.body);
    setEditState({
      ...currentEdit,
      draft,
      baseline: draft,
      expectedHash: detail.contentHash,
      saveError: "",
      representable: true,
      forcedSource: false,
      mode: parseVaultMarkdown(draft).safe && currentEdit.mode === "visual" ? "visual" : "source",
      epoch: currentEdit.epoch + 1,
    });
  };

  const handleSaveBody = async () => {
    if (currentEdit.saving || !currentEdit.representable || !isDirty || !currentEdit.unlocked || !policy.canUnlock) return;
    const targetNoteId = detail.note.id;
    const targetRoot = root;
    const keepCurrentEditing = currentEdit.editing;
    setEditState((prev) =>
      prev && prev.noteId === targetNoteId ? { ...prev, saving: true, saveError: "" } : prev
    );
    try {
      const nextDetail = await vaultWrites.updateBody({
        vaultId: snapshot.vault.id,
        noteId: targetNoteId,
        expectedHash: currentEdit.expectedHash,
        body: currentEdit.draft,
      });
      if (displayedRef.current === targetNoteId && rootRef.current === targetRoot) {
        setLoaded({ id: targetNoteId, root: targetRoot, detail: nextDetail });
      }
      setEditState((prev) => {
        if ((prev && prev.noteId !== targetNoteId) || rootRef.current !== targetRoot) return prev;
        const normalized = normalizeVaultBody(nextDetail.body);
        const hasLocalEdits = Boolean(prev && prev.draft !== currentEdit.draft);
        const draft = hasLocalEdits && prev ? prev.draft : normalized;
        return {
          noteId: targetNoteId,
          editing: hasLocalEdits ? true : (policy.editableByDefault ? keepCurrentEditing : false),
          unlocked: hasLocalEdits ? true : policy.editableByDefault,
          draft,
          baseline: normalized,
          expectedHash: nextDetail.contentHash,
          mode: prev?.mode ?? currentEdit.mode,
          epoch: draft === normalized ? (prev?.epoch ?? 0) + 1 : prev?.epoch ?? 0,
          representable: prev?.representable ?? true,
          forcedSource: draft === normalized ? false : (prev?.forcedSource ?? false),
          saving: false,
          saveError: "",
        };
      });
      await useVaultStore.getState().reload(snapshot.vault.id);
      useShellStore.getState().showToast("正文已保存并通过 validate_kb.py 校验");
    } catch (err: unknown) {
      setEditState((prev) =>
        prev && prev.noteId === targetNoteId && rootRef.current === targetRoot
          ? { ...prev, saving: false, saveError: vaultError(err) }
          : prev
      );
    }
  };

  return (
    <div className="vault-reader-layout">
      <article className="vault-reader craft-scroll">
        <header>
          <div className="vault-inline vault-spread" style={{ flexWrap: "wrap" }}>
            <div className="vault-inline vault-muted">
              {policy.editableByDefault || currentEdit.unlocked ? (
                <PenLine size={13} />
              ) : (
                <Lock size={13} />
              )}
              <span>{policy.label}</span>
              <span>· {detail.note.id}</span>
              <span>· {detail.note.charCount} 字</span>
            </div>

            {target.segment !== "gallery" && policy.canUnlock && (
              <div className="vault-inline">
                {policy.editableByDefault ? (
                  <>
                    <button
                      type="button"
                      className={currentEdit.editing ? "vault-primary" : ""}
                      onClick={() =>
                        setEditState({ ...currentEdit, editing: true })
                      }
                    >
                      <PenLine size={12} /> 编辑正文
                    </button>
                    <button
                      type="button"
                      className={!currentEdit.editing ? "vault-primary" : ""}
                      onClick={() =>
                        setEditState({ ...currentEdit, editing: false })
                      }
                    >
                      <Eye size={12} /> 阅读渲染
                    </button>
                  </>
                ) : !currentEdit.unlocked ? (
                  <button
                    type="button"
                    onClick={() => {
                      const nextDraft = normalizeVaultBody(detail.body);
                      setEditState({
                        ...currentEdit,
                        unlocked: true,
                        editing: true,
                        draft: nextDraft,
                        baseline: nextDraft,
                        expectedHash: detail.contentHash,
                        mode: parseVaultMarkdown(nextDraft).safe ? "visual" : "source",
                        forcedSource: false,
                        representable: true,
                        epoch: currentEdit.epoch + 1,
                        saveError: "",
                      });
                    }}
                  >
                    <Unlock size={12} /> 解锁微调正文
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isDirty || currentEdit.saving}
                    onClick={() => setEditState({ ...currentEdit, unlocked: false, editing: false })}
                  >
                    <Lock size={12} /> 恢复只读保护
                  </button>
                )}

                {currentEdit.editing && (
                  <button
                    type="button"
                    className="vault-primary"
                    disabled={currentEdit.saving || !isDirty || !currentEdit.representable}
                    onClick={() => void handleSaveBody()}
                  >
                    {currentEdit.saving ? (
                      <>
                        <Loader2 size={12} className="animate-spin" /> 校验保存中…
                      </>
                    ) : (
                      <>
                        <Save size={12} /> {isDirty ? "保存正文 (⌘S)" : "已同步"}
                      </>
                    )}
                  </button>
                )}
              </div>
            )}
          </div>

          <h1>{detail.note.title}</h1>
          {pack && (
            <div className="vault-inline vault-segments">
              <button
                disabled={!pack.wechat}
                aria-pressed={displayed === pack.wechat && target.segment !== "gallery"}
                onClick={() => setSegment("wechat")}
              >
                公众号长文
              </button>
              <button
                disabled={!pack.xhs}
                aria-pressed={displayed === pack.xhs && target.segment !== "gallery"}
                onClick={() => setSegment("xhs")}
              >
                小红书图文
              </button>
              <button
                aria-pressed={target.segment === "gallery"}
                onClick={() => setSegment("gallery")}
              >
                配图 · {pack.assets.length}
              </button>
            </div>
          )}
          {target.segment !== "gallery" && (
            <NoteActions key={detail.note.id} detail={detail} snapshot={snapshot} open={open} action={action} />
          )}
        </header>

        {target.segment === "gallery" && pack ? (
          <div className="vault-gallery">
            {!pack.assets.length && <p className="vault-muted">暂无配图</p>}
            {pack.assets.map((asset) =>
              asset.toLowerCase().endsWith(".pdf") ? (
                <a key={asset} href={vaultAssetUrl(asset)} target="_blank" rel="noreferrer">
                  {asset.split("/").at(-1)}
                </a>
              ) : (
                <figure key={asset}>
                  <img src={vaultAssetUrl(asset)} alt={asset.split("/").at(-1) ?? ""} />
                  <figcaption>{asset.split("/").at(-1)}</figcaption>
                </figure>
              )
            )}
          </div>
        ) : currentEdit.editing && policy.canUnlock ? (
          <div ref={body} className="vault-editor-pane" onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void handleSaveBody();
            }
          }}>
            <div className="vault-inline vault-spread vault-markdown-tools">
              <div className="vault-inline">
                <button aria-pressed={currentEdit.mode === "visual"} disabled={!visualSafe} onClick={() => setEditState({ ...currentEdit, mode: "visual" })}>可视化</button>
                <button aria-pressed={currentEdit.mode === "source"} disabled={!currentEdit.representable} onClick={() => setEditState({ ...currentEdit, mode: "source" })}>Markdown 源码</button>
                {currentEdit.mode === "source" && <button onClick={() => setFindSource(!findSource)}>查找替换</button>}
              </div>
              {isDirty && <button disabled={currentEdit.saving} onClick={resetDraft}>{isStale ? "载入最新文件并放弃草稿" : "放弃更改"}</button>}
            </div>
            {!visualSafe && <p className="vault-muted">正文包含无法无损转换的 Markdown，已打开源码模式。</p>}
            {!currentEdit.representable && <p className="vault-error" role="alert">当前改动无法无损转换。请继续编辑或撤销该改动后再保存。</p>}
            {isStale && <p className="vault-error" role="alert">文件已在其他位置更新。本次草稿已保留。</p>}
            {currentEdit.saveError && <p className="vault-error" role="alert">{currentEdit.saveError}</p>}
            {currentEdit.mode === "visual" && visualSafe ? (
              <VaultMarkdownEditor key={`${root}:${displayed}:${currentEdit.epoch}`}
                noteId={detail.note.id} initialBody={currentEdit.draft} notes={snapshot.notes}
                onChange={(draft, representable) => setEditState((prev) => prev
                  ? { ...prev, draft: representable ? draft : prev.draft, representable }
                  : prev)}
                onFallbackToSource={() => setEditState((prev) => prev && prev.noteId === detail.note.id
                  ? { ...prev, mode: "source", forcedSource: true, representable: true }
                  : prev)}
              />
            ) : (
              <>
                <AnimatePresence initial={false}>
                  {findSource && (
                    <motion.div
                      key="vault-source-find"
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={CRAFT_SNAPPY_SPRING}
                      className="vault-inline vault-markdown-tools"
                    >
                      <input autoFocus aria-label="查找正文" value={needle} onChange={(event) => setNeedle(event.target.value)} />
                      <input aria-label="替换为" value={replacement} onChange={(event) => setReplacement(event.target.value)} />
                      <button disabled={!needle} onClick={() => {
                        const field = source.current;
                        if (!field) return;
                        const start = currentEdit.draft.indexOf(needle, field.selectionEnd);
                        const match = start >= 0 ? start : currentEdit.draft.indexOf(needle);
                        if (match >= 0) { field.focus(); field.setSelectionRange(match, match + needle.length); }
                      }}>查找下一个</button>
                      <button disabled={!needle} onClick={() => setEditState({ ...currentEdit, draft: currentEdit.draft.replaceAll(needle, () => replacement), forcedSource: false })}>全部替换</button>
                    </motion.div>
                  )}
                </AnimatePresence>
                <textarea ref={source} aria-label="笔记正文编辑器"
                  className="vault-markdown-editor craft-selectable craft-scroll" value={currentEdit.draft}
                  onChange={(event) => setEditState({ ...currentEdit, draft: event.target.value, forcedSource: false })}
                />
              </>
            )}
          </div>
        ) : (
          <div ref={body}>
            <VaultMarkdownPreview detail={detail} heading={target.heading} onOpen={open} />
          </div>
        )}
      </article>
      <AnimatePresence initial={false}>
        {showInspector && (
          <ReaderInspector
            snapshot={snapshot}
            detail={detail}
            open={open}
            markdown={currentEdit.editing ? currentEdit.draft : detail.body}
            jump={(title, index) => {
              const field = source.current;
              if (!field) { scrollVaultHeading(body.current, title, index); return; }
              const outline = vaultOutline(field.value)[index];
              if (!outline || outline.from < 0) return;
              field.focus();
              field.setSelectionRange(outline.from, outline.to);
              field.scrollTop = field.value.slice(0, outline.from).split("\n").length * 21;
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

function Metadata({ detail, snapshot }: { detail: VaultDetail; snapshot: VaultSnapshot }) {
  const note = detail.note;
  const [editing, setEditing] = useState(false);
  const [base, setBase] = useState(detail);
  const [status, setStatus] = useState(note.status);
  const [tags, setTags] = useState(note.tags.join(", "));
  const [summary, setSummary] = useState(note.summaryIsFallback ? "" : note.summary);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEdit = getVaultZoneEditPolicy(note).canUnlock;
  const syncForm = () => {
    setBase(detail);
    setStatus(note.status);
    setTags(note.tags.join(", "));
    setSummary(note.summaryIsFallback ? "" : note.summary);
    setError("");
  };
  if (!editing) {
    return (
      <div className="vault-meta">
        <div className="vault-inline">
          <span className="vault-tag">{note.status || "无状态"}</span>
          {note.tags.map((tag) => (
            <span key={tag} className="vault-tag">
              {tag}
            </span>
          ))}
          {canEdit && (
            <button
              onClick={() => {
                syncForm();
                setEditing(true);
              }}
            >
              <PenLine size={13} />
              编辑元数据
            </button>
          )}
        </div>
        <p className="select-text">
          {note.summaryIsFallback && <span className="vault-muted">缺摘要 · </span>}
          {note.summary}
        </p>
        {(note.angle || note.platforms.length > 0) && (
          <p className="vault-muted">
            {note.angle} {note.platforms.join(" · ")}
          </p>
        )}
      </div>
    );
  }
  const inbox = note.zone === "00_Inbox";
  return (
    <form
      className="vault-meta vault-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const fields = {
          status: status !== base.note.status ? status : undefined,
          tags: tags !== base.note.tags.join(", ") ? splitTags(tags) : undefined,
          summary:
            summary !== (base.note.summaryIsFallback ? "" : base.note.summary) ? summary : undefined,
        };
        if (!fields.status && !fields.tags && fields.summary === undefined) {
          setEditing(false);
          return;
        }
        setBusy(true);
        setError("");
        void vaultWrites
          .update({
            ...fields,
            vaultId: snapshot.vault.id,
            noteId: note.id,
            expectedHash: base.contentHash,
          })
          .then(async () => {
            await useVaultStore.getState().reload(snapshot.vault.id);
            setEditing(false);
            useShellStore.getState().showToast("元数据已保存");
          })
          .catch((err: unknown) => {
            setError(vaultError(err));
            void useVaultStore.getState().reload(snapshot.vault.id);
          })
          .finally(() => setBusy(false));
      }}
    >
      <label>
        状态
        <select required value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="" disabled>
            选择状态
          </option>
          {(inbox ? ["inbox"] : ["seed", "evergreen", "archived"]).map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <label>
        标签
        <input
          required={!inbox}
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          placeholder="用逗号分隔"
        />
      </label>
      <div className="vault-inline">
        {Object.keys(snapshot.tagTree)
          .filter(
            (tag) =>
              !splitTags(tags).includes(tag) &&
              (!tags || tag.includes(tags.split(/[,，]/u).at(-1)?.trim() ?? ""))
          )
          .slice(0, 5)
          .map((tag) => (
            <button
              type="button"
              key={tag}
              onClick={() => {
                const parts = splitTags(tags);
                if (parts.length && tag.includes(parts.at(-1) ?? "")) parts.pop();
                setTags([...parts, tag].join(", "));
              }}
            >
              {tag}
            </button>
          ))}
      </div>
      <label>
        摘要
        <input
          required={!inbox}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
        />
      </label>
      {error && (
        <p className="vault-error" role="alert">
          {error}
        </p>
      )}
      <div className="vault-inline">
        <button className="vault-primary" disabled={busy} type="submit">
          {busy ? "正在保存…" : "保存"}
        </button>
        <button disabled={busy} type="button" onClick={() => setEditing(false)}>
          取消
        </button>
        {base.contentHash !== detail.contentHash && (
          <button disabled={busy} type="button" onClick={syncForm}>
            载入最新版
          </button>
        )}
      </div>
    </form>
  );
}

function ReaderInspector({ snapshot, detail, open, jump, markdown }: {
  snapshot: VaultSnapshot;
  detail: VaultDetail;
  open: OpenNote;
  jump: (title: string, index: number) => void;
  markdown: string;
}) {
  const [tab, setTab] = useState<"outline" | "meta" | "links" | "validation">("outline");
  const outline = useMemo(() => vaultOutline(markdown), [markdown]);
  const id = detail.note.id;
  const issues = snapshot.health.issues.filter((issue) => issue.path === id);
  const notes = new Map(snapshot.notes.map((note) => [note.id, note.title]));
  const outbound = [...new Map(detail.references.filter((ref) => !ref.asset).map((ref) => [ref.raw, ref])).values()];
  return (
    <motion.aside
      key="vault-reader-inspector"
      initial={{ opacity: 0, x: 8 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 8 }}
      transition={CRAFT_SPRING}
      className="vault-reader-inspector craft-scroll"
    >
      <div className="vault-inspector-tabs" role="tablist" aria-label="笔记检查器">
        {([["outline", "大纲"], ["meta", "属性"], ["links", "链接"], ["validation", "校验"]] as const).map(([key, title]) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{title}</button>
        ))}
      </div>
      <div role="tabpanel" hidden={tab !== "outline"} className="vault-inspector-stack">
        {outline.length ? outline.map((entry) => <button key={entry.index} style={{ paddingLeft: entry.level * 7 }} onClick={() => jump(entry.title, entry.index)}>{entry.title}</button>)
          : <p className="vault-muted">暂无标题</p>}
      </div>
      <div role="tabpanel" hidden={tab !== "meta"} className="vault-inspector-stack">
        <Metadata key={id} detail={detail} snapshot={snapshot} />
        <p className="vault-muted">{detail.note.noteType} · {detail.note.charCount} 字</p>
        <p className="vault-muted">创建 {detail.note.created || "—"} · 更新 {detail.note.updated || "—"}</p>
        {detail.note.aliases?.length ? <p>别名 · {detail.note.aliases.join(" · ")}</p> : null}
        {detail.note.rawSources?.length ? <p>来源 · {detail.note.rawSources.join(" · ")}</p> : null}
        {detail.note.rawRelated?.length ? <p>关联 · {detail.note.rawRelated.join(" · ")}</p> : null}
        {detail.note.publishedUrl && /^https?:\/\//u.test(detail.note.publishedUrl) && <a href={detail.note.publishedUrl} target="_blank" rel="noreferrer">查看发布原文</a>}
      </div>
      <div role="tabpanel" hidden={tab !== "links"} className="vault-inspector-stack">
        <h3>反向链接 · {detail.backlinks.length}</h3>
        {detail.backlinks.map((ref) => <button key={ref.noteId} onClick={() => open(ref.noteId)}><strong>{notes.get(ref.noteId) ?? ref.noteId}</strong><span>{ref.excerpt}</span></button>)}
        <h3>出链 · {outbound.length}</h3>
        {outbound.map((ref) => ref.noteId ? <button key={ref.raw} onClick={() => {
          if (ref.noteId) open(ref.noteId, false, ref.heading ?? undefined);
        }}>{ref.name}</button> : <span className="vault-muted" key={ref.raw}>{ref.name} · 未解析</span>)}
        {!outbound.length && !detail.backlinks.length && <p className="vault-muted">暂无链接</p>}
      </div>
      <div role="tabpanel" hidden={tab !== "validation"} className="vault-inspector-stack">
        <button onClick={() => void useVaultStore.getState().refreshHealth().catch((error) => useShellStore.getState().showToast(vaultError(error)))}>重新校验</button>
        {!snapshot.health.validatorAvailable ? <p className="vault-muted">当前校验器不可用</p> : issues.length ? issues.map((issue, index) => (
          <p key={index} className="vault-error">[{issue.code}] {issue.message}</p>
        )) : <p className="vault-muted">当前笔记无校验问题</p>}
      </div>
    </motion.aside>
  );
}

function NoteActions({ snapshot, detail, open, action }: {
  snapshot: VaultSnapshot;
  detail: VaultDetail;
  open: OpenNote;
  action: (action: VaultAction) => void;
}) {
  const [editors, setEditors] = useState<Awaited<ReturnType<typeof vaultApi.editors>>>([]);
  const [expanding, setExpanding] = useState(false);
  const note = detail.note;
  const id = note.id;
  const pack = detail.package;
  const toast = useShellStore.getState().showToast;
  const expand = async () => {
    if (expanding) return;
    setExpanding(true);
    try {
      const result = await vaultWrites.expandIdea(snapshot.vault.id, id);
      await useVaultStore.getState().reload(snapshot.vault.id);
      if (result.llmWarning) toast(result.llmWarning);
      open(result.wechatId);
    } catch (error) {
      toast(vaultError(error));
    } finally {
      setExpanding(false);
    }
  };
  return (
    <details className="vault-note-actions" onToggle={(event) => {
      if (event.currentTarget.open && !editors.length) void vaultApi.editors().then(setEditors).catch(() => undefined);
    }}>
      <summary>笔记操作</summary>
      <div className="vault-inline">
        {note.zone === "00_Inbox" && <button onClick={() => action({ kind: "triage", noteIds: [id] })}><Sparkles size={13} /> AI 精读审批</button>}
        {note.subZone === "ideas" && <button disabled={expanding} onClick={() => void expand()}><Sparkles size={13} /> {expanding ? "正在扩写…" : "AI 扩写双平台"}</button>}
        {pack?.stage === "drafts" && <button onClick={() => action({ kind: "publish", package: pack })}><Send size={13} /> 登记发布</button>}
        <button onClick={() => action({ kind: "thought", note })}>衍生观点</button>
        <button onClick={() => action({ kind: "idea", note })}>衍生选题</button>
        <button onClick={() => action({ kind: "draft", note })}>新建草稿包</button>
        <button onClick={() => void copyInstruction(`[[${note.stem}]]`)}>复制双链</button>
        <button onClick={() => void copyInstruction(`请使用 kb-curator 阅读并整理：${id}`)}>复制 Agent 指令</button>
        <button onClick={() => downloadMarkdownFile(note.stem, detail.body)}><Download size={13} /> 导出 Markdown</button>
        <button onClick={() => void useVaultStore.getState().syncGit("sync").then(toast).catch((error) => toast(vaultError(error)))}><GitBranch size={13} /> Git 同步</button>
        {editors.map((editor) => <button key={editor.id} onClick={() => void vaultApi.openExternal(snapshot.vault.id, id, editor.id).catch((error) => toast(vaultError(error)))}><ExternalLink size={13} /> 在 {editor.name} 中打开</button>)}
      </div>
    </details>
  );
}
