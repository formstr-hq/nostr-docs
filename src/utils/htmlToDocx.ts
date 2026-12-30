// The body of a page as Word blocks, for exporting a page that didn't come from a Word file.

import {
  AlignmentType,
  BorderStyle,
  ExternalHyperlink,
  ImageRun,
  LevelFormat,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ILevelsOptions,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from "docx";
import { blossomFetch } from "../blossom/request";
import { SYSTEM_FONT_FAMILY, type BlockStyle, type PageLayout } from "../lib/docLayout";
import { wordColor } from "../lib/ooxml/runFormat";
import { FLOW_HTML, FLOW_RULES, flowFromHtml, paragraphFlow } from "../lib/pageFlow";
import { decryptFile } from "./fileEncryption";

/**
 * Parse CSS style string and extract relevant properties.
 * Returns an object with normalized properties for DOCX conversion.
 */
function parseElementStyle(el: Element): {
  fontSize?: number;
  fontFamily?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  marginTop?: number;
  marginBottom?: number;
  alignment?: "left" | "center" | "right" | "justify";
  lineHeight?: number;
} {
  const computed = window.getComputedStyle(el);
  const result: ReturnType<typeof parseElementStyle> = {};

  // Font size (convert px to pt: 1pt ≈ 1.33px in print, but DOCX uses half-points)
  const fontSize = computed.fontSize;
  if (fontSize && fontSize.endsWith("px")) {
    const px = parseFloat(fontSize);
    result.fontSize = Math.round(px * 2); // Convert to half-points for DOCX
  }

  // Font family
  const fontFamily = computed.fontFamily;
  if (fontFamily && !fontFamily.includes("serif")) {
    result.fontFamily = fontFamily.split(",")[0].trim().replace(/"/g, "");
  }

  // Color (hex format)
  const color = computed.color;
  if (color && color !== "rgb(0, 0, 0)") {
    const rgb = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (rgb) {
      const r = parseInt(rgb[1]).toString(16).padStart(2, "0");
      const g = parseInt(rgb[2]).toString(16).padStart(2, "0");
      const b = parseInt(rgb[3]).toString(16).padStart(2, "0");
      result.color = `${r}${g}${b}`;
    }
  }

  // Font weight (bold)
  const fontWeight = computed.fontWeight;
  if (fontWeight && (parseInt(fontWeight) >= 700 || fontWeight === "bold")) {
    result.bold = true;
  }

  // Font style (italic)
  if (computed.fontStyle === "italic") {
    result.italic = true;
  }

  // Margins
  const marginTop = computed.marginTop;
  if (marginTop && marginTop.endsWith("px")) {
    result.marginTop = Math.round(parseFloat(marginTop) * 12.7); // px to twips
  }
  const marginBottom = computed.marginBottom;
  if (marginBottom && marginBottom.endsWith("px")) {
    result.marginBottom = Math.round(parseFloat(marginBottom) * 12.7);
  }

  // Inline styles are authoritative for editor-generated HTML. Detached
  // DOMParser elements often have no useful computed style, and alignment /
  // font size are written as inline styles by TipTap.
  const inlineStyle = el.getAttribute("style") ?? "";
  if (inlineStyle) {
    const align = inlineStyle.match(
      /text-align:\s*(left|center|right|justify)/i,
    )?.[1];
    if (align) result.alignment = align.toLowerCase() as NonNullable<typeof result.alignment>;

    const lineHeight = inlineStyle.match(/line-height:\s*([\d.]+)/i)?.[1];
    if (lineHeight) result.lineHeight = parseFloat(lineHeight);

    const fontSizePt = inlineStyle.match(/font-size:\s*([\d.]+)pt/i)?.[1];
    if (fontSizePt) result.fontSize = Math.round(parseFloat(fontSizePt) * 2);

    const fontSizePx = inlineStyle.match(/font-size:\s*([\d.]+)px/i)?.[1];
    if (!fontSizePt && fontSizePx) {
      result.fontSize = Math.round(parseFloat(fontSizePx) * 1.5);
    }

    const inlineFamily = inlineStyle.match(/font-family:\s*([^;]+)/i)?.[1];
    if (inlineFamily) {
      result.fontFamily = inlineFamily
        .split(",")[0]
        .trim()
        .replace(/["']/g, "");
    }

    const inlineColor = inlineStyle.match(
      /(?:^|;)\s*color:\s*#([0-9a-f]{3,6})/i,
    )?.[1];
    if (inlineColor) result.color = inlineColor;

    if (/font-weight:\s*(bold|[6-9]00)/i.test(inlineStyle)) {
      result.bold = true;
    }
    if (/font-style:\s*italic/i.test(inlineStyle)) {
      result.italic = true;
    }
  }

  return result;
}

const DOCX_ALIGNMENTS = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
} as const;

export function docxAlignment(value: "left" | "center" | "right" | "justify" | undefined) {
  return value ? DOCX_ALIGNMENTS[value] : undefined;
}

/**
 * A block's page-break settings (lib/pageFlow) as Word paragraph properties,
 * each written only where it isn't Word's default (off; widow control on).
 */
function docxFlow(el: Element, heading: boolean) {
  const flow = paragraphFlow(
    Object.fromEntries(FLOW_RULES.map((rule) => [rule, flowFromHtml(el.getAttribute(FLOW_HTML[rule]))])),
    heading,
  );
  return {
    ...(flow.keepWithNext ? { keepNext: true } : {}),
    ...(flow.keepLinesTogether ? { keepLines: true } : {}),
    ...(flow.pageBreakBefore ? { pageBreakBefore: true } : {}),
    ...(flow.widowControl ? {} : { widowControl: false }),
  };
}

type ElementStyle = ReturnType<typeof parseElementStyle>;

/** What text takes on from the elements around it. */
interface TextFormat extends Pick<ElementStyle, "fontSize" | "fontFamily" | "color" | "bold" | "italic"> {
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  caps?: boolean;
  background?: string;
  script?: "super" | "sub";
}

type Block = Paragraph | Table;

const DEEPEST_LEVEL = 8;
/** A list level's text starts half an inch further in than the one before, as in Word. */
const LIST_INDENT = 720;

/** The numbered lists of a document: each its own Word list, so each counts from its own first number. */
export class OrderedLists {
  readonly config: { reference: string; levels: ILevelsOptions[] }[] = [];

  /** A new list whose items sit at `level`, counting from `start`. */
  add(level: number, start: number): string {
    const reference = `list-${this.config.length + 1}`;
    const formats = [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN];
    this.config.push({
      reference,
      levels: Array.from({ length: DEEPEST_LEVEL + 1 }, (_, index) => ({
        level: index,
        format: formats[index % formats.length],
        text: `%${index + 1}.`,
        alignment: AlignmentType.LEFT,
        start: index === level ? start : 1,
        style: { paragraph: { indent: { left: LIST_INDENT * (index + 1), hanging: 360 } } },
      })),
    });
    return reference;
  }
}

export interface DocxBlocksOptions {
  layout?: PageLayout;
  orderedLists: OrderedLists;
  /** The width of the text on the page. */
  textWidthTwips: number;
}

/** Where a block sits: in a list item, a quote, a table cell. */
interface Place {
  format: TextFormat;
  /** The list the next paragraph is an item of; the item's later paragraphs only line up with it. */
  item?: { level: number; reference: string | null };
  /** How deep in lists. */
  depth: number;
  quote?: boolean;
  widthTwips: number;
}

const BLOCKS = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "figure", "footer", "h1", "h2", "h3", "h4", "h5",
  "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);

const isBlock = (node: Node): node is Element =>
  node instanceof Element && (BLOCKS.has(node.tagName.toLowerCase()) || !!node.querySelector("p, ul, ol, table, div"));

const HEADING_SIZES = [28, 24, 20, 16, 14, 12];

/** A picture's bytes as a Word picture, no wider than the text. */
async function imageRun(
  bytes: ArrayBuffer,
  mimeType: string,
  wantedWidth: number | undefined,
  maxWidthPx: number,
): Promise<ImageRun> {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  const natural = await new Promise<{ w: number; h: number }>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 400, h: img.naturalHeight || 300 });
    img.onerror = () => resolve({ w: 400, h: 300 });
    img.src = url;
  });
  URL.revokeObjectURL(url);
  const width = Math.min(wantedWidth || natural.w, maxWidthPx);
  const kind = mimeType.replace(/^image\//, "").toLowerCase();
  return new ImageRun({
    data: new Uint8Array(bytes),
    transformation: { width: Math.round(width), height: Math.max(1, Math.round((natural.h * width) / natural.w)) },
    type: kind === "jpeg" || kind === "jpg" ? "jpg" : kind === "gif" ? "gif" : "png",
  });
}

async function imageOf(el: Element, maxWidthPx: number): Promise<ImageRun | null> {
  try {
    if (el.tagName.toLowerCase() === "img") {
      const src = el.getAttribute("src");
      if (!src) return null;
      const response = await fetch(src);
      if (!response.ok) return null;
      const type = response.headers.get("content-type") ?? /^data:(image\/[^;,]+)/.exec(src)?.[1] ?? "image/png";
      const styled = el.getAttribute("style")?.match(/width:\s*(\d+)px/)?.[1];
      return await imageRun(await response.arrayBuffer(), type.split(";")[0], Number(styled) || undefined, maxWidthPx);
    }
    // An attachment kept encrypted on a storage server.
    const attr = (name: string) => el.getAttribute(`data-${name}`) ?? "";
    if (!attr("src") || !attr("key") || !attr("nonce") || !attr("mime").startsWith("image/")) return null;
    const response = await blossomFetch(attr("src"));
    if (!response.ok) return null;
    const bytes = await decryptFile(await response.arrayBuffer(), attr("key"), attr("nonce"));
    return await imageRun(bytes, attr("mime"), parseInt(attr("width")) || undefined, maxWidthPx);
  } catch (error) {
    console.error("DOCX: could not add a picture", error);
    return null;
  }
}

/** `format` with what `el` itself adds to it. */
function formatOf(el: Element, format: TextFormat): TextFormat {
  const next: TextFormat = { ...format };
  switch (el.tagName.toLowerCase()) {
    case "strong":
    case "b":
      next.bold = true;
      break;
    case "em":
    case "i":
      next.italic = true;
      break;
    case "u":
      next.underline = true;
      break;
    case "s":
    case "del":
    case "strike":
      next.strike = true;
      break;
    case "code":
      next.code = true;
      break;
    case "sup":
      next.script = "super";
      break;
    case "sub":
      next.script = "sub";
      break;
  }
  const { fontSize, fontFamily, bold, italic } = parseElementStyle(el);
  const style = (el as HTMLElement).style;
  const color = wordColor(style.color);
  const background = wordColor(style.backgroundColor);
  const script = style.verticalAlign === "super" || style.verticalAlign === "sub" ? style.verticalAlign : undefined;
  // Super- and subscript are drawn small; their real size is beside it.
  const size = script ? parseFloat(el.getAttribute("data-font-size") ?? "") * 2 || undefined : fontSize;
  return {
    ...next,
    ...(size ? { fontSize: Math.round(size) } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...(color ? { color } : {}),
    ...(bold ? { bold } : {}),
    ...(italic ? { italic } : {}),
    ...(background ? { background } : {}),
    ...(script ? { script } : {}),
  };
}

function runOptions(format: TextFormat): IRunOptions {
  const font = format.code ? "Courier New" : format.fontFamily;
  const fill = format.background ?? (format.code ? "F4F4F4" : undefined);
  return {
    ...(format.bold !== undefined ? { bold: format.bold } : {}),
    ...(format.italic ? { italics: true } : {}),
    ...(format.underline ? { underline: {} } : {}),
    ...(format.strike ? { strike: true } : {}),
    ...(format.caps ? { allCaps: true } : {}),
    ...(format.color ? { color: wordColor(format.color) } : {}),
    ...(font ? { font } : {}),
    ...(format.fontSize ? { size: format.fontSize } : {}),
    ...(fill ? { shading: { type: "clear", color: "auto", fill } } : {}),
    ...(format.script === "super" ? { superScript: true } : {}),
    ...(format.script === "sub" ? { subScript: true } : {}),
  };
}

/** The text and pictures of a line, with their formatting. */
async function inline(nodes: Iterable<Node>, format: TextFormat, maxWidthPx: number): Promise<ParagraphChild[]> {
  const out: ParagraphChild[] = [];
  for (const node of nodes) {
    if (node instanceof Text) {
      const text = node.data.replace(/\s*\n\s*/g, " ");
      if (text) out.push(new TextRun({ ...runOptions(format), text }));
      continue;
    }
    if (!(node instanceof Element)) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === "br") out.push(new TextRun({ ...runOptions(format), break: 1 }));
    else if (tag === "img" || tag === "encrypted-file") {
      const image = await imageOf(node, maxWidthPx);
      if (image) out.push(image);
    } else if (tag === "a") {
      const link = node.getAttribute("href") ?? "";
      const children = await inline(node.childNodes, { ...formatOf(node, format), color: "0070F3", underline: true }, maxWidthPx);
      if (/^(https?|mailto):/i.test(link)) out.push(new ExternalHyperlink({ link, children }));
      else out.push(...children);
    } else out.push(...(await inline(node.childNodes, formatOf(node, format), maxWidthPx)));
  }
  return out;
}

/** The page's own look of a kind of block (Page setup) as text formatting. */
function styleFormat(style: BlockStyle | undefined): TextFormat {
  return {
    ...(style?.fontFamily && style.fontFamily !== SYSTEM_FONT_FAMILY ? { fontFamily: style.fontFamily } : {}),
    ...(style?.fontSizePt ? { fontSize: Math.round(style.fontSizePt * 2) } : {}),
    ...(style?.color ? { color: style.color } : {}),
    ...(style?.fontWeight && style.fontWeight >= 600 ? { bold: true } : {}),
    ...(style?.textTransform === "uppercase" ? { caps: true } : {}),
  };
}

/** Word blocks for a page's HTML: headings, paragraphs, lists, tables, quotes, code and pictures. */
export async function htmlToDocxBlocks(html: string, options: DocxBlocksOptions): Promise<Block[]> {
  const { layout, orderedLists } = options;
  const styles = layout?.styles;
  const lineOf = (style: ElementStyle, own?: BlockStyle) =>
    Math.round((style.lineHeight ?? own?.lineHeight ?? layout?.lineHeight ?? 1.5) * 240);

  /** Where a paragraph sits, in Word's terms. The first one of a list item gets its number or bullet. */
  const placed = (place: Place): Partial<IParagraphOptions> => {
    const { item } = place;
    const left = place.depth * LIST_INDENT + (place.quote ? LIST_INDENT : 0);
    if (item) delete place.item;
    return {
      ...(item?.reference ? { numbering: { reference: item.reference, level: item.level } } : {}),
      ...(item && !item.reference ? { bullet: { level: item.level } } : {}),
      ...(!item && left > 0 ? { indent: { left } } : {}),
      ...(place.quote ? { border: { left: { color: "CCCCCC", space: 8, style: BorderStyle.SINGLE, size: 12 } } } : {}),
    };
  };

  const widthPx = (place: Place) => Math.max(20, Math.round(((place.widthTwips - place.depth * LIST_INDENT) / 1440) * 96));

  const paragraph = async (el: Element | null, nodes: Iterable<Node>, place: Place): Promise<Paragraph[]> => {
    const style = el ? parseElementStyle(el) : {};
    const format = el ? formatOf(el, { ...place.format, ...styleFormat(styles?.paragraph) }) : place.format;
    const children = await inline(nodes, format, widthPx(place));
    if (children.length === 0 && !place.item) return [];
    const inList = place.depth > 0;
    return [
      new Paragraph({
        children,
        ...(el ? docxFlow(el, false) : {}),
        alignment: docxAlignment(style.alignment ?? styles?.paragraph?.align),
        spacing: {
          before: style.marginTop ?? (inList ? 0 : 100),
          after: style.marginBottom ?? (inList ? 60 : 100),
          line: lineOf(style, styles?.paragraph),
        },
        ...placed(place),
      }),
    ];
  };

  const heading = async (el: Element, place: Place): Promise<Paragraph> => {
    const level = Number(el.tagName[1]);
    const own = [styles?.h1, styles?.h2, styles?.h3][level - 1] ?? styles?.h4;
    const style = parseElementStyle(el);
    const format: TextFormat = {
      ...place.format,
      bold: own?.fontWeight ? own.fontWeight >= 600 : true,
      fontSize: HEADING_SIZES[level - 1] * 2,
      ...styleFormat(own),
    };
    return new Paragraph({
      heading: `Heading${level}` as "Heading1",
      ...docxFlow(el, true),
      alignment: docxAlignment(style.alignment ?? own?.align),
      children: await inline(el.childNodes, formatOf(el, format), widthPx(place)),
      spacing: { before: 200, after: 200, line: lineOf(style, own) },
      ...placed(place),
    });
  };

  const list = async (el: Element, place: Place): Promise<Block[]> => {
    const level = Math.min(place.depth, DEEPEST_LEVEL);
    const start = Number(el.getAttribute("start") ?? 1);
    const reference =
      el.tagName.toLowerCase() === "ol" ? orderedLists.add(level, Number.isInteger(start) && start >= 0 ? start : 1) : null;
    const out: Block[] = [];
    for (const item of el.children) {
      // Only this list's own items: a list inside an item is written with it.
      if (item.tagName.toLowerCase() !== "li") continue;
      out.push(...(await blocks(item.childNodes, { ...place, depth: place.depth + 1, item: { level, reference } })));
    }
    return out;
  };

  const table = async (el: Element, place: Place): Promise<Table | null> => {
    const source = Array.from(el.querySelectorAll("tr")).filter((row) => row.closest("table") === el);
    const span = (cell: Element, name: string) => Math.max(1, Math.min(63, Number(cell.getAttribute(name)) || 1));
    const cellsOf = (row: Element) => Array.from(row.children).filter((cell) => /^t[dh]$/i.test(cell.tagName));
    const columns = Math.max(0, ...source.map((row) => cellsOf(row).reduce((sum, cell) => sum + span(cell, "colspan"), 0)));
    if (columns === 0) return null;
    const total = place.widthTwips - place.depth * LIST_INDENT;
    // Widths set by dragging, in proportion; otherwise all the same.
    const dragged = cellsOf(source[0]).flatMap((cell) => (cell.getAttribute("colwidth") ?? "").split(",").map(Number));
    const known = dragged.length === columns && dragged.every((width) => width > 0) ? dragged : Array(columns).fill(1);
    const sum = known.reduce((a, b) => a + b, 0);
    const widths = known.map((width) => Math.floor((width / sum) * total));
    const rows: TableRow[] = [];
    for (const row of source) {
      const cells: TableCell[] = [];
      for (const cell of cellsOf(row)) {
        const header = cell.tagName.toLowerCase() === "th";
        const colspan = span(cell, "colspan");
        const children = await blocks(cell.childNodes, {
          format: formatOf(cell, { ...place.format, ...(header ? { bold: true } : {}) }),
          depth: 0,
          widthTwips: Math.floor((total / columns) * colspan) - 216,
        });
        // A cell ends with a paragraph, always.
        if (!(children.at(-1) instanceof Paragraph)) children.push(new Paragraph({}));
        const fill = wordColor((cell as HTMLElement).style.backgroundColor);
        cells.push(
          new TableCell({
            children,
            columnSpan: colspan,
            rowSpan: span(cell, "rowspan"),
            margins: { left: 108, right: 108 },
            ...(fill ? { shading: { type: "clear", color: "auto", fill } } : {}),
          }),
        );
      }
      if (cells.length > 0) {
        const headerRow = rows.length === 0 && cellsOf(row).every((cell) => cell.tagName.toLowerCase() === "th");
        rows.push(new TableRow({ children: cells, tableHeader: headerRow }));
      }
    }
    return new Table({
      rows,
      columnWidths: widths,
      width: { size: total, type: WidthType.DXA },
      ...(place.depth > 0 ? { indent: { size: place.depth * LIST_INDENT, type: WidthType.DXA } } : {}),
    });
  };

  const block = async (el: Element, place: Place): Promise<Block[]> => {
    const tag = el.tagName.toLowerCase();
    if (el.hasAttribute("data-page-break")) return [new Paragraph({ children: [new PageBreak()] })];
    if (/^h[1-6]$/.test(tag)) return [await heading(el, place)];
    if (tag === "ul" || tag === "ol") return list(el, place);
    if (tag === "table") {
      const written = await table(el, place);
      return written ? [written] : [];
    }
    if (tag === "blockquote") return blocks(el.childNodes, { ...place, quote: true });
    if (tag === "hr") {
      return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "999999", space: 1 } } })];
    }
    if (tag === "pre") {
      const lines = (el.textContent ?? "").replace(/\n$/, "").split("\n");
      return [
        new Paragraph({
          children: lines.map((text, index) => new TextRun({ text, font: "Courier New", ...(index > 0 ? { break: 1 } : {}) })),
          spacing: { before: 100, after: 100, line: 240 },
          shading: { type: "clear", color: "auto", fill: "F4F4F4" },
          ...placed(place),
        }),
      ];
    }
    if (tag === "p" || !Array.from(el.childNodes).some(isBlock)) return paragraph(el, el.childNodes, place);
    return blocks(el.childNodes, { ...place, format: formatOf(el, place.format) });
  };

  /** What an element holds: its blocks, and text directly in it as paragraphs. */
  const blocks = async (nodes: Iterable<Node>, at: Place): Promise<Block[]> => {
    const place = { ...at };
    const out: Block[] = [];
    let line: Node[] = [];
    const endLine = async () => {
      const taken = line;
      line = [];
      if (taken.some((node) => node instanceof Element || node.textContent?.trim())) {
        out.push(...(await paragraph(null, taken, place)));
      }
    };
    for (const node of nodes) {
      if (!isBlock(node)) {
        line.push(node);
        continue;
      }
      await endLine();
      // Word joins tables that touch; an item that starts with a table or a list still shows its number.
      const own = /^(table|ul|ol)$/i.test(node.tagName);
      if (own && (place.item || (node.tagName === "TABLE" && out.at(-1) instanceof Table))) {
        out.push(new Paragraph({ children: [], ...placed(place) }));
      }
      out.push(...(await block(node, place)));
      // Its number went to the first block, whatever that was.
      delete place.item;
    }
    await endLine();
    if (place.item) out.push(new Paragraph({ children: [], ...placed(place) }));
    return out;
  };

  const base: TextFormat = layout
    ? {
        // System default leaves runs without a font so Word uses its own.
        ...(layout.fontFamily === SYSTEM_FONT_FAMILY ? {} : { fontFamily: layout.fontFamily }),
        fontSize: Math.round(layout.fontSizePt * 2),
      }
    : {};
  const body = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;
  const out = await blocks(body.childNodes, { format: base, depth: 0, widthTwips: options.textWidthTwips });
  if (!(out.at(-1) instanceof Paragraph)) out.push(new Paragraph({}));
  return out;
}
