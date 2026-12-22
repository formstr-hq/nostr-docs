import type { Element } from "@xmldom/xmldom";
import type { JSONContent } from "@tiptap/core";
import type { DocxPackage } from "./package";
import type { OoxmlDocument } from "./body";
import { elements, firstElement, parseXml, serializeXml, wAttr, W_NS } from "./xml";
import { RPR_ORDER, localName, topLevelElements } from "./writer";
import {
  R_NS,
  bandFingerprint,
  readRelationships,
  relsPartFor,
  resolveWordTarget,
  type BandSource,
} from "./headerFooter";
import type { BandKind, BandVariant } from "../headerFooterDoc";
import { defaultInstruction, fieldValue, type FieldKind } from "../fields";
import { anchorXml, type ImageFloat } from "../imageFloat";

/**
 * Write header/footer bands back into a DOCX package.
 *
 * A band whose fingerprint still matches what was imported keeps its original
 * part byte-for-byte. An edited band is regenerated into its original part; a
 * new band (or a newly enabled variant) gets a new part, relationship and
 * section reference. titlePg / evenAndOddHeaders follow the variants present.
 */

export interface BandForExport {
  kind: BandKind;
  variant: BandVariant;
  content: JSONContent;
  source?: BandSource | null;
  /** Section index (default 0). */
  section?: number;
}

export type ImageBytesLoader = (attrs: Record<string, unknown>) => Promise<{
  data: Uint8Array;
  mimeType: string;
  width?: number;
  height?: number;
} | null>;

const REL_TYPES: Record<BandKind, string> = {
  header: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header",
  footer: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer",
};
const CONTENT_TYPES: Record<BandKind, string> = {
  header: "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml",
  footer: "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml",
};
const IMAGE_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const HYPERLINK_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Relationships and media collected while writing one part. */
class PartContext {
  rels: { id: string; type: string; target: string; external?: boolean }[] = [];
  /** Relationship ids already used by the original part (kept on rewrite). */
  readonly existingIds = new Set<string>();
  media: { path: string; data: Uint8Array; ext: string; mimeType: string }[] = [];
  private nextId = 1;
  readonly partName: string;
  readonly textWidthTwips: number;
  readonly loadImage: ImageBytesLoader;
  readonly mediaPrefix: string;
  private drawingIds: { next: number };
  constructor(
    partName: string,
    textWidthTwips: number,
    loadImage: ImageBytesLoader,
    mediaPrefix: string,
    drawingIds: { next: number },
  ) {
    this.partName = partName;
    this.textWidthTwips = textWidthTwips;
    this.loadImage = loadImage;
    this.mediaPrefix = mediaPrefix;
    this.drawingIds = drawingIds;
  }
  rel(type: string, target: string, external = false): string {
    let id = `rIdBand${this.nextId++}`;
    while (this.existingIds.has(id)) id = `rIdBand${this.nextId++}`;
    this.rels.push({ id, type, target, external });
    return id;
  }
  hasRel(id: string): boolean {
    return this.existingIds.has(id) || this.rels.some((rel) => rel.id === id);
  }
  drawingId(): number {
    return this.drawingIds.next++;
  }
}

/** Run properties the band models (anything else in a base rPr is kept). */
const MODELLED_RPR = new Set(["rFonts", "b", "i", "strike", "dstrike", "color", "sz", "szCs", "u"]);

/**
 * w:rPr for a text run: the base run properties of the original paragraph
 * (language, spacing, highlight, …) with the modelled ones taken from marks.
 */
function runProperties(node: JSONContent, baseInner?: string): string {
  const kept = topLevelElements(baseInner ?? "").filter(
    (element) => !MODELLED_RPR.has(localName(element)),
  );
  const modelled = modelledRunProperties(node);
  const all = [...kept, ...topLevelElements(modelled)];
  const rank = (element: string) => {
    const index = RPR_ORDER.indexOf(localName(element));
    return index === -1 ? RPR_ORDER.length - 1 : index;
  };
  const ordered = all
    .map((element, index) => ({ element, index }))
    .sort((a, b) => rank(a.element) - rank(b.element) || a.index - b.index)
    .map(({ element }) => element)
    .join("");
  return ordered ? `<w:rPr>${ordered}</w:rPr>` : "";
}

function modelledRunProperties(node: JSONContent): string {
  const tags: string[] = [];
  let font = "";
  let color = "";
  let halfPoints = 0;
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
  for (const mark of node.marks ?? []) {
    if (mark.type === "bold") bold = true;
    if (mark.type === "italic") italic = true;
    if (mark.type === "underline") underline = true;
    if (mark.type === "strike") strike = true;
    if (mark.type === "textStyle") {
      font = String(mark.attrs?.fontFamily ?? "").split(",")[0].trim().replace(/["']/g, "");
      color = String(mark.attrs?.color ?? "").match(/^#?([0-9a-f]{6})$/i)?.[1] ?? "";
      const size = String(mark.attrs?.fontSize ?? "").match(/^([\d.]+)\s*(pt|px)?$/i);
      if (size) {
        const pt = size[2]?.toLowerCase() === "px" ? (Number(size[1]) * 72) / 96 : Number(size[1]);
        halfPoints = Math.round(pt * 2);
      }
    }
  }
  // CT_RPr order.
  if (font) {
    const value = escapeXml(font);
    tags.push(`<w:rFonts w:ascii="${value}" w:hAnsi="${value}" w:eastAsia="${value}" w:cs="${value}"/>`);
  }
  if (bold) tags.push("<w:b/>");
  if (italic) tags.push("<w:i/>");
  if (strike) tags.push("<w:strike/>");
  if (color) tags.push(`<w:color w:val="${color.toUpperCase()}"/>`);
  if (halfPoints > 0) tags.push(`<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/>`);
  if (underline) tags.push('<w:u w:val="single"/>');
  return tags.join("");
}

function textRun(text: string, rPr: string): string {
  const preserve = /^\s|\s$|\s{2,}/.test(text) ? ' xml:space="preserve"' : "";
  return `<w:r>${rPr}<w:t${preserve}>${escapeXml(text)}</w:t></w:r>`;
}

async function imageRun(node: JSONContent, ctx: PartContext): Promise<string> {
  const attrs = node.attrs ?? {};
  // The original drawing (keeps size, anchor and wrapping) when its image
  // relationship is still part of this part.
  const original = typeof attrs.xml === "string" ? attrs.xml : "";
  const originalRel = /r:embed="([^"]+)"/.exec(original)?.[1];
  if (original && originalRel && ctx.hasRel(originalRel)) return original;
  const loaded = await ctx.loadImage(attrs);
  if (!loaded) return "";
  const ext = loaded.mimeType === "image/jpeg" ? "jpeg" : (loaded.mimeType.split("/")[1] ?? "png").replace("svg+xml", "svg");
  const index = ctx.media.length + 1;
  const path = `word/media/${ctx.mediaPrefix}${index}.${ext}`;
  ctx.media.push({ path, data: loaded.data, ext, mimeType: loaded.mimeType });
  const rid = ctx.rel(IMAGE_REL, path.replace(/^word\//, ""));
  let width = Number(attrs.width) || loaded.width || 120;
  let height =
    Number(attrs.height) ||
    (loaded.width && loaded.height ? Math.round((loaded.height * width) / loaded.width) : Math.round(width / 2));
  // Keep header images within the text width and an inch tall, as on screen.
  const scale = Math.min(1, (ctx.textWidthTwips / 1440) * 96 / width, 96 / height);
  width = Math.round(width * scale);
  height = Math.round(height * scale);
  const cx = width * 9525;
  const cy = height * 9525;
  const id = ctx.drawingId();
  const docPr = `<wp:docPr id="${id}" name="Header image ${id}"/>`;
  const graphic =
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="image${id}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic>`;
  // A floating image is written as an anchored drawing at its position.
  const float = attrs.float as ImageFloat | null | undefined;
  if (float) {
    return `<w:r><w:drawing>${anchorXml(float, cx, cy, docPr, graphic, 251658240 + id)}</w:drawing></w:r>`;
  }
  return (
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/>${docPr}${graphic}</wp:inline></w:drawing></w:r>`
  );
}

async function inlineRuns(
  nodes: JSONContent[] | undefined,
  ctx: PartContext,
  baseRPr?: string,
): Promise<string> {
  let xml = "";
  for (const node of nodes ?? []) {
    if (node.type === "text") {
      const link = node.marks?.find((mark) => mark.type === "link")?.attrs?.href;
      const run = textRun(node.text ?? "", runProperties(node, baseRPr));
      if (typeof link === "string" && /^(https?:|mailto:)/i.test(link)) {
        const rid = ctx.rel(HYPERLINK_REL, link, true);
        xml += `<w:hyperlink r:id="${rid}">${run}</w:hyperlink>`;
      } else {
        xml += run;
      }
    } else if (node.type === "hardBreak") {
      xml += "<w:r><w:br/></w:r>";
    } else if (node.type === "pageField") {
      // The field's own Word instruction, with its current value cached.
      const kind = (node.attrs?.kind ?? "page") as FieldKind;
      const instr = String(node.attrs?.instr || defaultInstruction(kind) || " PAGE ");
      const cached = fieldValue(node.attrs ?? {}, { pageIndex: 0, pageCount: 1 }) || "1";
      xml += `<w:fldSimple w:instr="${escapeXml(instr)}">${textRun(cached, runProperties(node, baseRPr))}</w:fldSimple>`;
    } else if (node.type === "encryptedFile" || node.type === "ooxmlImage") {
      xml += await imageRun(node, ctx);
    }
  }
  return xml;
}

/** CT_PPrBase child order (enough of it to place what we insert). */
const PPR_ORDER = [
  "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl",
  "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens",
  "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN",
  "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing",
  "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment",
  "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange",
];

/**
 * w:pPr: the original paragraph's properties (style, spacing, borders, tab
 * stops, …) when there is one, with the alignment the band sets.
 */
function paragraphProperties(align: unknown, extra = "", basePPr?: string): string {
  const jc =
    align === "center" ? "center" : align === "right" ? "right" : align === "justify" ? "both" : "";
  const base = topLevelElements(basePPr ?? "");
  const hasTabs = base.some((element) => localName(element) === "tabs");
  const elements = [
    ...base.filter((element) => !(jc && localName(element) === "jc")),
    // Original tab stops win over the generated ones.
    ...topLevelElements(extra).filter((element) => !(hasTabs && localName(element) === "tabs")),
    ...(jc ? [`<w:jc w:val="${jc}"/>`] : []),
  ];
  const rank = (element: string) => {
    const index = PPR_ORDER.indexOf(localName(element));
    return index === -1 ? PPR_ORDER.length : index;
  };
  const inner = elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => rank(a.element) - rank(b.element) || a.index - b.index)
    .map(({ element }) => element)
    .join("");
  return inner ? `<w:pPr>${inner}</w:pPr>` : "";
}

type BlockSource = {
  group: string;
  xml?: string;
  fp?: string;
  pPr?: string;
  rPr?: string;
  tblPr?: string;
  tblGrid?: string;
};

function sourceOf(node: JSONContent): BlockSource | undefined {
  const source = node.attrs?.ooxml as BlockSource | null | undefined;
  return source && typeof source.group === "string" ? source : undefined;
}

function isSimpleCell(cell: JSONContent): boolean {
  const blocks = cell.content ?? [];
  return (
    blocks.length <= 1 &&
    blocks.every(
      (block) =>
        block.type === "paragraph" &&
        (block.content ?? []).every((inline) => inline.type !== "encryptedFile" && inline.type !== "ooxmlImage"),
    )
  );
}

const NO_BORDERS =
  "<w:tblBorders>" +
  ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((side) => `<w:${side} w:val="nil"/>`)
    .join("") +
  "</w:tblBorders>";

async function tableXml(
  rows: JSONContent[][],
  ctx: PartContext,
  borders: boolean,
  cellAlign?: (index: number) => string | undefined,
  source?: BlockSource,
): Promise<string> {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const columnWidth = Math.floor(ctx.textWidthTwips / columns);
  // The original table properties/grid (borders, widths, style) when the
  // column count is unchanged.
  const originalColumns = (source?.tblGrid?.match(/<w:gridCol\b/g) ?? []).length;
  const tblPr = source?.tblPr
    ? source.tblPr
    : `<w:tblW w:w="5000" w:type="pct"/>` +
      (borders
        ? '<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders>'
        : NO_BORDERS) +
      `<w:tblLayout w:type="fixed"/>`;
  const tblGrid =
    source?.tblGrid && originalColumns === columns
      ? source.tblGrid
      : Array.from({ length: columns }, () => `<w:gridCol w:w="${columnWidth}"/>`).join("");
  let xml = `<w:tbl><w:tblPr>${tblPr}</w:tblPr><w:tblGrid>${tblGrid}</w:tblGrid>`;
  for (const row of rows) {
    xml += "<w:tr>";
    for (const [index, cell] of row.entries()) {
      const span = Number(cell.attrs?.colspan) > 1 ? Number(cell.attrs?.colspan) : 1;
      const inner = await blocksXml(cell.content, ctx, cellAlign?.(index));
      xml +=
        `<w:tc><w:tcPr><w:tcW w:w="${columnWidth * span}" w:type="dxa"/>` +
        (span > 1 ? `<w:gridSpan w:val="${span}"/>` : "") +
        `</w:tcPr>${inner || "<w:p/>"}</w:tc>`;
    }
    xml += "</w:tr>";
  }
  return `${xml}</w:tbl>`;
}

async function blocksXml(
  nodes: JSONContent[] | undefined,
  ctx: PartContext,
  align?: string,
): Promise<string> {
  let xml = "";
  const list = nodes ?? [];
  for (let index = 0; index < list.length; index += 1) {
    // Blocks imported from one Word element travel as a group: unchanged,
    // the original XML goes back as it was.
    const source = sourceOf(list[index]);
    if (source?.xml && source.fp) {
      let end = index + 1;
      while (end < list.length && sourceOf(list[end])?.group === source.group) end += 1;
      const group = list.slice(index, end);
      if (bandFingerprint(group) === source.fp) {
        xml += source.xml;
        index = end - 1;
        continue;
      }
    }
    // Leaders (and table-nested blocks, which carry only their properties)
    // lend their original properties to a regenerated block.
    const props = source && (source.xml || source.pPr || source.rPr) ? source : undefined;
    xml += await blockXml(list[index], ctx, align, props);
  }
  return xml;
}

async function blockXml(
  node: JSONContent,
  ctx: PartContext,
  align: string | undefined,
  source: BlockSource | undefined,
): Promise<string> {
  let xml = "";
  {
    switch (node.type) {
      case "paragraph":
      case "heading":
        xml += `<w:p>${paragraphProperties(node.attrs?.textAlign ?? align, "", source?.pPr)}${await inlineRuns(
          node.type === "heading"
            ? (node.content ?? []).map((inline) => ({ ...inline, marks: [...(inline.marks ?? []), { type: "bold" }] }))
            : node.content,
          ctx,
          source?.rPr,
        )}</w:p>`;
        break;
      case "bandRow": {
        const cells = node.content ?? [];
        if (cells.every(isSimpleCell)) {
          // Word's header layout: one line with center and right tab stops.
          const tabs =
            `<w:tabs><w:tab w:val="center" w:pos="${Math.round(ctx.textWidthTwips / 2)}"/>` +
            `<w:tab w:val="right" w:pos="${ctx.textWidthTwips}"/></w:tabs>`;
          let runs = "";
          const tabRun = source?.rPr ? `<w:r><w:rPr>${source.rPr}</w:rPr><w:tab/></w:r>` : "<w:r><w:tab/></w:r>";
          for (const [index, cell] of cells.entries()) {
            if (index > 0) runs += tabRun;
            runs += await inlineRuns(cell.content?.[0]?.content, ctx, source?.rPr);
          }
          xml += `<w:p>${paragraphProperties(undefined, tabs, source?.pPr)}${runs}</w:p>`;
        } else {
          const aligns = ["left", "center", "right"];
          xml += await tableXml([cells], ctx, false, (index) => aligns[index]);
        }
        break;
      }
      case "bulletList":
      case "orderedList":
        for (const [index, item] of (node.content ?? []).entries()) {
          const [first, ...rest] = item.content ?? [];
          const prefix = node.type === "orderedList" ? `${index + 1}. ` : "• ";
          xml += `<w:p>${paragraphProperties(align)}${textRun(prefix, "")}${await inlineRuns(first?.content, ctx)}</w:p>`;
          xml += await blocksXml(rest, ctx, align);
        }
        break;
      case "table":
        xml += await tableXml(
          (node.content ?? []).map((row) => row.content ?? []),
          ctx,
          true,
          undefined,
          source,
        );
        break;
      case "encryptedFile":
      case "ooxmlImage":
        xml += `<w:p>${paragraphProperties(align, "", source?.pPr)}${await imageRun(node, ctx)}</w:p>`;
        break;
      case "horizontalRule":
        xml += '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>';
        break;
      default:
        xml += await blocksXml(node.content, ctx, align);
    }
  }
  return xml;
}

const PART_NAMESPACES =
  `xmlns:w="${W_NS}" xmlns:r="${R_NS}" ` +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

/**
 * The part XML. A rewritten part keeps its original root element (all of its
 * namespace declarations, mc:Ignorable, …) so original blocks written back
 * verbatim stay valid.
 */
async function bandPartXml(
  band: BandForExport,
  ctx: PartContext,
  originalXml?: string,
): Promise<string> {
  const tag = band.kind === "header" ? "w:hdr" : "w:ftr";
  const body = await blocksXml(band.content.content, ctx);
  let open = `<${tag} ${PART_NAMESPACES}>`;
  const originalOpen = originalXml?.match(new RegExp(`<${tag}\\b[^>]*>`))?.[0];
  if (originalOpen) {
    open = originalOpen;
    for (const declaration of PART_NAMESPACES.split(" ")) {
      const prefix = declaration.split("=")[0];
      if (!open.includes(`${prefix}=`)) open = open.replace(/>$/, ` ${declaration}>`);
    }
  }
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    `${open}${body || "<w:p/>"}</${tag}>`
  );
}

function relsXml(rels: PartContext["rels"]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    rels
      .map(
        (rel) =>
          `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${escapeXml(rel.target)}"${
            rel.external ? ' TargetMode="External"' : ""
          }/>`,
      )
      .join("") +
    "</Relationships>"
  );
}

/** Add a <Default> / <Override> to [Content_Types].xml if missing. */
export async function ensureContentTypes(
  pkg: DocxPackage,
  overrides: { partName: string; type: string }[],
  defaults: { ext: string; type: string }[],
): Promise<void> {
  const name = "[Content_Types].xml";
  if (!pkg.hasPart(name)) return;
  const doc = parseXml(await pkg.text(name));
  const root = doc.documentElement;
  if (!root) return;
  const ns = root.namespaceURI ?? "http://schemas.openxmlformats.org/package/2006/content-types";
  let changed = false;
  for (const { ext, type } of defaults) {
    const exists = elements(root, "Default", null).some(
      (element) => (element.getAttribute("Extension") ?? "").toLowerCase() === ext,
    );
    if (exists) continue;
    const element = doc.createElementNS(ns, "Default");
    element.setAttribute("Extension", ext);
    element.setAttribute("ContentType", type);
    root.appendChild(element);
    changed = true;
  }
  for (const { partName, type } of overrides) {
    const target = `/${partName}`;
    const exists = elements(root, "Override", null).some(
      (element) => element.getAttribute("PartName") === target,
    );
    if (exists) continue;
    const element = doc.createElementNS(ns, "Override");
    element.setAttribute("PartName", target);
    element.setAttribute("ContentType", type);
    root.appendChild(element);
    changed = true;
  }
  if (changed) pkg.setText(name, serializeXml(doc));
}

/** An on/off element: present and not w:val="0|false|off". */
function isOn(element: Element | null): boolean {
  return !!element && !["0", "false", "off"].includes(wAttr(element, "val") ?? "");
}

function nextPartName(pkg: DocxPackage, kind: BandKind, taken: Set<string>): string {
  for (let index = 1; ; index += 1) {
    const name = `word/${kind}${index}.xml`;
    if (!pkg.hasPart(name) && !taken.has(name)) return name;
  }
}

function textWidthTwips(sectPr: Element | null): number {
  const pgSz = sectPr ? firstElement(sectPr, "pgSz") : null;
  const pgMar = sectPr ? firstElement(sectPr, "pgMar") : null;
  const width = Number(pgSz ? wAttr(pgSz, "w") : NaN) || 12240;
  const left = Number(pgMar ? wAttr(pgMar, "left") : NaN) || 1440;
  const right = Number(pgMar ? wAttr(pgMar, "right") : NaN) || 1440;
  return Math.max(1440, width - left - right);
}

async function setEvenAndOddHeaders(pkg: DocxPackage, enabled: boolean): Promise<void> {
  const name = "word/settings.xml";
  if (!pkg.hasPart(name)) return;
  const doc = parseXml(await pkg.text(name));
  const root = doc.documentElement;
  if (!root) return;
  const existing = firstElement(root, "evenAndOddHeaders");
  if (enabled === isOn(existing)) return;
  if (existing) {
    root.removeChild(existing);
  }
  if (enabled) {
    const element = doc.createElementNS(W_NS, "w:evenAndOddHeaders");
    // CT_Settings order: after w:mirrorMargins … before w:bookFoldPrinting;
    // inserting before the first later sibling Word knows keeps it valid.
    const before = ["bookFoldRevPrinting", "bookFoldPrinting", "bookFoldPrintingSheets",
      "drawingGridHorizontalSpacing", "drawingGridVerticalSpacing", "displayHorizontalDrawingGridEvery",
      "displayVerticalDrawingGridEvery", "doNotUseMarginsForDrawingGridOrigin", "drawingGridHorizontalOrigin",
      "drawingGridVerticalOrigin", "doNotShadeFormData", "noPunctuationKerning", "characterSpacingControl",
      "printTwoOnOne", "strictFirstAndLastChars", "noLineBreaksAfter", "noLineBreaksBefore", "savePreviewPicture",
      "doNotValidateAgainstSchema", "saveInvalidXml", "ignoreMixedContent", "alwaysShowPlaceholderText",
      "doNotDemarcateInvalidXml", "saveXmlDataOnly", "useXSLTWhenSaving", "saveThroughXslt", "showXMLTags",
      "alwaysMergeEmptyNamespace", "updateFields", "hdrShapeDefaults", "footnotePr", "endnotePr", "compat",
      "docVars", "rsids", "mathPr", "attachedSchema", "themeFontLang", "clrSchemeMapping",
      "doNotIncludeSubdocsInStats", "doNotAutoCompressPictures", "forceUpgrade", "captions",
      "readModeInkLockDown", "smartTagType", "schemaLibrary", "shapeDefaults", "doNotEmbedSmartTags",
      "decimalSymbol", "listSeparator"];
    const sibling = before.map((tag) => firstElement(root, tag)).find((el) => !!el) ?? null;
    root.insertBefore(element, sibling);
  }
  pkg.setText(name, serializeXml(doc));
}

/** Shared across sections while writing one package. */
interface WriteState {
  docRels: Map<string, { target: string; type: string; external: boolean }>;
  relsDoc: ReturnType<typeof parseXml> | null;
  drawingIds: { next: number };
  newParts: { partName: string; type: string }[];
  mediaDefaults: Map<string, string>;
  taken: Set<string>;
  relsChanged: boolean;
  loadImage: ImageBytesLoader;
}

/**
 * Write one section's own bands into the package and its sectPr: untouched
 * bands keep their part, edited ones are rewritten, new ones get a part and
 * reference; references the section no longer has are dropped (so Word
 * links them to the previous section); titlePg follows `hasFirst`. A first-
 * page or even-page header Word doesn't show (titlePg / evenAndOddHeaders
 * off) was never in the editor: as in Word, it stays in the file, hidden.
 */
async function writeSectionBands(
  pkg: DocxPackage,
  state: WriteState,
  sectPrXml: string,
  bands: BandForExport[],
  hasFirst: boolean,
  hasEven: boolean,
): Promise<string> {
  const sectDoc = parseXml(sectPrXml);
  const sectPr = sectDoc.documentElement;
  if (!sectPr) return sectPrXml;
  const width = textWidthTwips(sectPr);
  const refsOf = (kind: BandKind) => elements(sectPr, `${kind}Reference`);
  const refFor = (kind: BandKind, variant: BandVariant) =>
    refsOf(kind).find((ref) => (wAttr(ref, "type") ?? "default") === variant);

  for (const band of bands) {
    const existingRef = refFor(band.kind, band.variant);
    const existingTarget = existingRef
      ? state.docRels.get(
          existingRef.getAttributeNS(R_NS, "id") || existingRef.getAttribute("r:id") || "",
        )
      : undefined;
    const existingPart = existingTarget ? resolveWordTarget(existingTarget.target) : "";
    const untouched =
      !!band.source && bandFingerprint(band.content) === band.source.fingerprint;
    // An untouched band keeps its part; an untouched implicit or inherited
    // (part-less) variant stays part-less.
    const unchanged =
      untouched &&
      ((band.source!.partName === existingPart && pkg.hasPart(existingPart)) ||
        (band.source!.partName === "" && !existingRef));
    if (unchanged) continue;

    // An imported band whose blocks lost their source info (a schema change
    // or merge dropping the `ooxml` attribute) still exports, but fully
    // regenerated: say so, it means Word formatting is being lost.
    if (band.source?.partName && !JSON.stringify(band.content).includes('"ooxml":{')) {
      console.warn(
        `DOCX export: ${band.kind}/${band.variant} lost its Word source info; regenerating it in full.`,
      );
    }
    const partName = existingPart && pkg.hasPart(existingPart)
      ? existingPart
      : nextPartName(pkg, band.kind, state.taken);
    state.taken.add(partName);
    const prefix = `${partName.split("/").pop()!.replace(".xml", "")}_image`;
    const ctx = new PartContext(partName, width, state.loadImage, prefix, state.drawingIds);
    // Rewriting an existing part keeps its relationships (original images
    // and links written back verbatim still resolve) and its root element.
    const originalXml = pkg.hasPart(partName) ? await pkg.text(partName) : undefined;
    const originalRels = await readRelationships(pkg, relsPartFor(partName));
    for (const [id, rel] of originalRels) {
      ctx.existingIds.add(id);
      ctx.rels.push({ id, type: rel.type, target: rel.target, external: rel.external });
    }
    pkg.setText(partName, await bandPartXml(band, ctx, originalXml));
    if (ctx.rels.length > 0) pkg.setText(relsPartFor(partName), relsXml(ctx.rels));
    else if (pkg.hasPart(relsPartFor(partName))) pkg.remove(relsPartFor(partName));
    for (const media of ctx.media) {
      pkg.setBytes(media.path, media.data);
      state.mediaDefaults.set(media.ext, media.mimeType);
    }

    if (!existingRef || !existingPart) {
      // A new part: relationship, content type and section reference.
      state.newParts.push({ partName, type: CONTENT_TYPES[band.kind] });
      if (state.relsDoc?.documentElement) {
        const ids = new Set(state.docRels.keys());
        let n = state.docRels.size + 1;
        while (ids.has(`rId${n}`)) n += 1;
        const id = `rId${n}`;
        const rel = state.relsDoc.createElementNS(
          state.relsDoc.documentElement.namespaceURI,
          "Relationship",
        );
        rel.setAttribute("Id", id);
        rel.setAttribute("Type", REL_TYPES[band.kind]);
        rel.setAttribute("Target", partName.replace(/^word\//, ""));
        state.relsDoc.documentElement.appendChild(rel);
        state.docRels.set(id, { target: partName.replace(/^word\//, ""), type: REL_TYPES[band.kind], external: false });
        state.relsChanged = true;
        if (existingRef) sectPr.removeChild(existingRef);
        const ref = sectDoc.createElementNS(W_NS, `w:${band.kind}Reference`);
        ref.setAttributeNS(W_NS, "w:type", band.variant);
        ref.setAttributeNS(R_NS, "r:id", id);
        // header/footer references come first in CT_SectPr.
        const firstOther = Array.from({ length: sectPr.childNodes.length }, (_, i) => sectPr.childNodes.item(i))
          .find((node) => node && node.nodeType === 1 && !/^(header|footer)Reference$/.test((node as Element).localName ?? ""));
        sectPr.insertBefore(ref, firstOther ?? null);
      }
    }
  }

  // Variants the section no longer has stop being referenced.
  for (const kind of ["header", "footer"] as const) {
    for (const ref of refsOf(kind)) {
      const variant = (wAttr(ref, "type") ?? "default") as BandVariant;
      const hidden = (variant === "first" && !hasFirst) || (variant === "even" && !hasEven);
      if (!hidden && !bands.some((band) => band.kind === kind && band.variant === variant)) {
        sectPr.removeChild(ref);
      }
    }
  }

  // Different first page follows what the section shows.
  const titlePg = firstElement(sectPr, "titlePg");
  if (hasFirst && !isOn(titlePg)) {
    if (titlePg) sectPr.removeChild(titlePg);
    const element = sectDoc.createElementNS(W_NS, "w:titlePg");
    // CT_SectPr: titlePg comes after pgNumType/cols/formProt/vAlign/noEndnote.
    const after = ["textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings", "sectPrChange"]
      .map((tag) => firstElement(sectPr, tag))
      .find((el) => !!el) ?? null;
    sectPr.insertBefore(element, after);
  } else if (!hasFirst && isOn(titlePg)) {
    sectPr.removeChild(titlePg!);
  }
  return serializeXml(sectPr);
}

const NS_DECLARATIONS = `xmlns:w="${W_NS}" xmlns:r="${R_NS}"`;

/** Edit the sectPr inside a paragraph-properties fragment / paragraph XML. */
function sectPrInside(xml: string, wrap: boolean) {
  const source = wrap ? `<w:pPr ${NS_DECLARATIONS}>${xml}</w:pPr>` : xml;
  const doc = parseXml(source);
  const root = doc.documentElement;
  const pPr = root ? (wrap ? root : firstElement(root, "pPr")) : null;
  const sectPr = pPr ? firstElement(pPr, "sectPr") : null;
  return {
    get: () => (sectPr ? serializeXml(sectPr) : null),
    set: (next: string) => {
      if (!pPr || !sectPr || !root) return xml;
      const replacement = parseXml(next).documentElement;
      if (!replacement) return xml;
      pPr.replaceChild(doc.importNode(replacement, true), sectPr);
      if (!wrap) return serializeXml(root);
      // Inner XML of pPr, without the repeated w:/r: declarations.
      let inner = "";
      for (let i = 0; i < root.childNodes.length; i += 1) {
        inner += serializeXml(root.childNodes.item(i)!);
      }
      return inner
        .replace(new RegExp(` xmlns:w="${W_NS.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"`, "g"), "")
        .replace(new RegExp(` xmlns:r="${R_NS.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"`, "g"), "");
    },
  };
}

/**
 * The sectPr of every section in body order: each section ends with a
 * paragraph carrying its sectPr (an edited paragraph's properties, or a raw
 * paragraph), and the last section's is the body's final sectPr.
 */
function sectionSlots(parsed: OoxmlDocument): { get(): string | null; set(xml: string): void }[] {
  const slots: { get(): string | null; set(xml: string): void }[] = [];
  for (const block of parsed.blocks) {
    if (block.kind === "paragraph" && block.pPrXml?.includes("sectPr")) {
      slots.push({
        get: () => sectPrInside(block.pPrXml ?? "", true).get(),
        set: (xml) => {
          block.pPrXml = sectPrInside(block.pPrXml ?? "", true).set(xml);
        },
      });
    } else if (block.kind === "raw" && /<w:pPr\b[\s\S]*<w:sectPr\b/.test(block.xml)) {
      slots.push({
        get: () => sectPrInside(block.xml, false).get(),
        set: (xml) => {
          block.xml = sectPrInside(block.xml, false).set(xml);
        },
      });
    }
  }
  slots.push({
    get: () => parsed.sectPrXml ?? null,
    set: (xml) => {
      parsed.sectPrXml = xml;
    },
  });
  return slots;
}

/**
 * Write the document's bands (per section) and section page setups into the
 * package and the body's sectPr elements (serialized by the caller).
 */
export async function writeSectionsToPackage(
  pkg: DocxPackage,
  parsed: OoxmlDocument,
  options: {
    bands: BandForExport[];
    loadImage: ImageBytesLoader;
    /** Page setup per section; applied to its sectPr when given. */
    applyGeometry?: (sectPrXml: string, section: number) => string;
  },
): Promise<void> {
  const state: WriteState = {
    docRels: await readRelationships(pkg, "word/_rels/document.xml.rels"),
    relsDoc: pkg.hasPart("word/_rels/document.xml.rels")
      ? parseXml(await pkg.text("word/_rels/document.xml.rels"))
      : null,
    drawingIds: { next: 9000 },
    newParts: [],
    mediaDefaults: new Map(),
    taken: new Set(),
    relsChanged: false,
    loadImage: options.loadImage,
  };
  const sectionOf = (band: BandForExport) => band.section ?? 0;
  const hasEven = options.bands.some((band) => band.variant === "even");
  const slots = sectionSlots(parsed);
  for (const [section, slot] of slots.entries()) {
    let xml = slot.get();
    if (!xml) continue;
    if (options.applyGeometry) xml = options.applyGeometry(xml, section);
    // What the section shows (its own band, or the one it links to) decides
    // titlePg.
    const shows = (kind: BandKind) => {
      for (let index = section; index >= 0; index -= 1) {
        const owned = options.bands.filter((band) => band.kind === kind && sectionOf(band) === index);
        if (owned.length > 0) return owned;
      }
      return [];
    };
    const hasFirst = [...shows("header"), ...shows("footer")].some((band) => band.variant === "first");
    const own = options.bands.filter((band) => sectionOf(band) === section);
    slot.set(await writeSectionBands(pkg, state, xml, own, hasFirst, hasEven));
  }
  await setEvenAndOddHeaders(pkg, hasEven);
  if (state.relsChanged && state.relsDoc) {
    pkg.setText("word/_rels/document.xml.rels", serializeXml(state.relsDoc));
  }
  await ensureContentTypes(
    pkg,
    state.newParts,
    [...state.mediaDefaults].map(([ext, type]) => ({ ext, type })),
  );
}

/** Single-section form (kept for callers that only touch the final sectPr). */
export async function writeBandsToPackage(
  pkg: DocxPackage,
  parsed: OoxmlDocument,
  bands: BandForExport[],
  loadImage: ImageBytesLoader,
): Promise<void> {
  await writeSectionsToPackage(pkg, parsed, { bands, loadImage });
}
