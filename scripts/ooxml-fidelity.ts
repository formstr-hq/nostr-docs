import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DEFAULT_PAGE_LAYOUT, normalizePageLayout, wordBandPlace } from "../src/lib/docLayout";
import { tableLook, tableStylesFromXml } from "../src/lib/ooxml/tables";
import { charStyleLooks, cssLineHeight, documentDefaultsFromStyles, styleBreakRules, styleLooks } from "../src/lib/ooxml/styles";
import { docxToRichDocument } from "../src/lib/docxToDocument";
import { applyListNumbering } from "../src/lib/ooxml/lists";
import { numberingFromXml } from "../src/lib/ooxml/numbering";
import { stylesFromXml } from "../src/lib/ooxml/paragraphStyles";
import { parseXml } from "../src/lib/ooxml/xml";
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
  type OoxmlDocument,
  type OoxmlParagraph,
  type OoxmlTable,
} from "../src/lib/ooxml/body";
import { applyRichDocumentToOoxml } from "../src/lib/ooxml/writer";
import { isPageBreakOnly, ooxmlToRichDocument } from "../src/lib/ooxml/rich";
import { FLOW_RULES } from "../src/lib/pageFlow";
import { giveCopiedNotesTheirOwn } from "../src/lib/ooxml/noteCopies";
import { readNoteTexts } from "../src/lib/ooxml/notes";
import { wordColor } from "../src/lib/ooxml/runFormat";
import { pageSetupLayout, withChangedStyles, type PageLayout } from "../src/lib/docLayout";
import { unwrapPages, wrapInPages } from "../src/components/editor/pageSheets";
import { HORIZONTAL_LINE, horizontalLineStyle, isHorizontalLine } from "../src/lib/ooxml/rule";
import { embedNewImages } from "../src/lib/ooxml/bodyImages";
import { applyLayoutToSection, pageSetupToLayout, parsePageSetup, sectionFromElement } from "../src/lib/ooxml/sections";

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


// ---- Saving an edited document back into its Word file -----------------------------------------

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) {
    failures += 1;
    process.exitCode = 1;
  }
  console.log(`${label}: ${ok ? "OK" : `FAILED ${detail}`}`);
}

const blockXml = (block: ReturnType<typeof parseDocumentXml>["blocks"][number]) =>
  block.kind === "raw" || block.kind === "image" ? block.xml : block.originalXml;

const paragraphNodeOf = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

for (const fixture of fixtures) {
  console.log(`\n== save back: ${fixture} ==`);
  const pkg = await DocxPackage.load(readFileSync(join(fixtureDir, fixture)));
  const xml = await pkg.text("word/document.xml");
  const rich = () => ooxmlToRichDocument(parseDocumentXml(xml));
  const originals = parseDocumentXml(xml).blocks.map(blockXml);

  const untouched = parseDocumentXml(xml);
  applyRichDocumentToOoxml(untouched, rich());
  check(
    "no edits",
    untouched.blocks.length === originals.length &&
      untouched.blocks.every((block, i) => blockXml(block) === originals[i] && !("dirty" in block && block.dirty)),
    `${untouched.blocks.length} blocks, ${originals.length} before`,
  );

  // A new paragraph at the top must not shift anything below it.
  const inserted = parseDocumentXml(xml);
  const doc = rich();
  applyRichDocumentToOoxml(inserted, { ...doc, content: [paragraphNodeOf("Added at the top"), ...(doc.content ?? [])] });
  check(
    "insert at the top keeps every other block verbatim",
    inserted.blocks.length === originals.length + 1 &&
      inserted.blocks.slice(1).every((block, i) => blockXml(block) === originals[i] && !("dirty" in block && block.dirty)),
  );

  // Removing a block removes only that one.
  const removed = parseDocumentXml(xml);
  const all = rich().content ?? [];
  const victim = all.findIndex((node) => node.type === "paragraph" && node.content?.length);
  if (victim !== -1 && all.length === originals.length) {
    applyRichDocumentToOoxml(removed, { type: "doc", content: all.filter((_, i) => i !== victim) });
    const expected = originals.filter((_, i) => i !== victim);
    check(
      "removing a paragraph removes only it",
      removed.blocks.length === expected.length && removed.blocks.every((block, i) => blockXml(block) === expected[i]),
    );
  }
}

{
  console.log("\n== save back: formatting the editor doesn't show ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const body = [
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>',
    '<w:p><w:bookmarkStart w:id="1" w:name="here"/><w:r><w:t xml:space="preserve">Plain then </w:t></w:r><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>marked</w:t></w:r><w:r><w:t xml:space="preserve"> and the end.</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>',
    '<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r><w:hyperlink r:id="rId9"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>our site</w:t></w:r></w:hyperlink><w:r><w:t>.</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>Second item</w:t></w:r></w:p>',
    '<w:p><w:r><w:t>Before</w:t><w:br w:type="page"/></w:r></w:p>',
    '<w:tbl><w:tblPr><w:tblStyle w:val="Fancy"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:tcPr><w:shd w:val="clear" w:fill="EEEEEE"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  ];
  const xml = `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join("")}</w:body></w:document>`;
  const links = new Map([["rId9", "https://formstr.app"]]);
  const doc = ooxmlToRichDocument(parseDocumentXml(xml, links));
  const apply = (edit: (nodes: JSONContent[]) => JSONContent[]) => {
    const parsed = parseDocumentXml(xml, links);
    applyRichDocumentToOoxml(parsed, { type: "doc", content: edit(structuredClone(doc.content ?? [])) });
    return serializeDocumentXml(parsed);
  };
  const findText = (nodes: JSONContent[], text: string): JSONContent => {
    for (const node of nodes) {
      if (node.type === "text" && node.text?.includes(text)) return node;
      if (node.content) {
        const found = findText(node.content, text);
        if (found.text) return found;
      }
    }
    return {};
  };

  const edited = apply((nodes) => {
    const text = findText(nodes, "end.");
    text.text = text.text!.replace("end.", "finish.");
    return nodes;
  });
  check("editing a word keeps highlighting", edited.includes('<w:highlight w:val="yellow"/>') && edited.includes("finish."), edited);
  check("editing keeps bookmarks", edited.includes('w:name="here"'));

  const linked = apply((nodes) => {
    findText(nodes, "our site").text = "our new site";
    return nodes;
  });
  check("an edited link stays the same link", /<w:hyperlink[^>]*r:id="rId9"/.test(linked) && linked.includes("our new site"), linked);

  const listed = apply((nodes) => {
    const list = nodes.find((node) => node.type === "bulletList" || node.type === "orderedList")!;
    list.content!.splice(1, 0, { type: "listItem", content: [paragraphNodeOf("In between")] });
    return nodes;
  });
  check("a new list item is numbered like its neighbours", (listed.match(/<w:numId w:val="3"\/>/g) ?? []).length === 3, listed);

  const breaks = apply((nodes) => [...nodes, paragraphNodeOf("More")]);
  check("page breaks survive", breaks.includes('w:type="page"'));

  const rowed = apply((nodes) => {
    const table = nodes.find((node) => node.type === "table")!;
    table.content!.push({
      type: "tableRow",
      content: [
        { type: "tableCell", content: [paragraphNodeOf("C")] },
        { type: "tableCell", content: [paragraphNodeOf("D")] },
      ],
    });
    return nodes;
  });
  check("a new table row keeps the table's style", rowed.includes('w:val="Fancy"') && rowed.includes(">D<") && (rowed.match(/<w:tr[ >]/g) ?? []).length === 2, rowed);

  const rich = apply((nodes) => [
    ...nodes,
    { type: "paragraph", attrs: { textAlign: "center" }, content: [{ type: "text", text: "Under", marks: [{ type: "underline" }] }] },
    { type: "codeBlock", content: [{ type: "text", text: "let a = 1;\nlet b = 2;" }] },
    { type: "horizontalRule" },
    { type: "paragraph", content: [{ type: "text", text: "new link", marks: [{ type: "link", attrs: { href: "https://example.com/?a=1&b=2" } }] }] },
  ]);
  check("underline and alignment are written", rich.includes('<w:u w:val="single"/>') && rich.includes('<w:jc w:val="center"/>'), rich);
  check("code lines are written", rich.includes("let a = 1;") && rich.includes("let b = 2;"));
  const reread = ooxmlToRichDocument(parseDocumentXml(rich, links));
  check("a new link reads back as a link", JSON.stringify(reread).includes("https://example.com/?a=1&b=2"), rich);

  // Page setup is only written where it was changed.
  const custom =
    '<w:sectPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:pgSz w:w="9000" w:h="13000"/><w:pgMar w:top="1134" w:right="1701" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';
  const shown = pageSetupToLayout(
    { section: sectionFromElement(parseXml(custom).documentElement!), headers: [], footers: [] },
    DEFAULT_PAGE_LAYOUT,
  );
  const setup = { sectPrXml: custom } as OoxmlDocument;
  applyLayoutToSection(setup, shown);
  check("an unchanged custom page size and margins stay exact", setup.sectPrXml === custom, setup.sectPrXml);
  applyLayoutToSection(setup, { ...shown, margins: { ...shown.margins, left: 1 } });
  check(
    "a changed margin changes only itself",
    setup.sectPrXml?.replace('w:left="1440"', 'w:left="1701"') === custom,
    setup.sectPrXml,
  );

  // The editor's empty last line isn't added to the file.
  const ended = parseDocumentXml(serializeDocumentXml(parseDocumentXml(rich, links)), links);
  const before = serializeDocumentXml(ended);
  const shownDoc = ooxmlToRichDocument(ended);
  applyRichDocumentToOoxml(ended, { ...shownDoc, content: [...(shownDoc.content ?? []), { type: "paragraph" }] });
  check("the editor's empty last line isn't saved", serializeDocumentXml(ended) === before);

  // Pictures added in the editor go into the package.
  const pkg = await DocxPackage.load(readFileSync(join(fixtureDir, "report.docx")));
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const withImage = await embedNewImages(
    pkg,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Before " },
            { type: "encryptedFile", attrs: { src: png, mimeType: "image/png", filename: "dot.png" } },
            { type: "text", text: " after" },
          ],
        },
      ],
    },
    loadDataUrlImage,
  );
  check(
    "a picture added in a line of text is embedded",
    withImage.content?.length === 3 &&
      withImage.content[1].type === "ooxmlImage" &&
      pkg.listParts().some((part) => part.startsWith("word/media/pages_image")) &&
      (await pkg.text("word/_rels/document.xml.rels")).includes("rIdPagespages_image1png") &&
      (await pkg.text("[Content_Types].xml")).includes('"png"'),
  );
}

{
  console.log("\n== bookmarks and other markers between paragraphs ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const body = [
    '<w:bookmarkStart w:id="3" w:name="abstract"/>',
    "<w:p><w:r><w:t>Abstract</w:t></w:r></w:p>",
    '<w:bookmarkEnd w:id="3"/>',
    "<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>",
    '<w:commentRangeStart w:id="5"/>',
    '<w:tbl><w:tblPr><w:tblStyle w:val="Fancy"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      "<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>",
    '<w:bookmarkStart w:id="8" w:name="citations"/>',
    "<w:p><w:r><w:t>Last line</w:t></w:r></w:p>",
    '<w:bookmarkEnd w:id="8"/>',
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>',
  ];
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join("")}</w:body></w:document>`;
  const parsed = parseDocumentXml(xml);
  const doc = ooxmlToRichDocument(parsed);
  check(
    "markers between paragraphs show no grey box",
    parsed.blocks.every((block) => block.kind !== "raw") &&
      !JSON.stringify(doc).includes('"ooxmlBlock"'),
    JSON.stringify(parsed.blocks.map((block) => block.kind)),
  );
  check("markers come back exactly when nothing is edited", serializeDocumentXml(parseDocumentXml(xml)) === xml, serializeDocumentXml(parseDocumentXml(xml)));

  const edit = (nodes: JSONContent[]): JSONContent[] =>
    nodes.map((node) =>
      node.type === "text"
        ? { ...node, text: node.text === "Abstract" ? "Summary" : node.text === "Cell" ? "Cell edited" : node.text }
        : { ...node, content: node.content ? edit(node.content) : undefined },
    );
  const editedParsed = parseDocumentXml(xml);
  applyRichDocumentToOoxml(editedParsed, { type: "doc", content: edit(structuredClone(doc.content ?? [])) });
  const edited = serializeDocumentXml(editedParsed);
  const order = (...parts: string[]) => parts.every((part, i) => i === 0 || edited.indexOf(parts[i - 1]) < edited.indexOf(part));
  check(
    "an edited paragraph and table keep their markers in place",
    edited.includes("Summary") &&
      edited.includes("Cell edited") &&
      order('w:name="abstract"', "Summary", '<w:bookmarkEnd w:id="3"/>', "Body text.", '<w:commentRangeStart w:id="5"/>', "Cell edited", 'w:name="citations"', "Last line", '<w:bookmarkEnd w:id="8"/>', "<w:sectPr"),
    edited,
  );
}

{
  console.log("\n== Word's horizontal line ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const V = 'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
  const line =
    '<w:p><w:r><w:pict><v:rect id="_x0000_i1025" style="width:468pt;height:1.5pt" o:hralign="center" o:hrstd="t" o:hr="t" fillcolor="#a0a0a0" stroked="f"/></w:pict></w:r></w:p>';
  const xml = `<w:document xmlns:w="${W}" ${V}><w:body><w:p><w:r><w:t>Above</w:t></w:r></w:p>${line}<w:p><w:r><w:t>Below</w:t></w:r></w:p></w:body></w:document>`;
  const doc = ooxmlToRichDocument(parseDocumentXml(xml));
  const node = doc.content?.find((child) => child.type === "ooxmlBlock");
  check("a horizontal line is labelled as one", node?.attrs?.label === HORIZONTAL_LINE, JSON.stringify(node?.attrs?.label));
  check(
    "it is drawn grey and 1.5pt thick",
    horizontalLineStyle(String(node?.attrs?.xml)).includes("height:1.5pt;background:#a0a0a0"),
    horizontalLineStyle(String(node?.attrs?.xml)),
  );
  check(
    "a line next to text is not taken for one",
    !isHorizontalLine(line.replace("</w:pict></w:r>", "</w:pict></w:r><w:r><w:t>caption</w:t></w:r>")),
  );
  const parsed = parseDocumentXml(xml);
  const edited = structuredClone(doc.content ?? []);
  edited[0] = { type: "paragraph", content: [{ type: "text", text: "Above, edited" }] };
  applyRichDocumentToOoxml(parsed, { type: "doc", content: edited });
  const out = serializeDocumentXml(parsed);
  check(
    "the line is saved back as it was",
    out.includes('style="width:468pt;height:1.5pt"') && out.includes("Above, edited") && out.includes("Below"),
    out,
  );
}

{
  console.log("\n== links Word wrote as fields ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (inner: string) => `<w:r><w:rPr><w:i/></w:rPr>${inner}</w:r>`;
  const field = (instr: string, shown: string) =>
    run('<w:fldChar w:fldCharType="begin"/>') +
    run(`<w:instrText xml:space="preserve">${instr}</w:instrText>`) +
    "<w:r><w:rPr><w:i/></w:rPr></w:r>" +
    run('<w:fldChar w:fldCharType="separate"/>') +
    run(`<w:t>${shown}</w:t>`) +
    "<w:proofErr w:type=\"spellStart\"/>" +
    run('<w:fldChar w:fldCharType="end"/>');
  const linkInstr = ' HYPERLINK "https://example.com/a" \\l ":~:text=spy" ';
  const body = [
    `<w:p>${field(linkInstr, "[1]")}<w:r><w:t xml:space="preserve"> What is spying</w:t></w:r></w:p>`,
    `<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r>${field(" PAGE ", "3")}</w:p>`,
    `<w:p>${run('<w:fldChar w:fldCharType="begin"/>')}${run('<w:instrText> TOC \\o "1-3" </w:instrText>')}${run('<w:fldChar w:fldCharType="separate"/>')}</w:p>`,
    `<w:p>${run("<w:t>Contents</w:t>")}${run('<w:fldChar w:fldCharType="end"/>')}</w:p>`,
  ];
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join("")}</w:body></w:document>`;
  const parsed = parseDocumentXml(xml);
  const doc = ooxmlToRichDocument(parsed);
  const first = doc.content?.[0];
  const linkMark = first?.content?.[0]?.marks?.find((mark) => mark.type === "link");
  check(
    "a HYPERLINK field reads as a link over its shown text",
    first?.type === "paragraph" &&
      first.content?.[0]?.text === "[1]" &&
      linkMark?.attrs?.href === "https://example.com/a" &&
      first.content?.[1]?.text === " What is spying",
    JSON.stringify(first),
  );
  check(
    "other fields, and fields across paragraphs, stay as Word wrote them",
    parsed.blocks.slice(1).every((block) => block.kind === "raw"),
    JSON.stringify(parsed.blocks.map((block) => block.kind)),
  );
  check("a field paragraph comes back exactly when nothing is edited", serializeDocumentXml(parseDocumentXml(xml)) === xml);

  const editedParsed = parseDocumentXml(xml);
  const edited = structuredClone(doc.content ?? []);
  edited[0].content![1] = { type: "text", text: " What is cyber spying" };
  applyRichDocumentToOoxml(editedParsed, { type: "doc", content: edited });
  const out = serializeDocumentXml(editedParsed);
  const reread = ooxmlToRichDocument(parseDocumentXml(out)).content?.[0];
  check(
    "an edited paragraph keeps the field's whole instruction",
    out.includes("What is cyber spying") &&
      out.includes('w:instr=" HYPERLINK &quot;https://example.com/a&quot; \\l &quot;:~:text=spy&quot; "') &&
      reread?.content?.[0]?.marks?.some((mark) => mark.type === "link" && mark.attrs?.href === "https://example.com/a") === true &&
      out.includes(' PAGE ') &&
      out.includes(' TOC '),
    out,
  );
}

{
  console.log("\n== page breaks ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const pageBreak =
    '<w:p w:rsidR="00A1"><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:br w:type="page"/></w:r><w:r><w:lastRenderedPageBreak/></w:r></w:p>';
  const body = [
    "<w:p><w:r><w:t>Page one</w:t></w:r></w:p>",
    '<w:bookmarkStart w:id="1" w:name="two"/>',
    pageBreak,
    "<w:p><w:r><w:t>Page two</w:t></w:r></w:p>",
    '<w:p><w:r><w:t>Mid</w:t><w:br w:type="page"/><w:t>break</w:t></w:r></w:p>',
    '<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:drawing/></w:r></w:p>',
  ];
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join("")}</w:body></w:document>`;
  const doc = ooxmlToRichDocument(parseDocumentXml(xml));
  const types = (doc.content ?? []).map((node) => node.type);
  check(
    "a paragraph that only breaks the page is a real page break",
    JSON.stringify(types) === JSON.stringify(["paragraph", "pageBreak", "paragraph", "paragraph", "ooxmlBlock"]),
    JSON.stringify(types),
  );
  const midLine = doc.content?.[3]?.content ?? [];
  check(
    "a break inside a line of text keeps the line as text, with the break where it was",
    midLine.map((node) => node.text ?? node.attrs?.kind).join("|") === "Mid|pageBreak|break",
    JSON.stringify(midLine),
  );
  check("a paragraph with a break inside comes back exactly when nothing is edited", serializeDocumentXml(parseDocumentXml(xml)) === xml);
  check(
    "a break with text or a drawing beside it is not taken for one",
    !isPageBreakOnly(body[4]) && !isPageBreakOnly(body[5]) && isPageBreakOnly(body[1] + pageBreak),
  );
  // The editor keeps the break's XML on the sheet after it.
  const unwrapped = unwrapPages(wrapInPages(doc));
  check(
    "the break's own XML survives the page sheets",
    JSON.stringify(unwrapped.content?.map((node) => node.type)) === JSON.stringify(types) &&
      unwrapped.content?.[1]?.attrs?.xml === doc.content?.[1]?.attrs?.xml,
    JSON.stringify(unwrapped.content?.[1]),
  );
  const parsed = parseDocumentXml(xml);
  const edited = structuredClone(unwrapped.content ?? []);
  edited[2] = { type: "paragraph", content: [{ type: "text", text: "Page two, edited" }] };
  edited[3].content![2] = { type: "text", text: "break, edited" };
  applyRichDocumentToOoxml(parsed, { type: "doc", content: edited });
  const out = serializeDocumentXml(parsed);
  check(
    "the break is saved back exactly as Word wrote it",
    out.includes('<w:bookmarkStart w:id="1" w:name="two"/>' + pageBreak) &&
      out.includes("Page two, edited") &&
      out.includes('<w:r><w:t>Mid</w:t></w:r><w:r><w:br w:type="page"/></w:r><w:r><w:t>break, edited</w:t></w:r>'),
    out,
  );
}

{
  console.log("\n== footnotes ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const ref = (kind: string, id: number, extra = "") =>
    `<w:r><w:rPr><w:rStyle w:val="${kind === "footnote" ? "FootnoteReference" : "EndnoteReference"}"/></w:rPr><w:${kind}Reference w:id="${id}"${extra}/></w:r>`;
  const body = [
    `<w:p><w:r><w:t xml:space="preserve">Shipped </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>three releases</w:t></w:r>${ref("footnote", 1)}<w:r><w:t xml:space="preserve"> and more.</w:t></w:r></w:p>`,
    `<w:p><w:r><w:t>Second</w:t></w:r>${ref("footnote", 2)}${ref("endnote", 5)}${ref("footnote", 3, ' w:customMarkFollows="1"')}<w:r><w:t>*</w:t></w:r></w:p>`,
  ];
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join("")}</w:body></w:document>`;
  const parsed = parseDocumentXml(xml);
  const notes = new Map([["footnote:1", "Figures are unaudited."], ["endnote:5", "Source: survey."]]);
  const doc = ooxmlToRichDocument(parsed, { noteText: (kind, id) => notes.get(`${kind}:${id}`) ?? "" });
  const inline = (index: number) => (doc.content?.[index]?.content ?? []).filter((node) => node.type === "ooxmlInline");
  check(
    "a paragraph with a footnote stays editable text",
    parsed.blocks.every((block) => block.kind === "paragraph") &&
      doc.content?.[0]?.content?.map((node) => node.text ?? "·").join("") === "Shipped three releases· and more.",
    JSON.stringify(doc.content?.[0]),
  );
  check(
    "notes are numbered as Word numbers them, with their text",
    inline(0)[0]?.attrs?.mark === "1" &&
      inline(0)[0]?.attrs?.note === "Figures are unaudited." &&
      inline(1).map((node) => node.attrs?.mark).join(",") === "2,i," &&
      inline(1)[1]?.attrs?.note === "Source: survey.",
    JSON.stringify([inline(0), inline(1)].flat().map((node) => node.attrs)),
  );
  check("a footnote paragraph comes back exactly when nothing is edited", serializeDocumentXml(parseDocumentXml(xml)) === xml);

  const editedParsed = parseDocumentXml(xml);
  const edited = structuredClone(doc.content ?? []);
  const last = edited[0].content!.at(-1)!;
  last.text = " and much more.";
  applyRichDocumentToOoxml(editedParsed, { type: "doc", content: edited });
  const out = serializeDocumentXml(editedParsed);
  check(
    "an edited paragraph keeps its footnote reference where it was",
    out.includes(`<w:t>three releases</w:t></w:r>${ref("footnote", 1)}<w:r><w:t xml:space="preserve"> and much more.</w:t>`) &&
      out.includes(body[1]),
    out,
  );

  // Typed or pasted right after a footnote or a link: ordinary text, not one more raised or blue piece.
  const typedAfter = (content: string, added = "typed") => {
    const source = `<w:document xmlns:w="${W}"><w:body><w:p>${content}</w:p></w:body></w:document>`;
    const target = parseDocumentXml(source);
    const page = ooxmlToRichDocument(target);
    page.content![0].content!.push({ type: "text", text: added });
    applyRichDocumentToOoxml(target, page);
    return serializeDocumentXml(target);
  };
  const styled = '<w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:lang w:val="fr-FR"/></w:rPr><w:t>Text</w:t></w:r>';
  const afterNote = typedAfter(`${styled}${ref("footnote", 1)}`);
  check(
    "text added after a footnote is written like the text before it",
    afterNote.includes(`${ref("footnote", 1)}<w:r><w:rPr><w:lang w:val="fr-FR"/></w:rPr><w:t>typed</w:t></w:r>`),
    afterNote,
  );
  const onlyNote = typedAfter(ref("footnote", 1));
  check("text added to a paragraph with only a footnote is plain", onlyNote.includes("<w:r><w:t>typed</w:t></w:r>"), onlyNote);
  const afterLink = typedAfter(
    `${styled}<w:fldSimple w:instr=" HYPERLINK &quot;https://example.com&quot; "><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>link</w:t></w:r></w:fldSimple>`,
  );
  check(
    "text added after a link doesn't look like one",
    afterLink.includes('</w:fldSimple><w:r><w:rPr><w:lang w:val="fr-FR"/></w:rPr><w:t>typed</w:t></w:r>'),
    afterLink,
  );
}

{
  console.log("\n== first-page and even-page headers Word doesn't show ==");
  // letterhead.docx with a first-page and an even-page header added, both
  // switched off (no titlePg, no evenAndOddHeaders): Word keeps them hidden.
  const pkg = await DocxPackage.load(readFileSync(join(fixtureDir, "letterhead.docx")));
  const hidden = '<w:headerReference w:type="first" r:id="rId6"/><w:footerReference w:type="even" r:id="rId7"/>';
  const xml = (await pkg.text("word/document.xml")).replace(
    '<w:footerReference w:type="default" r:id="rId7"/>',
    `<w:footerReference w:type="default" r:id="rId7"/>${hidden}`,
  );
  pkg.setText("word/document.xml", xml);
  const bands = await importHeaderFooters(pkg);
  const forExport = bands.map((band) => ({
    kind: band.kind,
    variant: band.variant,
    content: band.content,
    source: { partName: band.partName, fingerprint: band.fingerprint },
  }));
  check(
    "hidden variants are not shown",
    bands.every((band) => band.variant === "default"),
    bands.map((band) => `${band.kind}/${band.variant}`).join(" "),
  );
  const untouched = await pkg.clone();
  const untouchedDoc = parseDocumentXml(xml);
  await writeBandsToPackage(untouched, untouchedDoc, forExport, loadDataUrlImage);
  check("they stay in the file when nothing is edited", serializeDocumentXml(untouchedDoc).includes(hidden));

  const edited = await pkg.clone();
  const editedDoc = parseDocumentXml(xml);
  const header = forExport.find((band) => band.kind === "header")!;
  const withEdit = {
    ...header,
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "New letterhead" }] }] },
  };
  await writeBandsToPackage(edited, editedDoc, [withEdit, ...forExport.filter((band) => band !== header)], loadDataUrlImage);
  const out = serializeDocumentXml(editedDoc);
  check(
    "and when the shown header is edited",
    out.includes(hidden) &&
      !/w:titlePg/.test(out) &&
      // Still off: absent, or w:val="false".
      !/<w:evenAndOddHeaders(?![^>]*w:val="(0|false|off)")/.test(await edited.text("word/settings.xml")) &&
      (await edited.text("word/header1.xml")).includes("New letterhead"),
    out.slice(out.indexOf("<w:sectPr")),
  );
}

{
  console.log("\n== the line Word writes after <?xml ?> ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Hi</w:t></w:r></w:p></w:body></w:document>`;
  check("an untouched document keeps its first line exactly", serializeDocumentXml(parseDocumentXml(xml)) === xml);
  const parsed = parseDocumentXml(xml);
  applyRichDocumentToOoxml(parsed, { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }] });
  const out = serializeDocumentXml(parsed);
  check("and so does an edited one", out.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<w:document') && out.includes("Hello"), out);
}

{
  console.log("\n== underline, strike, highlight, super/subscript ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (rPr: string, text: string) =>
    `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const body = [
    "<w:p>" +
      run('<w:u w:val="double"/>', "under") +
      run("<w:strike/>", " struck") +
      run('<w:highlight w:val="yellow"/>', " marked") +
      run('<w:shd w:val="clear" w:color="auto" w:fill="DDEEFF"/>', " shaded") +
      run('<w:vertAlign w:val="superscript"/>', "2") +
      run('<w:vertAlign w:val="subscript"/>', "x") +
      run("", " plain.") +
      "</w:p>",
    `<w:p>${run('<w:u w:val="single"/>', "Second ")}${run("", "line")}</w:p>`,
  ];
  const xml = `<w:document xmlns:w="${W}"><w:body>${body.join("")}</w:body></w:document>`;
  const doc = ooxmlToRichDocument(parseDocumentXml(xml));
  const style = (index: number) =>
    (doc.content?.[0]?.content?.[index]?.marks ?? [])
      .map((mark) => (mark.type === "textStyle" ? JSON.stringify(mark.attrs) : mark.type))
      .join(",");
  check(
    "Word's character formatting shows as marks",
    Number(doc.attrs?.ooxmlVersion) >= 2 &&
      style(0) === "underline" &&
      style(1) === "strike" &&
      style(2) === '{"backgroundColor":"#FFFF00"}' &&
      style(3) === '{"backgroundColor":"#DDEEFF"}' &&
      style(4) === '{"verticalAlign":"super"}' &&
      style(5) === '{"verticalAlign":"sub"}' &&
      style(6) === "",
    [0, 1, 2, 3, 4, 5, 6].map(style).join(" | "),
  );
  const save = (content: JSONContent[], attrs?: Record<string, unknown>) => {
    const parsed = parseDocumentXml(xml);
    applyRichDocumentToOoxml(parsed, { type: "doc", ...(attrs ? { attrs } : {}), content });
    return serializeDocumentXml(parsed);
  };
  check("an untouched page saves exactly", save(structuredClone(doc.content ?? []), doc.attrs) === xml, save(structuredClone(doc.content ?? []), doc.attrs));

  // Take the underline and highlight away, recolour the shading, add one.
  const edited = structuredClone(doc.content ?? []);
  const line = edited[0].content!;
  line[0].marks = [];
  line[2].marks = [];
  line[3].marks = [{ type: "textStyle", attrs: { backgroundColor: "#00ff00" } }];
  line[6].marks = [{ type: "textStyle", attrs: { backgroundColor: "#123456" } }];
  edited[1].content![1] = { type: "text", text: "line, edited" };
  const out = save(edited, doc.attrs);
  check(
    "taking a format away in the editor takes it away in Word",
    out.includes("<w:r><w:t>under</w:t></w:r>") &&
      out.includes('<w:r><w:t xml:space="preserve"> marked</w:t></w:r>') &&
      out.includes('<w:highlight w:val="green"/></w:rPr><w:t xml:space="preserve"> shaded') &&
      out.includes('<w:shd w:val="clear" w:color="auto" w:fill="123456"/></w:rPr><w:t xml:space="preserve"> plain.') &&
      out.includes("<w:strike/>") &&
      out.includes('<w:vertAlign w:val="superscript"/>') &&
      out.includes('<w:u w:val="single"/></w:rPr><w:t xml:space="preserve">Second </w:t>'),
    out,
  );

  // A style's strike switched off on the run stays off through an edit.
  {
    const offXml = `<w:document xmlns:w="${W}"><w:body><w:p>${run('<w:rStyle w:val="Struck"/><w:strike w:val="0"/>', "Not struck")}</w:p></w:body></w:document>`;
    const parsed = parseDocumentXml(offXml);
    const offDoc = ooxmlToRichDocument(parsed);
    offDoc.content![0].content![0] = { ...offDoc.content![0].content![0], text: "Not struck, edited" };
    applyRichDocumentToOoxml(parsed, offDoc);
    const offOut = serializeDocumentXml(parsed);
    check("an explicit strike-off is kept when editing", offOut.includes('<w:strike w:val="0"/>') && offOut.includes("edited"), offOut);
  }

  // A page imported before these were shown has none of the marks.
  const strip = (nodes: JSONContent[]): JSONContent[] =>
    nodes.map((node) =>
      node.type === "text"
        ? { ...node, marks: node.marks?.filter((mark) => ["bold", "italic", "link"].includes(mark.type)) }
        : { ...node, content: node.content ? strip(node.content) : undefined },
    );
  const old = strip(structuredClone(doc.content ?? []));
  check("an older page still saves exactly when untouched", save(structuredClone(old)) === xml);
  const oldEdited = structuredClone(old);
  oldEdited[0].content![6] = { type: "text", text: " plain, edited." };
  const oldOut = save(oldEdited);
  check(
    "and editing it keeps formatting it never showed",
    oldOut.includes('<w:u w:val="double"/>') &&
      oldOut.includes("<w:strike/>") &&
      oldOut.includes('<w:highlight w:val="yellow"/>') &&
      oldOut.includes('w:fill="DDEEFF"') &&
      oldOut.includes('<w:vertAlign w:val="subscript"/>') &&
      oldOut.includes("plain, edited."),
    oldOut,
  );
}

{
  console.log("\n== the run's own font and size ==");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const run = (rPr: string, text: string) => `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const xml =
    `<w:document xmlns:w="${W}"><w:body><w:p>` +
    run('<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="MS Mincho"/><w:sz w:val="28"/><w:szCs w:val="24"/>', "Georgia") +
    run('<w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/>', " themed") +
    run('<w:rFonts w:eastAsia="SimSun"/>', " eastAsian") +
    run('<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="SimSun"/><w:sz w:val="22"/>', " times") +
    "</w:p></w:body></w:document>";
  const parse = () => {
    const parsed = parseDocumentXml(xml);
    parsed.themeFonts = { major: "Calibri Light", minor: "Calibri" };
    return parsed;
  };
  const doc = ooxmlToRichDocument(parse());
  const styleOf = (index: number) => JSON.stringify(doc.content?.[0]?.content?.[index]?.marks?.[0]?.attrs ?? null);
  check(
    "a run's font, theme font and size show; an East Asian font alone does not",
    styleOf(0) === '{"fontFamily":"Georgia","fontSize":"14pt"}' &&
      styleOf(1) === '{"fontFamily":"Calibri Light"}' &&
      styleOf(2) === "null" &&
      styleOf(3) === '{"fontFamily":"Times New Roman","fontSize":"11pt"}',
    [0, 1, 2, 3].map(styleOf).join(" | "),
  );
  const save = (content: JSONContent[]) => {
    const parsed = parse();
    applyRichDocumentToOoxml(parsed, { type: "doc", attrs: doc.attrs, content });
    return serializeDocumentXml(parsed);
  };
  check("an untouched page with fonts saves exactly", save(structuredClone(doc.content ?? [])) === xml);

  const edited = structuredClone(doc.content ?? []);
  const line = edited[0].content!;
  line[1].text = " themed, edited";
  line[3].marks = [{ type: "textStyle", attrs: { fontFamily: "Arial" } }];
  line[2].marks = [{ type: "textStyle", attrs: { fontSize: "9pt" } }];
  const out = save(edited);
  check(
    "fonts left alone keep Word's form; a changed or removed one keeps the run's other fonts",
    out.includes('<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="MS Mincho"/><w:sz w:val="28"/><w:szCs w:val="24"/></w:rPr><w:t>Georgia</w:t>') &&
      out.includes('<w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/></w:rPr><w:t xml:space="preserve"> themed, edited') &&
      out.includes('<w:rFonts w:eastAsia="SimSun"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t xml:space="preserve"> eastAsian') &&
      out.includes('<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="SimSun"/></w:rPr><w:t xml:space="preserve"> times'),
    out,
  );
  // Two edits far apart: the text between them is matched loosely to the
  // source runs, but every run still gets the font the editor shows.
  const twice = structuredClone(doc.content ?? []);
  twice[0].content![0].text = "Georgia, edited";
  twice[0].content![1].text = " themed, edited";
  const twiceOut = save(twice);
  check(
    "two edits in a line keep each run's visible font",
    /w:ascii="Georgia"[^]*Georgia, edited/.test(twiceOut) &&
      /(w:asciiTheme="majorHAnsi"|w:ascii="Calibri Light")[^]*themed, edit/.test(twiceOut),
    twiceOut,
  );

  const cleared = structuredClone(doc.content ?? []);
  cleared[0].content![0].marks = [];
  const clearedOut = save(cleared);
  check(
    "taking a run's font and size away leaves only its East Asian font",
    clearedOut.includes('<w:r><w:rPr><w:rFonts w:eastAsia="MS Mincho"/></w:rPr><w:t>Georgia</w:t></w:r>'),
    clearedOut,
  );
}

{
  console.log("\n== Word's look for a plain paragraph ==");
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const styles = (defaults: string, normal = "") =>
    `<w:styles ${W}><w:docDefaults>${defaults}</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${normal}</w:style></w:styles>`;
  const theme = { major: "Calibri Light", minor: "Calibri" };
  const themed = documentDefaultsFromStyles(
    styles(
      '<w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>' +
        '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="278" w:lineRule="auto"/></w:pPr></w:pPrDefault>',
    ),
    theme,
  );
  check(
    "document defaults: theme font, size, space after and line spacing",
    JSON.stringify(themed) ===
      JSON.stringify({ fontFamily: "Calibri", fontSizePt: 12, spaceBeforePt: 0, spaceAfterPt: 8, line: { rule: "auto", multiple: 278 / 240 } }),
    JSON.stringify(themed),
  );
  const normal = documentDefaultsFromStyles(
    styles(
      '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>',
      '<w:pPr><w:spacing w:beforeAutospacing="1" w:after="0" w:line="300" w:lineRule="exact"/></w:pPr><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/></w:rPr>',
    ),
    theme,
  );
  check(
    "the Normal style goes on top: its font, auto spacing and exact lines",
    JSON.stringify(normal) ===
      JSON.stringify({ fontFamily: "Georgia", fontSizePt: 11, spaceBeforePt: 14, spaceAfterPt: 0, line: { rule: "exact", pt: 15 } }),
    JSON.stringify(normal),
  );
  const none = documentDefaultsFromStyles(styles(""), theme);
  check("no defaults at all: Word's own Times New Roman 10pt, single, no spacing", JSON.stringify(none) === JSON.stringify({ fontFamily: "Times New Roman", fontSizePt: 10, spaceBeforePt: 0, spaceAfterPt: 0, line: { rule: "auto", multiple: 1 } }), JSON.stringify(none));
  check(
    "line spacing becomes a CSS line height for the font",
    cssLineHeight({ rule: "auto", multiple: 278 / 240 }, "Calibri", 12) === 1.413 &&
      cssLineHeight({ rule: "exact", pt: 15 }, "Georgia", 12) === 1.25 &&
      cssLineHeight({ rule: "atLeast", pt: 6 }, "Arial", 12) === 1.15,
    [
      cssLineHeight({ rule: "auto", multiple: 278 / 240 }, "Calibri", 12),
      cssLineHeight({ rule: "exact", pt: 15 }, "Georgia", 12),
      cssLineHeight({ rule: "atLeast", pt: 6 }, "Arial", 12),
    ].join(" "),
  );
  const kept = normalizePageLayout({ ...DEFAULT_PAGE_LAYOUT, word: { spaceBeforePt: 0, spaceAfterPt: 8 } });
  check(
    "a page's Word presentation survives being saved",
    kept.word?.spaceAfterPt === 8 && kept.word.spaceBeforePt === 0 && normalizePageLayout(DEFAULT_PAGE_LAYOUT).word === undefined,
    JSON.stringify(kept.word),
  );
  const imported = await docxToRichDocument(readFileSync(join(fixtureDir, "report.docx")).buffer as ArrayBuffer);
  check(
    "an imported document carries its own typography and Word's spacing",
    !!imported.layout.word && imported.layout.fontSizePt > 0 && imported.layout.lineHeight >= 1,
    JSON.stringify({ font: imported.layout.fontFamily, size: imported.layout.fontSizePt, line: imported.layout.lineHeight, word: imported.layout.word }),
  );
}

{
  console.log("\n== lists from Word styles and numbering ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const stylesXml =
    `<w:styles ${NS}>` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ListBullet"><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ListNumber"><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="ListNumber2"><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="3"/></w:numPr></w:pPr></w:style>' +
    "</w:styles>";
  const level = (format: string, left: number) => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:pPr><w:ind w:left="${left}" w:hanging="360"/></w:pPr></w:lvl>`;
  const numberingXml =
    `<w:numbering ${NS}>` +
    `<w:abstractNum w:abstractNumId="0">${level("bullet", 360)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1">${level("decimal", 360)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="2">${level("lowerLetter", 720)}</w:abstractNum>` +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num>' +
    "</w:numbering>";
  const p = (style: string, text: string, extra = "") =>
    `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  const xml =
    `<w:document ${NS}><w:body>` +
    p("ListBullet", "Bullet one") +
    p("ListBullet", "Bullet two") +
    p("ListNumber", "Number one") +
    p("ListNumber2", "Letter a") +
    p("ListNumber", "Number two") +
    p("ListNumber", "Not listed", '<w:numPr><w:numId w:val="0"/></w:numPr>') +
    p("ListNumber", "Number three") +
    p("", "After") +
    "</w:body></w:document>";
  const styles = stylesFromXml(stylesXml);
  const numbering = numberingFromXml(numberingXml);
  const parse = () => {
    const parsed = parseDocumentXml(xml);
    parsed.wordStyles = styles;
    parsed.numbering = numbering;
    return parsed;
  };
  const imported = parse();
  applyListNumbering(imported, styles, numbering);
  const doc = ooxmlToRichDocument(imported);
  const shape = (nodes: JSONContent[] = []): string =>
    nodes
      .map((node) =>
        node.type === "bulletList" || node.type === "orderedList"
          ? `${node.type}${node.attrs?.start && node.attrs.start !== 1 ? `@${node.attrs.start}` : ""}${node.attrs?.type ? `:${node.attrs.type}` : ""}[${shape(node.content)}]`
          : node.type === "listItem"
            ? `(${shape(node.content)})`
            : node.type === "paragraph"
              ? (node.content ?? []).map((child) => child.text).join("")
              : node.type ?? "",
      )
      .join(",");
  const expected =
    "bulletList[(Bullet one),(Bullet two)],orderedList[(Number one,orderedList:a[(Letter a)]),(Number two)],Not listed,orderedList@3[(Number three)],After";
  check("style lists: bullets or numbers, nested by indent, numId 0 and continued numbering", shape(doc.content) === expected, shape(doc.content));

  const save = (content: JSONContent[], attrs = doc.attrs) => {
    const parsed = parse();
    applyRichDocumentToOoxml(parsed, { type: "doc", attrs, content });
    return serializeDocumentXml(parsed);
  };
  check("an untouched page with style lists saves exactly", save(structuredClone(doc.content ?? [])) === xml);

  // Bullet two leaves the list; a new item follows Number two.
  const edited = structuredClone(doc.content ?? []);
  const bullets = edited[0];
  const moved = bullets.content!.pop()!.content![0];
  edited.splice(1, 0, moved);
  const numbers = edited[2];
  numbers.content!.push({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Number new" }] }] });
  const out = save(edited);
  check(
    "a style list item made a paragraph loses the list style; a new item gets it",
    out.includes("<w:p><w:r><w:t>Bullet two</w:t></w:r></w:p>") &&
      /<w:pStyle w:val="ListNumber"\/><\/w:pPr><w:r><w:t>Number new<\/w:t>/.test(out),
    out,
  );

  // Pages imported before style lists showed these as plain paragraphs.
  const legacyDoc = ooxmlToRichDocument(parseDocumentXml(xml));
  const legacySave = (content: JSONContent[]) => {
    const parsed = parse();
    applyRichDocumentToOoxml(parsed, { type: "doc", content });
    return serializeDocumentXml(parsed);
  };
  check("an older page saves exactly when untouched", legacySave(structuredClone(legacyDoc.content ?? [])) === xml);
  const legacyEdited = structuredClone(legacyDoc.content ?? []);
  legacyEdited[0].content![0].text = "Bullet one, edited";
  const legacyOut = legacySave(legacyEdited);
  check(
    "and editing one keeps its list style",
    /<w:pStyle w:val="ListBullet"\/><\/w:pPr><w:r><w:t>Bullet one, edited/.test(legacyOut) && (legacyOut.match(/ListBullet/g) ?? []).length === 2,
    legacyOut,
  );
}

{
  console.log("\n== Word paragraph style looks ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const stylesXml =
    `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="278" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="360" w:after="80"/></w:pPr>' +
    '<w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/><w:b/><w:color w:val="2F5496" w:themeColor="accent1" w:themeShade="BF"/><w:sz w:val="40"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Quiet"><w:basedOn w:val="Heading1"/><w:pPr><w:jc w:val="center"/><w:contextualSpacing/></w:pPr><w:rPr><w:b w:val="0"/><w:caps/><w:spacing w:val="20"/><w:color w:val="auto"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Strong"><w:rPr><w:b/></w:rPr></w:style>' +
    "</w:styles>";
  const looks = styleLooks(stylesXml, { major: "Calibri Light", minor: "Calibri" }, ["Heading1", "Quiet", "Strong", "Missing"]);
  check(
    "a style's look comes through its chain from the document defaults",
    JSON.stringify(looks.Heading1) ===
      JSON.stringify({ fontFamily: "Calibri Light", fontSizePt: 20, bold: true, italic: false, caps: false, color: "#2F5496", spaceBeforePt: 18, spaceAfterPt: 4, lineHeight: 1.413, contextual: false }) &&
      JSON.stringify(looks.Quiet) ===
        JSON.stringify({ fontFamily: "Calibri Light", fontSizePt: 20, bold: false, italic: false, caps: true, spaceBeforePt: 18, spaceAfterPt: 4, lineHeight: 1.413, align: "center", letterSpacingPt: 1, contextual: true }) &&
      !("Strong" in looks) &&
      !("Missing" in looks),
    JSON.stringify(looks),
  );
  const kept = normalizePageLayout({
    ...DEFAULT_PAGE_LAYOUT,
    word: { spaceBeforePt: 0, spaceAfterPt: 8, styles: { Heading1: looks.Heading1, 'Bad"Id': looks.Heading1, Quiet: { ...looks.Quiet, fontFamily: 'Ev"il;}', color: "red" } } },
  });
  check(
    "the looks are kept with the page, and only safe ids and values",
    JSON.stringify(kept.word?.styles?.Heading1) === JSON.stringify(looks.Heading1) &&
      !kept.word?.styles?.['Bad"Id'] &&
      kept.word?.styles?.Quiet.fontFamily === "Evil" &&
      kept.word?.styles?.Quiet.color === undefined,
    JSON.stringify(kept.word?.styles),
  );

  const styles = stylesFromXml(stylesXml);
  const xml =
    `<w:document ${NS}><w:body>` +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Heading</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="Quiet"/></w:pPr><w:r><w:t>Quiet words</w:t></w:r></w:p>' +
    "</w:body></w:document>";
  const parse = () => {
    const parsed = parseDocumentXml(xml);
    parsed.wordStyles = styles;
    parsed.numbering = new Map();
    return parsed;
  };
  const doc = ooxmlToRichDocument(parse());
  check(
    "paragraphs carry the style they are drawn in",
    doc.content?.[0]?.attrs?.wordStyle === "Heading1" && doc.content?.[1]?.attrs?.wordStyle === "Quiet",
    JSON.stringify(doc.content?.map((node) => node.attrs)),
  );
  const save = (content: JSONContent[]) => {
    const parsed = parse();
    applyRichDocumentToOoxml(parsed, { type: "doc", attrs: doc.attrs, content });
    return serializeDocumentXml(parsed);
  };
  check("an untouched styled page saves exactly", save(structuredClone(doc.content ?? [])) === xml);
  // Enter at the end of each: after the heading the editor's new paragraph
  // keeps the heading's style id (and shows as a plain one), after the body
  // style it keeps that style.
  const edited = structuredClone(doc.content ?? []);
  edited.splice(1, 0, { type: "paragraph", attrs: { wordStyle: "Heading1" }, content: [{ type: "text", text: "After heading" }] });
  edited.push({ type: "paragraph", attrs: { wordStyle: "Quiet" }, content: [{ type: "text", text: "More quiet" }] });
  const out = save(edited);
  check(
    "a new paragraph gets the style it is shown in: none after a heading, the body style after one",
    out.includes("<w:p><w:r><w:t>After heading</w:t></w:r></w:p>") &&
      out.includes('<w:p><w:pPr><w:pStyle w:val="Quiet"/></w:pPr><w:r><w:t>More quiet</w:t></w:r></w:p>'),
    out,
  );
}

{
  console.log("\n== Word character style looks ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const stylesXml =
    `<w:styles ${NS}>` +
    '<w:style w:type="character" w:styleId="Hyperlink"><w:rPr><w:i/><w:color w:val="4F81BD" w:themeColor="accent1"/><w:u w:val="single"/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="Loud"><w:basedOn w:val="Hyperlink"/><w:rPr><w:b/><w:i w:val="0"/><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Normal"><w:rPr><w:b/></w:rPr></w:style>' +
    "</w:styles>";
  const looks = charStyleLooks(stylesXml, { major: "Calibri Light" }, ["Hyperlink", "Loud", "Normal"]);
  check(
    "a character style's look states only what its chain sets",
    JSON.stringify(looks) ===
      JSON.stringify({
        Hyperlink: { italic: true, underline: true, color: "#4F81BD" },
        Loud: { italic: false, underline: true, color: "#4F81BD", fontFamily: "Calibri Light", bold: true },
      }),
    JSON.stringify(looks),
  );
  const doc = ooxmlToRichDocument(
    parseDocumentXml(`<w:document ${NS}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Hyperlink"/></w:rPr><w:t>styled</w:t></w:r></w:p></w:body></w:document>`),
  );
  check(
    "text carries the character style it is drawn in",
    JSON.stringify(doc.content?.[0]?.content?.[0]?.marks) === '[{"type":"textStyle","attrs":{"wordStyle":"Hyperlink"}}]',
    JSON.stringify(doc.content?.[0]?.content?.[0]?.marks),
  );
  const kept = normalizePageLayout({ ...DEFAULT_PAGE_LAYOUT, word: { spaceBeforePt: 0, spaceAfterPt: 8, charStyles: { ...looks, "x]": { bold: true } } } });
  check(
    "character looks are kept with the page, safe ids only",
    // Same looks, whatever order normalising writes their keys in.
    JSON.stringify(kept.word?.charStyles, (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value,
    ) ===
      JSON.stringify(looks, (_key, value) =>
        value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort()) : value,
      ),
    JSON.stringify(kept.word?.charStyles),
  );
}

{
  console.log("\n== Word paragraph indents and spacing ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const xml =
    `<w:document ${NS}><w:body>` +
    '<w:p><w:pPr><w:spacing w:before="120" w:after="0" w:line="360" w:lineRule="auto"/><w:ind w:left="720" w:hanging="360"/></w:pPr><w:r><w:t>Hanging</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:spacing w:line="300" w:lineRule="exact"/><w:ind w:firstLine="720"/></w:pPr><w:r><w:t>First line</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:ind w:left="1440" w:leftChars="200" w:right="360"/></w:pPr><w:r><w:t>Chars</w:t></w:r></w:p>' +
    "</w:body></w:document>";
  const parse = () => {
    const parsed = parseDocumentXml(xml);
    parsed.wordStyles = new Map();
    parsed.numbering = new Map();
    return parsed;
  };
  const doc = ooxmlToRichDocument(parse(), { paragraphFont: () => ({ fontFamily: "Calibri", fontSizePt: 11 }) });
  const attrs = doc.content?.map((node) => node.attrs);
  check(
    "a paragraph's own indent and spacing are drawn",
    JSON.stringify(attrs) ===
      JSON.stringify([
        { indent: 2, wordLayout: { before: 6, after: 0, line: cssLineHeight({ rule: "auto", multiple: 1.5 }, "Calibri", 11), firstLine: -18 } },
        { wordLayout: { line: cssLineHeight({ rule: "exact", pt: 15 }, "Calibri", 11), firstLine: 36 } },
        { indent: 4 },
      ]),
    JSON.stringify(attrs),
  );
  const save = (content: JSONContent[]) => {
    const parsed = parse();
    applyRichDocumentToOoxml(parsed, { type: "doc", attrs: doc.attrs, content });
    return serializeDocumentXml(parsed);
  };
  check("an untouched indented page saves exactly", save(structuredClone(doc.content ?? [])) === xml);
  const edited = structuredClone(doc.content ?? []);
  for (const node of edited) node.content = [{ type: "text", text: `${node.content?.[0]?.text} edited` }];
  const textOnly = save(edited);
  check(
    "editing the text keeps Word's exact indents",
    textOnly.includes('<w:ind w:left="720" w:hanging="360"/>') &&
      textOnly.includes('<w:ind w:firstLine="720"/>') &&
      textOnly.includes('<w:ind w:left="1440" w:leftChars="200" w:right="360"/>'),
    textOnly,
  );
  edited[0].attrs = { ...edited[0].attrs, indent: 3 };
  edited[1].attrs = { ...edited[1].attrs, indent: 1 };
  edited[2].attrs = { ...edited[2].attrs, indent: 0 };
  const moved = save(edited);
  check(
    "changing an indent sets the left indent and keeps the rest",
    moved.includes('<w:ind w:left="1080" w:hanging="360"/>') &&
      moved.includes('<w:ind w:left="360" w:firstLine="720"/>') &&
      moved.includes('<w:ind w:right="360"/>'),
    moved,
  );
}

{
  console.log("\n== Word table looks ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const line = (side: string, color: string, val = "single") => `<w:${side} w:val="${val}" w:sz="4" w:space="0" w:color="${color}"/>`;
  const stylesXml =
    `<w:styles ${NS}>` +
    '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:tblPr><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
    '<w:style w:type="table" w:styleId="Grid4"><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
    `<w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map((side) => line(side, "8EAADB")).join("")}</w:tblBorders></w:tblPr>` +
    `<w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:color w:val="FFFFFF"/></w:rPr><w:tcPr><w:tcBorders>${line("top", "4472C4")}${line("bottom", "4472C4")}${line("left", "4472C4")}${line("right", "4472C4")}<w:insideV w:val="nil"/></w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="4472C4"/></w:tcPr></w:tblStylePr>` +
    '<w:tblStylePr w:type="firstCol"><w:rPr><w:b/></w:rPr></w:tblStylePr>' +
    '<w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/></w:tcPr></w:tblStylePr>' +
    "</w:style></w:styles>";
  const cell = (text: string, tcPr = "") => `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ""}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const xml =
    `<w:document ${NS}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Grid4"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr><w:trPr><w:trHeight w:val="400"/></w:trPr>${cell("Metric")}${cell("Q3")}</w:tr>` +
    `<w:tr>${cell("Users")}${cell("12", '<w:shd w:val="clear" w:color="auto" w:fill="FF0000"/><w:vAlign w:val="center"/>')}</w:tr>` +
    `<w:tr>${cell("Both", '<w:gridSpan w:val="2"/>')}</w:tr>` +
    "</w:tbl></w:body></w:document>";
  const parsed = parseDocumentXml(xml);
  const table = parsed.blocks[0] as OoxmlTable;
  const look = tableLook(table, tableStylesFromXml(stylesXml), { fontFamily: "Calibri", fontSizePt: 12 });
  const header = "0.5pt solid #4472C4";
  const grid = "0.5pt solid #8EAADB";
  check(
    "a table looks as its Word table style draws it",
    JSON.stringify(look) ===
      JSON.stringify({
        columnsPx: [100, 200],
        table: { padPt: [0, 5.4, 0, 5.4], cellAfterPt: 0, cellLine: cssLineHeight({ rule: "auto", multiple: 1 }, "Calibri", 12) },
        rows: [
          {
            heightPt: 20,
            cells: [
              { fill: "#4472C4", color: "#FFFFFF", bold: true, borders: { top: header, bottom: header, left: header } },
              { fill: "#4472C4", color: "#FFFFFF", bold: true, borders: { top: header, right: header, bottom: header } },
            ],
          },
          {
            cells: [
              { fill: "#D9E2F3", bold: true, borders: { top: grid, right: grid, bottom: grid, left: grid } },
              { fill: "#FF0000", borders: { top: grid, right: grid, bottom: grid, left: grid }, valign: "middle" },
            ],
          },
          { cells: [{ bold: true, borders: { top: grid, right: grid, bottom: grid, left: grid } }] },
        ],
      }),
    JSON.stringify(look),
  );
  const doc = ooxmlToRichDocument(parsed, { tableLook: () => look });
  const node = doc.content?.[0];
  check(
    "the table, its rows and cells carry the look and Word's column widths",
    JSON.stringify(node?.attrs) === JSON.stringify({ wordTable: look.table }) &&
      JSON.stringify(node?.content?.[0]?.attrs) === '{"wordRow":{"heightPt":20}}' &&
      JSON.stringify(node?.content?.[0]?.content?.[1]?.attrs) === JSON.stringify({ colwidth: [200], wordCell: look.rows[0].cells[1] }) &&
      JSON.stringify(node?.content?.[2]?.content?.[0]?.attrs) === JSON.stringify({ colspan: 2, colwidth: [100, 200], wordCell: look.rows[2].cells[0] }),
    JSON.stringify(node?.content?.map((row) => [row.attrs, row.content?.map((c) => c.attrs)])),
  );
  const save = (content: JSONContent[]) => {
    const target = parseDocumentXml(xml);
    applyRichDocumentToOoxml(target, { type: "doc", attrs: { ooxmlVersion: 2 }, content });
    return serializeDocumentXml(target);
  };
  check("an untouched styled table saves exactly", save(structuredClone(doc.content ?? [])) === xml);
  const edited = structuredClone(doc.content ?? []);
  edited[0].content![1].content![1].content = [{ type: "paragraph", content: [{ type: "text", text: "15" }] }];
  const out = save(edited);
  check(
    "editing a cell keeps the table's own XML",
    out === xml.replace("<w:t>12</w:t>", "<w:t>15</w:t>"),
    out,
  );
}

{
  console.log("\n== Word header and footer distances ==");
  const kept = normalizePageLayout({ ...DEFAULT_PAGE_LAYOUT, word: { spaceBeforePt: 0, spaceAfterPt: 8, headerPt: 35.4, footerPt: 900 } });
  check("distances are kept, clamped", kept.word?.headerPt === 35.4 && kept.word?.footerPt === 400, JSON.stringify(kept.word));
  const dropped = normalizePageLayout({ ...DEFAULT_PAGE_LAYOUT, word: { spaceBeforePt: 0, spaceAfterPt: 8, headerPt: "x" as unknown as number } });
  check("a distance that is not a number is dropped", dropped.word?.headerPt === undefined, JSON.stringify(dropped.word));
  const place = wordBandPlace({ ...DEFAULT_PAGE_LAYOUT, margins: { top: 1, right: 1, bottom: 0.75, left: 1 }, word: { spaceBeforePt: 0, spaceAfterPt: 0, headerPt: 36, footerPt: 18 } }, "footer");
  check("a footer sits its distance from the edge in its margin", JSON.stringify(place) === JSON.stringify({ marginPx: 72, distancePx: 24 }), JSON.stringify(place));
}

{
  console.log("\n== Empty paragraphs as tall as their mark ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const xml =
    `<w:document ${NS}><w:body>` +
    '<w:p><w:pPr><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:pPr></w:p>' +
    '<w:p><w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:pPr><w:r><w:t>Text</w:t></w:r></w:p>' +
    "</w:body></w:document>";
  const parsed = parseDocumentXml(xml);
  parsed.wordStyles = new Map();
  parsed.numbering = new Map();
  const doc = ooxmlToRichDocument(parsed, { paragraphFont: () => ({ fontFamily: "Calibri", fontSizePt: 11 }) });
  const layouts = doc.content?.map((node) => node.attrs?.wordLayout ?? null);
  check(
    "only an empty paragraph takes its mark's font and size",
    JSON.stringify(layouts) === JSON.stringify([{ markPt: 12, markFont: "Times New Roman" }, null]),
    JSON.stringify(layouts),
  );
}

{
  console.log("\n== Word page-break rules ==");
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const stylesXml =
    `<w:styles ${NS}><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:keepLines/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading2"><w:basedOn w:val="Heading1"/><w:pPr><w:keepNext w:val="0"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Caption"><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:widowControl w:val="0"/></w:pPr></w:style>' +
    "</w:styles>";
  const rules = styleBreakRules(stylesXml, ["Heading1", "Heading2", "Caption"]);
  check(
    "style rules follow the basedOn chain",
    JSON.stringify(rules) ===
      JSON.stringify({
        "": {},
        Heading1: { keepNext: true, keepLines: true },
        Heading2: { keepNext: false, keepLines: true },
        Caption: { keepNext: true, widowControl: false },
      }),
    JSON.stringify(rules),
  );
  const xml =
    `<w:document ${NS}><w:body>` +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Kept</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Not kept</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr><w:r><w:t>Caption</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pageBreakBefore/><w:keepLines/></w:pPr><w:r><w:t>New page</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Plain</w:t></w:r></w:p>' +
    "</w:body></w:document>";
  const parse = (source = xml) => {
    const parsed = parseDocumentXml(source);
    parsed.wordStyles = new Map();
    parsed.numbering = new Map();
    parsed.breakRules = rules;
    return parsed;
  };
  const doc = ooxmlToRichDocument(parse(), {
    paragraphBreaks: (styleId) => rules[styleId ?? ""] ?? rules[""] ?? {},
  });
  const flowOf = (node: JSONContent) =>
    Object.fromEntries(FLOW_RULES.filter((rule) => node.attrs?.[rule] != null).map((rule) => [rule, node.attrs?.[rule]]));
  const breaks = doc.content?.map(flowOf);
  check(
    "paragraphs get the editor's settings, only where they differ from its defaults",
    JSON.stringify(breaks) ===
      JSON.stringify([
        { keepLinesTogether: true },
        { keepWithNext: false, keepLinesTogether: true },
        { keepWithNext: true, widowControl: false },
        { keepLinesTogether: true, pageBreakBefore: true },
        {},
      ]),
    JSON.stringify(breaks),
  );
  const parsed = parse();
  applyRichDocumentToOoxml(parsed, { type: "doc", attrs: doc.attrs, content: structuredClone(doc.content ?? []) });
  check("an untouched page with break rules saves exactly", serializeDocumentXml(parsed) === xml);

  console.log("\n== Page-break settings saved to Word ==");
  /** Save `doc` with `change` made to its content; the pPr of each paragraph, by its text. */
  const save = (change: (content: JSONContent[]) => void, attrs = doc.attrs, source = xml) => {
    const content = structuredClone(doc.content ?? []);
    change(content);
    const target = parse(source);
    applyRichDocumentToOoxml(target, { type: "doc", attrs, content });
    const out = serializeDocumentXml(target);
    const pPr = (text: string) =>
      /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec([...out.matchAll(/<w:p>[\s\S]*?<\/w:p>/g)].map((m) => m[0]).find((p) => p.includes(`>${text}<`)) ?? "")?.[1] ?? "";
    return { out, pPr };
  };
  const set = (content: JSONContent[], index: number, values: Record<string, boolean | null>) => {
    content[index] = { ...content[index], attrs: { ...content[index].attrs, ...values } };
  };
  {
    const { out, pPr } = save((content) => set(content, 4, { keepLinesTogether: true }));
    check("a setting turned on is written on the paragraph", pPr("Plain") === "<w:keepLines/>", pPr("Plain"));
    check("the other paragraphs stay exactly as they were", out.replace(/<w:p><w:pPr><w:keepLines\/><\/w:pPr>(<w:r><w:t>Plain)/, "<w:p>$1") === xml);
  }
  {
    const { pPr } = save((content) => set(content, 0, { keepWithNext: false }));
    check("a setting its style turns on is turned off on the paragraph", pPr("Kept") === '<w:pStyle w:val="Heading1"/><w:keepNext w:val="0"/>', pPr("Kept"));
  }
  {
    const { pPr } = save((content) => {
      set(content, 1, { keepWithNext: null });
      set(content, 2, { widowControl: null });
      set(content, 3, { pageBreakBefore: null });
    });
    check("back to the default: a heading keeps with next again", pPr("Not kept") === '<w:pStyle w:val="Heading2"/><w:keepNext/>', pPr("Not kept"));
    check("back to the default: widow control on", pPr("Caption") === '<w:pStyle w:val="Caption"/><w:widowControl/>', pPr("Caption"));
    check("a setting the paragraph set itself is taken off it", pPr("New page") === "<w:keepLines/>", pPr("New page"));
  }
  {
    const { pPr } = save((content) => {
      content.push({ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Added heading" }] });
      content.splice(4, 0, { type: "paragraph", content: [{ type: "text", text: "After the new page" }] });
    });
    check("a new heading keeps with next in Word too", pPr("Added heading") === '<w:pStyle w:val="Heading3"/><w:keepNext/>', pPr("Added heading"));
    check("a new paragraph doesn't take rules it doesn't have from the one before", pPr("After the new page") === "", pPr("After the new page"));
  }
  {
    // A page imported before the settings existed: its paragraphs have none.
    const older = { ...doc.attrs, ooxmlVersion: 2 };
    const { pPr } = save((content) => {
      for (const node of content) for (const rule of FLOW_RULES) delete node.attrs?.[rule];
      content[1] = { ...content[1], content: [{ type: "text", text: "Not kept, edited" }] };
      set(content, 4, { pageBreakBefore: true });
    }, older);
    check("an older import keeps Word's rules on an edited paragraph", pPr("Not kept, edited") === '<w:pStyle w:val="Heading2"/>', pPr("Not kept, edited"));
    check("an older import still writes a setting someone set", pPr("Plain") === "<w:pageBreakBefore/>", pPr("Plain"));
  }
}

{
  console.log("\n== copied footnotes ==");
  const reference = (id: string, note: string | null, kind = "footnote") => ({
    type: "ooxmlInline",
    attrs: { kind, noteId: id, mark: "1", note, xml: `<w:r><w:${kind}Reference w:id="${id}"/></w:r>` },
  });
  const ids = (doc: JSONContent) => (doc.content?.[0].content ?? []).map((node) => String(node.attrs?.noteId));
  const save = async (doc: JSONContent, change?: (pkg: DocxPackage) => void) => {
    const pkg = await DocxPackage.load(readFileSync(join(fixtureDir, "report.docx")));
    pkg.setText(
      "word/footnotes.xml",
      '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="1"><w:p><w:r><w:rPr><w:i/></w:rPr><w:t>First note</w:t></w:r></w:p></w:footnote></w:footnotes>',
    );
    change?.(pkg);
    const written = await giveCopiedNotesTheirOwn(pkg, doc);
    return { pkg, written, texts: await readNoteTexts(pkg) };
  };
  const line = (...content: JSONContent[]): JSONContent => ({ type: "doc", content: [{ type: "paragraph", content }] });

  const alone = line(reference("1", "First note"));
  check("a document's own reference is left alone", (await save(alone)).written === alone);
  const old = line(reference("1", null));
  check("a reference saved before notes were shown is left alone", (await save(old)).written === old);

  const twice = await save(line(reference("1", "First note"), reference("1", "First note")));
  const notesXml = await twice.pkg.text("word/footnotes.xml");
  check(
    "a copied footnote gets a note of its own, formatted as the first",
    ids(twice.written).join() === "1,2" && twice.texts.get("footnote:2") === "First note" && (notesXml.match(/<w:i\/>/g) ?? []).length === 2,
    notesXml,
  );

  const foreign = await save(line(reference("1", "First note"), reference("1", "From <another> & file\nTwo lines")));
  check(
    "one pasted from another document brings its text",
    ids(foreign.written).join() === "1,2" && foreign.texts.get("footnote:2")?.replace(/^\s/, "") === "From <another> & file\nTwo lines",
    JSON.stringify([...foreign.texts]),
  );

  const fresh = await save(line(reference("3", "Source", "endnote")), (pkg) => {
    pkg.remove("word/endnotes.xml");
  });
  const types = await fresh.pkg.text("[Content_Types].xml");
  check(
    "a document without endnotes gets the part they are in",
    fresh.texts.get("endnote:1")?.trim() === "Source" && types.includes("/word/endnotes.xml") &&
      (await fresh.pkg.text("word/_rels/document.xml.rels")).includes('Target="endnotes.xml"'),
    types,
  );
}

{
  console.log("\n== colours as pasted ==");
  check("rgb() is read", wordColor("rgb(255, 255, 0)") === "FFFF00" && wordColor("rgb(1 2 3 / 100%)") === "010203");
  check("short and long hex are read", wordColor("#fc0") === "FFCC00" && wordColor("ffcc00") === "FFCC00");
  check("see-through and unknown colours are not", !wordColor("rgba(255, 0, 0, 0.4)") && !wordColor("var(--x)") && !wordColor(null));
}

{
  console.log("\n== Page setup on a page from Word ==");
  const { layout } = await docxToRichDocument(new Uint8Array(readFileSync(join(fixtureDir, "report.docx"))).buffer as ArrayBuffer);
  const shown = pageSetupLayout(layout);
  const looks = layout.word!.styles!;
  check("it shows the headings' own size", shown.styles?.h1?.fontSizePt === looks.Heading1.fontSizePt);
  const same = withChangedStyles(shown, shown).word!.styles!;
  check("nothing changed, nothing written", JSON.stringify(same) === JSON.stringify(looks), JSON.stringify(same));
  const next: PageLayout = {
    ...shown,
    fontFamily: "Georgia",
    lineHeight: 2,
    styles: { ...shown.styles, h1: { ...shown.styles?.h1, fontSizePt: 40, align: "center" } },
  };
  const after = withChangedStyles(shown, next).word!.styles!;
  check(
    "a heading takes the size, alignment, font and line height picked",
    after.Heading1.fontSizePt === 40 && after.Heading1.align === "center" && !after.Heading1.fontFamily && after.Heading1.lineHeight === 2,
    JSON.stringify(after.Heading1),
  );
  check("another heading keeps its own size", after.Heading2.fontSizePt === looks.Heading2.fontSizePt && after.Heading2.lineHeight === 2);
}

console.log(failures === 0 ? "\nAll save-back checks passed." : `\n${failures} save-back check(s) FAILED.`);
