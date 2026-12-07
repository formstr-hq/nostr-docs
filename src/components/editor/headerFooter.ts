import { useContext, createElement } from "react";
import {
  Extension,
  Node,
  generateHTML,
  mergeAttributes,
  type Extensions,
  type JSONContent,
} from "@tiptap/core";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle, FontSize } from "@tiptap/extension-text-style";
import { FontFamily } from "@tiptap/extension-font-family";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableCell } from "@tiptap/extension-table-cell";
import { AlignableHeading, AlignableParagraph } from "./extensions/AlignableBlocks";
import { MarkdownColor } from "./extensions/MarkdownColor";
import { Indent } from "./extensions/Indent";
import { EncryptedFileNode } from "./extensions/EncryptedFileNode";
import { OoxmlImage } from "./extensions/OoxmlImage";
import { BandPageContext } from "./bandContext";
import {
  FIELD_LABELS,
  defaultInstruction,
  fieldValue,
  type FieldContext,
  type FieldKind,
} from "../../lib/fields";

export type PageFieldKind = FieldKind;

/** Three cells on one line, aligned left / center / right. */
export const BandCell = Node.create({
  name: "bandCell",
  content: "block+",
  isolating: true,
  parseHTML() {
    return [{ tag: "div[data-band-cell]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-band-cell": "true" }), 0];
  },
});

export const BandRow = Node.create({
  name: "bandRow",
  group: "block",
  content: "bandCell{3}",
  isolating: true,
  parseHTML() {
    return [{ tag: "div[data-band-row]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-band-row": "true" }), 0];
  },
});

function PageFieldView({ node }: NodeViewProps) {
  const context = useContext(BandPageContext);
  const kind = node.attrs.kind as FieldKind;
  const label =
    kind === "other"
      ? `Word field: ${String(node.attrs.instr ?? "").trim()}`
      : FIELD_LABELS[kind];
  return createElement(
    NodeViewWrapper,
    {
      as: "span",
      "data-page-field": kind,
      title: label,
      style: { fontVariantNumeric: "tabular-nums" },
    },
    fieldValue(node.attrs, context) || "\u00a0",
  );
}

/**
 * A document field: page number / count, date, time, title, author (filled
 * in live), or any other Word field (shows its last value). Keeps Word's
 * instruction so DOCX export writes the same field back.
 */
export const PageField = Node.create({
  name: "pageField",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      kind: {
        default: "page",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-page-field") ?? "page",
        renderHTML: (attributes: { kind: PageFieldKind }) => ({
          "data-page-field": attributes.kind,
        }),
      },
      instr: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-instr"),
        renderHTML: (attributes: { instr?: string | null }) =>
          attributes.instr ? { "data-instr": attributes.instr } : {},
      },
      text: {
        default: null,
        rendered: false,
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-page-field]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    // Exports fill `text` with the value for the page being rendered.
    return ["span", HTMLAttributes, String(node.attrs.text ?? "")];
  },

  addNodeView() {
    return ReactNodeViewRenderer(PageFieldView);
  },
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageField: {
      insertPageField: (kind: PageFieldKind) => ReturnType;
    };
  }
}

const PageFieldCommands = PageField.extend({
  addCommands() {
    return {
      insertPageField:
        (kind) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: { kind, instr: defaultInstruction(kind) },
          }),
    };
  },
});

/**
 * Where an imported block came from (original Word XML, properties and a
 * fingerprint), so DOCX export can write unchanged blocks back verbatim and
 * keep the original formatting of edited ones. Never rendered; not copied
 * when a paragraph is split.
 */
const BandSourceAttribute = Extension.create({
  name: "bandSource",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "table", "bandRow", "ooxmlImage", "encryptedFile"],
        attributes: {
          ooxml: { default: null, rendered: false, keepOnSplit: false },
        },
      },
    ];
  },
});

/**
 * Schema for header/footer bands: everything the body can hold (text
 * formatting, lists, tables, images, links) plus the three-column row and
 * page fields, without page-level structure (pages, page breaks).
 */
/**
 * The band-only node types (three-column row, page fields) and the source
 * attribute. The body editor registers them too: band content lives in the
 * body document as real child nodes of the header/footer nodes.
 */
export const bandSchemaExtensions: Extensions = [
  BandRow,
  BandCell,
  PageFieldCommands,
  BandSourceAttribute,
];

export const headerFooterExtensions: Extensions = [
  // No trailing paragraph: a band is exactly its node's content.
  StarterKit.configure({ paragraph: false, heading: false, link: false, trailingNode: false }),
  AlignableParagraph,
  AlignableHeading,
  Link.configure({ openOnClick: false }),
  TextStyle,
  FontFamily,
  FontSize,
  MarkdownColor,
  TextAlign.configure({ types: ["heading", "paragraph"] }),
  Indent,
  Table.configure({ resizable: false }),
  TableRow,
  TableHeader,
  TableCell,
  EncryptedFileNode,
  OoxmlImage,
  ...bandSchemaExtensions,
];

/**
 * Render a band to HTML for export, with page fields filled in for one page.
 * Images stay as their export placeholders (the exporter inlines them).
 */
export function bandHtml(
  doc: JSONContent | undefined,
  context: FieldContext,
  options: { pageCounters?: boolean } = {},
): string {
  if (!doc) return "";
  try {
    return generateHTML(withFieldValues(doc, context, options), headerFooterExtensions);
  } catch {
    return "";
  }
}

/**
 * A band with every field's `text` set to its value in `context`. With
 * `pageCounters`, page number/count are left empty for CSS paged-media
 * counters (print pagination fills them per printed page).
 */
export function withFieldValues(
  doc: JSONContent,
  context: FieldContext,
  options: { pageCounters?: boolean } = {},
): JSONContent {
  const visit = (node: JSONContent): JSONContent => {
    if (node.type === "pageField") {
      const kind = node.attrs?.kind;
      const counter = options.pageCounters && (kind === "page" || kind === "pages");
      return {
        ...node,
        attrs: { ...node.attrs, text: counter ? "" : fieldValue(node.attrs ?? {}, context) },
      };
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node;
  };
  return visit(doc);
}
