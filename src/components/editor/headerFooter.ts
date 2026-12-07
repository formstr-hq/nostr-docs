import { useContext, createElement } from "react";
import {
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

export type PageFieldKind = "page" | "pages";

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
  const { pageIndex, pageCount } = useContext(BandPageContext);
  const kind = node.attrs.kind as PageFieldKind;
  return createElement(
    NodeViewWrapper,
    {
      as: "span",
      "data-page-field": kind,
      title: kind === "page" ? "Page number" : "Page count",
      style: { fontVariantNumeric: "tabular-nums" },
    },
    String(kind === "page" ? pageIndex + 1 : pageCount),
  );
}

/** Page number / page count, filled in per page (and as Word fields). */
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
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-page-field") === "pages" ? "pages" : "page",
        renderHTML: (attributes: { kind: PageFieldKind }) => ({
          "data-page-field": attributes.kind,
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-page-field]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    // Exports replace the placeholder with each page's number.
    return ["span", HTMLAttributes, node.attrs.kind === "pages" ? "##" : "#"];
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
          commands.insertContent({ type: this.name, attrs: { kind } }),
    };
  },
});

/**
 * Schema for header/footer bands: everything the body can hold (text
 * formatting, lists, tables, images, links) plus the three-column row and
 * page fields, without page-level structure (pages, page breaks).
 */
export const headerFooterExtensions: Extensions = [
  StarterKit.configure({ paragraph: false, heading: false, link: false }),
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
  BandRow,
  BandCell,
  PageFieldCommands,
];

/**
 * Render a band to HTML for export, with page fields filled in for one page.
 * Images stay as their export placeholders (the exporter inlines them).
 */
export function bandHtml(
  doc: JSONContent | undefined,
  pageIndex: number,
  pageCount: number,
): string {
  if (!doc) return "";
  let html: string;
  try {
    html = generateHTML(doc, headerFooterExtensions);
  } catch {
    return "";
  }
  return html
    .replace(
      /(<span[^>]*data-page-field="pages"[^>]*>)##(<\/span>)/g,
      `$1${pageCount}$2`,
    )
    .replace(
      /(<span[^>]*data-page-field="page"[^>]*>)#(<\/span>)/g,
      `$1${pageIndex + 1}$2`,
    );
}
