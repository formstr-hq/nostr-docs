import { Extension, Node, type JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  Plugin,
  PluginKey,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import {
  BAND_VARIANTS,
  PAGE_FOOTER,
  PAGE_HEADER,
  bandNodeType,
  type BandKind,
  type BandVariant,
  type DocBands,
} from "../../../lib/headerFooterDoc";

/**
 * Header/footer band nodes: atoms whose content (a small rich doc) lives in an
 * attribute. They render hidden in the body; the page sheets show and edit them
 * through `setBand`. Being part of the doc means they save in the document
 * event and sync through live collaboration.
 */
function bandNode(name: string, tag: string) {
  return Node.create({
    name,
    group: "block",
    atom: true,
    selectable: false,
    draggable: false,

    addAttributes() {
      return {
        variant: {
          default: "default",
          parseHTML: (element: HTMLElement) =>
            element.getAttribute("data-variant") ?? "default",
          renderHTML: (attributes: { variant: BandVariant }) => ({
            "data-variant": attributes.variant,
          }),
        },
        /** Imported DOCX part + fingerprint, so untouched bands export as-is. */
        source: {
          default: null,
          parseHTML: (element: HTMLElement) => {
            try {
              return JSON.parse(element.getAttribute("data-source") ?? "null");
            } catch {
              return null;
            }
          },
          renderHTML: (attributes: { source?: unknown }) =>
            attributes.source ? { "data-source": JSON.stringify(attributes.source) } : {},
        },
        content: {
          default: null,
          parseHTML: (element: HTMLElement) => {
            try {
              return JSON.parse(element.getAttribute("data-content") ?? "null");
            } catch {
              return null;
            }
          },
          renderHTML: (attributes: { content?: JSONContent | null }) =>
            attributes.content
              ? { "data-content": JSON.stringify(attributes.content) }
              : {},
        },
      };
    },

    parseHTML() {
      return [{ tag: `div[${tag}]` }];
    },

    renderHTML({ HTMLAttributes }) {
      return ["div", { ...HTMLAttributes, [tag]: "true", hidden: "hidden" }];
    },

    addStorage() {
      return {
        markdown: {
          // Page furniture, not part of the Markdown body.
          serialize() {},
        },
      };
    },
  });
}

export const PageHeaderNode = bandNode(PAGE_HEADER, "data-page-header");
export const PageFooterNode = bandNode(PAGE_FOOTER, "data-page-footer");

type Found = { node: ProseMirrorNode; pos: number };

/** Band nodes at the top level or directly inside page containers. */
function findBands(doc: ProseMirrorNode, type: string): Found[] {
  const found: Found[] = [];
  doc.forEach((child, offset) => {
    if (child.type.name === type) found.push({ node: child, pos: offset });
    if (child.type.name === "page") {
      child.forEach((inner, innerOffset) => {
        if (inner.type.name === type) {
          found.push({ node: inner, pos: offset + 1 + innerOffset });
        }
      });
    }
  });
  return found;
}

function variantOf(node: ProseMirrorNode): BandVariant {
  return (node.attrs.variant as BandVariant) ?? "default";
}

/** Every band variant in an editor doc (cheap: top level and pages only). */
export function bandsFromEditorDoc(doc: ProseMirrorNode): DocBands {
  const bands: DocBands = { header: {}, footer: {} };
  for (const kind of ["header", "footer"] as const) {
    for (const { node } of findBands(doc, bandNodeType(kind))) {
      const variant = variantOf(node);
      if (!(variant in bands[kind])) {
        bands[kind][variant] = (node.attrs.content as JSONContent | null) ?? {
          type: "doc",
          content: [{ type: "paragraph" }],
        };
      }
    }
  }
  return bands;
}

/** Number of page sheets (1 when the doc is not split into pages). */
export function pageCountOf(doc: ProseMirrorNode): number {
  let pages = 0;
  doc.forEach((child) => {
    if (child.type.name === "page") pages += 1;
  });
  return Math.max(1, pages);
}

/**
 * Where a new band goes: the start of the first page (or doc) for headers,
 * the end of the last page (or doc) for footers. Only a convention: bands are
 * hidden and read from wherever they are, so placement is never enforced
 * (StarterKit's trailing paragraph may follow the last page).
 */
function insertPos(doc: ProseMirrorNode, band: BandKind): number {
  let firstPage = -1;
  let lastPageEnd = -1;
  doc.forEach((child, offset) => {
    if (child.type.name !== "page") return;
    if (firstPage < 0) firstPage = offset;
    lastPageEnd = offset + child.nodeSize - 1;
  });
  if (band === "header") return firstPage >= 0 ? firstPage + 1 : 0;
  return lastPageEnd >= 0 ? lastPageEnd : doc.content.size;
}

/** Meta that marks a deliberate band removal (so it is not restored). */
const REMOVE_BAND_META = "removeHeaderFooterBand";

/**
 * Keep exactly one node per band variant: restore a variant an edit removed
 * by accident (select-all + delete, backspace into it) and drop duplicates
 * (copy/paste), keeping the content it had.
 */
function keepBands(
  oldState: EditorState,
  newState: EditorState,
  allowRemoval: boolean,
): Transaction | null {
  let tr: Transaction | null = null;
  for (const band of ["header", "footer"] as const) {
    const type = bandNodeType(band);
    for (const variant of BAND_VARIANTS) {
      const doc = tr ? tr.doc : newState.doc;
      const found = findBands(doc, type).filter((f) => variantOf(f.node) === variant);
      const previous = findBands(oldState.doc, type).filter(
        (f) => variantOf(f.node) === variant,
      );
      const lost = !allowRemoval && found.length === 0 && previous.length > 0;
      if (!lost && found.length <= 1) continue;

      const content = (found[0] ?? previous[0]).node.attrs.content ?? null;
      tr = tr ?? newState.tr;
      for (const { node, pos } of [...found].reverse()) {
        tr.delete(pos, pos + node.nodeSize);
      }
      tr.insert(
        insertPos(tr.doc, band),
        newState.schema.nodes[type].create({ variant, content }),
      );
    }
  }
  if (tr) tr.setMeta("addToHistory", false);
  return tr;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageHeaderFooter: {
      /** Set a band variant's content, creating the variant if needed. */
      setBand: (band: BandKind, variant: BandVariant, content: JSONContent) => ReturnType;
      /** Remove a band variant (e.g. turn off "different first page"). */
      removeBand: (band: BandKind, variant: BandVariant) => ReturnType;
    };
  }
}

export const PageHeaderFooter = Extension.create({
  name: "pageHeaderFooterSupport",

  addExtensions() {
    return [PageHeaderNode, PageFooterNode];
  },

  addCommands() {
    return {
      setBand:
        (band, variant, content) =>
        ({ state, tr, dispatch }) => {
          const type = bandNodeType(band);
          const existing = findBands(tr.doc, type).find(
            (f) => variantOf(f.node) === variant,
          );
          if (dispatch) {
            if (existing) {
              tr.setNodeMarkup(existing.pos, undefined, {
                ...existing.node.attrs,
                variant,
                content,
              });
            } else {
              tr.insert(
                insertPos(tr.doc, band),
                state.schema.nodes[type].create({ variant, content }),
              );
            }
          }
          return true;
        },
      removeBand:
        (band, variant) =>
        ({ tr, dispatch }) => {
          const found = findBands(tr.doc, bandNodeType(band)).filter(
            (f) => variantOf(f.node) === variant,
          );
          if (found.length === 0) return false;
          if (dispatch) {
            for (const { node, pos } of [...found].reverse()) {
              tr.delete(pos, pos + node.nodeSize);
            }
            tr.setMeta(REMOVE_BAND_META, true);
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("pageHeaderFooterBands"),
        appendTransaction: (transactions, oldState, newState) => {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          // Remote collab steps are already consistent on the peer that made them.
          if (transactions.some((tr) => tr.getMeta("y-sync$"))) return null;
          // Loading other content (setContent always sets `preventUpdate`) or a
          // deliberate removal legitimately drops bands.
          const allowRemoval = transactions.some(
            (tr) =>
              tr.getMeta("preventUpdate") !== undefined ||
              tr.getMeta(REMOVE_BAND_META),
          );
          return keepBands(oldState, newState, allowRemoval);
        },
      }),
    ];
  },
});
