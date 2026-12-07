import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DEFAULT_PAGE_LAYOUT } from "../src/lib/docLayout";
import { bandText } from "../src/lib/headerFooterDoc";
import { importHeaderFooters } from "../src/lib/ooxml/headerFooter";
import { writeBandsToPackage } from "../src/lib/ooxml/headerFooterWriter";

/** Data-URL images (as produced by the importer) for the band writer. */
async function loadDataUrlImage(attrs: Record<string, unknown>) {
  const src = String(attrs.src ?? "");
  const match = src.match(/^data:([^;,]+);base64,(.*)$/);
  if (!match) return null;
  return { data: new Uint8Array(Buffer.from(match[2], "base64")), mimeType: match[1] };
}

import type { JSONContent } from "@tiptap/core";
import { DocxPackage } from "../src/lib/ooxml/package";
import {
  parseDocumentXml,
  paragraphText,
  serializeDocumentXml,
  setParagraphText,
  type OoxmlParagraph,
  type OoxmlTable,
} from "../src/lib/ooxml/body";
import { pageSetupToLayout, parsePageSetup } from "../src/lib/ooxml/sections";

const fixtureDir = join(process.cwd(), "tests/fixtures/docx");
const fixtures = ["letterhead.docx", "report.docx", "resume-sidebar.docx"];

function firstDifference(a: string, b: string): string {
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    if (a[i] !== b[i]) {
      return `at ${i}: ${JSON.stringify(a.slice(Math.max(0, i - 40), i + 40))} != ${JSON.stringify(b.slice(Math.max(0, i - 40), i + 40))}`;
    }
  }
  return "no difference";
}

function normalizeEntities(xml: string): string {
  return xml.replace(/&apos;/g, "'").replace(/&quot;/g, '"');
}

async function compareParts(
  left: DocxPackage,
  right: DocxPackage,
  options?: { skipDocumentXml?: boolean },
): Promise<string[]> {
  const diffs: string[] = [];
  const leftParts = left.listParts();
  const rightParts = new Set(right.listParts());
  for (const part of leftParts) {
    if (!rightParts.has(part)) {
      diffs.push(`missing ${part}`);
      continue;
    }
    if (part === "word/document.xml") {
      if (options?.skipDocumentXml) continue;
      const a = normalizeEntities(await left.text(part));
      const b = normalizeEntities(await right.text(part));
      if (a !== b) diffs.push(part);
      continue;
    }
    const a = await left.bytes(part);
    const b = await right.bytes(part);
    if (Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0) diffs.push(part);
  }
  for (const part of rightParts) {
    if (!leftParts.includes(part)) diffs.push(`extra ${part}`);
  }
  return diffs;
}

for (const fixture of fixtures) {
  const input = readFileSync(join(fixtureDir, fixture));
  const pkg = await DocxPackage.load(input);
  const beforeXml = await pkg.text("word/document.xml");
  const parsed = parseDocumentXml(beforeXml);
  const afterXml = serializeDocumentXml(parsed);

  const paragraphCount = parsed.blocks.filter((b) => b.kind === "paragraph").length;
  const tableCount = parsed.blocks.filter((b) => b.kind === "table").length;
  const rawCount = parsed.blocks.filter((b) => b.kind === "raw").length;

  const exact = beforeXml === afterXml;
  const equivalent = normalizeEntities(beforeXml) === normalizeEntities(afterXml);

  const noEditPkg = await DocxPackage.load(await pkg.save());
  const noEditDiffs = await compareParts(pkg, noEditPkg);

  console.log(`\n== ${basename(fixture)} ==`);
  console.log(
    `parts=${pkg.listParts().length} paragraphs=${paragraphCount} tables=${tableCount} rawBlocks=${rawCount}`,
  );
  console.log(
    `document.xml: ${
      exact
        ? "EXACT"
        : equivalent
          ? "EQUIVALENT (entity encoding only)"
          : "DIFF " + firstDifference(beforeXml, afterXml)
    }`,
  );
  console.log(
    `package (no edits): ${noEditDiffs.length === 0 ? "LOSSLESS" : `CHANGED ${noEditDiffs.join(", ")}`}`,
  );

  const setup = await parsePageSetup(pkg);
  const layout = pageSetupToLayout(setup, DEFAULT_PAGE_LAYOUT);
  console.log(
    `page: ${layout.pageSize} ${layout.orientation} margins=${JSON.stringify(layout.margins)}`,
  );

  // Headers/footers: imported as rich bands, every variant Word shows.
  const bands = await importHeaderFooters(pkg);
  console.log(
    `bands: ${
      bands.length === 0
        ? "none"
        : bands
            .map((band) => `${band.kind}/${band.variant}=${JSON.stringify(bandText(band.content).replace(/\s+/g, " ").trim().slice(0, 50))}`)
            .join(" ")
    }`,
  );
  if (bands.length > 0) {
    const forExport = bands.map((band) => ({
      kind: band.kind,
      variant: band.variant,
      content: band.content,
      source: { partName: band.partName, fingerprint: band.fingerprint },
    }));
    // Untouched bands: every part stays byte-identical.
    const untouched = await pkg.clone();
    const untouchedDoc = parseDocumentXml(beforeXml);
    await writeBandsToPackage(untouched, untouchedDoc, forExport, loadDataUrlImage);
    untouched.setText("word/document.xml", serializeDocumentXml(untouchedDoc));
    const untouchedDiffs = await compareParts(pkg, untouched);
    console.log(
      `bands untouched: ${untouchedDiffs.length === 0 ? "LOSSLESS" : `CHANGED ${untouchedDiffs.join(", ")}`}`,
    );
    // Edited band: only its part changes, and it carries the edit.
    const edited = await pkg.clone();
    const editedDoc = parseDocumentXml(beforeXml);
    const firstIndex = forExport.findIndex((band) => band.source.partName);
    const first = forExport[firstIndex];
    const rest = forExport.filter((_, index) => index !== firstIndex);
    const editedBand = {
      ...first,
      content: {
        type: "doc",
        content: [
          ...(first.content.content ?? []),
          { type: "paragraph", content: [{ type: "text", text: "Band edit" }] },
        ],
      },
    };
    await writeBandsToPackage(edited, editedDoc, [editedBand, ...rest], loadDataUrlImage);
    edited.setText("word/document.xml", serializeDocumentXml(editedDoc));
    const editedDiffs = (await compareParts(pkg, edited)).filter(
      (part) => !part.endsWith(".rels") && !part.startsWith("extra word/media/"),
    );
    const editedXml = edited.hasPart(first.source.partName)
      ? await edited.text(first.source.partName)
      : "";
    const reimported = (await importHeaderFooters(edited)).find(
      (band) => band.kind === first.kind && band.variant === first.variant,
    );
    const ok =
      editedDiffs.length === 1 &&
      editedDiffs[0] === first.source.partName &&
      editedXml.includes("Band edit") &&
      bandText(reimported?.content).includes("Band edit");
    // Unchanged blocks inside the edited band go back verbatim.
    const firstSource = first.content.content?.[0]?.attrs?.ooxml as { xml?: string } | undefined;
    const verbatim = !!firstSource?.xml && editedXml.includes(firstSource.xml);
    console.log(
      `band edit (${first.kind}/${first.variant}): ${ok ? "OK" : `FAILED ${editedDiffs.join(", ")}`}, original blocks ${verbatim ? "VERBATIM" : "REWRITTEN"}`,
    );

    // Editing a paragraph's text keeps its original paragraph properties.
    const retexted = await pkg.clone();
    const retextedDoc = parseDocumentXml(beforeXml);
    let changedSource: { pPr?: string } | undefined;
    const retext = (nodes: JSONContent[] | undefined): JSONContent[] | undefined =>
      nodes?.map((node) => {
        if (!changedSource && node.attrs?.ooxml?.pPr && JSON.stringify(node).includes('"text"')) {
          changedSource = node.attrs.ooxml;
          const swap = (inner: JSONContent): JSONContent =>
            inner.type === "text"
              ? { ...inner, text: `${inner.text} (edited)` }
              : { ...inner, content: inner.content?.map(swap) };
          return swap(node);
        }
        return { ...node, content: retext(node.content) };
      });
    const retextedBand = { ...first, content: { ...first.content, content: retext(first.content.content) } };
    await writeBandsToPackage(retexted, retextedDoc, [retextedBand, ...rest], loadDataUrlImage);
    const retextedXml = await retexted.text(first.source.partName);
    const keptPPr = !changedSource?.pPr || retextedXml.includes(changedSource.pPr);
    console.log(
      `band paragraph edit: ${retextedXml.includes("(edited)") && keptPPr ? "OK (original paragraph properties kept)" : "FAILED"}`,
    );
  }

  let editableParagraph: OoxmlParagraph | undefined = parsed.blocks.find(
    (b): b is OoxmlParagraph =>
      b.kind === "paragraph" && paragraphText(b).trim().length > 0,
  );
  let editableTable: OoxmlTable | undefined;

  if (!editableParagraph) {
    const table = parsed.blocks.find((b): b is OoxmlTable => b.kind === "table");
    if (table) {
      for (const row of table.rows) {
        for (const cell of row.cells) {
          const p = cell.paragraphs.find((candidate) =>
            paragraphText(candidate).trim().length > 0,
          );
          if (p) {
            editableParagraph = p;
            editableTable = table;
            break;
          }
        }
        if (editableParagraph) break;
      }
    }
  }

  if (editableParagraph) {
    const original = paragraphText(editableParagraph);
    setParagraphText(editableParagraph, "OOXML adapter edit");
    if (editableTable) editableTable.dirty = true;
    const editedXml = serializeDocumentXml(parsed);
    pkg.setText("word/document.xml", editedXml);

    const editedPkg = await DocxPackage.load(await pkg.save());
    const changedParts = await compareParts(pkg, editedPkg, {
      skipDocumentXml: true,
    });
    const reparsed = parseDocumentXml(await editedPkg.text("word/document.xml"));
    const editedTexts: string[] = [];
    for (const block of reparsed.blocks) {
      if (block.kind === "paragraph") {
        editedTexts.push(paragraphText(block));
      } else if (block.kind === "table") {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            for (const paragraph of cell.paragraphs) {
              editedTexts.push(paragraphText(paragraph));
            }
          }
        }
      }
    }
    const editedText = editedTexts.find((text) =>
      text.includes("OOXML adapter edit"),
    );

    console.log(
      `edit round-trip: ${editedText ? "OK" : "FAILED"}${editableTable ? " (table cell)" : ""} (was ${JSON.stringify(original.slice(0, 40))})`,
    );
    console.log(
      `other parts after edit: ${changedParts.length === 0 ? "UNCHANGED" : `CHANGED ${changedParts.join(", ")}`}`,
    );
  }
}
