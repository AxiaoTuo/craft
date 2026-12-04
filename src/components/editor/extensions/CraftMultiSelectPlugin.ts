import { Extension, type Editor } from "@tiptap/core";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  collectOrderedSelectableBlockIds,
  resolveActiveBlockId,
} from "@/lib/editorBridge";

export interface MultiSelectPluginState {
  selectedIds: string[];
  blockSelectedMode: boolean;
}

export const MULTI_SELECT_PLUGIN_KEY = new PluginKey<MultiSelectPluginState>(
  "craftMultiSelect"
);

export function setMultiSelectedBlockIds(
  editor: Editor,
  selectedIds: string[],
  blockSelectedMode?: boolean
): void {
  if (editor.isDestroyed) return;
  const meta: Partial<MultiSelectPluginState> = { selectedIds };
  if (blockSelectedMode !== undefined) {
    meta.blockSelectedMode = blockSelectedMode;
  } else if (selectedIds.length === 0) {
    meta.blockSelectedMode = false;
  }
  editor.view.dispatch(
    editor.state.tr.setMeta(MULTI_SELECT_PLUGIN_KEY, meta)
  );
}

export function getMultiSelectedBlockIds(editor: Editor): string[] {
  if (editor.isDestroyed) return [];
  return MULTI_SELECT_PLUGIN_KEY.getState(editor.state)?.selectedIds ?? [];
}

interface CraftMultiSelectOptions {
  onSelectionChange?: (ids: string[], blockSelectedMode: boolean) => void;
  isBlockSelectedMode?: () => boolean;
}

export const CraftMultiSelectPlugin = Extension.create<CraftMultiSelectOptions>({
  name: "craftMultiSelect",

  addOptions() {
    return {
      onSelectionChange: undefined,
      isBlockSelectedMode: undefined,
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<MultiSelectPluginState>({
        key: MULTI_SELECT_PLUGIN_KEY,
        state: {
          init() {
            return { selectedIds: [], blockSelectedMode: false };
          },
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(MULTI_SELECT_PLUGIN_KEY) as
              | Partial<MultiSelectPluginState>
              | undefined;
            if (
              meta?.selectedIds !== undefined ||
              meta?.blockSelectedMode !== undefined
            ) {
              const nextIds = meta.selectedIds ?? prev.selectedIds;
              return {
                selectedIds: nextIds,
                blockSelectedMode:
                  nextIds.length === 0
                    ? false
                    : meta.blockSelectedMode ?? prev.blockSelectedMode,
              };
            }
            if (!tr.docChanged || prev.selectedIds.length === 0) {
              return prev;
            }
            const available = new Set(
              collectOrderedSelectableBlockIds(newState.doc)
            );
            const filtered = prev.selectedIds.filter((id) => available.has(id));
            return filtered.length === prev.selectedIds.length
              ? prev
              : {
                  selectedIds: filtered,
                  blockSelectedMode:
                    filtered.length > 0 ? prev.blockSelectedMode : false,
                };
          },
        },
        props: {
          decorations(state) {
            const pluginState = MULTI_SELECT_PLUGIN_KEY.getState(state);
            const selectedIds = pluginState?.selectedIds ?? [];
            if (selectedIds.length === 0) return DecorationSet.empty;

            const idSet = new Set(selectedIds);
            const decorations: Decoration[] = [];

            state.doc.descendants((node, pos) => {
              const id = node.attrs?.blockId;
              if (typeof id === "string" && idSet.has(id)) {
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, {
                    class: "craft-block-multiselect",
                    "data-craft-selected-block": "true",
                  })
                );
                return false;
              }
              return true;
            });

            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    const notify = this.options.onSelectionChange;
    const isBlockSelected = (ed: Editor) => {
      const pluginState = MULTI_SELECT_PLUGIN_KEY.getState(ed.state);
      if (pluginState?.blockSelectedMode) return true;
      if (pluginState && pluginState.selectedIds.length > 0) return false;
      return Boolean(this.options.isBlockSelectedMode?.());
    };

    return {
      "Mod-a": ({ editor }) => {
        const { state, view } = editor;
        const { selection } = state;
        const allIds = collectOrderedSelectableBlockIds(state.doc);
        if (allIds.length === 0) return false;

        if (selection instanceof NodeSelection || isBlockSelected(editor)) {
          view.dispatch(
            state.tr.setMeta(MULTI_SELECT_PLUGIN_KEY, {
              selectedIds: allIds,
              blockSelectedMode: false,
            })
          );
          notify?.(allIds, false);
          return true;
        }

        const { $from } = selection;
        const parent = $from.parent;
        if (!parent.isTextblock) return false;

        const blockStart = $from.start();
        const blockEnd = $from.end();
        const alreadySelectedWholeBlock =
          selection.from <= blockStart && selection.to >= blockEnd;

        // 1st Cmd+A inside a non-empty block selects ONLY the current block's text
        if (parent.content.size > 0 && !alreadySelectedWholeBlock) {
          let tr = state.tr.setSelection(
            TextSelection.create(state.doc, blockStart, blockEnd)
          );
          const currentMulti = getMultiSelectedBlockIds(editor);
          if (currentMulti.length > 0) {
            tr = tr.setMeta(MULTI_SELECT_PLUGIN_KEY, {
              selectedIds: [],
              blockSelectedMode: false,
            });
            notify?.([], false);
          }
          view.dispatch(tr);
          return true;
        }

        // 2nd Cmd+A (or on empty block) selects all top-level blocks -> MultiBlockBar
        view.dispatch(
          state.tr.setMeta(MULTI_SELECT_PLUGIN_KEY, {
            selectedIds: allIds,
            blockSelectedMode: false,
          })
        );
        notify?.(allIds, false);
        return true;
      },

      "Shift-ArrowUp": ({ editor }) => {
        const blockMode = isBlockSelected(editor);
        let selectedIds = getMultiSelectedBlockIds(editor);
        if (selectedIds.length === 0) {
          if (!blockMode) return false;
          const activeId = resolveActiveBlockId(editor);
          if (!activeId) return false;
          selectedIds = [activeId];
        }

        const ordered = collectOrderedSelectableBlockIds(editor.state.doc);
        if (ordered.length === 0) return false;
        const indices = selectedIds
          .map((id) => ordered.indexOf(id))
          .filter((idx) => idx >= 0)
          .sort((a, b) => a - b);
        if (indices.length === 0) return false;

        const minIdx = Math.max(0, indices[0]! - 1);
        const maxIdx = indices[indices.length - 1]!;
        const nextIds = ordered.slice(minIdx, maxIdx + 1);
        setMultiSelectedBlockIds(editor, nextIds, blockMode);
        notify?.(nextIds, blockMode);
        return true;
      },

      "Shift-ArrowDown": ({ editor }) => {
        const blockMode = isBlockSelected(editor);
        let selectedIds = getMultiSelectedBlockIds(editor);
        if (selectedIds.length === 0) {
          if (!blockMode) return false;
          const activeId = resolveActiveBlockId(editor);
          if (!activeId) return false;
          selectedIds = [activeId];
        }

        const ordered = collectOrderedSelectableBlockIds(editor.state.doc);
        if (ordered.length === 0) return false;
        const indices = selectedIds
          .map((id) => ordered.indexOf(id))
          .filter((idx) => idx >= 0)
          .sort((a, b) => a - b);
        if (indices.length === 0) return false;

        const minIdx = indices[0]!;
        const maxIdx = Math.min(
          ordered.length - 1,
          indices[indices.length - 1]! + 1
        );
        const nextIds = ordered.slice(minIdx, maxIdx + 1);
        setMultiSelectedBlockIds(editor, nextIds, blockMode);
        notify?.(nextIds, blockMode);
        return true;
      },
    };
  },
});
