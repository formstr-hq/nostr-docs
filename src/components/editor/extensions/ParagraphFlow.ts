import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  FLOW_HTML,
  FLOW_RULES,
  defaultFlow,
  flowFromHtml,
  flowToHtml,
  paragraphFlow,
  type FlowRule,
  type ParagraphFlow,
} from "../../../lib/pageFlow";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    paragraphFlow: {
      /** Turns one page-break setting on or off for every paragraph and heading in the selection. */
      setParagraphFlow: (rule: FlowRule, value: boolean) => ReturnType;
    };
  }
}

const TYPES = ["paragraph", "heading"];

/** The paragraphs and headings the selection touches (the one the cursor is in, at least). */
function selectedBlocks(state: EditorState): { node: ProseMirrorNode; pos: number }[] {
  const blocks: { node: ProseMirrorNode; pos: number }[] = [];
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (TYPES.includes(node.type.name)) {
      blocks.push({ node, pos });
      return false;
    }
    return true;
  });
  return blocks;
}

/** The settings of the paragraph the selection starts in, or null outside one. */
export function selectionFlow(state: EditorState): ParagraphFlow | null {
  const first = selectedBlocks(state)[0]?.node;
  return first ? paragraphFlow(first.attrs, first.type.name === "heading") : null;
}

/**
 * Where a page may break around a paragraph or heading: keep with next, keep
 * lines together, page break before and widow control (see lib/pageFlow).
 * Each is stored only where it differs from the default; Enter carries them to
 * the new paragraph, as in Word, except "page break before".
 */
export const ParagraphFlowExtension = Extension.create({
  name: "paragraphFlow",

  addGlobalAttributes() {
    return [
      {
        types: TYPES,
        attributes: Object.fromEntries(
          FLOW_RULES.map((rule) => [
            rule,
            {
              default: null,
              keepOnSplit: rule !== "pageBreakBefore",
              parseHTML: (element: HTMLElement) => flowFromHtml(element.getAttribute(FLOW_HTML[rule])),
              renderHTML: (attributes: Record<string, unknown>) => {
                const value = flowToHtml(attributes[rule]);
                return value ? { [FLOW_HTML[rule]]: value } : {};
              },
            },
          ]),
        ),
      },
    ];
  },

  addCommands() {
    return {
      setParagraphFlow:
        (rule, value) =>
        ({ state, tr, dispatch }) => {
          const blocks = selectedBlocks(state);
          if (blocks.length === 0) return false;
          if (dispatch) {
            for (const { node, pos } of blocks) {
              const stored = value === defaultFlow(node.type.name === "heading")[rule] ? null : value;
              if (node.attrs[rule] !== stored) tr.setNodeAttribute(pos, rule, stored);
            }
          }
          return true;
        },
    };
  },
});
