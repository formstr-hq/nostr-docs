import type { JSONContent } from "@tiptap/core";
import type {
  OoxmlBlock,
  OoxmlDocument,
  OoxmlParagraph,
  OoxmlRun,
  OoxmlTable,
} from "./body";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const HEADING_STYLE = /^(heading\s*[1-9]|title|subtitle)$/i;

function colorFromNode(node: JSONContent): string | undefined {
  const color = node.marks?.find((mark) => mark.type === "textStyle")?.attrs
    ?.color;
  if (typeof color !== "string") return undefined;
  const match = color.match(/^#?([0-9a-f]{6})$/i);
  return match ? match[1].toUpperCase() : undefined;
}

function textStyleAttr(node: JSONContent, key: string): string | undefined {
  const value = node.marks?.find((mark) => mark.type === "textStyle")?.attrs?.[
    key
  ];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Inline font size ("12pt", legacy "16px") in OOXML half-points. */
function halfPointsFromNode(node: JSONContent): number | undefined {
  const match = textStyleAttr(node, "fontSize")?.match(/^([\d.]+)\s*(pt|px)?$/i);
  if (!match) return undefined;
  const size = Number(match[1]);
  if (!Number.isFinite(size) || size <= 0) return undefined;
  const pt = match[2]?.toLowerCase() === "px" ? (size * 72) / 96 : size;
  return Math.round(pt * 2);
}

function fontFamilyFromNode(node: JSONContent): string | undefined {
  return textStyleAttr(node, "fontFamily")
    ?.split(",")[0]
    .trim()
    .replace(/^["']|["']$/g, "");
}

function isBold(node: JSONContent): boolean {
  return !!node.marks?.some((mark) => mark.type === "bold");
}

function isItalic(node: JSONContent): boolean {
  return !!node.marks?.some((mark) => mark.type === "italic");
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** CT_RPr child order; Word rejects run properties that are out of order. */
export const RPR_ORDER = [
  "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike",
  "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid",
  "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz",
  "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign",
  "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath",
  "rPrChange",
];

/** Split inner XML into its top-level elements. */
export function topLevelElements(xml: string): string[] {
  const elements: string[] = [];
  const tag = /<(\/?)([\w:.-]+)[^>]*?(\/?)>/g;
  let depth = 0;
  let start = 0;
  for (let match = tag.exec(xml); match; match = tag.exec(xml)) {
    const [, closing, , selfClosing] = match;
    if (depth === 0) start = match.index;
    if (closing) depth -= 1;
    else if (!selfClosing) depth += 1;
    if (depth === 0) elements.push(xml.slice(start, tag.lastIndex));
  }
  return elements;
}

export function localName(element: string): string {
  return element.match(/^<(?:[\w.-]+:)?([\w.-]+)/)?.[1] ?? "";
}

type RunFormat = {
  bold: boolean;
  italic: boolean;
  color?: string;
  fontFamily?: string;
  halfPoints?: number;
};

/**
 * Inner `w:rPr` XML for an edited run. Bold/italic/colour always follow the
 * rich marks; font and size only replace the original when the run sets them,
 * so imported typography survives an edit.
 */
function runProperties(
  fallback: string | undefined,
  format: RunFormat,
): string | undefined {
  const { bold, italic, color, fontFamily, halfPoints } = format;
  const replaced = new Set(["b", "i", "color"]);
  if (fontFamily) replaced.add("rFonts");
  if (halfPoints) {
    replaced.add("sz");
    replaced.add("szCs");
  }
  const kept = topLevelElements(fallback ?? "").filter(
    (element) => !replaced.has(localName(element)),
  );
  if (bold) kept.push("<w:b/>");
  if (italic) kept.push("<w:i/>");
  if (color) kept.push(`<w:color w:val="${color}"/>`);
  if (fontFamily) {
    const font = escapeAttr(fontFamily);
    kept.push(
      `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`,
    );
  }
  if (halfPoints) {
    kept.push(`<w:sz w:val="${halfPoints}"/>`, `<w:szCs w:val="${halfPoints}"/>`);
  }
  const rank = (element: string) => {
    const index = RPR_ORDER.indexOf(localName(element));
    return index === -1 ? RPR_ORDER.length - 1 : index;
  };
  const ordered = kept
    .map((element, index) => ({ element, index }))
    .sort((a, b) => rank(a.element) - rank(b.element) || a.index - b.index)
    .map(({ element }) => element)
    .join("");
  return ordered || undefined;
}

function inlineRuns(
  content: JSONContent[] | undefined,
  fallbackRPr: string | undefined,
): OoxmlRun[] {
  const runs: OoxmlRun[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "text") {
      runs.push({
        text: node.text ?? "",
        bold: isBold(node),
        italic: isItalic(node),
        color: colorFromNode(node),
        rPrXml: runProperties(fallbackRPr, {
          bold: isBold(node),
          italic: isItalic(node),
          color: colorFromNode(node),
          fontFamily: fontFamilyFromNode(node),
          halfPoints: halfPointsFromNode(node),
        }),
      });
      return;
    }
    if (node.type === "hardBreak") {
      runs.push({ text: "\n", rPrXml: fallbackRPr });
      return;
    }
    for (const child of node.content ?? []) visit(child);
  };
  for (const node of content ?? []) visit(node);
  return runs;
}

function setParagraphStyle(
  paragraph: OoxmlParagraph,
  styleId: string | null,
): void {
  let xml = paragraph.pPrXml ?? "";
  const styleTag = /<w:pStyle\b[^>]*\/>/;
  if (styleId) {
    const tag = `<w:pStyle w:val="${styleId}"/>`;
    xml = styleTag.test(xml) ? xml.replace(styleTag, tag) : tag + xml;
  } else {
    xml = xml.replace(styleTag, "");
  }
  paragraph.pPrXml = xml || undefined;
}

function applyParagraph(paragraph: OoxmlParagraph, node: JSONContent): void {
  const fallbackRPr = paragraph.runs[0]?.rPrXml;
  paragraph.runs = inlineRuns(node.content, fallbackRPr);
  paragraph.dirty = true;
  if (node.type === "heading") {
    const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
    setParagraphStyle(paragraph, `Heading${level}`);
  } else if (HEADING_STYLE.test(paragraph.styleId ?? "")) {
    setParagraphStyle(paragraph, "Normal");
  }
}

function newParagraph(node: JSONContent): OoxmlParagraph {
  const level =
    node.type === "heading"
      ? Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))
      : null;
  const paragraph: OoxmlParagraph = {
    kind: "paragraph",
    originalXml: "",
    pPrXml: level ? `<w:pStyle w:val="Heading${level}"/>` : undefined,
    runs: inlineRuns(node.content, undefined),
    styleId: level ? `Heading${level}` : undefined,
    dirty: true,
  };
  return paragraph;
}

function applyTable(table: OoxmlTable, node: JSONContent): void {
  table.dirty = true;
  const rows = node.content ?? [];
  table.rows = rows.map((row, rowIndex) => {
    const originalRow = table.rows[rowIndex];
    const cells = (row.content ?? []).map((cell, cellIndex) => {
      const originalCell = originalRow?.cells[cellIndex];
      const paragraphs = (cell.content ?? [])
        .filter((block) => block.type === "paragraph" || block.type === "heading")
        .map((block, paragraphIndex) => {
          const original = originalCell?.paragraphs[paragraphIndex];
          if (original) {
            applyParagraph(original, block);
            return original;
          }
          return newParagraph(block);
        });
      const colspan = Number(cell.attrs?.colspan) || undefined;
      let tcPrXml = originalCell?.tcPrXml;
      if (colspan) {
        const span = `<w:gridSpan w:val="${colspan}"/>`;
        tcPrXml = /<w:gridSpan\b[^>]*\/>/.test(tcPrXml ?? "")
          ? (tcPrXml ?? "").replace(/<w:gridSpan\b[^>]*\/>/, span)
          : `${tcPrXml ?? ""}${span}`;
      } else if (tcPrXml) {
        tcPrXml = tcPrXml.replace(/<w:gridSpan\b[^>]*\/>/g, "");
      }
      return {
        tcPrXml,
        paragraphs:
          paragraphs.length > 0 ? paragraphs : [newParagraph({ type: "paragraph" })],
      };
    });
    return { trPrXml: originalRow?.trPrXml, cells };
  });
}

function newTable(node: JSONContent): OoxmlTable {
  const table: OoxmlTable = {
    kind: "table",
    originalXml: "",
    rows: [],
    dirty: true,
  };
  applyTable(table, node);
  return table;
}

function flattenListItems(node: JSONContent): JSONContent[] {
  return (node.content ?? []).flatMap((item) => item.content ?? []);
}

/**
 * Apply an edited rich document back onto the parsed OOXML body. Paragraphs and
 * tables are rebuilt; `ooxmlBlock` nodes re-emit their raw XML. Everything else
 * in the package (headers/footers, media, comments, footnotes, styles) is left
 * untouched.
 */
export function applyRichDocumentToOoxml(
  parsed: OoxmlDocument,
  rich: JSONContent,
): void {
  const paragraphQueue = parsed.blocks.filter(
    (block): block is OoxmlParagraph => block.kind === "paragraph",
  );
  const tableQueue = parsed.blocks.filter(
    (block): block is OoxmlTable => block.kind === "table",
  );
  const nextParagraph = () => paragraphQueue.shift();
  const nextTable = () => tableQueue.shift();
  const blocks: OoxmlBlock[] = [];

  const visit = (node: JSONContent) => {
    switch (node.type) {
      case "ooxmlBlock":
      case "ooxmlImage":
        blocks.push({ kind: "raw", xml: String(node.attrs?.xml ?? "") });
        return;
      case "heading":
      case "paragraph": {
        const paragraph = nextParagraph();
        if (paragraph) {
          applyParagraph(paragraph, node);
          blocks.push(paragraph);
        } else {
          blocks.push(newParagraph(node));
        }
        return;
      }
      case "bulletList":
      case "orderedList": {
        for (const item of flattenListItems(node)) {
          const paragraphNode =
            item.type === "paragraph" || item.type === "heading"
              ? item
              : { type: "paragraph", content: item.content };
          const paragraph = nextParagraph();
          if (paragraph) {
            applyParagraph(paragraph, paragraphNode);
            blocks.push(paragraph);
          } else {
            blocks.push(newParagraph(paragraphNode));
          }
        }
        return;
      }
      case "table": {
        const table = nextTable();
        if (table) {
          applyTable(table, node);
          blocks.push(table);
        } else {
          blocks.push(newTable(node));
        }
        return;
      }
      case "pageBreak": {
        const section = node.attrs?.section as { imported?: boolean } | null | undefined;
        // An imported section break's sectPr paragraph is already in the body.
        if (section?.imported) return;
        blocks.push({
          kind: "raw",
          xml: section
            ? // A new section: its sectPr (filled in per section on export)
              // ends the section before the break.
              `<w:p xmlns:w="${W}"><w:pPr><w:sectPr><w:pgSz/><w:pgMar/></w:sectPr></w:pPr></w:p>`
            : `<w:p xmlns:w="${W}"><w:r><w:br w:type="page"/></w:r></w:p>`,
        });
        return;
      }
      case "columns":
      case "column":
        for (const child of node.content ?? []) visit(child);
        return;
      case "blockquote":
        for (const child of node.content ?? []) visit(child);
        return;
      default:
        for (const child of node.content ?? []) visit(child);
    }
  };

  for (const node of rich.content ?? []) visit(node);
  parsed.blocks = blocks;
}
