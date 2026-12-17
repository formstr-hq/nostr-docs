import type { Element } from "@xmldom/xmldom";
import {
  PAGE_SIZES,
  type PageLayout,
  type PageSize,
} from "../docLayout";
import type { OoxmlDocument } from "./body";
import { DocxPackage } from "./package";
import {
  W_NS,
  descendants,
  elements,
  firstElement,
  isElement,
  outerXml,
  parseXml,
  serializeXml,
  setWAttr,
  wAttr,
} from "./xml";

const R_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export interface OoxmlPageMargins {
  topTwips?: number;
  rightTwips?: number;
  bottomTwips?: number;
  leftTwips?: number;
  headerTwips?: number;
  footerTwips?: number;
  gutterTwips?: number;
}

export interface OoxmlHeaderFooterRef {
  type: string;
  relationshipId: string;
}

export interface OoxmlSection {
  sectPrXml?: string;
  widthTwips?: number;
  heightTwips?: number;
  orientation?: "portrait" | "landscape";
  margins?: OoxmlPageMargins;
  headers: OoxmlHeaderFooterRef[];
  footers: OoxmlHeaderFooterRef[];
}

export interface OoxmlHeaderFooterPart {
  kind: "header" | "footer";
  partName: string;
  /** Plain-text projection used by the current PageLayout model. */
  text: string;
  /** Paragraph-level projection for left/right header slots. */
  paragraphs: string[];
  /** Raw part XML, preserved for writing back. */
  rawXml: string;
}

export interface OoxmlPageSetup {
  section: OoxmlSection | null;
  headers: OoxmlHeaderFooterPart[];
  footers: OoxmlHeaderFooterPart[];
}

interface Relationship {
  id: string;
  target: string;
  type: string;
}

function relationshipId(element: Element): string {
  return (
    element.getAttributeNS(R_NS, "id") ??
    element.getAttribute("r:id") ??
    ""
  );
}

function numberAttr(element: Element | null, name: string): number | undefined {
  if (!element) return undefined;
  const value = wAttr(element, name);
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseRelationships(xml: string): Relationship[] {
  if (!xml.trim()) return [];
  const doc = parseXml(xml);
  const root = doc.documentElement;
  if (!root) return [];
  return descendants(root, "Relationship", null).map((element) => ({
    id: element.getAttribute("Id") ?? "",
    target: element.getAttribute("Target") ?? "",
    type: element.getAttribute("Type") ?? "",
  }));
}

function parseSection(documentXml: string): OoxmlSection | null {
  const doc = parseXml(documentXml);
  const root = doc.documentElement;
  if (!root) return null;
  const body = firstElement(root, "body");
  if (!body) return null;
  const sectPr = elements(body, "sectPr").at(-1) ??
    descendants(body, "sectPr").at(-1) ??
    null;
  if (!sectPr) return null;
  return sectionFromElement(sectPr);
}

/**
 * Every section's properties in document order: the sectPr ending each
 * section (in its last paragraph), then the body's final sectPr.
 */
export function allSectionElements(documentXml: string): Element[] {
  const root = parseXml(documentXml).documentElement;
  const body = root ? firstElement(root, "body") : null;
  if (!body) return [];
  const inParagraphs = elements(body, "p").flatMap((paragraph) => {
    const pPr = firstElement(paragraph, "pPr");
    const sectPr = pPr ? firstElement(pPr, "sectPr") : null;
    return sectPr ? [sectPr] : [];
  });
  const final = elements(body, "sectPr").at(-1);
  return final ? [...inParagraphs, final] : inParagraphs;
}

/** Page geometry and header/footer references of one sectPr. */
export function sectionFromElement(sectPr: Element): OoxmlSection {
  const pgSz = firstElement(sectPr, "pgSz");
  const pgMar = firstElement(sectPr, "pgMar");
  const headers = elements(sectPr, "headerReference").map((element) => ({
    type: wAttr(element, "type") ?? "default",
    relationshipId: relationshipId(element),
  }));
  const footers = elements(sectPr, "footerReference").map((element) => ({
    type: wAttr(element, "type") ?? "default",
    relationshipId: relationshipId(element),
  }));

  return {
    sectPrXml: outerXml(sectPr),
    widthTwips: numberAttr(pgSz, "w"),
    heightTwips: numberAttr(pgSz, "h"),
    orientation:
      wAttr(pgSz ?? sectPr, "orient") === "landscape"
        ? "landscape"
        : "portrait",
    margins: pgMar
      ? {
          topTwips: numberAttr(pgMar, "top"),
          rightTwips: numberAttr(pgMar, "right"),
          bottomTwips: numberAttr(pgMar, "bottom"),
          leftTwips: numberAttr(pgMar, "left"),
          headerTwips: numberAttr(pgMar, "header"),
          footerTwips: numberAttr(pgMar, "footer"),
          gutterTwips: numberAttr(pgMar, "gutter"),
        }
      : undefined,
    headers,
    footers,
  };
}

function textOf(node: Element): string {
  if (node.localName === "t") return node.textContent ?? "";
  if (node.localName === "br" || node.localName === "cr") return "\n";
  if (node.localName === "tab") return "\t";
  let text = "";
  for (let i = 0; i < node.childNodes.length; i += 1) {
    const child = node.childNodes.item(i);
    if (child && isElement(child)) text += textOf(child);
  }
  return text;
}

function parseHeaderFooterPart(
  kind: "header" | "footer",
  partName: string,
  xml: string,
): OoxmlHeaderFooterPart {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  const paragraphs = root
    ? descendants(root, "p").map((paragraph) => textOf(paragraph).trim())
    : [];
  return {
    kind,
    partName,
    text: paragraphs.filter(Boolean).join(" · "),
    paragraphs: paragraphs.filter(Boolean),
    rawXml: xml,
  };
}

function resolveTarget(target: string): string {
  if (!target) return "";
  if (target.startsWith("/")) return target.slice(1);
  return `word/${target.replace(/^\.\//, "")}`;
}

/** Parse section properties and the resolved header/footer parts. */
export async function parsePageSetup(pkg: DocxPackage): Promise<OoxmlPageSetup> {
  const documentXml = await pkg.text("word/document.xml");
  const section = parseSection(documentXml);
  const relsXml = pkg.hasPart("word/_rels/document.xml.rels")
    ? await pkg.text("word/_rels/document.xml.rels")
    : "";
  const relationships = parseRelationships(relsXml);
  const byId = new Map(relationships.map((rel) => [rel.id, rel]));

  const headers: OoxmlHeaderFooterPart[] = [];
  const footers: OoxmlHeaderFooterPart[] = [];

  for (const ref of section?.headers ?? []) {
    const rel = byId.get(ref.relationshipId);
    if (!rel) continue;
    const partName = resolveTarget(rel.target);
    if (!pkg.hasPart(partName)) continue;
    headers.push(parseHeaderFooterPart("header", partName, await pkg.text(partName)));
  }
  for (const ref of section?.footers ?? []) {
    const rel = byId.get(ref.relationshipId);
    if (!rel) continue;
    const partName = resolveTarget(rel.target);
    if (!pkg.hasPart(partName)) continue;
    footers.push(parseHeaderFooterPart("footer", partName, await pkg.text(partName)));
  }

  return { section, headers, footers };
}

function twipsToInches(value: number | undefined, fallback: number): number {
  if (!value || value <= 0) return fallback;
  return Math.round((value / 1440) * 100) / 100;
}

function pageSizeFor(
  widthTwips: number | undefined,
  heightTwips: number | undefined,
): PageSize {
  if (!widthTwips || !heightTwips) return "A4";
  const short = Math.min(widthTwips, heightTwips);
  const long = Math.max(widthTwips, heightTwips);
  if (short === 12240 && long === 15840) return "Letter";
  if (short === 12240 && long === 20160) return "Legal";
  return "A4";
}

/**
 * Project the OOXML section geometry (page size, orientation, margins) into
 * the app's PageLayout. Headers/footers are imported as document content by
 * ooxml/headerFooter.
 */
export function pageSetupToLayout(
  setup: OoxmlPageSetup,
  base: PageLayout,
): PageLayout {
  const section = setup.section;
  if (!section) return base;
  const width = section.widthTwips;
  const height = section.heightTwips;

  return {
    ...base,
    canvasType: "page",
    pageSize: pageSizeFor(width, height),
    orientation: section.orientation ?? "portrait",
    margins: {
      top: twipsToInches(section.margins?.topTwips, base.margins.top),
      right: twipsToInches(section.margins?.rightTwips, base.margins.right),
      bottom: twipsToInches(section.margins?.bottomTwips, base.margins.bottom),
      left: twipsToInches(section.margins?.leftTwips, base.margins.left),
    },
    // Headers/footers are imported into the document itself (see
    // ooxml/headerFooter); the layout keeps only page geometry.
  };
}

/**
 * Write page size, orientation and margins from PageLayout back into the final
 * `w:sectPr` before export. Only what was changed in the app is written: the
 * layout rounds measurements and knows a few paper sizes, so writing the rest
 * back would alter it (a custom page size would become A4).
 */
export function applyLayoutToSection(
  parsed: OoxmlDocument,
  layout: PageLayout,
): void {
  if (!parsed.sectPrXml) return;
  const doc = parseXml(parsed.sectPrXml);
  const sectPr = doc.documentElement;
  if (!sectPr) return;

  const original = sectionFromElement(sectPr);
  const shown = pageSetupToLayout({ section: original, headers: [], footers: [] }, layout);
  let changed = false;

  if (
    !original.widthTwips ||
    !original.heightTwips ||
    shown.pageSize !== layout.pageSize ||
    shown.orientation !== layout.orientation
  ) {
    changed = true;
    let pgSz = firstElement(sectPr, "pgSz");
    if (!pgSz) {
      pgSz = doc.createElementNS(W_NS, "w:pgSz");
      sectPr.appendChild(pgSz);
    }
    const page = PAGE_SIZES[layout.pageSize] ?? PAGE_SIZES.A4;
    const landscape = layout.orientation === "landscape";
    setWAttr(pgSz, "w", String(Math.round((landscape ? page.heightIn : page.widthIn) * 1440)));
    setWAttr(pgSz, "h", String(Math.round((landscape ? page.widthIn : page.heightIn) * 1440)));
    setWAttr(pgSz, "orient", layout.orientation);
  }

  let pgMar = firstElement(sectPr, "pgMar");
  for (const side of ["top", "right", "bottom", "left"] as const) {
    const known = original.margins?.[`${side}Twips`] !== undefined;
    if (known && shown.margins[side] === layout.margins[side]) continue;
    changed = true;
    if (!pgMar) {
      pgMar = doc.createElementNS(W_NS, "w:pgMar");
      sectPr.appendChild(pgMar);
    }
    setWAttr(pgMar, side, String(Math.round(layout.margins[side] * 1440)));
  }

  if (!changed) return;
  parsed.sectPrXml = serializeXml(sectPr);
}
