import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { createSearchPulsePlugin } from "@/lib/editorBridge";
import { createBlockId, generateRankBetween } from "@/lib/fractionalRank";

const BLOCK_NODE_TYPES = [
  "paragraph",
  "heading",
  "blockquote",
  "codeBlock",
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "horizontalRule",
  "craftCallout",
  "craftImage",
  "craftCard",
  "craftToggle",
  "craftTable",
  "craftEquation",
  "craftMermaid",
  "craftFile",
  "craftPageBreak",
];

const UNIQUE_BLOCK_ID_KEY = new PluginKey("craftUniqueBlockId");

function peekNextAvailableRank(
  entries: Array<{ rank: string | null }>,
  fromIdx: number
): string | null {
  for (let j = fromIdx; j < entries.length; j += 1) {
    const candidate = entries[j]?.rank;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return null;
}

export const CraftBlockAttributes = Extension.create({
  name: "craftBlockAttributes",

  addGlobalAttributes() {
    return [
      {
        types: BLOCK_NODE_TYPES,
        attributes: {
          blockId: {
            default: null,
            parseHTML: (element) => element.getAttribute("data-block-id"),
            renderHTML: (attributes) => {
              if (!attributes.blockId) return {};
              return { "data-block-id": String(attributes.blockId) };
            },
          },
          rank: {
            default: null,
            parseHTML: (element) => element.getAttribute("data-craft-rank"),
            renderHTML: (attributes) => {
              if (!attributes.rank) return {};
              return { "data-craft-rank": String(attributes.rank) };
            },
          },
          decoration: {
            default: "none",
            parseHTML: (element) =>
              element.getAttribute("data-craft-decoration") ?? "none",
            renderHTML: (attributes) => {
              if (!attributes.decoration || attributes.decoration === "none") {
                return {};
              }
              return {
                "data-craft-decoration": String(attributes.decoration),
              };
            },
          },
          color: {
            default: "default",
            parseHTML: (element) =>
              element.getAttribute("data-craft-color") ?? "default",
            renderHTML: (attributes) => {
              if (!attributes.color || attributes.color === "default") {
                return {};
              }
              return {
                "data-craft-color": String(attributes.color),
              };
            },
          },
          hierarchy: {
            default: "body",
            parseHTML: (element) =>
              element.getAttribute("data-craft-hierarchy") ?? "body",
            renderHTML: (attributes) => {
              if (!attributes.hierarchy || attributes.hierarchy === "body") {
                return {};
              }
              return {
                "data-craft-hierarchy": String(attributes.hierarchy),
              };
            },
          },
        },
      },
      {
        types: ["paragraph", "heading", "blockquote", "craftCallout"],
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element) => {
              const raw = Number(element.getAttribute("data-indent") ?? 0);
              if (!Number.isFinite(raw)) return 0;
              return Math.max(0, Math.min(6, Math.trunc(raw)));
            },
            renderHTML: (attributes) => {
              const val = Number(attributes.indent ?? 0);
              if (!Number.isFinite(val) || val <= 0) return {};
              return {
                "data-indent": String(Math.max(0, Math.min(6, Math.trunc(val)))),
              };
            },
          },
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    const trackedTypes = new Set(BLOCK_NODE_TYPES);
    const listWrapperTypes = new Set(["taskList", "bulletList", "orderedList"]);

    return [
      new Plugin({
        key: UNIQUE_BLOCK_ID_KEY,
        appendTransaction(transactions, _oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) {
            return null;
          }

          const seenIds = new Set<string>();
          const canonicalSlots: Array<{
            pos: number;
            node: PMNode;
            blockId: string;
            needsIdPatch: boolean;
            rank: string | null;
          }> = [];

          let tr = newState.tr;
          let modified = false;

          // Step 1: Ensure every tracked node has a unique `blockId`, and collect canonical block slots in document order
          newState.doc.descendants((node, pos, parent) => {
            if (!trackedTypes.has(node.type.name)) {
              return true;
            }

            const rawId = node.attrs?.blockId;
            let resolvedId: string;
            let needsIdPatch = false;

            if (
              typeof rawId !== "string" ||
              rawId.length === 0 ||
              seenIds.has(rawId)
            ) {
              resolvedId = createBlockId();
              seenIds.add(resolvedId);
              needsIdPatch = true;
            } else {
              resolvedId = rawId;
              seenIds.add(resolvedId);
            }

            const isTopLevelNonList =
              parent === newState.doc && !listWrapperTypes.has(node.type.name);
            const rawIsListItem =
              node.type.name === "taskItem" || node.type.name === "listItem";
            let isTopLevelListItem = false;
            if (rawIsListItem) {
              let insideToggle = false;
              const $p = newState.doc.resolve(pos);
              for (let d = $p.depth; d >= 1; d -= 1) {
                if ($p.node(d).type.name === "craftToggle") {
                  insideToggle = true;
                  break;
                }
              }
              isTopLevelListItem = !insideToggle;
            }

            if (isTopLevelNonList || isTopLevelListItem) {
              const rawRank =
                typeof node.attrs?.rank === "string" &&
                node.attrs.rank.length > 0
                  ? node.attrs.rank
                  : null;
              canonicalSlots.push({
                pos,
                node,
                blockId: resolvedId,
                needsIdPatch,
                // If this node was split/duplicated (`needsIdPatch`), force a fresh midpoint rank
                rank: needsIdPatch ? null : rawRank,
              });
            } else if (needsIdPatch) {
              tr = tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                blockId: resolvedId,
              });
              modified = true;
            }

            return true;
          });

          // Step 2: Assign O(1) Fractional Indexing midpoints ONLY to slots missing or violating monotonic rank
          let prevRank: string | null = null;
          for (let i = 0; i < canonicalSlots.length; i += 1) {
            const slot = canonicalSlots[i];
            if (!slot) continue;

            let nextValid = peekNextAvailableRank(canonicalSlots, i + 1);
            if (
              nextValid !== null &&
              prevRank !== null &&
              nextValid <= prevRank
            ) {
              nextValid = null;
            }

            let resolvedRank = slot.rank;
            let needsRankPatch = false;

            if (
              resolvedRank === null ||
              (prevRank !== null && resolvedRank <= prevRank)
            ) {
              resolvedRank = generateRankBetween(prevRank, nextValid);
              slot.rank = resolvedRank;
              needsRankPatch = true;
            }

            if (slot.needsIdPatch || needsRankPatch) {
              tr = tr.setNodeMarkup(slot.pos, undefined, {
                ...slot.node.attrs,
                blockId: slot.blockId,
                rank: resolvedRank,
              });
              modified = true;
            }

            prevRank = resolvedRank;
          }

          return modified ? tr : null;
        },
      }),
      createSearchPulsePlugin(),
    ];
  },
});
