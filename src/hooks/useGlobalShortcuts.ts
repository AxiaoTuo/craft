import { useEffect } from "react";
import { useAppStore } from "@/store/useAppStore";

/**
 * Global native macOS keyboard shortcuts:
 * - Cmd + K         : Toggle Quick Open / Search dialog
 * - Cmd + \         : Smoothly collapse / expand Left Sidebar
 * - Cmd + Shift + L : Toggle Light / Dark appearance
 * - Cmd + [         : Navigate Back in history
 * - Cmd + ]         : Navigate Forward in history
 * - Cmd + Alt + I   : Collapse / expand Right Style Inspector
 * - Cmd + N         : Create a new document preview
 */
export function useGlobalShortcuts(): void {
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const isQuickSearchOpen = useAppStore((s) => s.isQuickSearchOpen);
  const setQuickSearchOpen = useAppStore((s) => s.setQuickSearchOpen);
  const navigateBack = useAppStore((s) => s.navigateBack);
  const navigateForward = useAppStore((s) => s.navigateForward);
  const createNewDocument = useAppStore((s) => s.createNewDocument);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const isMod = event.metaKey || event.ctrlKey;
      if (!isMod) return;

      const keyLower = event.key.toLowerCase();

      // Cmd + Shift + L -> Toggle Light / Dark Theme
      if (event.shiftKey && keyLower === "l") {
        event.preventDefault();
        toggleTheme();
        return;
      }

      // Cmd + \ -> Toggle Left Sidebar
      if (!event.shiftKey && (event.key === "\\" || event.code === "Backslash")) {
        event.preventDefault();
        toggleSidebar();
        return;
      }

      // Cmd + K -> Toggle Quick Open / Search
      if (!event.shiftKey && keyLower === "k") {
        event.preventDefault();
        setQuickSearchOpen(!isQuickSearchOpen);
        return;
      }

      // Cmd + [ -> History Back
      if (!event.shiftKey && event.key === "[") {
        event.preventDefault();
        navigateBack();
        return;
      }

      // Cmd + ] -> History Forward
      if (!event.shiftKey && event.key === "]") {
        event.preventDefault();
        navigateForward();
        return;
      }

      // Cmd + Option + I -> Toggle Right Style Inspector
      if (event.altKey && keyLower === "i") {
        event.preventDefault();
        toggleInspector();
        return;
      }

      // Cmd + N -> Quick Create Document
      if (!event.shiftKey && !event.altKey && keyLower === "n") {
        event.preventDefault();
        createNewDocument();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    createNewDocument,
    isQuickSearchOpen,
    navigateBack,
    navigateForward,
    setQuickSearchOpen,
    toggleInspector,
    toggleSidebar,
    toggleTheme,
  ]);
}
