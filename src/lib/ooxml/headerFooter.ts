import type { Element } from "@xmldom/xmldom";
import type { JSONContent } from "@tiptap/core";
import type { DocxPackage } from "./package";
import {
  descendants,
  elements,
  firstElement,
  innerXml,
  isElement,
  outerXml,
  parseXml,
  wAttr,
} from "./xml";
import type { BandKind, BandVariant } from "../headerFooterDoc";
import { fieldKindForInstruction } from "../fields";
import { allSectionElements } from "./sections";
import {
  EMU_PER_PX,
  type FloatRelativeH,
  type FloatRelativeV,
  type FloatWrap,
  type ImageFloat,
} from "../imageFloat";

/** Float settings of an anchored drawing (`wp:anchor`). */
function floatFromAnchor(anchor: Element): ImageFloat {
  const axis = (name: "positionH" | "positionV") => {
    const element = descendants(anchor, name, null)[0];
    const offset = element ? descendants(element, "posOffset", null)[0]?.textContent : null;
    const align = element ? descendants(element, "align", null)[0]?.textContent?.trim() : undefined;
    return {
      relativeFrom: element?.getAttribute("relativeFrom") ?? null,
      offset:
        offset != null && Number.isFinite(Number(offset))
          ? Math.round(Number(offset) / EMU_PER_PX)
          : undefined,
      align: align || undefined,
    };
  };
  const h = axis("positionH");
  const v = axis("positionV");
  const relH: FloatRelativeH =
    h.relativeFrom === "page" ? "page"
      : /margin/i.test(h.relativeFrom ?? "") ? "margin"
        : h.relativeFrom === "character" ? "character"
          : "column";
  const relV: FloatRelativeV =
    v.relativeFrom === "page" ? "page"
      : /margin/i.test(v.relativeFrom ?? "") ? "margin"
        : v.relativeFrom === "line" ? "line"
          : "paragraph";
  const wrapTag = ["wrapSquare", "wrapTight", "wrapThrough", "wrapTopAndBottom"].find(
    (tag) => descendants(anchor, tag, null).length > 0,
  );
  const wrap: FloatWrap =
    wrapTag === "wrapSquare" ? "square"
      : wrapTag === "wrapTight" || wrapTag === "wrapThrough" ? "tight"
        : wrapTag === "wrapTopAndBottom" ? "topAndBottom"
          : "none";
  const alignH = h.align === "center" || h.align === "right" ? h.align : h.align ? "left" : undefined;
  const alignV = v.align === "center" || v.align === "bottom" ? v.align : v.align ? "top" : undefined;
  return {
    h: { relative: relH, ...(h.offset != null ? { offset: h.offset } : {}), ...(alignH ? { align: alignH } : {}) },
    v: { relative: relV, ...(v.offset != null ? { offset: v.offset } : {}), ...(alignV ? { align: alignV } : {}) },
    wrap,
    ...(anchor.getAttribute("behindDoc") === "1" ? { behind: true } : {}),
  };
}

/**
 * DOCX header/footer parts <-> rich band docs.
 *
 * Word headers are full "stories": paragraphs with runs, tab-aligned lines,
 * tables, images (inline or floating) and fields such as PAGE / NUMPAGES. They
 * are converted straight into band docs (not through the body's byte-preserving
 * block model); untouched parts are left byte-identical on export, edited ones
 * are regenerated (see headerFooterWriter).
 */

export const R_NS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export interface ImportedBand {
  kind: BandKind;
  variant: BandVariant;
  /** Section index (0 = first; see lib/sections). */
  section: number;
  partName: string;
  content: JSONContent;
  /** Fingerprint of `content` at import, to detect edits on export. */
  fingerprint: string;
}

export interface BandSource {
  partName: string;
  fingerprint: string;
}

/** Keys that change when images move to Blossom, not when a user edits. */
const STORAGE_KEYS = new Set([
  "src",
  "decryptionKey",
  "decryptionNonce",
  "x",
  "size",
  "mimeType",
  "filename",
  // Source bookkeeping, not content.
  "ooxml",
  "xml",
]);

/** Attribute values the editor fills in by default (absent at import). */
function isDefaultAttr(key: string, value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (key === "indent" && value === 0) return true;
  if ((key === "colspan" || key === "rowspan") && value === 1) return true;
  if (key === "target" && value === "_blank") return true;
  if (key === "rel" && value === "noopener noreferrer nofollow") return true;
  return false;
}

/** JSON with storage keys and editor defaults removed, keys sorted. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (STORAGE_KEYS.has(key)) continue;
    let child = (value as Record<string, unknown>)[key];
    if (key === "attrs" && child && typeof child === "object") {
      const attrs = Object.fromEntries(
        Object.entries(child as Record<string, unknown>).filter(
          ([name, attr]) => !STORAGE_KEYS.has(name) && !isDefaultAttr(name, attr),
        ),
      );
      if (Object.keys(attrs).length === 0) continue;
      child = attrs;
    }
    if (key === "marks" && Array.isArray(child) && child.length === 0) continue;
    out[key] = canonical(child);
  }
  return out;
}

/**
 * A stable fingerprint of band content: ignores where images are stored,
 * source bookkeeping and the defaults the editor adds, so a band (or block)
 * that went through the editor unchanged still matches its import.
 */
export function bandFingerprint(content: unknown): string {
  const json = JSON.stringify(canonical(content ?? null));
  // FNV-1a, 32-bit.
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${json.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

function relationshipId(element: Element): string {
  return element.getAttributeNS(R_NS, "id") || element.getAttribute("r:id") || "";
}

export function resolveWordTarget(target: string): string {
  if (!target) return "";
  if (target.startsWith("/")) return target.slice(1);
  return `word/${target.replace(/^\.\//, "")}`;
}

/** `word/header1.xml` -> `word/_rels/header1.xml.rels` */
export function relsPartFor(partName: string): string {
  const slash = partName.lastIndexOf("/");
  return `${partName.slice(0, slash)}/_rels/${partName.slice(slash + 1)}.rels`;
}

export async function readRelationships(
  pkg: DocxPackage,
  relsPart: string,
): Promise<Map<string, { target: string; type: string; external: boolean }>> {
  const map = new Map<string, { target: string; type: string; external: boolean }>();
  if (!pkg.hasPart(relsPart)) return map;
  const root = parseXml(await pkg.text(relsPart)).documentElement;
  if (!root) return map;
  for (const rel of descendants(root, "Relationship", null)) {
    const id = rel.getAttribute("Id") ?? "";
    if (!id) continue;
    map.set(id, {
      target: rel.getAttribute("Target") ?? "",
      type: rel.getAttribute("Type") ?? "",
      external: rel.getAttribute("TargetMode") === "External",
    });
  }
  return map;
}

function mimeFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "gif") return "image/gif";
  if (ext === "svg") return "image/svg+xml";
  if (ext === "bmp") return "image/bmp";
  return "image/png";
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

type ImageLoader = (relationshipId: string) => Promise<{ src: string; mimeType: string } | null>;

type Marks = NonNullable<JSONContent["marks"]>;

function runMarks(rPr: Element | null): Marks | undefined {
  if (!rPr) return undefined;
  const on = (name: string) => {
    const element = firstElement(rPr, name);
    if (!element) return false;
    const value = wAttr(element, "val");
    return value !== "0" && value !== "false" && value !== "off" && value !== "none";
  };
  const marks: Marks = [];
  if (on("b")) marks.push({ type: "bold" });
  if (on("i")) marks.push({ type: "italic" });
  if (on("u")) marks.push({ type: "underline" });
  if (on("strike") || on("dstrike")) marks.push({ type: "strike" });
  const style: Record<string, string> = {};
  const color = firstElement(rPr, "color");
  const colorValue = color ? wAttr(color, "val") : null;
  if (colorValue && /^[0-9a-f]{6}$/i.test(colorValue)) style.color = `#${colorValue}`;
  const fonts = firstElement(rPr, "rFonts");
  const font = fonts ? wAttr(fonts, "ascii") ?? wAttr(fonts, "hAnsi") : null;
  if (font) style.fontFamily = font;
  const size = firstElement(rPr, "sz");
  const halfPoints = size ? Number(wAttr(size, "val")) : NaN;
  if (Number.isFinite(halfPoints) && halfPoints > 0) style.fontSize = `${halfPoints / 2}pt`;
  if (Object.keys(style).length > 0) marks.push({ type: "textStyle", attrs: style });
  return marks.length > 0 ? marks : undefined;
}

/** Paragraph items before they are split into blocks. */
type Item =
  | { kind: "inline"; node: JSONContent }
  | { kind: "tab" }
  | { kind: "image"; node: JSONContent };

/** `HYPERLINK "https://…"` → the URL (external links only). */
function hyperlinkTarget(instruction: string): string | null {
  const match = instruction.match(/^\s*HYPERLINK\s+"([^"]+)"/i);
  return match && /^(https?:|mailto:)/i.test(match[1]) ? match[1] : null;
}

function fieldNode(instruction: string, text: string, marks: Marks | undefined): JSONContent {
  return {
    type: "pageField",
    attrs: { kind: fieldKindForInstruction(instruction), instr: instruction, text },
    ...(marks ? { marks } : {}),
  };
}

async function imageItem(
  drawing: Element,
  loadImage: ImageLoader,
  run: Element,
): Promise<Item | null> {
  const blip =
    descendants(drawing, "blip", null)[0] ?? descendants(drawing, "imagedata", null)[0];
  if (!blip) return null;
  const rid =
    blip.getAttributeNS(R_NS, "embed") ||
    blip.getAttribute("r:embed") ||
    blip.getAttributeNS(R_NS, "id") ||
    blip.getAttribute("r:id") ||
    "";
  if (!rid) return null;
  const image = await loadImage(rid);
  if (!image) return null;
  const extent = descendants(drawing, "extent", null)[0];
  const anchor = descendants(drawing, "anchor", null)[0];
  const cx = Number(extent?.getAttribute("cx"));
  const cy = Number(extent?.getAttribute("cy"));
  return {
    kind: "image",
    node: {
      type: "ooxmlImage",
      attrs: {
        src: image.src,
        mimeType: image.mimeType,
        width: Number.isFinite(cx) && cx > 0 ? Math.round(cx / 9525) : null,
        height: Number.isFinite(cy) && cy > 0 ? Math.round(cy / 9525) : null,
        filename: "Header image",
        // The original drawing run, re-emitted on export (keeps its anchor).
        xml: outerXml(run),
        ...(anchor ? { float: floatFromAnchor(anchor) } : {}),
      },
    },
  };
}

/** Walk a paragraph's content (runs, hyperlinks, fields, controls) into items. */
/** Walk a paragraph's content (runs, hyperlinks, fields, controls) into items. */
async function paragraphItems(
  paragraph: Element,
  loadImage: ImageLoader,
  links: Map<string, { target: string; external: boolean }>,
): Promise<Item[]> {
  const items: Item[] = [];
  // Complex field: begin → instruction → separate → result → end. Most fields
  // become a field node holding the instruction and the shown result; a
  // HYPERLINK field's result stays text, linked.
  let fieldDepth = 0;
  let instruction = "";
  let inResult = false;
  let resultText = "";
  let resultLink: Marks[number] | null = null;
  let fieldMarks: Marks | undefined;

  const pushText = (text: string, marks: Marks | undefined) => {
    if (!text) return;
    items.push({ kind: "inline", node: { type: "text", text, ...(marks ? { marks } : {}) } });
  };
  /** Text inside a field: dropped (instruction), linked, or captured. */
  const fieldText = (text: string, marks: Marks | undefined): boolean => {
    if (fieldDepth === 0) return false;
    if (!inResult) return true;
    if (resultLink) pushText(text, [...(marks ?? []), resultLink]);
    else resultText += text;
    return true;
  };

  const visitRun = async (run: Element, linkMark?: Marks[number]) => {
    const rPr = firstElement(run, "rPr");
    const baseMarks = runMarks(rPr);
    const marks = linkMark ? [...(baseMarks ?? []), linkMark] : baseMarks;
    for (let i = 0; i < run.childNodes.length; i += 1) {
      const child = run.childNodes.item(i);
      if (!child || !isElement(child)) continue;
      switch (child.localName) {
        case "fldChar": {
          const type = wAttr(child, "fldCharType");
          if (type === "begin") {
            fieldDepth += 1;
            if (fieldDepth === 1) {
              instruction = "";
              inResult = false;
              resultText = "";
              resultLink = null;
              fieldMarks = marks;
            }
          } else if (type === "separate" && fieldDepth === 1) {
            inResult = true;
            const href = hyperlinkTarget(instruction);
            resultLink = href ? { type: "link", attrs: { href } } : null;
          } else if (type === "end") {
            if (fieldDepth === 1 && !resultLink && instruction.trim()) {
              items.push({ kind: "inline", node: fieldNode(instruction, resultText, fieldMarks) });
            }
            fieldDepth = Math.max(0, fieldDepth - 1);
            if (fieldDepth === 0) {
              inResult = false;
              resultLink = null;
            }
          }
          break;
        }
        case "instrText":
          if (fieldDepth === 1 && !inResult) instruction += child.textContent ?? "";
          break;
        case "t":
          if (!fieldText(child.textContent ?? "", marks)) pushText(child.textContent ?? "", marks);
          break;
        case "tab":
          if (!fieldText("\t", marks)) items.push({ kind: "tab" });
          break;
        case "br":
        case "cr":
          if (wAttr(child, "type") === "page") break;
          if (!fieldText("\n", marks)) items.push({ kind: "inline", node: { type: "hardBreak" } });
          break;
        case "noBreakHyphen":
          if (!fieldText("-", marks)) pushText("-", marks);
          break;
        case "drawing":
        case "pict":
        case "object": {
          const image = await imageItem(child, loadImage, run);
          if (image) items.push(image);
          break;
        }
        default:
          break;
      }
    }
  };

  const visit = async (node: Element, linkMark?: Marks[number]) => {
    for (let i = 0; i < node.childNodes.length; i += 1) {
      const child = node.childNodes.item(i);
      if (!child || !isElement(child)) continue;
      switch (child.localName) {
        case "pPr":
        case "del":
        case "proofErr":
        case "bookmarkStart":
        case "bookmarkEnd":
          break;
        case "r":
          await visitRun(child, linkMark);
          break;
        case "fldSimple": {
          const instr = wAttr(child, "instr") ?? "";
          const href = hyperlinkTarget(instr);
          if (href) {
            await visit(child, { type: "link", attrs: { href } });
          } else {
            const firstRun = firstElement(child, "r");
            const marks = runMarks(firstRun ? firstElement(firstRun, "rPr") : null);
            const text = descendants(child, "t").map((t) => t.textContent ?? "").join("");
            items.push({ kind: "inline", node: fieldNode(instr, text, marks) });
          }
          break;
        }
        case "hyperlink": {
          const rel = links.get(relationshipId(child));
          const href = rel?.external ? rel.target : undefined;
          await visit(child, href ? { type: "link", attrs: { href } } : linkMark);
          break;
        }
        case "sdt": {
          const content = firstElement(child, "sdtContent");
          if (content) await visit(content, linkMark);
          break;
        }
        default:
          // ins, smartTag, customXml, … wrap runs: walk into them.
          await visit(child, linkMark);
      }
    }
  };

  await visit(paragraph);
  return items;
}

function alignmentOf(paragraph: Element): string | null {
  const pPr = firstElement(paragraph, "pPr");
  const jc = pPr ? firstElement(pPr, "jc") : null;
  switch (jc ? wAttr(jc, "val") : null) {
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "both":
    case "distribute":
      return "justify";
    case "left":
    case "start":
      return "left";
    default:
      return null;
  }
}

function paragraphNode(inlines: JSONContent[], textAlign: string | null): JSONContent {
  return {
    type: "paragraph",
    ...(textAlign ? { attrs: { textAlign } } : {}),
    ...(inlines.length > 0 ? { content: inlines } : {}),
  };
}

/** Blocks for a run of items: a paragraph for the text, images after it. */
function blocksFor(items: Item[], textAlign: string | null): JSONContent[] {
  const inlines = items.flatMap((item) =>
    item.kind === "inline" ? [item.node] : item.kind === "tab" ? [{ type: "text", text: " " }] : [],
  );
  const images = items.flatMap((item) => (item.kind === "image" ? [item.node] : []));
  const hasText = inlines.some((node) => node.type !== "text" || node.text?.trim());
  return [...(hasText || images.length === 0 ? [paragraphNode(inlines, textAlign)] : []), ...images];
}

/**
 * A paragraph as band blocks. A tab-aligned line ("Left<tab>Center<tab>Right",
 * Word's usual header layout) becomes a three-column row.
 */
function paragraphBlocks(
  items: Item[],
  textAlign: string | null,
  allowRow: boolean,
): JSONContent[] {
  const segments: Item[][] = [[]];
  for (const item of items) {
    if (item.kind === "tab") segments.push([]);
    else segments[segments.length - 1].push(item);
  }
  const filled = segments.filter((segment) => segment.length > 0);
  if (!allowRow || segments.length < 2 || filled.length === 0) {
    return blocksFor(items, textAlign);
  }
  // Leading tabs push text to the center/right stops.
  const cells: Item[][] =
    segments.length >= 3
      ? [segments[0], segments[1], segments.slice(2).flat()]
      : segments[0].length === 0
        ? [[], [], segments[1]]
        : [segments[0], [], segments[1]];
  return [
    {
      type: "bandRow",
      content: cells.map((cell) => ({ type: "bandCell", content: blocksFor(cell, null) })),
    },
  ];
}

async function tableNode(
  table: Element,
  loadImage: ImageLoader,
  links: Map<string, { target: string; external: boolean }>,
): Promise<JSONContent | null> {
  const rows: JSONContent[] = [];
  for (const row of elements(table, "tr")) {
    const cells: JSONContent[] = [];
    for (const cell of elements(row, "tc")) {
      const content = await storyBlocks(cell, loadImage, links, false);
      const span = (() => {
        const tcPr = firstElement(cell, "tcPr");
        const gridSpan = tcPr ? firstElement(tcPr, "gridSpan") : null;
        const value = gridSpan ? Number(wAttr(gridSpan, "val")) : 1;
        return Number.isFinite(value) && value > 1 ? value : 1;
      })();
      cells.push({
        type: "tableCell",
        ...(span > 1 ? { attrs: { colspan: span } } : {}),
        content: content.length > 0 ? content : [{ type: "paragraph" }],
      });
    }
    if (cells.length > 0) rows.push({ type: "tableRow", content: cells });
  }
  return rows.length > 0 ? { type: "table", content: rows } : null;
}

let groupCounter = 0;
const W_DECLARATION =
  / xmlns:w="http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main"/g;

/**
 * Tag the blocks made from one source element (a paragraph can become a
 * paragraph plus images, or a three-column row) with its original XML, its
 * paragraph/run properties and a fingerprint. Unchanged groups are written
 * back verbatim; edited ones keep the original properties.
 */
function withSource(
  blocks: JSONContent[],
  element: Element,
  keepXml: boolean,
): JSONContent[] {
  if (blocks.length === 0) return blocks;
  const group = `g${(groupCounter += 1).toString(36)}`;
  const pPr = firstElement(element, "pPr");
  const firstRun = descendants(element, "r")[0];
  const rPr = firstRun ? firstElement(firstRun, "rPr") : null;
  const tblPr = element.localName === "tbl" ? firstElement(element, "tblPr") : null;
  const tblGrid = element.localName === "tbl" ? firstElement(element, "tblGrid") : null;
  // Serialized fragments repeat the w: declaration on every element; the
  // part root declares it.
  const inner = (node: Element) => innerXml(node).replace(W_DECLARATION, "");
  const leader = {
    group,
    // Blocks inside a table keep only their properties: the table's own XML
    // already holds them (no duplicate copies in the stored event).
    ...(keepXml ? { xml: outerXml(element), fp: bandFingerprint(blocks) } : {}),
    ...(pPr ? { pPr: inner(pPr) } : {}),
    ...(rPr ? { rPr: inner(rPr) } : {}),
    ...(tblPr ? { tblPr: inner(tblPr) } : {}),
    ...(tblGrid ? { tblGrid: inner(tblGrid) } : {}),
  };
  return blocks.map((block, index) => ({
    ...block,
    attrs: { ...(block.attrs ?? {}), ooxml: index === 0 ? leader : { group } },
  }));
}

/** Blocks of a story container (header/footer root, table cell, sdtContent). */
async function storyBlocks(
  container: Element,
  loadImage: ImageLoader,
  links: Map<string, { target: string; external: boolean }>,
  allowRow: boolean,
): Promise<JSONContent[]> {
  const blocks: JSONContent[] = [];
  for (let i = 0; i < container.childNodes.length; i += 1) {
    const child = container.childNodes.item(i);
    if (!child || !isElement(child)) continue;
    if (child.localName === "p") {
      const items = await paragraphItems(child, loadImage, links);
      blocks.push(
        ...withSource(paragraphBlocks(items, alignmentOf(child), allowRow), child, allowRow),
      );
    } else if (child.localName === "tbl") {
      const table = await tableNode(child, loadImage, links);
      if (table) blocks.push(...withSource([table], child, allowRow));
    } else if (child.localName === "sdt") {
      const content = firstElement(child, "sdtContent");
      if (content) blocks.push(...(await storyBlocks(content, loadImage, links, allowRow)));
    }
  }
  return blocks;
}

/** Convert one header/footer part to a band doc. */
export async function bandFromPart(
  pkg: DocxPackage,
  partName: string,
): Promise<JSONContent> {
  const root = parseXml(await pkg.text(partName)).documentElement;
  const rels = await readRelationships(pkg, relsPartFor(partName));
  const loadImage: ImageLoader = async (rid) => {
    const rel = rels.get(rid);
    if (!rel || rel.external) return null;
    const target = resolveWordTarget(rel.target);
    if (!pkg.hasPart(target)) return null;
    const mimeType = mimeFor(target);
    const bytes = await pkg.bytes(target);
    return { src: `data:${mimeType};base64,${bytesToBase64(bytes)}`, mimeType };
  };
  const blocks = root ? await storyBlocks(root, loadImage, rels, true) : [];
  // Drop trailing empty paragraphs (Word always ends a story with one).
  while (
    blocks.length > 1 &&
    blocks[blocks.length - 1].type === "paragraph" &&
    !blocks[blocks.length - 1].content
  ) {
    blocks.pop();
  }
  return { type: "doc", content: blocks.length > 0 ? blocks : [{ type: "paragraph" }] };
}

/** Section and settings facts that decide which variants Word shows. */
export async function sectionBandFacts(pkg: DocxPackage, sectPr: Element | null) {
  const titlePgElement = sectPr ? firstElement(sectPr, "titlePg") : null;
  const titlePg =
    !!titlePgElement && !["0", "false", "off"].includes(wAttr(titlePgElement, "val") ?? "");
  let evenAndOdd = false;
  if (pkg.hasPart("word/settings.xml")) {
    const settings = parseXml(await pkg.text("word/settings.xml")).documentElement;
    const element = settings ? firstElement(settings, "evenAndOddHeaders") : null;
    evenAndOdd =
      !!element && !["0", "false", "off"].includes(wAttr(element, "val") ?? "");
  }
  return { titlePg, evenAndOdd };
}

export function finalSectPr(documentXml: string): Element | null {
  const root = parseXml(documentXml).documentElement;
  const body = root ? firstElement(root, "body") : null;
  if (!body) return null;
  return elements(body, "sectPr").at(-1) ?? null;
}

/**
 * Every header/footer variant Word would show, per section. A section with
 * no references of its own (and the same titlePg) is linked to the previous
 * one and gets no bands; otherwise each variant it shows comes from its own
 * part, the part it inherits from an earlier section, or is blank. Inherited
 * and blank variants carry no source part, so untouched they stay
 * reference-less (inherited) on export.
 */
export async function importHeaderFooters(pkg: DocxPackage): Promise<ImportedBand[]> {
  const documentXml = await pkg.text("word/document.xml");
  const sectPrs = allSectionElements(documentXml);
  if (sectPrs.length === 0) return [];
  const { evenAndOdd } = await sectionBandFacts(pkg, null);
  const docRels = await readRelationships(pkg, "word/_rels/document.xml.rels");
  const bands: ImportedBand[] = [];
  const effective: Record<BandKind, Partial<Record<BandVariant, string>>> = { header: {}, footer: {} };
  let previousTitlePg = false;

  for (const [section, sectPr] of sectPrs.entries()) {
    const { titlePg } = await sectionBandFacts(pkg, sectPr);
    for (const kind of ["header", "footer"] as const) {
      const own: Partial<Record<BandVariant, string>> = {};
      for (const ref of elements(sectPr, `${kind}Reference`)) {
        const variant = (wAttr(ref, "type") ?? "default") as BandVariant;
        const rel = docRels.get(relationshipId(ref));
        const partName = rel ? resolveWordTarget(rel.target) : "";
        if (partName && pkg.hasPart(partName) && !own[variant]) own[variant] = partName;
      }
      Object.assign(effective[kind], own);
      if (section > 0 && Object.keys(own).length === 0 && titlePg === previousTitlePg) continue;

      const variants: BandVariant[] = [
        "default",
        ...(titlePg ? (["first"] as const) : []),
        ...(evenAndOdd ? (["even"] as const) : []),
      ];
      for (const variant of variants) {
        const partName = own[variant] ?? effective[kind][variant];
        // No default part anywhere: no band (first/even still show blank).
        if (!partName && variant === "default") continue;
        const content: JSONContent = partName
          ? await bandFromPart(pkg, partName)
          : { type: "doc", content: [{ type: "paragraph" }] };
        bands.push({
          kind,
          variant,
          section,
          partName: own[variant] ?? "",
          content,
          fingerprint: bandFingerprint(content),
        });
      }
    }
    previousTitlePg = titlePg;
  }
  return bands;
}
