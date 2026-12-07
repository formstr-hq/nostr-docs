import type { JSONContent } from "@tiptap/core";
import { HEADER_FOOTER_SLOTS, type PageHeaderFooter } from "./docLayout";

/**
 * Running headers and footers are document content. Each one is a small rich
 * document ("band") stored on a `pageHeader` / `pageFooter` atom node in the
 * ProseMirror doc, so it is saved in the same encrypted event as the body and
 * syncs through live collaboration.
 *
 * A band can hold anything the body can (paragraphs, lists, tables, images,
 * links), plus a three-column `bandRow` for left/center/right layouts and
 * `pageField` page-number fields. Like Word, a header can have variants: the
 * default band, a different first page, and different even pages.
 *
 * `PageLayout.header/footer` (plain-text slots) is only a legacy/template
 * input: it is shown as a default band and moved into the document on save.
 */
export const PAGE_HEADER = "pageHeader";
export const PAGE_FOOTER = "pageFooter";

export type BandKind = "header" | "footer";
export type BandVariant = "default" | "first" | "even";
export const BAND_VARIANTS: BandVariant[] = ["default", "first", "even"];

/** The variants of one band that exist in a document. */
export type BandSet = Partial<Record<BandVariant, JSONContent>>;
export type DocBands = Record<BandKind, BandSet>;

export function bandNodeType(band: BandKind): string {
  return band === "header" ? PAGE_HEADER : PAGE_FOOTER;
}

/** An empty band: one three-column row, ready for left/center/right text. */
export function emptyBandDoc(): JSONContent {
  return bandDocFromSlots({});
}

function cell(content: JSONContent | undefined): JSONContent {
  const blocks = content?.type === "doc" ? content.content : undefined;
  return {
    type: "bandCell",
    content: blocks && blocks.length > 0 ? blocks : [{ type: "paragraph" }],
  };
}

/** A band with one left/center/right row (templates, simple imports). */
export function bandDocFromSlots(slots: PageHeaderFooter): JSONContent {
  return {
    type: "doc",
    content: [
      {
        type: "bandRow",
        content: HEADER_FOOTER_SLOTS.map((key) => cell(slots[key])),
      },
    ],
  };
}

/**
 * The band shown on a page (0-based index), following Word: a "first" variant
 * applies to the first page, an "even" variant to even pages, and the default
 * band everywhere else. An enabled-but-empty variant still applies (a blank
 * first-page header is a common choice).
 */
export function bandForPage(
  set: BandSet | undefined,
  pageIndex: number,
): { variant: BandVariant; doc: JSONContent | undefined } {
  if (pageIndex === 0 && set && "first" in set) {
    return { variant: "first", doc: set.first };
  }
  if (pageIndex % 2 === 1 && set && "even" in set) {
    return { variant: "even", doc: set.even };
  }
  return { variant: "default", doc: set?.default };
}

/** Whether a band has visible content (text, images, fields, tables...). */
export function bandHasContent(doc: JSONContent | undefined): boolean {
  if (!doc) return false;
  const visit = (node: JSONContent): boolean => {
    if (node.type === "text") return !!node.text?.trim();
    if (
      node.type === "doc" ||
      node.type === "paragraph" ||
      node.type === "heading" ||
      node.type === "bandRow" ||
      node.type === "bandCell" ||
      node.type === "hardBreak"
    ) {
      return (node.content ?? []).some(visit);
    }
    return true;
  };
  return visit(doc);
}

/** Plain text of a band, cells separated by tabs (search, previews, tests). */
export function bandText(doc: JSONContent | undefined): string {
  if (!doc) return "";
  if (doc.type === "text") return doc.text ?? "";
  if (doc.type === "pageField") return "#";
  if (doc.type === "hardBreak") return "\n";
  const parts = (doc.content ?? []).map(bandText);
  if (doc.type === "bandRow") return parts.join("\t");
  if (doc.type === "doc" || doc.type === "bandCell") return parts.join("\n");
  return parts.join("");
}
