import type { Element } from "@xmldom/xmldom";
import type { JSONContent } from "@tiptap/core";
import type { DocxPackage } from "./package";
import {
  descendants,
  elements,
  firstElement,
  isElement,
  parseXml,
  wAttr,
} from "./xml";
import type { BandKind, BandVariant } from "../headerFooterDoc";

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
]);

/** A stable fingerprint of a band, ignoring where its images are stored. */
export function bandFingerprint(content: JSONContent | undefined): string {
  const json = JSON.stringify(content ?? null, (key, value) =>
    STORAGE_KEYS.has(key) ? undefined : value,
  );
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

function fieldKind(instruction: string): "page" | "pages" | null {
  const name = instruction.trim().split(/\s+/)[0]?.toUpperCase();
  if (name === "PAGE") return "page";
  if (name === "NUMPAGES" || name === "SECTIONPAGES") return "pages";
  return null;
}

async function imageItem(
  drawing: Element,
  loadImage: ImageLoader,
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
      },
    },
  };
}

/** Walk a paragraph's content (runs, hyperlinks, fields, controls) into items. */
async function paragraphItems(
  paragraph: Element,
  loadImage: ImageLoader,
  links: Map<string, { target: string; external: boolean }>,
): Promise<Item[]> {
  const items: Item[] = [];
  // Complex field state: begin -> instruction -> separate -> result -> end.
  let fieldDepth = 0;
  let instruction = "";
  let inResult = false;
  let resultIsField = false;

  const pushText = (text: string, marks: Marks | undefined) => {
    if (!text) return;
    items.push({ kind: "inline", node: { type: "text", text, ...(marks ? { marks } : {}) } });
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
            instruction = "";
            inResult = false;
            resultIsField = false;
          } else if (type === "separate") {
            inResult = true;
            const kind = fieldKind(instruction);
            resultIsField = !!kind;
            if (kind) {
              items.push({ kind: "inline", node: { type: "pageField", attrs: { kind }, ...(marks ? { marks } : {}) } });
            }
          } else if (type === "end") {
            // A field with no result part still shows its value.
            if (!inResult) {
              const kind = fieldKind(instruction);
              if (kind) {
                items.push({ kind: "inline", node: { type: "pageField", attrs: { kind }, ...(marks ? { marks } : {}) } });
              }
            }
            fieldDepth = Math.max(0, fieldDepth - 1);
            inResult = false;
            resultIsField = false;
          }
          break;
        }
        case "instrText":
          instruction += child.textContent ?? "";
          break;
        case "t":
          if (fieldDepth > 0 && (!inResult || resultIsField)) break;
          pushText(child.textContent ?? "", marks);
          break;
        case "tab":
          if (fieldDepth > 0 && (!inResult || resultIsField)) break;
          items.push({ kind: "tab" });
          break;
        case "br":
        case "cr":
          if (fieldDepth > 0 && (!inResult || resultIsField)) break;
          if (wAttr(child, "type") === "page") break;
          items.push({ kind: "inline", node: { type: "hardBreak" } });
          break;
        case "noBreakHyphen":
          pushText("-", marks);
          break;
        case "drawing":
        case "pict":
        case "object": {
          const image = await imageItem(child, loadImage);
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
          const kind = fieldKind(wAttr(child, "instr") ?? "");
          if (kind) {
            const firstRun = firstElement(child, "r");
            const marks = runMarks(firstRun ? firstElement(firstRun, "rPr") : null);
            items.push({ kind: "inline", node: { type: "pageField", attrs: { kind }, ...(marks ? { marks } : {}) } });
          } else {
            await visit(child, linkMark);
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
      blocks.push(...paragraphBlocks(items, alignmentOf(child), allowRow));
    } else if (child.localName === "tbl") {
      const table = await tableNode(child, loadImage, links);
      if (table) blocks.push(table);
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
 * Every header/footer variant Word would show for the document's (last)
 * section: default, plus first-page (when titlePg) and even pages (when
 * evenAndOddHeaders).
 */
export async function importHeaderFooters(pkg: DocxPackage): Promise<ImportedBand[]> {
  const documentXml = await pkg.text("word/document.xml");
  const sectPr = finalSectPr(documentXml);
  if (!sectPr) return [];
  const { titlePg, evenAndOdd } = await sectionBandFacts(pkg, sectPr);
  const docRels = await readRelationships(pkg, "word/_rels/document.xml.rels");
  const bands: ImportedBand[] = [];
  for (const kind of ["header", "footer"] as const) {
    for (const ref of elements(sectPr, `${kind}Reference`)) {
      const variant = (wAttr(ref, "type") ?? "default") as BandVariant;
      if (variant === "first" && !titlePg) continue;
      if (variant === "even" && !evenAndOdd) continue;
      if (bands.some((band) => band.kind === kind && band.variant === variant)) continue;
      const rel = docRels.get(relationshipId(ref));
      const partName = rel ? resolveWordTarget(rel.target) : "";
      if (!partName || !pkg.hasPart(partName)) continue;
      const content = await bandFromPart(pkg, partName);
      bands.push({
        kind,
        variant,
        partName,
        content,
        fingerprint: bandFingerprint(content),
      });
    }
    // With titlePg / evenAndOddHeaders on but no part for the variant, Word
    // shows nothing there (not the default band): an empty variant.
    for (const [variant, enabled] of [["first", titlePg], ["even", evenAndOdd]] as const) {
      if (!enabled || bands.some((band) => band.kind === kind && band.variant === variant)) {
        continue;
      }
      const content: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };
      bands.push({ kind, variant, partName: "", content, fingerprint: bandFingerprint(content) });
    }
  }
  return bands;
}
