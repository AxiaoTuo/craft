import { useCallback, useState } from "react";
import type { BlockStyleConfig } from "@/types/block";

export interface FindReplaceState {
  open: boolean;
  showReplace: boolean;
  query: string;
  replaceText: string;
  caseSensitive: boolean;
  activeIndex: number;
  totalMatches: number;
}

export interface MultiSelectState {
  selectedIds: string[];
  anchorId: string | null;
  blockSelectedMode: boolean;
}

export interface WikiManualTrigger {
  nonce: number;
  initialQuery?: string;
  replaceRange?: { from: number; to: number };
}

const DEFAULT_FIND_STATE: FindReplaceState = {
  open: false,
  showReplace: false,
  query: "",
  replaceText: "",
  caseSensitive: false,
  activeIndex: 0,
  totalMatches: 0,
};

const DEFAULT_MULTI_SELECT: MultiSelectState = {
  selectedIds: [],
  anchorId: null,
  blockSelectedMode: false,
};

export function useEditorUIState() {
  const [findState, setFindState] =
    useState<FindReplaceState>(DEFAULT_FIND_STATE);
  const [multiSelect, setMultiSelect] =
    useState<MultiSelectState>(DEFAULT_MULTI_SELECT);
  const [copiedBlockStyle, setCopiedBlockStyle] =
    useState<Partial<BlockStyleConfig> | null>(null);
  const [wikiManualTrigger, setWikiManualTrigger] =
    useState<WikiManualTrigger | null>(null);

  const openFind = useCallback((initialQuery?: string) => {
    setFindState((prev) => ({
      ...prev,
      open: true,
      showReplace: false,
      query: initialQuery !== undefined ? initialQuery : prev.query,
      activeIndex: 0,
    }));
  }, []);

  const openFindReplace = useCallback((initialQuery?: string) => {
    setFindState((prev) => ({
      ...prev,
      open: true,
      showReplace: true,
      query: initialQuery !== undefined ? initialQuery : prev.query,
      activeIndex: 0,
    }));
  }, []);

  const closeFind = useCallback(() => {
    setFindState((prev) => ({
      ...prev,
      open: false,
      activeIndex: 0,
      totalMatches: 0,
    }));
  }, []);

  const setMultiSelectedIds = useCallback(
    (
      selectedIds: string[],
      anchorId?: string | null,
      blockSelectedMode?: boolean
    ) => {
      setMultiSelect((prev) => ({
        selectedIds,
        anchorId:
          anchorId !== undefined
            ? anchorId
            : selectedIds.length > 0
            ? prev.anchorId ?? selectedIds[0] ?? null
            : null,
        blockSelectedMode:
          blockSelectedMode !== undefined
            ? blockSelectedMode
            : selectedIds.length === 0
            ? false
            : prev.blockSelectedMode,
      }));
    },
    []
  );

  const setBlockSelectedMode = useCallback((active: boolean) => {
    setMultiSelect((prev) => ({
      ...prev,
      blockSelectedMode: active,
    }));
  }, []);

  const clearMultiSelect = useCallback(() => {
    setMultiSelect(DEFAULT_MULTI_SELECT);
  }, []);

  const triggerWikiMenu = useCallback(
    (options?: {
      initialQuery?: string;
      replaceRange?: { from: number; to: number };
    }) => {
      setWikiManualTrigger({
        nonce: Date.now() + Math.random(),
        initialQuery: options?.initialQuery,
        replaceRange: options?.replaceRange,
      });
    },
    []
  );

  const clearWikiManualTrigger = useCallback(() => {
    setWikiManualTrigger(null);
  }, []);

  return {
    findState,
    setFindState,
    openFind,
    openFindReplace,
    closeFind,
    multiSelect,
    setMultiSelectedIds,
    setBlockSelectedMode,
    clearMultiSelect,
    copiedBlockStyle,
    setCopiedBlockStyle,
    wikiManualTrigger,
    triggerWikiMenu,
    clearWikiManualTrigger,
  };
}
