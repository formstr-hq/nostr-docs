# OOXML adapter

This is the package-preserving OOXML adapter used by the DOCX importer and
exporter. It is not an HTML converter.

The internal document model does not need to be OOXML. The adapter is the
compiler boundary:

```
DOCX package -> OOXML body AST -> rich document nodes
             <- OOXML body AST <- rich document nodes
```

## What is implemented

- `package.ts` — lossless ZIP package loading/saving. Every part, relationship,
  media file and unknown XML fragment is preserved.
- `xml.ts` — namespace-aware XML helpers built on `@xmldom/xmldom`.
- `body.ts` — parses `word/document.xml` into editable paragraphs and simple
  tables while keeping unsupported blocks as opaque raw XML. Horizontal merges
  (`w:gridSpan`) map to table-cell spans; vertical merges stay raw.
- `images.ts` — resolves drawing relationships to media parts and keeps the
  original drawing XML for export. The import dialog uploads the extracted bytes
  as encrypted Blossom blobs, so the stored document holds only a blob
  reference; legacy/device-only imports may still carry data URLs.
- `sections.ts` — parses every `w:sectPr` (the one ending each section, and
  the body's final one): page size/orientation/margins, projected into the
  app's `PageLayout` (first section) and per-section overrides, and written
  back per section on export.
- `headerFooter.ts` — imports header/footer parts as rich bands, per section
  and variant (default / first page / even pages), following Word's
  inheritance: run formatting, tab-aligned lines (→ three-column rows),
  tables, inline and anchored images (position and wrap kept), simple and
  complex fields (PAGE, NUMPAGES, DATE, …; HYPERLINK becomes a link). Each
  block keeps its original XML, properties and a fingerprint.
- `headerFooterWriter.ts` — writes bands back: an untouched band keeps its
  part byte-for-byte; in an edited band, unchanged blocks are written
  verbatim and edited paragraphs keep their original `w:pPr`/`w:rPr`. New
  variants/sections get parts, relationships and references; `titlePg` and
  `evenAndOddHeaders` follow the variants shown.
- `rich.ts` — maps supported OOXML blocks into the canonical ProseMirror model.
  Unsupported blocks become `ooxmlBlock` placeholders carrying their raw XML.
- `align.ts` — matches the edited document's blocks with the original ones by
  what they say, so adding or removing a paragraph never shifts formatting.
- `writer.ts` — writes the edited document back into the original OOXML body:
  unchanged blocks keep their exact XML, edited paragraphs keep the properties
  and run formatting the editor doesn't show, new ones take after their
  neighbour. Other package parts are untouched.
- `bodyImages.ts` — puts pictures added in the editor into the package.
- `scripts/ooxml-fidelity.ts` — round-trip harness:
  - package parts are preserved
  - `document.xml` round-trips without edits
  - editing paragraph text and table-cell text works
  - page size and margins, and every imported header/footer band, are reported
  - other package parts stay byte-identical after an edit
  - untouched bands export losslessly; an edited band changes only its part,
    keeps its unchanged blocks verbatim and its edited paragraphs' properties

The active import/export path uses this adapter. Mammoth has been removed.

Run the harness with:

```sh
npm run test:ooxml
```

Fixtures live in `tests/fixtures/docx/`.

## Deliberate design

- A paragraph is editable only if its children are `w:pPr` + `w:r` and each run
  contains only `w:rPr`/`w:t`/`w:br`/`w:tab`/`w:cr`.
- A table is editable when it has `w:tc` cells containing paragraphs. Horizontal
  merges (`w:gridSpan`) are preserved as `colspan`; vertical merges, nested
  tables and other complex content stay raw.
- Drawings/images are stored as encrypted Blossom refs (new imports) or data
  URLs (legacy/device-only imports); the raw drawing XML is re-emitted on
  export. Replacing or resizing an image is a later slice.
- The original DOCX package is uploaded once to Blossom and referenced from the
  envelope when the page is published; device-only imports keep it inline.
- In the body, anything else (drawings, hyperlinks, bookmarks, fields,
  content controls, footnotes, …) is a **raw block** and is re-emitted
  verbatim. Headers/footers are converted fully instead (see
  `headerFooter.ts`), because untouched parts are kept byte-for-byte anyway.
- Non-dirty paragraphs are re-emitted from their original XML, so no attributes
  or unknown children are lost.
- Dirty paragraphs are rebuilt from their run text while preserving the original
  `w:pPr`/`w:rPr` inner XML.

This gives us a lossless floor while the editable surface grows.

## Next coverage

1. Vertical merges and complex/nested tables.
2. Image replacement and resizing.
3. Footnotes/endnotes, comments and tracked changes as editable content.
4. Text wrapping around floating objects (positions are kept; text does not
   flow around them yet); content controls in the body.
5. Continuous sections (a section starting mid-page imports as a new page).
6. Preserve richer run formatting when editing imported body text.

Every step should add a fixture to `tests/fixtures/docx/` and a fidelity check to
`scripts/ooxml-fidelity.ts`.
