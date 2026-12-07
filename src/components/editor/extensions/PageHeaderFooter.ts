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
  type SectionBands,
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
        /** Section the band belongs to (0 = first; see lib/sections). */
        section: {
          default: 0,
          parseHTML: (element: HTMLElement) => Number(element.getAttribute("data-band-section")) || 0,
          renderHTML: (attributes: { section?: number }) =>
            attributes.section ? { "data-band-section": String(attributes.section) } : {},
        },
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

function sectionOf(node: ProseMirrorNode): number {
  return Number(node.attrs.section) || 0;
}

/** Every band variant per section in an editor doc (top level and pages). */
export function bandsFromEditorDoc(doc: ProseMirrorNode): SectionBands {
  const sections: SectionBands = [];
  for (const kind of ["header", "footer"] as const) {
    for (const { node } of findBands(doc, bandNodeType(kind))) {
      const section = sectionOf(node);
      const bands: DocBands = (sections[section] ??= { header: {}, footer: {} });
      const variant = variantOf(node);
      if (!(variant in bands[kind])) {
        bands[kind][variant] = (node.attrs.content as JSONContent | null) ?? {
          type: "doc",
          content: [{ type: "paragraph" }],
        };
      }
    }
  }
  return Array.from(sections, (entry) => entry ?? { header: {}, footer: {} });
}

/** Section settings of each page sheet (null = continues the section). */
export function pageSectionStarts(doc: ProseMirrorNode): (unknown | null)[] {
  const starts: (unknown | null)[] = [];
  doc.forEach((child) => {
    if (child.type.name === "page") starts.push(child.attrs.section ?? null);
  });
  return starts.length > 0 ? starts : [null];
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
    const sections = new Set(
      [...findBands(oldState.doc, type), ...findBands(newState.doc, type)].map((f) => sectionOf(f.node)),
    );
    for (const section of sections) {
      for (const variant of BAND_VARIANTS) {
        const match = (f: Found) => variantOf(f.node) === variant && sectionOf(f.node) === section;
        const doc = tr ? tr.doc : newState.doc;
        const found = findBands(doc, type).filter(match);
        const previous = findBands(oldState.doc, type).filter(match);
        const lost = !allowRemoval && found.length === 0 && previous.length > 0;
        if (!lost && found.length <= 1) continue;

        const attrs = (found[0] ?? previous[0]).node.attrs;
        tr = tr ?? newState.tr;
        for (const { node, pos } of [...found].reverse()) {
          tr.delete(pos, pos + node.nodeSize);
        }
        tr.insert(insertPos(tr.doc, band), newState.schema.nodes[type].create(attrs));
      }
    }
  }
  if (tr) tr.setMeta("addToHistory", false);
  return tr;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageHeaderFooter: {
      /** Set a band variant's content, creating the variant if needed. */
      setBand: (
        band: BandKind,
        variant: BandVariant,
        content: JSONContent,
        section?: number,
      ) => ReturnType;
      /** Remove a band variant (e.g. turn off "different first page"). */
      removeBand: (band: BandKind, variant: BandVariant, section?: number) => ReturnType;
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
        (band, variant, content, section = 0) =>
        ({ state, tr, dispatch }) => {
          const type = bandNodeType(band);
          const existing = findBands(tr.doc, type).find(
            (f) => variantOf(f.node) === variant && sectionOf(f.node) === section,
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
                state.schema.nodes[type].create({ variant, content, section }),
              );
            }
          }
          return true;
        },
      removeBand:
        (band, variant, section = 0) =>
        ({ tr, dispatch }) => {
          const found = findBands(tr.doc, bandNodeType(band)).filter(
            (f) => variantOf(f.node) === variant && sectionOf(f.node) === section,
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
