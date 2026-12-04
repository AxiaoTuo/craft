import { useEffect } from "react";
import {
  formatIsoDate,
  openOrCreateDailyNoteForDate,
} from "@/components/canvas/CalendarView";
import {
  getAdjacentTabId,
  resolveTabIndexForShortcut,
} from "@/components/layout/TabBar";
import {
  buildCraftDeeplink,
  buildMarkdownDeeplink,
} from "@/components/layout/TopBar";
import { copyTextToClipboard } from "@/lib/persistence";
import { activeSurface, useAppStore } from "@/store/useAppStore";

export type GlobalShortcutCommand =
  | { type: "daily_note_today" }
  | { type: "open_template_picker" }
  | { type: "new_folder" }
  | { type: "new_document" }
  | { type: "new_tab" }
  | { type: "close_tab" }
  | { type: "reopen_closed_tab" }
  | { type: "switch_tab_index"; key: string }
  | { type: "adjacent_tab"; direction: 1 | -1 }
  | { type: "toggle_focus_mode" }
  | { type: "toggle_sidebar" }
  | { type: "toggle_inspector" }
  | { type: "toggle_theme" }
  | { type: "open_quick_search"; mode: "quick-open" | "search"; toggle?: boolean }
  | { type: "navigate_back" }
  | { type: "navigate_forward" }
  | {
      type: "select_quick_section";
      key: "all" | "calendar" | "tasks" | "tags" | "templates";
    }
  | { type: "copy_deeplink"; markdown: boolean }
  | { type: "open_modal"; modal: "settings" | "shortcuts" }
  | { type: "print_pdf" }
  | { type: "editor_command"; action: string };

export interface ShortcutEventLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  isEditableTarget?: boolean;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  return (
    target.isContentEditable ||
    Boolean(target.closest("[contenteditable='true']"))
  );
}

function matchesLetter(event: ShortcutEventLike, letter: string): boolean {
  const upper = letter.toUpperCase();
  if (event.code === `Key${upper}`) return true;
  return event.key.toLowerCase() === letter.toLowerCase();
}

function matchesDigit(event: ShortcutEventLike, digit: string): boolean {
  if (event.code === `Digit${digit}`) return true;
  return event.key === digit;
}

export function resolveGlobalShortcut(
  event: ShortcutEventLike
): GlobalShortcutCommand | null {
  if (event.defaultPrevented || event.isComposing) {
    return null;
  }

  const meta = Boolean(event.metaKey);
  const ctrl = Boolean(event.ctrlKey);
  const shift = Boolean(event.shiftKey);
  const alt = Boolean(event.altKey);

  // Ctrl+Tab / Ctrl+Shift+Tab -> cycle adjacent tabs
  if (
    ctrl &&
    !meta &&
    !alt &&
    (event.code === "Tab" || event.key === "Tab")
  ) {
    return { type: "adjacent_tab", direction: shift ? -1 : 1 };
  }

  const isMod = meta || ctrl;
  if (!isMod) {
    return null;
  }

  // Opt+Shift+Cmd combinations
  if (alt && shift) {
    if (matchesLetter(event, "n")) {
      return { type: "open_template_picker" };
    }
    if (matchesLetter(event, "l")) {
      return { type: "copy_deeplink", markdown: true };
    }
    if (matchesLetter(event, "s")) {
      return { type: "editor_command", action: "task.schedule_today" };
    }
    return null;
  }

  // Opt+Cmd combinations
  if (alt && !shift) {
    if (matchesLetter(event, "n")) {
      return { type: "daily_note_today" };
    }
    if (matchesLetter(event, "i")) {
      return { type: "toggle_inspector" };
    }
    if (matchesLetter(event, "l")) {
      return { type: "copy_deeplink", markdown: false };
    }
    if (matchesLetter(event, "f")) {
      return { type: "editor_command", action: "edit.find" };
    }
    if (event.code === "Comma" || event.key === ",") {
      return { type: "open_modal", modal: "shortcuts" };
    }
    if (matchesDigit(event, "1")) {
      return { type: "select_quick_section", key: "all" };
    }
    if (matchesDigit(event, "2")) {
      return { type: "select_quick_section", key: "calendar" };
    }
    if (matchesDigit(event, "3")) {
      return { type: "select_quick_section", key: "tasks" };
    }
    if (matchesDigit(event, "4")) {
      return { type: "select_quick_section", key: "tags" };
    }
    if (matchesDigit(event, "5")) {
      return { type: "select_quick_section", key: "templates" };
    }
    return null;
  }

  // Shift+Cmd combinations
  if (shift && !alt) {
    if (matchesLetter(event, "n")) {
      return { type: "new_folder" };
    }
    if (matchesLetter(event, "t")) {
      return { type: "reopen_closed_tab" };
    }
    if (matchesLetter(event, "l")) {
      return { type: "toggle_theme" };
    }
    if (matchesLetter(event, "f")) {
      return { type: "open_quick_search", mode: "search" };
    }
    if (
      event.code === "BracketLeft" ||
      event.key === "[" ||
      event.key === "{"
    ) {
      return { type: "adjacent_tab", direction: -1 };
    }
    if (
      event.code === "BracketRight" ||
      event.key === "]" ||
      event.key === "}"
    ) {
      return { type: "adjacent_tab", direction: 1 };
    }
    if (matchesLetter(event, "k")) {
      return { type: "editor_command", action: "insert.block_link" };
    }
    if (matchesLetter(event, "s")) {
      return { type: "editor_command", action: "task.schedule" };
    }
    if (matchesLetter(event, "d")) {
      return { type: "editor_command", action: "task.deadline" };
    }
    return null;
  }

  // Plain Cmd (or Ctrl) combinations
  if (meta && !ctrl && !shift && !alt) {
    for (const d of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
      if (matchesDigit(event, d)) {
        return { type: "switch_tab_index", key: d };
      }
    }
  }

  if (matchesLetter(event, "n")) {
    return { type: "new_document" };
  }
  if (matchesLetter(event, "t")) {
    return { type: "new_tab" };
  }
  if (matchesLetter(event, "w")) {
    return { type: "close_tab" };
  }
  if (matchesLetter(event, "o")) {
    return { type: "open_quick_search", mode: "quick-open" };
  }
  if (matchesLetter(event, "k")) {
    return { type: "open_quick_search", mode: "search", toggle: true };
  }
  if (matchesLetter(event, "p")) {
    return { type: "print_pdf" };
  }
  if (matchesLetter(event, "f")) {
    return { type: "editor_command", action: "edit.find" };
  }
  if (matchesLetter(event, "i") && !event.isEditableTarget) {
    return { type: "editor_command", action: "insert.open" };
  }
  if (event.code === "Period" || event.key === ".") {
    return { type: "toggle_focus_mode" };
  }
  if (event.code === "Backslash" || event.key === "\\") {
    return { type: "toggle_sidebar" };
  }
  if (event.code === "BracketLeft" || event.key === "[") {
    return { type: "navigate_back" };
  }
  if (event.code === "BracketRight" || event.key === "]") {
    return { type: "navigate_forward" };
  }
  if (event.code === "Comma" || event.key === ",") {
    return { type: "open_modal", modal: "settings" };
  }

  return null;
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      const cmd = resolveGlobalShortcut({
        key: event.key,
        code: event.code,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing,
        isEditableTarget: isEditableElement(event.target),
      });
      if (!cmd) return;

      event.preventDefault();
      const st = useAppStore.getState();

      if (activeSurface(st).kind === "vault" && ["daily_note_today", "new_folder", "new_document", "open_template_picker", "select_quick_section", "editor_command"].includes(cmd.type)) return;

      switch (cmd.type) {
        case "daily_note_today": {
          openOrCreateDailyNoteForDate(formatIsoDate(new Date()));
          return;
        }
        case "open_template_picker": {
          window.dispatchEvent(
            new CustomEvent("xtcraft:open-modal", {
              detail: { modal: "template-picker" },
            })
          );
          return;
        }
        case "new_folder": {
          if (st.focusMode) st.setFocusMode(false);
          if (!st.isSidebarOpen) st.setSidebarOpen(true);
          window.dispatchEvent(
            new CustomEvent("xtcraft:sidebar-action", {
              detail: { action: "new_folder" },
            })
          );
          return;
        }
        case "new_document": {
          st.createNewDocument();
          return;
        }
        case "new_tab": {
          st.openTab({
            viewMode: "grid",
            docId: null,
            sidebarSection: "all",
          });
          return;
        }
        case "close_tab": {
          st.closeTab();
          return;
        }
        case "reopen_closed_tab": {
          st.reopenClosedTab();
          return;
        }
        case "switch_tab_index": {
          const idx = resolveTabIndexForShortcut(cmd.key, st.tabs.length);
          const targetTab = idx !== null ? st.tabs[idx] : undefined;
          if (targetTab) {
            st.switchTab(targetTab.id);
          }
          return;
        }
        case "adjacent_tab": {
          const nextId = getAdjacentTabId(
            st.tabs,
            st.activeTabId,
            cmd.direction
          );
          if (nextId) {
            st.switchTab(nextId);
          }
          return;
        }
        case "toggle_focus_mode": {
          st.toggleFocusMode();
          return;
        }
        case "toggle_sidebar": {
          if (st.focusMode) {
            st.setFocusMode(false);
            st.setSidebarOpen(true);
          } else {
            st.toggleSidebar();
          }
          return;
        }
        case "toggle_inspector": {
          if (st.focusMode) {
            st.setFocusMode(false);
          }
          st.toggleInspector();
          return;
        }
        case "toggle_theme": {
          st.toggleTheme();
          return;
        }
        case "open_quick_search": {
          if (cmd.toggle && st.isQuickSearchOpen) {
            st.setQuickSearchOpen(false);
            return;
          }
          window.dispatchEvent(
            new CustomEvent("xtcraft:open-quick-search", {
              detail: { mode: cmd.mode },
            })
          );
          st.setQuickSearchOpen(true);
          return;
        }
        case "navigate_back": {
          st.navigateBack();
          return;
        }
        case "navigate_forward": {
          st.navigateForward();
          return;
        }
        case "select_quick_section": {
          st.selectSidebarItem({ kind: "quick", key: cmd.key });
          return;
        }
        case "copy_deeplink": {
          if (!st.activeDocumentId) {
            st.showToast("请先打开文档后再复制 Deeplink");
            return;
          }
          const targetId = st.selectedBlockId ?? st.activeDocumentId;
          const doc = st.documents.find((d) => d.id === st.activeDocumentId);
          const text = cmd.markdown
            ? buildMarkdownDeeplink(doc?.title ?? "Untitled", targetId)
            : buildCraftDeeplink(targetId);
          void copyTextToClipboard(text).then((ok) => {
            st.showToast(
              ok
                ? cmd.markdown
                  ? "已复制 Markdown Deeplink"
                  : "已复制 Deeplink"
                : "复制 Deeplink 失败"
            );
          });
          return;
        }
        case "open_modal": {
          window.dispatchEvent(
            new CustomEvent("xtcraft:open-modal", {
              detail: { modal: cmd.modal },
            })
          );
          return;
        }
        case "print_pdf": {
          if (st.activeDocumentId && st.viewMode !== "document") {
            st.setViewMode("document");
          }
          window.print();
          return;
        }
        case "editor_command": {
          const ev = new CustomEvent("xtcraft:editor-command", {
            detail: { action: cmd.action },
            cancelable: true,
          });
          window.dispatchEvent(ev);
          if (
            cmd.action === "task.schedule_today" &&
            !ev.defaultPrevented &&
            st.activeDocumentId &&
            st.selectedBlockId
          ) {
            const doc = st.documents.find((d) => d.id === st.activeDocumentId);
            const blk = doc?.blocks.find((b) => b.id === st.selectedBlockId);
            if (blk && (blk.type === "todo" || blk.style.listStyle === "todo")) {
              const todayIso = formatIsoDate(new Date());
              st.updateTaskBlock(st.activeDocumentId, st.selectedBlockId, {
                scheduleDate: todayIso,
              });
              st.showToast(`已将待办排期至今天 (${todayIso})`);
            }
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
