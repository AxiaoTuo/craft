import type { Editor } from "@tiptap/core";
import { AnimatePresence, motion } from "framer-motion";
import { Calendar, FileText, Hash, Layers } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { createPortal } from "react-dom";
import type { WikiManualTrigger } from "@/hooks/useEditorUIState";
import { resolveActiveBlockId } from "@/lib/editorBridge";
import { CRAFT_SNAPPY_SPRING } from "@/lib/motion";
import { isDocumentOrAncestorTrashed, useAppStore } from "@/store/useAppStore";
import type { DocumentPage } from "@/types/block";
import type { SlashMenuKeyBridge } from "./SlashCommandMenu";

interface WikiTriggerState {
  from: number;
  to: number;
  query: string;
  mode: "wikilink" | "mention" | "manual";
  activeBlockId: string | null;
  left: number;
  top: number;
  placeAbove: boolean;
}

export type WikiCandidate =
  | {
      kind: "date";
      id: string;
      label: string;
      sublabel: string;
      isoDate: string;
    }
  | {
      kind: "page";
      id: string;
      label: string;
      sublabel: string;
      icon: string;
      isCard: boolean;
    }
  | {
      kind: "block";
      id: string;
      label: string;
      sublabel: string;
      pageId: string;
      icon: string;
    };

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(now.getDate()).padStart(2, "0")}`;
}

function addDaysIso(baseIso: string, days: number): string {
  const [y, m, d] = baseIso.split("-").map(Number);
  const dt = new Date(y || 2026, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(dt.getDate()).padStart(2, "0")}`;
}

export function buildWikiLinkCandidates(params: {
  documents: DocumentPage[];
  activeSpaceId: string;
  docId: string;
  activeBlockId: string | null;
  query: string;
  mode: "wikilink" | "mention" | "manual";
  todayIso?: string;
}): WikiCandidate[] {
  const {
    documents,
    activeSpaceId,
    docId,
    activeBlockId,
    query,
    mode,
    todayIso = getLocalTodayIso(),
  } = params;
  const q = query.trim().toLowerCase();
  const tomorrowIso = addDaysIso(todayIso, 1);
  const yesterdayIso = addDaysIso(todayIso, -1);

  const rawDateOptions: WikiCandidate[] = [
    {
      kind: "date",
      id: "date-today",
      label: "Today · 今天",
      sublabel: todayIso,
      isoDate: todayIso,
    },
    {
      kind: "date",
      id: "date-tomorrow",
      label: "Tomorrow · 明天",
      sublabel: tomorrowIso,
      isoDate: tomorrowIso,
    },
    {
      kind: "date",
      id: "date-yesterday",
      label: "Yesterday · 昨天",
      sublabel: yesterdayIso,
      isoDate: yesterdayIso,
    },
  ];
  const dateOptions = rawDateOptions.filter(
    (d) =>
      !q ||
      d.label.toLowerCase().includes(q) ||
      (d.kind === "date" && d.isoDate.includes(q)) ||
      "date".includes(q) ||
      "日期".includes(q)
  );

  const activeDocs = documents.filter(
    (d) =>
      d.spaceId === activeSpaceId &&
      !isDocumentOrAncestorTrashed(documents, d.id)
  );

  const pageOptions: WikiCandidate[] = activeDocs
    .filter((d) => {
      if (!q) return d.id !== docId;
      return (
        d.title.toLowerCase().includes(q) ||
        d.subtitle.toLowerCase().includes(q)
      );
    })
    .slice(0, 12)
    .map((d) => ({
      kind: "page",
      id: d.id,
      label: d.title || "Untitled",
      sublabel: d.isCardSubpage ? "子页面卡片" : d.subtitle || "文档页面",
      icon: d.icon || (d.isCardSubpage ? "🗂️" : "📄"),
      isCard: Boolean(d.isCardSubpage),
    }));

  const blockOptions: WikiCandidate[] = [];
  if (q.length > 0 || mode !== "mention") {
    for (const d of activeDocs) {
      for (const blk of d.blocks) {
        if (d.id === docId && activeBlockId && blk.id === activeBlockId) {
          continue;
        }
        const text = blk.content.text.trim();
        if (!text) continue;
        if (q && !text.toLowerCase().includes(q)) continue;
        blockOptions.push({
          kind: "block",
          id: blk.id,
          label: text.slice(0, 64),
          sublabel: `${d.icon} ${d.title}`,
          pageId: d.id,
          icon: d.icon || "📄",
        });
        if (blockOptions.length >= 10) break;
      }
      if (blockOptions.length >= 10) break;
    }
  }

  return [...dateOptions, ...pageOptions, ...blockOptions];
}

interface WikiLinkMenuProps {
  docId: string;
  editor: Editor | null;
  keyBridgeRef: MutableRefObject<SlashMenuKeyBridge | null>;
  manualTrigger: WikiManualTrigger | null;
  onClearManualTrigger: () => void;
}

export function WikiLinkMenu({
  docId,
  editor,
  keyBridgeRef,
  manualTrigger,
  onClearManualTrigger,
}: WikiLinkMenuProps) {
  const documents = useAppStore((s) => s.documents);
  const activeSpaceId = useAppStore((s) => s.activeSpaceId);

  const [trigger, setTrigger] = useState<WikiTriggerState | null>(null);
  const [manualQuery, setManualQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const dismissedPosRef = useRef<number | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveQuery =
    trigger?.mode === "manual" ? manualQuery : trigger?.query ?? "";

  const candidates = useMemo<WikiCandidate[]>(() => {
    if (!trigger) return [];
    return buildWikiLinkCandidates({
      documents,
      activeSpaceId,
      docId,
      activeBlockId: trigger.activeBlockId,
      query: effectiveQuery,
      mode: trigger.mode,
    });
  }, [activeSpaceId, docId, documents, effectiveQuery, trigger]);

  const closeMenu = useCallback(() => {
    setTrigger(null);
    setManualQuery("");
    onClearManualTrigger();
  }, [onClearManualTrigger]);

  const insertCandidate = useCallback(
    (item: WikiCandidate | undefined) => {
      if (!editor || !trigger || !item || !editor.isEditable) return;

      const contentNodes =
        item.kind === "date"
          ? [
              {
                type: "dateBadge",
                attrs: {
                  date: item.isoDate,
                  label: item.label,
                },
              },
              { type: "text", text: " " },
            ]
          : item.kind === "page"
          ? [
              {
                type: "wikiLink",
                attrs: {
                  targetId: item.id,
                  label: item.label,
                  linkType: trigger.mode === "mention" ? "mention" : "wikilink",
                  icon: item.icon,
                  targetPageId: item.id,
                },
              },
              { type: "text", text: " " },
            ]
          : [
              {
                type: "wikiLink",
                attrs: {
                  targetId: item.id,
                  label: item.label,
                  linkType: "block",
                  icon: item.icon,
                  targetPageId: item.pageId,
                },
              },
              { type: "text", text: " " },
            ];

      editor
        .chain()
        .focus()
        .insertContentAt({ from: trigger.from, to: trigger.to }, contentNodes)
        .run();

      closeMenu();
    },
    [closeMenu, editor, trigger]
  );

  // Manual trigger (`Shift+Cmd+K`, BubbleMenu, or `xtcraft:editor-command`)
  useEffect(() => {
    if (!manualTrigger || !editor || !editor.isEditable) return;
    const { selection } = editor.state;
    const range = manualTrigger.replaceRange ?? {
      from: selection.from,
      to: selection.to,
    };
    const coords = editor.view.coordsAtPos(range.from);
    const menuHeight = 320;
    const menuWidth = 312;
    const placeAbove =
      coords.bottom + menuHeight > window.innerHeight - 16 &&
      coords.top > menuHeight + 24;
    const clampedLeft = Math.max(
      16,
      Math.min(coords.left, window.innerWidth - menuWidth - 16)
    );

    setManualQuery(manualTrigger.initialQuery ?? "");
    setActiveIndex(0);
    setTrigger({
      from: range.from,
      to: range.to,
      query: manualTrigger.initialQuery ?? "",
      mode: "manual",
      activeBlockId: resolveActiveBlockId(editor),
      left: clampedLeft,
      top: placeAbove ? coords.top - 8 : coords.bottom + 8,
      placeAbove,
    });

    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
  }, [editor, manualTrigger]);

  // Live `[[` and `@` detection
  useEffect(() => {
    if (!editor) return;

    const evaluateWikiTrigger = () => {
      if (!editor.isEditable || !editor.isFocused) return;
      const { selection } = editor.state;
      if (!selection.empty) {
        setTrigger((prev) => (prev?.mode === "manual" ? prev : null));
        return;
      }

      const { $from } = selection;
      if (
        $from.parent.type.name === "codeBlock" ||
        editor.isActive("code") ||
        !$from.parent.isTextblock
      ) {
        setTrigger((prev) => (prev?.mode === "manual" ? prev : null));
        return;
      }

      const textBefore = $from.parent.textBetween(
        0,
        $from.parentOffset,
        "\n",
        "\ufffc"
      );

      const wikiMatch = /\[\[([^[\]\n]*)$/.exec(textBefore);
      const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(textBefore);

      let matchedQuery = "";
      let triggerFrom = 0;
      let mode: "wikilink" | "mention" | null = null;

      if (wikiMatch) {
        matchedQuery = wikiMatch[1] ?? "";
        triggerFrom = selection.from - matchedQuery.length - 2;
        mode = "wikilink";
      } else if (mentionMatch) {
        matchedQuery = mentionMatch[1] ?? "";
        triggerFrom = selection.from - matchedQuery.length - 1;
        mode = "mention";
      }

      if (!mode) {
        dismissedPosRef.current = null;
        setTrigger((prev) => (prev?.mode === "manual" ? prev : null));
        return;
      }

      if (dismissedPosRef.current === triggerFrom) {
        setTrigger(null);
        return;
      }

      const coords = editor.view.coordsAtPos(triggerFrom);
      const menuHeight = 320;
      const menuWidth = 312;
      const placeAbove =
        coords.bottom + menuHeight > window.innerHeight - 16 &&
        coords.top > menuHeight + 24;
      const clampedLeft = Math.max(
        16,
        Math.min(coords.left, window.innerWidth - menuWidth - 16)
      );

      setTrigger((prev) => {
        if (prev?.query !== matchedQuery || prev?.mode !== mode) {
          setActiveIndex(0);
        }
        return {
          from: triggerFrom,
          to: selection.from,
          query: matchedQuery,
          mode,
          activeBlockId: resolveActiveBlockId(editor),
          left: clampedLeft,
          top: placeAbove ? coords.top - 8 : coords.bottom + 8,
          placeAbove,
        };
      });
    };

    editor.on("transaction", evaluateWikiTrigger);
    editor.on("selectionUpdate", evaluateWikiTrigger);
    return () => {
      editor.off("transaction", evaluateWikiTrigger);
      editor.off("selectionUpdate", evaluateWikiTrigger);
    };
  }, [editor]);

  // Outside click dismiss
  useEffect(() => {
    if (!trigger) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) {
        return;
      }
      closeMenu();
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [closeMenu, trigger]);

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  // Keyboard navigation bridge for ProseMirror `handleKeyDown`
  useEffect(() => {
    if (!trigger) {
      keyBridgeRef.current = null;
      return;
    }

    keyBridgeRef.current = {
      handleKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          dismissedPosRef.current = trigger.from;
          closeMenu();
          return true;
        }
        if (candidates.length === 0) return false;
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveIndex((prev) => (prev + 1) % candidates.length);
          return true;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveIndex(
            (prev) => (prev - 1 + candidates.length) % candidates.length
          );
          return true;
        }
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          insertCandidate(candidates[activeIndex] ?? candidates[0]);
          return true;
        }
        return false;
      },
    };

    return () => {
      keyBridgeRef.current = null;
    };
  }, [activeIndex, candidates, closeMenu, insertCandidate, keyBridgeRef, trigger]);

  if (typeof document === "undefined") return null;

  return createPortal(
    <AnimatePresence>
      {trigger && (
        <motion.div
          ref={menuRef}
          key="craft-wiki-link-menu"
          role="listbox"
          aria-label="引用页面、内容块或日期"
          initial={{
            opacity: 0,
            scale: 0.95,
            y: trigger.placeAbove ? 6 : -6,
            pointerEvents: "auto",
          }}
          animate={{ opacity: 1, scale: 1, y: 0, pointerEvents: "auto" }}
          exit={{
            opacity: 0,
            scale: 0.96,
            pointerEvents: "none",
            transition: { duration: 0.06 },
          }}
          transition={CRAFT_SNAPPY_SPRING}
          style={{
            position: "fixed",
            left: trigger.left,
            top: trigger.top,
            transformOrigin: trigger.placeAbove ? "bottom left" : "top left",
          }}
          className={`z-50 flex w-[312px] flex-col overflow-hidden rounded-[13px] border border-[var(--border-strong)] bg-[var(--bg-popover)] shadow-[var(--shadow-popover)] backdrop-blur-2xl select-none ${
            trigger.placeAbove ? "-translate-y-full" : ""
          }`}
        >
          {/* Header / Manual Search */}
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
            {trigger.mode === "manual" ? (
              <input
                ref={searchInputRef}
                type="text"
                value={manualQuery}
                onChange={(e) => {
                  setManualQuery(e.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    closeMenu();
                    editor?.commands.focus();
                  } else if (e.key === "ArrowDown" && candidates.length > 0) {
                    e.preventDefault();
                    setActiveIndex((prev) => (prev + 1) % candidates.length);
                  } else if (e.key === "ArrowUp" && candidates.length > 0) {
                    e.preventDefault();
                    setActiveIndex(
                      (prev) =>
                        (prev - 1 + candidates.length) % candidates.length
                    );
                  } else if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    candidates.length > 0
                  ) {
                    e.preventDefault();
                    insertCandidate(candidates[activeIndex] ?? candidates[0]);
                  }
                }}
                placeholder="搜索页面、内容块或日期…"
                className="craft-selectable w-full bg-transparent text-[12px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
              />
            ) : (
              <>
                <span className="font-medium">
                  {trigger.query
                    ? `引用匹配: ${trigger.query}`
                    : "链接页面、块或插入日期"}
                </span>
                <span className="font-craft-mono text-[10px] opacity-75">
                  ↑↓ · ↵
                </span>
              </>
            )}
          </div>

          {/* Results */}
          <div className="craft-scroll max-h-[252px] overflow-y-auto p-1.5">
            {candidates.length === 0 ? (
              <div className="px-3 py-6 text-center text-[12px] text-[var(--text-muted)]">
                No results · 无匹配页面或块
              </div>
            ) : (
              <div className="space-y-0.5">
                {candidates.map((item, idx) => {
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={`${item.kind}-${item.id}`}
                      ref={(el) => {
                        itemRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => insertCandidate(item)}
                      className={`flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-1.5 text-left transition-colors ${
                        selected
                          ? "bg-[var(--craft-accent-soft)]"
                          : "hover:bg-[var(--bg-control)]"
                      }`}
                    >
                      <span className="flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[12.5px]">
                        {item.kind === "date" ? (
                          <Calendar
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-amber-500"
                          />
                        ) : item.kind === "block" ? (
                          <Hash
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                          />
                        ) : item.isCard ? (
                          <Layers
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-amber-500"
                          />
                        ) : item.icon ? (
                          <span>{item.icon}</span>
                        ) : (
                          <FileText
                            aria-hidden="true"
                            className="h-3.5 w-3.5 text-[var(--craft-accent)]"
                          />
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                          {item.label}
                        </div>
                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                          {item.sublabel}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Custom Date Picker Footer */}
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
            <span>选择自定义日期:</span>
            <input
              type="date"
              aria-label="选择自定义日期"
              onChange={(e) => {
                const val = e.target.value;
                if (!val) return;
                insertCandidate({
                  kind: "date",
                  id: `custom-${val}`,
                  label: val,
                  sublabel: val,
                  isoDate: val,
                });
              }}
              className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-craft-mono text-[10.5px] text-[var(--text-primary)] outline-none"
            />
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
