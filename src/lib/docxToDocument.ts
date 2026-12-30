import type { JSONContent } from "@tiptap/core";
import { DEFAULT_PAGE_LAYOUT, type PageLayout } from "./docLayout";
import { base64ToBytes, bytesToBase64 } from "./base64";
import { fetchEncryptedBase64 } from "./encryptedBlob";
import type { OoxmlSource } from "./documentFormat";
import { DocxPackage } from "./ooxml/package";
import { parseDocumentXml, serializeDocumentXml } from "./ooxml/body";
import { resolveImageBlocks } from "./ooxml/images";
import { ooxmlToRichDocument } from "./ooxml/rich";
import { readNoteTexts } from "./ooxml/notes";
import { isHorizontalLine } from "./ooxml/rule";
import { applyRichDocumentToOoxml } from "./ooxml/writer";
import { giveCopiedNotesTheirOwn } from "./ooxml/noteCopies";
import { bodyLinks, embedNewImages } from "./ooxml/bodyImages";
import { readThemeFonts } from "./ooxml/theme";
import { tableLook, tableStylesFromXml } from "./ooxml/tables";
import {
  cssLineHeight,
  readCharStyleLooks,
  readDocumentDefaults,
  readStyleLooks,
  styleBreakRules,
  styleBreaksOf,
} from "./ooxml/styles";
import { readNumbering } from "./ooxml/numbering";
import { readWordStyles } from "./ooxml/paragraphStyles";
import { applyListNumbering } from "./ooxml/lists";

/** The paragraph styles the body uses, other than the default one. */
function usedParagraphStyles(parsed: OoxmlDocument): Set<string> {
  const ids = new Set<string>();
  const add = (paragraph: OoxmlParagraph) => {
    if (paragraph.styleId) ids.add(paragraph.styleId);
  };
  for (const block of parsed.blocks) {
    if (block.kind === "paragraph") add(block);
    else if (block.kind === "table") block.rows.forEach((row) => row.cells.forEach((cell) => cell.paragraphs.forEach(add)));
  }
  for (const [id, style] of parsed.wordStyles ?? []) {
    if (style.type === "paragraph" && /^Normal$/i.test(id)) ids.delete(id);
  }
  return ids;
}

/** The character styles the body's text uses. */
function usedCharacterStyles(parsed: OoxmlDocument): Set<string> {
  const ids = new Set<string>();
  const add = (paragraph: OoxmlParagraph) => paragraph.runs.forEach((run) => run.styleId && ids.add(run.styleId));
  for (const block of parsed.blocks) {
    if (block.kind === "paragraph") add(block);
    else if (block.kind === "table") block.rows.forEach((row) => row.cells.forEach((cell) => cell.paragraphs.forEach(add)));
  }
  return ids;
}

/**
 * What the body's text needs from the rest of the package: the theme's fonts,
 * the styles and the lists. Import and export read the same, so an untouched
 * paragraph is recognised as untouched.
 */
async function readPackageStyles(parsed: OoxmlDocument, pkg: DocxPackage): Promise<void> {
  parsed.themeFonts = await readThemeFonts(pkg);
  parsed.wordStyles = await readWordStyles(pkg);
  parsed.numbering = await readNumbering(pkg);
  // Where Word lets pages break around each paragraph style (keep with next, …).
  const paragraphStyles = [...parsed.wordStyles].filter(([, style]) => style.type === "paragraph").map(([id]) => id);
  parsed.breakRules = styleBreakRules(
    pkg.hasPart("word/styles.xml") ? await pkg.text("word/styles.xml") : undefined,
    paragraphStyles,
  );
}
import {
  allSectionElements,
  applyLayoutToSection,
  pageSetupToLayout,
  parsePageSetup,
  sectionFromElement,
} from "./ooxml/sections";
import { sectionLayout, setupDiff, type SectionSetup } from "./sections";
import { importHeaderFooters, type BandSource } from "./ooxml/headerFooter";
import { writeSectionsToPackage, type BandForExport } from "./ooxml/headerFooterWriter";
import type { OoxmlDocument, OoxmlParagraph } from "./ooxml/body";
import { fetchEncryptedBytes } from "./encryptedBlob";
import { dataUrlToBytes } from "./base64";
import { PAGE_FOOTER, PAGE_HEADER, type BandVariant } from "./headerFooterDoc";
import { blossomFetch } from "../blossom/request";

export interface DocxImportResult {
  doc: JSONContent;
  layout: PageLayout;
  /** Base64 of the original package, kept as the DOCX export source. */
  packageBase64: string;
  messages: string[];
}

/**
 * Resolve the package bytes for export. New imports store an encrypted Blossom
 * reference; older/device-only imports may still carry the inline base64.
 */
export async function resolveOoxmlPackageBase64(
  source?: string | OoxmlSource,
): Promise<string | undefined> {
  const inline = typeof source === "string" ? source : source?.package;
  if (inline) return inline;
  const ref = typeof source === "object" ? source?.packageRef : undefined;
  return ref ? fetchEncryptedBase64(ref) : undefined;
}

function countRawBlocks(doc: JSONContent): number {
  let count = 0;
  const visit = (node: JSONContent) => {
    // A horizontal line is drawn as one: nothing is hidden there.
    if (node.type === "ooxmlBlock" && !isHorizontalLine(String(node.attrs?.xml ?? ""))) count += 1;
    for (const child of node.content ?? []) visit(child);
  };
  visit(doc);
  return count;
}

/**
 * DOCX -> canonical rich document using our own OOXML adapter.
 *
 * Supported content (paragraphs, headings, simple tables, numbered lists) maps
 * to editable rich nodes. Unsupported blocks (drawings, merged tables, fields,
 * tracked changes, content controls, …) become `ooxmlBlock` placeholders that
 * carry their raw XML, and the original DOCX package is retained for lossless
 * export.
 */
export async function docxToRichDocument(
  data: ArrayBuffer,
): Promise<DocxImportResult> {
  const pkg = await DocxPackage.load(data);
  const documentXml = await pkg.text("word/document.xml");
  const parsed = parseDocumentXml(documentXml, await bodyLinks(pkg));
  await readPackageStyles(parsed, pkg);
  applyListNumbering(parsed, parsed.wordStyles!, parsed.numbering!);
  await resolveImageBlocks(parsed, pkg);
  // Sections: the first section's page setup is the document layout; later
  // sections store what differs (see lib/sections).
  const sectionElements = allSectionElements(documentXml);
  // Where Word draws the header and footer in the first section's margins.
  const firstMargins = sectionElements[0] ? sectionFromElement(sectionElements[0]).margins : undefined;
  const sectionLayouts = sectionElements.map((sectPr) =>
    pageSetupToLayout(
      { section: sectionFromElement(sectPr), headers: [], footers: [] },
      { ...DEFAULT_PAGE_LAYOUT, canvasType: "page" },
    ),
  );
  const setups: (SectionSetup | null)[] = [null];
  for (let index = 1; index < sectionLayouts.length; index += 1) {
    const previous = sectionLayout(sectionLayouts[0], setups, index - 1);
    setups.push(setupDiff(previous, sectionLayouts[index]));
  }
  const notes = await readNoteTexts(pkg);
  // A plain paragraph as Word draws it, and each style the body uses.
  const defaults = await readDocumentDefaults(pkg, parsed.themeFonts ?? {});
  const styleLooks = await readStyleLooks(pkg, parsed.themeFonts ?? {}, usedParagraphStyles(parsed));
  const stylesXml = pkg.hasPart("word/styles.xml") ? await pkg.text("word/styles.xml") : undefined;
  const tableStyles = tableStylesFromXml(stylesXml);
  const body = ooxmlToRichDocument(parsed, {
    tableLook: (table) =>
      tableLook(table, tableStyles, { fontFamily: defaults.fontFamily, fontSizePt: defaults.fontSizePt }),
    sectionBreak: (index) => ({ ...(setups[index] ?? {}) }),
    noteText: (kind, id) => notes.get(`${kind}:${id}`) ?? "",
    paragraphBreaks: (styleId) => styleBreaksOf(parsed.breakRules, styleId),
    paragraphFont: (styleId) => {
      const look = styleId ? styleLooks[styleId] : undefined;
      return { fontFamily: look?.fontFamily ?? defaults.fontFamily, fontSizePt: look?.fontSizePt ?? defaults.fontSizePt };
    },
  });
  // Headers/footers (every variant Word shows) are document content: band
  // nodes carrying their source part, so untouched ones export unchanged.
  const bands = await importHeaderFooters(pkg);
  const bandNode = (band: (typeof bands)[number]): JSONContent => ({
    type: band.kind === "header" ? PAGE_HEADER : PAGE_FOOTER,
    attrs: {
      variant: band.variant,
      section: band.section,
      source: { partName: band.partName, fingerprint: band.fingerprint },
    },
    // The band's blocks are the node's children (real document content).
    content: band.content.content ?? [{ type: "paragraph" }],
  });
  const doc: JSONContent = {
    ...body,
    content: [
      ...bands.filter((band) => band.kind === "header").map(bandNode),
      ...(body.content ?? []),
      ...bands.filter((band) => band.kind === "footer").map(bandNode),
    ],
  };
  const setup = await parsePageSetup(pkg);
  const pageSetup =
    sectionLayouts[0] ??
    pageSetupToLayout(setup, {
      ...DEFAULT_PAGE_LAYOUT,
      canvasType: "page",
    });
  // The page draws a plain paragraph with the document's own font, size,
  // line spacing and space around it, on Word's white paper.
  const layout: PageLayout = {
    ...pageSetup,
    ...(defaults.fontFamily ? { fontFamily: defaults.fontFamily } : {}),
    fontSizePt: defaults.fontSizePt,
    lineHeight: Math.max(1, cssLineHeight(defaults.line, defaults.fontFamily, defaults.fontSizePt)),
    word: {
      spaceBeforePt: defaults.spaceBeforePt,
      spaceAfterPt: defaults.spaceAfterPt,
      styles: styleLooks,
      charStyles: await readCharStyleLooks(pkg, parsed.themeFonts ?? {}, usedCharacterStyles(parsed)),
      // Word's default is half an inch.
      headerPt: (firstMargins?.headerTwips ?? 720) / 20,
      footerPt: (firstMargins?.footerTwips ?? 720) / 20,
    },
  };

  const rawBlocks = countRawBlocks(doc);
  const messages: string[] = [];
  if (rawBlocks > 0) {
    messages.push(
      `Preserved ${rawBlocks} unsupported Word block${rawBlocks === 1 ? "" : "s"} as read-only.`,
    );
  }

  return {
    doc,
    layout,
    packageBase64: bytesToBase64(new Uint8Array(data)),
    messages,
  };
}

/** Section settings at each section start, in order ([0] = first section). */
function sectionStartsOf(doc: JSONContent): (SectionSetup | null)[] {
  const starts: (SectionSetup | null)[] = [null];
  (doc.content ?? []).forEach((node, index) => {
    if (node.type === "pageBreak" && node.attrs?.section) starts.push(node.attrs.section);
    if (node.type === "page" && index > 0 && node.attrs?.section) starts.push(node.attrs.section);
  });
  return starts;
}

/** Header/footer band nodes of a rich doc (top level or inside pages). */
function bandsForExport(doc: JSONContent): BandForExport[] {
  const bands: BandForExport[] = [];
  const visit = (nodes: JSONContent[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.type === "page") {
        visit(node.content);
        continue;
      }
      if (node.type !== PAGE_HEADER && node.type !== PAGE_FOOTER) continue;
      const kind = node.type === PAGE_HEADER ? "header" : "footer";
      const variant = (node.attrs?.variant as BandVariant) ?? "default";
      const section = Number(node.attrs?.section) || 0;
      if (
        bands.some(
          (band) => band.kind === kind && band.variant === variant && (band.section ?? 0) === section,
        )
      ) {
        continue;
      }
      bands.push({
        kind,
        variant,
        section: Number(node.attrs?.section) || 0,
        // Band content is the node's children (an attribute in older docs).
        content:
          node.content && node.content.length > 0
            ? { type: "doc", content: node.content }
            : (node.attrs?.content ?? { type: "doc", content: [{ type: "paragraph" }] }),
        source: (node.attrs?.source as BandSource | null) ?? null,
      });
    }
  };
  visit(doc.content);
  return bands;
}

/** Bytes (and size, when the browser can tell) of a header/footer image. */
async function loadBandImage(attrs: Record<string, unknown>) {
  const src = String(attrs.src ?? "");
  if (!src) return null;
  try {
    let data: Uint8Array;
    let mimeType = String(attrs.mimeType ?? "image/png");
    if (src.startsWith("data:")) {
      const decoded = dataUrlToBytes(src);
      data = decoded.bytes;
      mimeType = decoded.mimeType;
    } else if (attrs.decryptionKey && attrs.decryptionNonce) {
      data = await fetchEncryptedBytes({
        src,
        decryptionKey: String(attrs.decryptionKey),
        decryptionNonce: String(attrs.decryptionNonce),
      } as Parameters<typeof fetchEncryptedBytes>[0]);
    } else {
      const response = await blossomFetch(src);
      if (!response.ok) return null;
      data = new Uint8Array(await response.arrayBuffer());
    }
    let width: number | undefined;
    let height: number | undefined;
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(new Blob([data as BlobPart], { type: mimeType }));
        width = bitmap.width;
        height = bitmap.height;
        bitmap.close();
      } catch {
        // Size stays unknown; the writer falls back to the node's attributes.
      }
    }
    return { data, mimeType, width, height };
  } catch (error) {
    console.warn("DOCX export: could not load a header/footer image", error);
    return null;
  }
}

/**
 * Write an edited rich document back into its original DOCX package. Blocks that
 * didn't change keep their exact XML, edited ones are rewritten, raw
 * `ooxmlBlock` nodes are re-emitted, new pictures are added; every other part (headers/footers, media, comments, footnotes,
 * styles) is left untouched.
 */
export async function richDocumentToDocxBlob(
  packageBase64: string,
  doc: JSONContent,
  layout?: PageLayout,
): Promise<Blob> {
  const pkg = await DocxPackage.load(base64ToBytes(packageBase64));
  const parsed = parseDocumentXml(await pkg.text("word/document.xml"), await bodyLinks(pkg));
  await readPackageStyles(parsed, pkg);
  applyRichDocumentToOoxml(parsed, await embedNewImages(pkg, await giveCopiedNotesTheirOwn(pkg, doc), loadBandImage));
  // Each section's page setup goes into the sectPr that ends it.
  const starts = sectionStartsOf(doc);
  await writeSectionsToPackage(pkg, parsed, {
    bands: bandsForExport(doc),
    loadImage: loadBandImage,
    applyGeometry: layout
      ? (sectPrXml, section) => {
          const target: Pick<OoxmlDocument, "sectPrXml"> = { sectPrXml };
          applyLayoutToSection(target as OoxmlDocument, sectionLayout(layout, starts, section));
          return target.sectPrXml ?? sectPrXml;
        }
      : undefined,
  });
  pkg.setText("word/document.xml", serializeDocumentXml(parsed));
  const bytes = await pkg.save();
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  return new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}
