import { mergeAttributes, Node } from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { Calendar, FileText, Hash, Layers, X } from "lucide-react";
import { useState } from "react";
import { useAppStore } from "@/store/useAppStore";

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

export function formatDateBadgeDisplay(isoDate: string, fallbackLabel?: string): string {
  const today = getLocalTodayIso();
  if (isoDate === today) return "Today · 今天";
  if (isoDate === addDaysIso(today, 1)) return "Tomorrow · 明天";
  if (isoDate === addDaysIso(today, -1)) return "Yesterday · 昨天";
  if (fallbackLabel && fallbackLabel.trim().length > 0) {
    return fallbackLabel.trim();
  }
  return isoDate;
}

function CraftWikiLinkView({ node, selected }: ReactNodeViewProps) {
  const targetId =
    typeof node.attrs.targetId === "string" ? node.attrs.targetId : "";
  const label =
    typeof node.attrs.label === "string" && node.attrs.label.length > 0
      ? node.attrs.label
      : targetId || "未命名链接";
  const linkType =
    typeof node.attrs.linkType === "string" ? node.attrs.linkType : "wikilink";
  const icon = typeof node.attrs.icon === "string" ? node.attrs.icon : "";
  const targetPageId =
    typeof node.attrs.targetPageId === "string" ? node.attrs.targetPageId : "";

  const handleNavigate = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!targetId) return;

    const store = useAppStore.getState();
    const docs = store.documents;

    // 1. Direct page/card match
    const directDoc = docs.find((d) => d.id === targetId && !d.trashed);
    if (directDoc) {
      store.openDocument(directDoc.id);
      return;
    }

    // 2. Explicit targetPageId -> deep jump to block
    if (targetPageId && targetPageId !== targetId) {
      const parentDoc = docs.find((d) => d.id === targetPageId && !d.trashed);
      if (parentDoc) {
        store.openSearchResult(parentDoc.id, targetId, label);
        return;
      }
    }

    // 3. Scan documents for block ID
    for (const d of docs) {
      if (d.trashed) continue;
      if (d.blocks.some((b) => b.id === targetId)) {
        store.openSearchResult(d.id, targetId, label);
        return;
      }
    }

    store.showToast(`未找到目标「${label}」`);
  };

  return (
    <NodeViewWrapper
      as="span"
      data-wiki-link="true"
      data-target-id={targetId}
      data-link-type={linkType}
      className="inline-flex align-baseline"
    >
      <button
        type="button"
        contentEditable={false}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={handleNavigate}
        title={`跳转到：${label}`}
        className={`craft-wiki-link-chip mx-0.5 inline-flex items-center gap-1 rounded-[6px] border border-[var(--craft-accent)]/22 bg-[var(--craft-accent-soft)] px-1.5 py-[1px] text-[0.9em] font-medium text-[var(--craft-accent)] transition-colors hover:border-[var(--craft-accent)]/45 hover:bg-[var(--craft-accent)]/16 select-none ${
          selected ? "ring-1 ring-[var(--craft-accent)]" : ""
        }`}
      >
        {icon ? (
          <span aria-hidden="true" className="text-[0.88em] leading-none">
            {icon}
          </span>
        ) : linkType === "block" ? (
          <Hash aria-hidden="true" className="h-3 w-3 shrink-0 opacity-80" />
        ) : linkType === "mention" ? (
          <Layers aria-hidden="true" className="h-3 w-3 shrink-0 opacity-80" />
        ) : (
          <FileText aria-hidden="true" className="h-3 w-3 shrink-0 opacity-80" />
        )}
        <span className="max-w-[240px] truncate">{label}</span>
      </button>
    </NodeViewWrapper>
  );
}

export const CraftWikiLink = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      targetId: { default: "" },
      label: { default: "" },
      linkType: { default: "wikilink" },
      icon: { default: "" },
      targetPageId: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-wiki-link="true"]',
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          return {
            targetId: el.getAttribute("data-target-id") ?? "",
            label: el.textContent ?? "",
            linkType: el.getAttribute("data-link-type") ?? "wikilink",
            targetPageId: el.getAttribute("data-target-page-id") ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const label = String(
      HTMLAttributes.label ?? HTMLAttributes.targetId ?? "链接"
    );
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-wiki-link": "true",
        "data-target-id": String(HTMLAttributes.targetId ?? ""),
        "data-link-type": String(HTMLAttributes.linkType ?? "wikilink"),
        ...(HTMLAttributes.targetPageId
          ? { "data-target-page-id": String(HTMLAttributes.targetPageId) }
          : {}),
      }),
      label,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftWikiLinkView);
  },
});

/* ============================================================================
   Inline Date Badge (`@Today`, `@Tomorrow`, `@2026-11-26`)
   ============================================================================ */

function CraftDateBadgeView({
  node,
  updateAttributes,
  editor,
  selected,
}: ReactNodeViewProps) {
  const isEditable = editor.isEditable;
  const date =
    typeof node.attrs.date === "string" && node.attrs.date.length > 0
      ? node.attrs.date
      : getLocalTodayIso();
  const label = typeof node.attrs.label === "string" ? node.attrs.label : "";
  const [editing, setEditing] = useState(false);

  const displayLabel = formatDateBadgeDisplay(date, label);
  const isToday = date === getLocalTodayIso();

  const handleOpenDailyNote = () => {
    const store = useAppStore.getState();
    const todayIso = getLocalTodayIso();
    if (date === todayIso) {
      store.ensureTodayDailyNote();
      setEditing(false);
      return;
    }
    const existing = store.documents.find(
      (d) =>
        !d.trashed &&
        d.spaceId === store.activeSpaceId &&
        (d.id === `doc-daily-${date}` ||
          d.id === `doc-daily-${date}-${store.activeSpaceId}` ||
          d.dailyDate === date)
    );
    if (existing) {
      store.openDocument(existing.id);
    } else {
      store.showToast(`日期：${date}`);
    }
    setEditing(false);
  };

  return (
    <NodeViewWrapper
      as="span"
      data-type="date-badge"
      data-date={date}
      className="relative inline-flex align-baseline"
    >
      <button
        type="button"
        contentEditable={false}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isEditable) {
            setEditing((v) => !v);
          } else {
            handleOpenDailyNote();
          }
        }}
        title={`日期引用：${date}`}
        className={`craft-date-badge mx-0.5 inline-flex items-center gap-1 rounded-[6px] border px-1.5 py-[1px] text-[0.9em] font-medium transition-colors select-none ${
          isToday
            ? "border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300"
            : "border-black/[0.08] bg-black/[0.045] text-[var(--text-secondary)] hover:bg-black/[0.08] dark:border-white/[0.1] dark:bg-white/[0.07]"
        } ${selected ? "ring-1 ring-[var(--craft-accent)]" : ""}`}
      >
        <Calendar aria-hidden="true" className="h-3 w-3 shrink-0 opacity-80" />
        <span>{displayLabel}</span>
      </button>

      {isEditable && editing && (
        <div
          contentEditable={false}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
              editor.commands.focus();
            }
          }}
          className="absolute left-0 top-full z-50 mt-1 flex items-center gap-1.5 rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-popover)] px-2.5 py-1.5 text-[11.5px] shadow-[var(--shadow-popover)] backdrop-blur-xl select-none"
        >
          <input
            autoFocus
            type="date"
            aria-label="修改日期徽章"
            value={date}
            onChange={(e) => {
              const next = e.target.value;
              if (next) {
                updateAttributes({
                  date: next,
                  label: formatDateBadgeDisplay(next),
                });
              }
              setEditing(false);
            }}
            className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-craft-mono text-[11px] text-[var(--text-primary)] outline-none"
          />
          <button
            type="button"
            onClick={handleOpenDailyNote}
            className="whitespace-nowrap rounded-[6px] bg-[var(--craft-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--craft-accent)]"
          >
            打开日记
          </button>
          <button
            type="button"
            aria-label="关闭日期编辑"
            onClick={() => setEditing(false)}
            className="rounded-[6px] p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-control-hover)]"
          >
            <X aria-hidden="true" className="h-3 w-3" />
          </button>
        </div>
      )}
    </NodeViewWrapper>
  );
}

export const CraftDateBadge = Node.create({
  name: "dateBadge",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      date: { default: "" },
      label: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="date-badge"]',
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          return {
            date: el.getAttribute("data-date") ?? "",
            label: el.textContent ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const label = String(HTMLAttributes.label || HTMLAttributes.date || "");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-type": "date-badge",
        "data-date": String(HTMLAttributes.date ?? ""),
      }),
      label,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CraftDateBadgeView);
  },
});
