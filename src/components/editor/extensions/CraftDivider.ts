import { nodeInputRule } from "@tiptap/core";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import type { DividerLineWeight } from "@/types/block";

/**
 * Extended HorizontalRule supporting Craft's 4 divider line weights:
 * - `..-` -> `extralight`
 * - `.--` -> `light`
 * - `---` -> `regular`
 * - `=--` -> `strong`
 */
export const CraftDivider = HorizontalRule.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      lineWeight: {
        default: "regular" satisfies DividerLineWeight,
        parseHTML: (element) =>
          (element.getAttribute("data-line-weight") as DividerLineWeight | null) ??
          "regular",
        renderHTML: (attributes) => ({
          "data-line-weight": String(attributes.lineWeight ?? "regular"),
        }),
      },
    };
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: /^\.\.-$/,
        type: this.type,
        getAttributes: () => ({ lineWeight: "extralight" }),
      }),
      nodeInputRule({
        find: /^\.--$/,
        type: this.type,
        getAttributes: () => ({ lineWeight: "light" }),
      }),
      nodeInputRule({
        find: /^(?:---|___\s|\*\*\*\s)$/,
        type: this.type,
        getAttributes: () => ({ lineWeight: "regular" }),
      }),
      nodeInputRule({
        find: /^=--$/,
        type: this.type,
        getAttributes: () => ({ lineWeight: "strong" }),
      }),
    ];
  },
});
