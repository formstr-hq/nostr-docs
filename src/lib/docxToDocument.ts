import type { JSONContent } from "@tiptap/core";
import { DEFAULT_PAGE_LAYOUT, type PageLayout } from "./docLayout";
import { base64ToBytes, bytesToBase64 } from "./base64";
import { fetchEncryptedBase64 } from "./encryptedBlob";
import type { OoxmlSource } from "./documentFormat";
import { DocxPackage } from "./ooxml/package";
import { parseDocumentXml, serializeDocumentXml } from "./ooxml/body";
import { resolveImageBlocks } from "./ooxml/images";
import { ooxmlToRichDocument } from "./ooxml/rich";
import { applyRichDocumentToOoxml } from "./ooxml/writer";
import { pageSetupToLayout, parsePageSetup, applyLayoutToSection } from "./ooxml/sections";
import { importHeaderFooters, type BandSource } from "./ooxml/headerFooter";
import { writeBandsToPackage, type BandForExport } from "./ooxml/headerFooterWriter";
import { fetchEncryptedBytes } from "./encryptedBlob";
import { dataUrlToBytes } from "./base64";
import { PAGE_FOOTER, PAGE_HEADER, type BandVariant } from "./headerFooterDoc";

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
    if (node.type === "ooxmlBlock") count += 1;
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
  const parsed = parseDocumentXml(documentXml);
  await resolveImageBlocks(parsed, pkg);
  const body = ooxmlToRichDocument(parsed);
  // Headers/footers (every variant Word shows) are document content: band
  // nodes carrying their source part, so untouched ones export unchanged.
  const bands = await importHeaderFooters(pkg);
  const bandNode = (band: (typeof bands)[number]): JSONContent => ({
    type: band.kind === "header" ? PAGE_HEADER : PAGE_FOOTER,
    attrs: {
      variant: band.variant,
      content: band.content,
      source: { partName: band.partName, fingerprint: band.fingerprint },
    },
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
  const layout = pageSetupToLayout(setup, {
    ...DEFAULT_PAGE_LAYOUT,
    canvasType: "page",
  });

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
      if (bands.some((band) => band.kind === kind && band.variant === variant)) continue;
      bands.push({
        kind,
        variant,
        content: node.attrs?.content ?? { type: "doc", content: [{ type: "paragraph" }] },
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
      const response = await fetch(src);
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
 * Write an edited rich document back into its original DOCX package. The body
 * is rebuilt from editable paragraphs/tables; raw `ooxmlBlock` nodes are
 * re-emitted; every other part (headers/footers, media, comments, footnotes,
 * styles) is left untouched.
 */
export async function richDocumentToDocxBlob(
  packageBase64: string,
  doc: JSONContent,
  layout?: PageLayout,
): Promise<Blob> {
  const pkg = await DocxPackage.load(base64ToBytes(packageBase64));
  const parsed = parseDocumentXml(await pkg.text("word/document.xml"));
  applyRichDocumentToOoxml(parsed, doc);
  if (layout) applyLayoutToSection(parsed, layout);
  await writeBandsToPackage(pkg, parsed, bandsForExport(doc), loadBandImage);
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
