import type { Document, Element } from "@xmldom/xmldom";
import type { ThemeFonts } from "./theme";
import type { Numbering } from "./numbering";
import type { WordStyles } from "./paragraphStyles";
import type { WordBreakRules } from "./styles";
import {
  W_NS,
  XML_NS,
  firstElement,
  innerXml,
  isElement,
  outerXml,
  parseFragment,
  parseXml,
  prologOf,
  serializeXml,
  wAttr,
  withProlog,
} from "./xml";

export interface OoxmlRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  styleId?: string;
  /** Original run properties, preserved verbatim for dirty paragraphs. */
  rPrXml?: string;
  /** Web address, for text inside a link. */
  href?: string;
  /** The link's own attributes (its relationship id), for an existing link. */
  linkAttrs?: string;
  /** The field instruction of a link Word wrote as a HYPERLINK field. */
  fieldInstr?: string;
  /**
   * A run the editor shows as one inline object (a footnote reference),
   * written back exactly as Word wrote it. Its `text` is INLINE_OBJECT.
   */
  rawXml?: string;
}

/** The one character an inline object stands for in a paragraph's text. */
export const INLINE_OBJECT = "\uFFFC";

/** Run content the editor shows as an inline object. */
const NOTE_REFERENCES = new Set(["footnoteReference", "endnoteReference"]);

/** Whether a run holds a page or column break. */
function hasHardBreak(run: Element): boolean {
  for (let i = 0; i < run.childNodes.length; i += 1) {
    const child = run.childNodes.item(i);
    if (child && isElement(child) && child.localName === "br" && ["page", "column"].includes(wAttr(child, "type") ?? "")) {
      return true;
    }
  }
  return false;
}

/**
 * A run with a page or column break, split around it: its text parts as
 * runs with the same properties, each break as an inline object (written
 * back as a run of its own, which Word reads the same). Null when a part
 * isn't something the editor reads.
 */
function splitBreakRun(run: Element): OoxmlRun[] | null {
  const doc = run.ownerDocument;
  if (!doc) return null;
  const rPr = firstElement(run, "rPr");
  const runs: OoxmlRun[] = [];
  let part: Element | null = null;
  const flush = () => {
    if (!part) return true;
    const parsed = parseRun(part);
    part = null;
    if (!parsed) return false;
    if (parsed.text) runs.push(parsed);
    return true;
  };
  const newRun = () => {
    const element = doc.createElementNS(W_NS, "w:r");
    if (rPr) element.appendChild(rPr.cloneNode(true));
    return element;
  };
  for (let i = 0; i < run.childNodes.length; i += 1) {
    const child = run.childNodes.item(i);
    if (!child || !isElement(child) || child.localName === "rPr") continue;
    if (child.localName === "br" && ["page", "column"].includes(wAttr(child, "type") ?? "")) {
      if (!flush()) return null;
      const element = newRun();
      element.appendChild(child.cloneNode(true));
      runs.push({
        text: INLINE_OBJECT,
        rawXml: outerXml(element),
        ...(rPr ? { rPrXml: innerXml(rPr) } : {}),
      });
      continue;
    }
    part ??= newRun();
    part.appendChild(child.cloneNode(true));
  }
  return flush() ? runs : null;
}

/** A run holding only a footnote or endnote reference (and its properties). */
function noteReferenceRun(run: Element): boolean {
  let reference = false;
  for (let i = 0; i < run.childNodes.length; i += 1) {
    const child = run.childNodes.item(i);
    if (!child || !isElement(child) || child.localName === "rPr") continue;
    if (reference || !child.localName || !NOTE_REFERENCES.has(child.localName)) return false;
    reference = true;
  }
  return reference;
}

export interface OoxmlParagraph {
  kind: "paragraph";
  /** Exact source XML. Re-emitted unchanged while the paragraph is not dirty. */
  originalXml: string;
  pPrXml?: string;
  runs: OoxmlRun[];
  /** Word paragraph style id (Title, Heading1, …). */
  styleId?: string;
  /** True when the paragraph carries Word list numbering. */
  numbered?: boolean;
  /**
   * The list Word shows it in, from its own numbering or its style's (set by
   * applyListNumbering): which list and level, numbers or bullets, the level's
   * first number, and whether only the style puts it there.
   */
  list?: { numId: string; ilvl: number; ordered: boolean; start: number; viaStyle: boolean; indent: number };
  /** Bookmarks in the paragraph, kept (around its text) when it is rewritten. */
  bookmarkStarts?: string;
  bookmarkEnds?: string;
  /** Invisible body-level markers (bookmarks, comment ranges, …) just before it. */
  leadingXml?: string;
  dirty: boolean;
}

export interface OoxmlTableCell {
  tcPrXml?: string;
  paragraphs: OoxmlParagraph[];
  /** Horizontal merge (w:gridSpan). Vertical merges stay raw for now. */
  colspan?: number;
}

export interface OoxmlTableRow {
  trPrXml?: string;
  cells: OoxmlTableCell[];
}

export interface OoxmlTable {
  kind: "table";
  /** Exact source XML. Re-emitted unchanged while the table is not dirty. */
  originalXml: string;
  tblPrXml?: string;
  tblGridXml?: string;
  rows: OoxmlTableRow[];
  /** Invisible body-level markers (bookmarks, comment ranges, …) just before it. */
  leadingXml?: string;
  dirty: boolean;
}

export interface OoxmlRawBlock {
  kind: "raw";
  xml: string;
}

export interface OoxmlImageBlock {
  kind: "image";
  /** Renderable data URL extracted from the package. */
  src: string;
  width?: number;
  height?: number;
  /** Original drawing XML, re-emitted on export. */
  xml: string;
}

export type OoxmlBlock =
  | OoxmlParagraph
  | OoxmlTable
  | OoxmlImageBlock
  | OoxmlRawBlock;

export interface OoxmlDocument {
  /** Source document DOM; root/body namespaces and attributes are preserved. */
  doc: Document;
  body: Element;
  blocks: OoxmlBlock[];
  /** Final body-level section properties, re-emitted after the blocks. */
  sectPrXml?: string;
  /** Invisible markers after the last block, re-emitted before `sectPrXml`. */
  tailXml?: string;
  /** The text before the root element, kept byte for byte. */
  prolog?: string;
  /** The theme's fonts, for runs that name one (set by the caller from the package). */
  themeFonts?: ThemeFonts;
  /** The document's styles and lists (set by the caller from the package). */
  wordStyles?: WordStyles;
  numbering?: Numbering;
  /** Each paragraph style's page-break rules ("" for the default style; see styleBreakRules). */
  breakRules?: Record<string, WordBreakRules>;
}

/**
 * Body-level elements that mark a position or range and show nothing. Word
 * draws none of them, so they never become blocks of their own: they travel
 * with the next block and are written back in place.
 */
const BODY_MARKERS = new Set([
  "bookmarkStart",
  "bookmarkEnd",
  "commentRangeStart",
  "commentRangeEnd",
  "permStart",
  "permEnd",
  "proofErr",
  "moveFromRangeStart",
  "moveFromRangeEnd",
  "moveToRangeStart",
  "moveToRangeEnd",
  "customXmlInsRangeStart",
  "customXmlInsRangeEnd",
  "customXmlDelRangeStart",
  "customXmlDelRangeEnd",
  "customXmlMoveFromRangeStart",
  "customXmlMoveFromRangeEnd",
  "customXmlMoveToRangeStart",
  "customXmlMoveToRangeEnd",
]);

const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const RUN_CHILDREN = new Set([
  "rPr",
  "t",
  "br",
  "tab",
  "cr",
  // Where Word last broke the page: a hint it recomputes.
  "lastRenderedPageBreak",
]);

function boolProp(element: Element | null): boolean {
  if (!element) return false;
  const value = wAttr(element, "val");
  return value !== "0" && value !== "false" && value !== "off";
}

function parseRun(run: Element): OoxmlRun | null {
  const rPr = firstElement(run, "rPr");
  let text = "";
  for (let i = 0; i < run.childNodes.length; i += 1) {
    const child = run.childNodes.item(i);
    if (!child || !isElement(child)) continue;
    const localName = child.localName;
    if (!localName || !RUN_CHILDREN.has(localName)) return null;
    switch (localName) {
      case "t":
        text += child.textContent ?? "";
        break;
      case "br":
        // A page or column break is not a line break: the paragraph stays as it is.
        if (["page", "column"].includes(wAttr(child, "type") ?? "")) return null;
        text += "\n";
        break;
      case "cr":
        text += "\n";
        break;
      case "tab":
        text += "\t";
        break;
      default:
        break;
    }
  }

  const colorEl = rPr ? firstElement(rPr, "color") : null;
  const styleEl = rPr ? firstElement(rPr, "rStyle") : null;
  const color = colorEl ? wAttr(colorEl, "val") : null;

  return {
    text,
    bold: rPr ? boolProp(firstElement(rPr, "b")) : undefined,
    italic: rPr ? boolProp(firstElement(rPr, "i")) : undefined,
    underline: rPr
      ? (() => {
          const u = firstElement(rPr, "u");
          if (!u) return undefined;
          const value = wAttr(u, "val");
          return value !== "none";
        })()
      : undefined,
    color: color && /^[0-9a-f]{6}$/i.test(color) ? color : undefined,
    styleId: styleEl ? wAttr(styleEl, "val") ?? undefined : undefined,
    rPrXml: rPr ? innerXml(rPr) : undefined,
  };
}

/** Runs of a simple external link, or null for anything else (anchors, nested fields). */
function parseHyperlink(link: Element, links?: Map<string, string>): OoxmlRun[] | null {
  const id = link.getAttribute("r:id");
  const href = id ? links?.get(id) : undefined;
  if (!href || !/^(https?|mailto):/i.test(href)) return null;
  let linkAttrs = "";
  for (let i = 0; i < link.attributes.length; i += 1) {
    const attr = link.attributes.item(i);
    if (attr && !attr.name.startsWith("xmlns")) {
      linkAttrs += ` ${attr.name}="${attr.value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`;
    }
  }
  const runs: OoxmlRun[] = [];
  for (let i = 0; i < link.childNodes.length; i += 1) {
    const child = link.childNodes.item(i);
    if (!child || !isElement(child) || child.localName === "proofErr") continue;
    if (child.localName !== "r") return null;
    const run = parseRun(child);
    if (!run) return null;
    if (run.text) runs.push({ ...run, href, linkAttrs });
  }
  return runs;
}

/** The web address of a HYPERLINK field instruction, or null for any other field. */
export function hyperlinkFieldHref(instr: string): string | null {
  return /^\s*HYPERLINK\s+"((?:https?|mailto):[^"]+)"(?:\s+\\[a-z](?:\s+"[^"]*")?)*\s*$/i.exec(instr)?.[1] ?? null;
}

/**
 * What a run is to a complex field (begin … instruction … separate … result
 * … end), when its only content is field characters or instruction text.
 */
function fieldPart(run: Element): { char?: string; instr?: string } | null {
  let char: string | undefined;
  let instr: string | undefined;
  let other = false;
  for (let i = 0; i < run.childNodes.length; i += 1) {
    const child = run.childNodes.item(i);
    if (!child || !isElement(child) || child.localName === "rPr") continue;
    if (child.localName === "fldChar" && char === undefined) char = wAttr(child, "fldCharType") ?? "";
    else if (child.localName === "instrText") instr = (instr ?? "") + (child.textContent ?? "");
    else other = true;
  }
  if (char === undefined && instr === undefined) return null;
  // A run that mixes field parts with text isn't read; nor is a field part of other kinds.
  return other || (char !== undefined && instr !== undefined) ? { char: "unknown" } : { char, instr };
}

function parseParagraph(
  paragraph: Element,
  links?: Map<string, string>,
): OoxmlParagraph | null {
  const pPr = firstElement(paragraph, "pPr");
  const runs: OoxmlRun[] = [];
  let bookmarkStarts = "";
  let bookmarkEnds = "";
  // A HYPERLINK field being read: its instruction, then (after "separate") its shown text.
  let field: { instr: string; result: boolean } | null = null;

  for (let i = 0; i < paragraph.childNodes.length; i += 1) {
    const child = paragraph.childNodes.item(i);
    if (!child || !isElement(child)) continue;
    // Spelling marks are recomputed by Word; unedited paragraphs keep them anyway.
    if (child.localName === "pPr" || child.localName === "proofErr") continue;
    if (child.localName === "r") {
      const part = fieldPart(child);
      if (part) {
        if (part.char === "begin" && !field) field = { instr: "", result: false };
        else if (part.instr !== undefined && field && !field.result) field.instr += part.instr;
        else if (part.char === "separate" && field && !field.result) {
          if (!hyperlinkFieldHref(field.instr)) return null;
          field.result = true;
        } else if (part.char === "end" && field?.result) field = null;
        // Other fields, nested ones and fields without a shown text stay as Word wrote them.
        else return null;
        continue;
      }
      if (field && !field.result) {
        // Between begin and separate only empty runs may sit.
        const run = parseRun(child);
        if (!run || run.text) return null;
        continue;
      }
      if (field) {
        const run = parseRun(child);
        if (!run) return null;
        const href = hyperlinkFieldHref(field.instr)!;
        if (run.text) runs.push({ ...run, href, fieldInstr: field.instr });
        continue;
      }
    } else if (field) {
      // A field that runs into a link, a bookmark or anything else stays as it is.
      return null;
    }
    if (child.localName === "bookmarkStart") {
      bookmarkStarts += outerXml(child);
      continue;
    }
    if (child.localName === "bookmarkEnd") {
      bookmarkEnds += outerXml(child);
      continue;
    }
    if (child.localName === "hyperlink") {
      const linked = parseHyperlink(child, links);
      if (!linked) return null;
      runs.push(...linked);
      continue;
    }
    if (child.localName === "fldSimple") {
      const instr = wAttr(child, "instr") ?? "";
      const href = hyperlinkFieldHref(instr);
      if (!href) return null;
      for (let j = 0; j < child.childNodes.length; j += 1) {
        const inner = child.childNodes.item(j);
        if (!inner || !isElement(inner)) continue;
        const run = inner.localName === "r" ? parseRun(inner) : null;
        if (!run) return null;
        if (run.text) runs.push({ ...run, href, fieldInstr: instr });
      }
      continue;
    }
    if (child.localName !== "r") return null;
    if (noteReferenceRun(child)) {
      const rPr = firstElement(child, "rPr");
      runs.push({
        text: INLINE_OBJECT,
        rawXml: outerXml(child),
        ...(rPr ? { rPrXml: innerXml(rPr) } : {}),
      });
      continue;
    }
    if (hasHardBreak(child)) {
      const parts = splitBreakRun(child);
      if (!parts) return null;
      runs.push(...parts);
      continue;
    }
    const run = parseRun(child);
    if (!run) return null;
    if (run.text.length > 0 || run.rPrXml) runs.push(run);
  }
  // A field left open goes on into the next paragraph.
  if (field) return null;
  // A paragraph that only breaks the page stays whole: it is a page break block.
  const isBreak = (run: OoxmlRun) => /<w:br\b/.test(run.rawXml ?? "");
  if (runs.some(isBreak) && runs.every((run) => isBreak(run) || !run.text)) return null;

  return {
    kind: "paragraph",
    originalXml: outerXml(paragraph),
    pPrXml: pPr ? innerXml(pPr) : undefined,
    runs,
    styleId: pPr
      ? (() => {
          const style = firstElement(pPr, "pStyle");
          return style ? wAttr(style, "val") ?? undefined : undefined;
        })()
      : undefined,
    numbered: pPr ? !!firstElement(pPr, "numPr") : false,
    ...(bookmarkStarts ? { bookmarkStarts } : {}),
    ...(bookmarkEnds ? { bookmarkEnds } : {}),
    dirty: false,
  };
}

function parseTableCell(cell: Element, links?: Map<string, string>): OoxmlTableCell | null {
  const tcPr = firstElement(cell, "tcPr");
  // Vertical merges need rowspan-aware stitching; keep them raw for now.
  if (tcPr && firstElement(tcPr, "vMerge")) return null;
  const gridSpan = tcPr ? firstElement(tcPr, "gridSpan") : null;
  const colspan = gridSpan ? Number(wAttr(gridSpan, "val")) : undefined;

  const paragraphs: OoxmlParagraph[] = [];
  for (let i = 0; i < cell.childNodes.length; i += 1) {
    const child = cell.childNodes.item(i);
    if (!child || !isElement(child)) continue;
    if (child.localName === "tcPr") continue;
    if (child.localName !== "p") return null;
    const paragraph = parseParagraph(child, links);
    if (!paragraph) return null;
    paragraphs.push(paragraph);
  }

  return {
    tcPrXml: tcPr ? innerXml(tcPr) : undefined,
    paragraphs,
    colspan: colspan && colspan > 1 ? colspan : undefined,
  };
}

function parseTableRow(row: Element, links?: Map<string, string>): OoxmlTableRow | null {
  const trPr = firstElement(row, "trPr");
  const cells: OoxmlTableCell[] = [];
  for (let i = 0; i < row.childNodes.length; i += 1) {
    const child = row.childNodes.item(i);
    if (!child || !isElement(child)) continue;
    if (child.localName === "trPr") continue;
    if (child.localName !== "tc") return null;
    const cell = parseTableCell(child, links);
    if (!cell) return null;
    cells.push(cell);
  }
  return { trPrXml: trPr ? innerXml(trPr) : undefined, cells };
}

function parseTable(table: Element, links?: Map<string, string>): OoxmlTable | null {
  const tblPr = firstElement(table, "tblPr");
  const tblGrid = firstElement(table, "tblGrid");
  const rows: OoxmlTableRow[] = [];

  for (let i = 0; i < table.childNodes.length; i += 1) {
    const child = table.childNodes.item(i);
    if (!child || !isElement(child)) continue;
    if (child.localName === "tblPr" || child.localName === "tblGrid") continue;
    if (child.localName !== "tr") return null;
    const row = parseTableRow(child, links);
    if (!row) return null;
    rows.push(row);
  }

  return {
    kind: "table",
    originalXml: outerXml(table),
    tblPrXml: tblPr ? innerXml(tblPr) : undefined,
    tblGridXml: tblGrid ? innerXml(tblGrid) : undefined,
    rows,
    dirty: false,
  };
}

/**
 * Parse `word/document.xml` into a body that is either an editable paragraph
 * (only pPr/r children) or an opaque raw block. This is what makes the adapter
 * lossless for constructs we have not modelled yet: tables, drawings,
 * hyperlinks, bookmarks, fields, content controls, etc. survive verbatim.
 */
export function parseDocumentXml(
  xml: string,
  /** Link targets by relationship id; without them, paragraphs with links stay raw. */
  links?: Map<string, string>,
): OoxmlDocument {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (!root) throw new Error("DOCX document.xml has no root element");
  const body = firstElement(root, "body");
  if (!body) throw new Error("DOCX document.xml has no w:body");

  const blocks: OoxmlBlock[] = [];
  let sectPrXml: string | undefined;
  // Markers waiting for the block they come before.
  let markers = "";
  for (let i = 0; i < body.childNodes.length; i += 1) {
    const node = body.childNodes.item(i);
    if (!node || !isElement(node)) continue;
    if (node.localName === "sectPr") {
      sectPrXml = outerXml(node);
      continue;
    }
    if (node.localName && BODY_MARKERS.has(node.localName)) {
      markers += outerXml(node);
      continue;
    }
    const leading = markers ? { leadingXml: markers } : {};
    markers = "";
    if (node.localName === "p") {
      const paragraph = parseParagraph(node, links);
      if (paragraph) {
        blocks.push({ ...paragraph, ...leading });
        continue;
      }
    }
    if (node.localName === "tbl") {
      const table = parseTable(node, links);
      if (table) {
        blocks.push({ ...table, ...leading });
        continue;
      }
    }
    // A raw block is written back from its XML alone, so its markers go in it.
    blocks.push({ kind: "raw", xml: (leading.leadingXml ?? "") + outerXml(node) });
  }

  return {
    doc,
    body,
    blocks,
    sectPrXml,
    ...(markers ? { tailXml: markers } : {}),
    prolog: prologOf(xml),
  };
}

function appendText(doc: Document, run: Element, text: string): void {
  const parts = text.split(/(\n|\t)/);
  for (const part of parts) {
    if (part === "") continue;
    if (part === "\n") {
      run.appendChild(doc.createElementNS(W_NS, "w:br"));
      continue;
    }
    if (part === "\t") {
      run.appendChild(doc.createElementNS(W_NS, "w:tab"));
      continue;
    }
    const t = doc.createElementNS(W_NS, "w:t");
    if (/^\s|\s$/.test(part) || /\s{2,}/.test(part)) {
      t.setAttributeNS(XML_NS, "xml:space", "preserve");
    }
    t.appendChild(doc.createTextNode(part));
    run.appendChild(t);
  }
}

function appendRaw(doc: Document, parent: Element, xml: string): void {
  for (const node of parseFragment(doc, xml)) {
    parent.appendChild(node);
  }
}

function appendRun(doc: Document, paragraph: Element, run: OoxmlRun): void {
  if (run.rawXml) {
    appendRaw(doc, paragraph, run.rawXml);
    return;
  }
  const r = doc.createElementNS(W_NS, "w:r");
  if (run.rPrXml) {
    const rPr = doc.createElementNS(W_NS, "w:rPr");
    appendRaw(doc, rPr, run.rPrXml);
    r.appendChild(rPr);
  }
  appendText(doc, r, run.text);
  paragraph.appendChild(r);
}

function appendParagraph(
  doc: Document,
  body: Element,
  paragraph: OoxmlParagraph,
): void {
  if (paragraph.leadingXml) appendRaw(doc, body, paragraph.leadingXml);
  if (!paragraph.dirty) {
    appendRaw(doc, body, paragraph.originalXml);
    return;
  }

  const p = doc.createElementNS(W_NS, "w:p");
  if (paragraph.pPrXml) {
    const pPr = doc.createElementNS(W_NS, "w:pPr");
    appendRaw(doc, pPr, paragraph.pPrXml);
    p.appendChild(pPr);
  }
  if (paragraph.bookmarkStarts) appendRaw(doc, p, paragraph.bookmarkStarts);
  for (let i = 0; i < paragraph.runs.length; i += 1) {
    const run = paragraph.runs[i];
    if (!run.href) {
      appendRun(doc, p, run);
      continue;
    }
    // Every run of one link goes into one link element. A link Word wrote as a
    // field keeps its whole instruction (its \l anchor, its \o tip, …).
    const instr = run.fieldInstr ?? ` HYPERLINK "${run.href.replace(/"/g, "%22")}" `;
    const link = run.linkAttrs
      ? parseFragment(doc, `<w:hyperlink xmlns:r="${R_NS}"${run.linkAttrs}/>`)[0]
      : parseFragment(
          doc,
          `<w:fldSimple w:instr="${instr.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")}"/>`,
        )[0];
    let end = i;
    while (
      end < paragraph.runs.length &&
      paragraph.runs[end].href === run.href &&
      paragraph.runs[end].linkAttrs === run.linkAttrs &&
      paragraph.runs[end].fieldInstr === run.fieldInstr
    ) {
      appendRun(doc, link as Element, paragraph.runs[end]);
      end += 1;
    }
    p.appendChild(link);
    i = end - 1;
  }
  if (paragraph.bookmarkEnds) appendRaw(doc, p, paragraph.bookmarkEnds);
  body.appendChild(p);
}

function appendTable(doc: Document, body: Element, table: OoxmlTable): void {
  if (table.leadingXml) appendRaw(doc, body, table.leadingXml);
  if (!table.dirty) {
    appendRaw(doc, body, table.originalXml);
    return;
  }

  const tbl = doc.createElementNS(W_NS, "w:tbl");
  if (table.tblPrXml) {
    const tblPr = doc.createElementNS(W_NS, "w:tblPr");
    appendRaw(doc, tblPr, table.tblPrXml);
    tbl.appendChild(tblPr);
  }
  if (table.tblGridXml) {
    const tblGrid = doc.createElementNS(W_NS, "w:tblGrid");
    appendRaw(doc, tblGrid, table.tblGridXml);
    tbl.appendChild(tblGrid);
  }

  for (const row of table.rows) {
    const tr = doc.createElementNS(W_NS, "w:tr");
    if (row.trPrXml) {
      const trPr = doc.createElementNS(W_NS, "w:trPr");
      appendRaw(doc, trPr, row.trPrXml);
      tr.appendChild(trPr);
    }
    for (const cell of row.cells) {
      const tc = doc.createElementNS(W_NS, "w:tc");
      if (cell.tcPrXml) {
        const tcPr = doc.createElementNS(W_NS, "w:tcPr");
        appendRaw(doc, tcPr, cell.tcPrXml);
        tc.appendChild(tcPr);
      }
      for (const paragraph of cell.paragraphs) {
        appendParagraph(doc, tc, paragraph);
      }
      tr.appendChild(tc);
    }
    tbl.appendChild(tr);
  }

  body.appendChild(tbl);
}

/** Serialize the body back into the original document root. */
export function serializeDocumentXml(parsed: OoxmlDocument): string {
  const { doc, body, blocks, sectPrXml, tailXml, prolog } = parsed;
  while (body.firstChild) body.removeChild(body.firstChild);

  for (const block of blocks) {
    if (block.kind === "raw") {
      appendRaw(doc, body, block.xml);
    } else if (block.kind === "image") {
      appendRaw(doc, body, block.xml);
    } else if (block.kind === "table") {
      appendTable(doc, body, block);
    } else {
      appendParagraph(doc, body, block);
    }
  }
  if (tailXml) appendRaw(doc, body, tailXml);
  if (sectPrXml) appendRaw(doc, body, sectPrXml);

  const xml = serializeXml(doc);
  return prolog === undefined ? xml : withProlog(xml, prolog);
}

/** Replace the text of a paragraph, keeping its paragraph/run properties. */
export function setParagraphText(
  paragraph: OoxmlParagraph,
  text: string,
): void {
  if (paragraph.runs.length <= 1) {
    const first = paragraph.runs[0] ?? { text: "" };
    paragraph.runs = [{ ...first, text }];
  } else {
    paragraph.runs = [
      { ...paragraph.runs[0], text },
      ...paragraph.runs.slice(1).map((run) => ({ ...run, text: "" })),
    ];
  }
  paragraph.dirty = true;
}

export function paragraphText(paragraph: OoxmlParagraph): string {
  return paragraph.runs.map((run) => run.text).join("");
}

export function setRunProperty(
  run: OoxmlRun,
  property: "bold" | "italic" | "underline",
  value: boolean,
): void {
  run[property] = value;
  // The serializer currently preserves the original rPr. A dedicated property
  // writer will be added as part of the rich-model mapping.
}
