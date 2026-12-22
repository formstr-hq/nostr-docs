import { Extension, Node, type JSONContent } from "@tiptap/core";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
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
 * Header/footer band nodes. Their content (paragraphs, tables, images, the
 * three-column row, page fields, …) is real child content of the node, so it
 * is part of the document — saved in the same event as the body and merged
 * character by character by live collaboration (Yjs), like the body.
 *
 * The nodes are atoms: the body editor never puts its caret inside them and
 * they render hidden in the body. The page sheets show and edit them through
 * nested band editors bound to the node (see HeaderFooterBand).
 */
function bandNode(name: string, tag: string) {
  return Node.create({
    name,
    group: "block",
    content: "block*",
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
        /**
         * Legacy: band content stored as an attribute (before it became child
         * content). Migrated into children when loaded.
         */
        content: { default: null, rendered: false },
      };
    },

    parseHTML() {
      return [{ tag: `div[${tag}]` }];
    },

    renderHTML({ HTMLAttributes }) {
      return ["div", { ...HTMLAttributes, [tag]: "true", hidden: "hidden" }, 0];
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

/** A band node (and its position) for one band, variant and section. */
export function findBandNode(
  doc: ProseMirrorNode,
  band: BandKind,
  variant: BandVariant,
  section: number,
): Found | null {
  return (
    findBands(doc, bandNodeType(band)).find(
      (f) => variantOf(f.node) === variant && sectionOf(f.node) === section,
    ) ?? null
  );
}

/** A band node's content as a band doc. */
export function bandDocOf(node: ProseMirrorNode): JSONContent {
  const children: JSONContent[] = [];
  node.forEach((child) => children.push(child.toJSON()));
  if (children.length === 0 && node.attrs.content) return node.attrs.content as JSONContent;
  return { type: "doc", content: children.length > 0 ? children : [{ type: "paragraph" }] };
}

/** Every band variant per section in an editor doc (top level and pages). */
export function bandsFromEditorDoc(doc: ProseMirrorNode): SectionBands {
  const sections: SectionBands = [];
  for (const kind of ["header", "footer"] as const) {
    for (const { node } of findBands(doc, bandNodeType(kind))) {
      const section = sectionOf(node);
      const bands: DocBands = (sections[section] ??= { header: {}, footer: {} });
      const variant = variantOf(node);
      if (!(variant in bands[kind])) bands[kind][variant] = bandDocOf(node);
    }
  }
  return Array.from(sections, (entry) => entry ?? { header: {}, footer: {} });
}

/**
 * Section settings of each page (null = continues the section). A sheet whose
 * text runs over several pages (`extraPages[sheet]`, see Pagination) adds a
 * page per extra one, each continuing the section.
 */
export function pageSectionStarts(doc: ProseMirrorNode, extraPages: number[] = []): (unknown | null)[] {
  const starts: (unknown | null)[] = [];
  let sheet = 0;
  doc.forEach((child) => {
    if (child.type.name !== "page") return;
    starts.push(child.attrs.section ?? null);
    for (let extra = extraPages[sheet] ?? 0; extra > 0; extra -= 1) starts.push(null);
    sheet += 1;
  });
  return starts.length > 0 ? starts : [null];
}

/** Number of pages (1 when the doc is not split into pages). */
export function pageCountOf(doc: ProseMirrorNode, extraPages: number[] = []): number {
  let pages = 0;
  doc.forEach((child) => {
    if (child.type.name === "page") pages += 1;
  });
  return Math.max(1, pages + extraPages.reduce((sum, extra) => sum + extra, 0));
}

/** Child nodes for band content (a band doc), in this schema. */
function bandChildren(schema: Schema, content: JSONContent | null | undefined): Fragment {
  const blocks = content?.type === "doc" ? content.content : undefined;
  const nodes: ProseMirrorNode[] = [];
  for (const block of blocks && blocks.length > 0 ? blocks : [{ type: "paragraph" }]) {
    try {
      nodes.push(schema.nodeFromJSON(block));
    } catch {
      // A block this schema can't hold is dropped, not the whole band.
    }
  }
  return Fragment.from(nodes.length > 0 ? nodes : [schema.nodes.paragraph.create()]);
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
 * Keep exactly one node per band variant and section: restore one an edit
 * removed by accident (select-all + delete, backspace into it) and drop
 * duplicates (copy/paste), keeping its content.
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

        const keep = (found[0] ?? previous[0]).node;
        tr = tr ?? newState.tr;
        for (const { node, pos } of [...found].reverse()) {
          tr.delete(pos, pos + node.nodeSize);
        }
        tr.insert(insertPos(tr.doc, band), keep.type.create(keep.attrs, keep.content));
      }
    }
  }
  if (tr) tr.setMeta("addToHistory", false);
  return tr;
}

/** Move legacy attribute content (bands saved before) into child nodes. */
function migrateLegacyBands(state: EditorState): Transaction | null {
  let tr: Transaction | null = null;
  for (const type of [PAGE_HEADER, PAGE_FOOTER]) {
    const legacy = findBands(state.doc, type).filter(
      (f) => f.node.attrs.content && f.node.childCount === 0,
    );
    for (const { node, pos } of legacy.reverse()) {
      tr = tr ?? state.tr;
      const replacement = node.type.create(
        { ...node.attrs, content: null },
        bandChildren(state.schema, node.attrs.content as JSONContent),
      );
      tr.replaceWith(pos, pos + node.nodeSize, replacement);
    }
  }
  if (tr) tr.setMeta("addToHistory", false);
  return tr;
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageHeaderFooter: {
      /** Replace a band variant's content, creating the variant if needed. */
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
          const existing = findBandNode(tr.doc, band, variant, section);
          const children = bandChildren(state.schema, content);
          if (dispatch) {
            if (existing) {
              tr.replaceWith(existing.pos + 1, existing.pos + existing.node.nodeSize - 1, children);
            } else {
              tr.insert(
                insertPos(tr.doc, band),
                state.schema.nodes[type].create({ variant, section }, children),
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
          // Legacy attribute content becomes child content (also on load).
          const migrated = migrateLegacyBands(newState);
          if (migrated) return migrated;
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
