import type { JSONContent } from "@tiptap/core";
import {
  INLINE_OBJECT,
  type OoxmlBlock,
  type OoxmlDocument,
  type OoxmlParagraph,
  type OoxmlRun,
  type OoxmlTable,
} from "./body";
import { OOXML_FLOW_VERSION, OOXML_MARKS_VERSION, headingLevel, paragraphNode } from "./rich";
import { WORD_FLOW, pPrBreakRules, styleBreaksOf, wordFlow, type WordBreakRules } from "./styles";
import { FLOW_RULES, flowAttrs, paragraphFlow } from "../pageFlow";
import { alignBlocks } from "./align";
import {
  backgroundXml,
  runFont,
  runFormatOf,
  runHalfPoints,
  verticalAlignXml,
  wordColor,
  type VerticalAlign,
} from "./runFormat";
import type { ThemeFonts } from "./theme";
import { applyListNumbering } from "./lists";
import { styleNumbering, type WordStyles } from "./paragraphStyles";

/**
 * Whether the page being written shows underline, strike, highlight,
 * super/subscript and run fonts and sizes as marks (imported with
 * OOXML_MARKS_VERSION), so a mark taken away takes the property away; and
 * the theme fonts runs may name. Set for the length of one
 * applyRichDocumentToOoxml call.
 */
let exactMarks = false;
let themeFonts: ThemeFonts | undefined;
let wordStyles: WordStyles | undefined;
/**
 * Each paragraph style's page-break rules, and whether the page read them into
 * its paragraphs' settings (imported with OOXML_FLOW_VERSION): then a rewritten
 * paragraph gets Word rules that match its settings. A page imported earlier
 * only writes the settings someone set.
 */
let breakRules: Record<string, WordBreakRules> | undefined;
let exactFlow = false;

/** A w:ind's left indent in the editor's steps of 360 twips (a quarter inch). */
function indentSteps(ind: string | undefined): number {
  const left = Number(/\bw:(?:left|start)="(-?\d+)"/.exec(ind ?? "")?.[1]);
  return Number.isFinite(left) && left > 0 ? Math.min(8, Math.round(left / 360)) : 0;
}

/** Whether a paragraph style puts its paragraphs in a list. */
function styleNumbers(styleId: string | undefined): boolean {
  if (!exactMarks || !wordStyles) return false;
  const { numId } = styleNumbering(wordStyles, styleId);
  return !!numId && numId !== "0";
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const HEADING_STYLE = /^(heading\s*[1-9]|title|subtitle)$/i;

function colorFromNode(node: JSONContent): string | undefined {
  const color = node.marks?.find((mark) => mark.type === "textStyle")?.attrs
    ?.color;
  return typeof color === "string" ? wordColor(color) : undefined;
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

/** Highlight or shading on the text, as "#RRGGBB". */
function backgroundFromNode(node: JSONContent): string | undefined {
  const color = wordColor(textStyleAttr(node, "backgroundColor"));
  return color ? `#${color}` : undefined;
}

function verticalAlignFromNode(node: JSONContent): VerticalAlign | undefined {
  const value = textStyleAttr(node, "verticalAlign");
  return value === "super" || value === "sub" ? value : undefined;
}

function isBold(node: JSONContent): boolean {
  return !!node.marks?.some((mark) => mark.type === "bold");
}

function hasMark(node: JSONContent, type: string): boolean {
  return !!node.marks?.some((mark) => mark.type === type);
}

function hrefFromNode(node: JSONContent): string | undefined {
  const href = node.marks?.find((mark) => mark.type === "link")?.attrs?.href;
  return typeof href === "string" && /^(https?|mailto):/i.test(href) ? href : undefined;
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
  underline?: boolean;
  strike?: boolean;
  /** Highlight or shading, "#RRGGBB". */
  background?: string;
  verticalAlign?: VerticalAlign;
  /** New link text: Word's usual blue and underline. */
  newLink?: boolean;
};

/** A w:rFonts element without its Latin (ascii/hAnsi) fonts; empty when nothing else is left. */
function withoutLatinFont(rFonts: string): string {
  const rest = rFonts.replace(/\s+w:(ascii|hAnsi)(Theme)?="[^"]*"/g, "");
  return /\bw:\w+="/.test(rest) ? rest : "";
}

/**
 * Inner `w:rPr` XML for an edited run. Bold/italic/colour always follow the
 * rich marks; font and size only replace the original when the run sets them,
 * so imported typography survives an edit.
 */
function runProperties(
  fallback: string | undefined,
  format: RunFormat,
): string | undefined {
  const { bold, italic, color, fontFamily, halfPoints, underline, strike, background, verticalAlign, newLink } = format;
  const replaced = new Set(["b", "i", "color"]);
  const original = runFormatOf(fallback);
  const originalFont = runFont(fallback, themeFonts);
  const originalHalfPoints = runHalfPoints(fallback);
  let dropLatinFont = false;
  if (exactMarks) {
    // The editor showed these: what it says now is what the run gets. A
    // property left as it was keeps its exact original form (double
    // underline, a shading pattern, …), and an explicit "off" stays off.
    if (!underline && original.underline) replaced.add("u");
    if (!strike && original.strike) replaced.add("strike").add("dstrike");
    if ((background ?? "").toUpperCase() !== (original.background ?? "")) replaced.add("highlight").add("shd");
    if (verticalAlign !== original.verticalAlign) replaced.add("vertAlign");
    // Back to the paragraph's own font or size: the run's Latin font goes
    // (any East Asian or complex-script font stays), and so does its size.
    if (!fontFamily && originalFont) dropLatinFont = true;
    if (!halfPoints && originalHalfPoints) replaced.add("sz").add("szCs");
  } else {
    // A page imported before these were shown: only what was added is written.
    if (background && background.toUpperCase() !== original.background) replaced.add("highlight").add("shd");
    if (verticalAlign && verticalAlign !== original.verticalAlign) replaced.add("vertAlign");
  }
  // A font or size left as it was keeps Word's exact form (theme reference,
  // East Asian and complex-script fonts, the complex-script size).
  if (fontFamily && fontFamily.toLowerCase() !== originalFont?.toLowerCase()) replaced.add("rFonts");
  if (halfPoints && halfPoints !== originalHalfPoints) {
    replaced.add("sz");
    replaced.add("szCs");
  }
  const kept = topLevelElements(fallback ?? "")
    .filter((element) => !replaced.has(localName(element)))
    .map((element) => (dropLatinFont && localName(element) === "rFonts" ? withoutLatinFont(element) : element))
    .filter(Boolean);
  if (bold) kept.push("<w:b/>");
  if (italic) kept.push("<w:i/>");
  if (color) kept.push(`<w:color w:val="${color}"/>`);
  if (fontFamily && replaced.has("rFonts")) {
    const font = escapeAttr(fontFamily);
    // The run's East Asian and complex-script fonts are not the editor's to change.
    const rest = topLevelElements(fallback ?? "").find((element) => localName(element) === "rFonts");
    const others = rest ? withoutLatinFont(rest).match(/\s+w:\w+="[^"]*"/g)?.join("") : undefined;
    kept.push(
      others
        ? `<w:rFonts w:ascii="${font}" w:hAnsi="${font}"${others}/>`
        : `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`,
    );
  }
  if (halfPoints && replaced.has("sz")) {
    kept.push(`<w:sz w:val="${halfPoints}"/>`, `<w:szCs w:val="${halfPoints}"/>`);
  }
  const has = (name: string) => kept.some((element) => localName(element) === name);
  if ((underline || newLink) && !has("u")) kept.push('<w:u w:val="single"/>');
  if (strike && !has("strike") && !has("dstrike")) kept.push("<w:strike/>");
  if (background && replaced.has("highlight")) kept.push(backgroundXml(background));
  if (verticalAlign && replaced.has("vertAlign")) kept.push(verticalAlignXml(verticalAlign));
  if (newLink && !color) kept.push('<w:color w:val="0563C1"/>');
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

/**
 * For each character of an edited paragraph, the source run it came from:
 * characters before and after the edit keep their own run, new text takes the
 * run it was typed into. This is what keeps formatting the editor doesn't show
 * (highlighting, language, character styles) when only a word changes. New text
 * right after a footnote's number, or after a link it isn't part of (`linked`),
 * takes the nearest ordinary text's run: it isn't one more number or link.
 */
function runLookup(source: OoxmlRun[], next: string): (offset: number, linked: boolean) => number {
  const runAt: number[] = [];
  let before = "";
  source.forEach((run, index) => {
    for (let i = 0; i < run.text.length; i += 1) runAt.push(index);
    before += run.text;
  });
  let prefix = 0;
  while (prefix < before.length && prefix < next.length && before[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < next.length - prefix &&
    before[before.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const typedInto = (at: number, linked: boolean): number => {
    const fits = (index: number) => !source[index].rawXml && (linked || !source[index].href);
    for (let index = at; index >= 0; index -= 1) if (fits(index)) return index;
    return source.findIndex((_, index) => index > at && fits(index));
  };
  return (offset, linked) => {
    if (runAt.length === 0) return source.length > 0 ? 0 : -1;
    if (offset < prefix) return runAt[offset];
    if (offset >= next.length - suffix) return runAt[before.length - (next.length - offset)];
    return typedInto(runAt[Math.max(0, Math.min(prefix > 0 ? prefix - 1 : 0, runAt.length - 1))], linked);
  };
}

/** The inline content of a block as text pieces with their marks. */
function textPieces(content: JSONContent[] | undefined): JSONContent[] {
  const pieces: JSONContent[] = [];
  const visit = (node: JSONContent) => {
    if (node.type === "text") pieces.push(node);
    else if (node.type === "hardBreak") pieces.push({ type: "text", text: "\n", marks: node.marks });
    // Kept as Word wrote it; one character, as in the parsed paragraph.
    else if (node.type === "ooxmlInline") pieces.push({ ...node, text: INLINE_OBJECT });
    else if (node.type === "encryptedFile") {
      pieces.push({ type: "text", text: `[${String(node.attrs?.filename || "attachment")}]` });
    } else for (const child of node.content ?? []) visit(child);
  };
  for (const node of content ?? []) visit(node);
  return pieces;
}

function inlineRuns(
  content: JSONContent[] | undefined,
  source: OoxmlRun[] = [],
  fallbackRPr?: string,
): OoxmlRun[] {
  const pieces = textPieces(content);
  const runOf = runLookup(source, pieces.map((piece) => piece.text ?? "").join(""));
  const runs: OoxmlRun[] = [];
  let offset = 0;
  for (const piece of pieces) {
    const text = piece.text ?? "";
    if (piece.type === "ooxmlInline") {
      if (piece.attrs?.xml) runs.push({ text, rawXml: String(piece.attrs.xml) });
      offset += text.length;
      continue;
    }
    const href = hrefFromNode(piece);
    for (let start = 0; start < text.length; ) {
      const origin = runOf(offset + start, !!href);
      let end = start + 1;
      while (end < text.length && runOf(offset + end, !!href) === origin) end += 1;
      const original = source[origin];
      const keptLink = !!href && original?.href === href;
      runs.push({
        text: text.slice(start, end),
        ...(href
          ? {
              href,
              ...(keptLink ? { linkAttrs: original.linkAttrs, fieldInstr: original.fieldInstr } : {}),
            }
          : {}),
        rPrXml: runProperties(original ? original.rPrXml : fallbackRPr, {
          bold: isBold(piece),
          italic: isItalic(piece),
          color: colorFromNode(piece),
          fontFamily: hasMark(piece, "code") ? "Courier New" : fontFamilyFromNode(piece),
          halfPoints: halfPointsFromNode(piece),
          underline: hasMark(piece, "underline"),
          strike: hasMark(piece, "strike"),
          background: backgroundFromNode(piece),
          verticalAlign: verticalAlignFromNode(piece),
          newLink: !!href && !keptLink,
        }),
      });
      start = end;
    }
    offset += text.length;
  }
  return runs;
}

/** CT_PPr child order; Word rejects paragraph properties out of order. */
const PPR_ORDER = [
  "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl",
  "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens",
  "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN",
  "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing",
  "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment",
  "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange",
];

/** Replaces (or, with null, removes) one element of a paragraph's properties. */
function setPPr(pPrXml: string | undefined, name: string, element: string | null): string | undefined {
  const rank = (xml: string) => {
    const index = PPR_ORDER.indexOf(localName(xml));
    return index === -1 ? PPR_ORDER.length : index;
  };
  const kept = topLevelElements(pPrXml ?? "").filter((xml) => localName(xml) !== name);
  if (element) kept.push(element);
  return (
    kept
      .map((xml, index) => ({ xml, index }))
      .sort((a, b) => rank(a.xml) - rank(b.xml) || a.index - b.index)
      .map(({ xml }) => xml)
      .join("") || undefined
  );
}

/** One block of the edited document, as it goes into the Word body. */
type Target =
  | {
      kind: "paragraph";
      node: JSONContent;
      list: boolean;
      ordered?: number;
      quote?: boolean;
      /** The paragraph that ends an imported Word section. */
      endsSection?: boolean;
    }
  | { kind: "table"; node: JSONContent }
  | { kind: "raw"; xml: string };

const RULE_XML =
  `<w:p xmlns:w="${W}"><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>`;

function flatten(nodes: JSONContent[] | undefined): Target[] {
  const out: Target[] = [];
  const visit = (node: JSONContent, context: { list?: boolean; ordered?: number; quote?: boolean }) => {
    switch (node.type) {
      case "ooxmlBlock":
      case "ooxmlImage":
        if (node.attrs?.xml) out.push({ kind: "raw", xml: String(node.attrs.xml) });
        return;
      case "heading":
      case "paragraph":
        out.push({ kind: "paragraph", node, list: !!context.list, ordered: context.ordered, quote: context.quote });
        return;
      case "bulletList":
      case "orderedList":
        (node.content ?? []).forEach((item, index) => {
          const ordered = node.type === "orderedList" ? (Number(node.attrs?.start) || 1) + index : undefined;
          for (const child of item.content ?? []) visit(child, { ...context, list: true, ordered });
        });
        return;
      case "codeBlock": {
        const text = (node.content ?? []).map((child) => child.text ?? "").join("");
        for (const line of text.split("\n")) {
          out.push({
            kind: "paragraph",
            list: false,
            node: {
              type: "paragraph",
              ...(line ? { content: [{ type: "text", text: line, marks: [{ type: "code" }] }] } : {}),
            },
          });
        }
        return;
      }
      case "nostrForm":
        out.push({
          kind: "paragraph",
          list: false,
          node: { type: "paragraph", content: [{ type: "text", text: "[Formstr form]" }] },
        });
        return;
      case "horizontalRule":
        out.push({ kind: "raw", xml: RULE_XML });
        return;
      case "table":
        out.push({ kind: "table", node });
        return;
      case "pageBreak": {
        const section = node.attrs?.section as { imported?: boolean } | null | undefined;
        // An imported section break's sectPr paragraph is already in the body.
        if (section?.imported) {
          const last = out.at(-1);
          if (last?.kind === "paragraph") last.endsSection = true;
          return;
        }
        // A break imported from Word goes back as Word wrote it.
        if (!section && typeof node.attrs?.xml === "string" && node.attrs.xml) {
          out.push({ kind: "raw", xml: node.attrs.xml });
          return;
        }
        out.push({
          kind: "raw",
          xml: section
            ? // A new section: its sectPr (filled in per section on export)
              // ends the section before the break.
              `<w:p xmlns:w="${W}"><w:pPr><w:sectPr><w:pgSz/><w:pgMar/></w:sectPr></w:pPr></w:p>`
            : `<w:p xmlns:w="${W}"><w:r><w:br w:type="page"/></w:r></w:p>`,
        });
        return;
      }
      // Bands are written to their own parts.
      case "pageHeader":
      case "pageFooter":
        return;
      case "blockquote":
        for (const child of node.content ?? []) visit(child, { ...context, quote: true });
        return;
      default:
        for (const child of node.content ?? []) visit(child, context);
    }
  };
  for (const node of nodes ?? []) visit(node, {});
  return out;
}

/** What a paragraph says and shows, so an untouched one is recognised. */
function paragraphPrint(node: JSONContent, list: boolean, quote = false, endsSection = false): string {
  const runs: [string, string][] = [];
  for (const piece of textPieces(node.content)) {
    const marks = [
      isBold(piece) && "b",
      isItalic(piece) && "i",
      hasMark(piece, "underline") && "u",
      hasMark(piece, "strike") && "s",
      hasMark(piece, "code") && "code",
      hrefFromNode(piece) && `a:${hrefFromNode(piece)}`,
      colorFromNode(piece) && `c:${colorFromNode(piece)}`,
      fontFamilyFromNode(piece) && `f:${fontFamilyFromNode(piece)}`,
      halfPointsFromNode(piece) && `z:${halfPointsFromNode(piece)}`,
      backgroundFromNode(piece) && `bg:${backgroundFromNode(piece)}`,
      verticalAlignFromNode(piece) && `va:${verticalAlignFromNode(piece)}`,
    ]
      .filter(Boolean)
      .join(",");
    const last = runs.at(-1);
    if (last && last[1] === marks) last[0] += piece.text ?? "";
    else if (piece.text) runs.push([piece.text, marks]);
  }
  const align = node.attrs?.textAlign;
  const heading = node.type === "heading";
  return JSON.stringify([
    heading ? Number(node.attrs?.level) || 1 : 0,
    list,
    align && align !== "left" ? align : "",
    Number(node.attrs?.indent) || 0,
    quote,
    endsSection,
    runs,
    flowAttrs(paragraphFlow(node.attrs, heading), heading),
  ]);
}

/** A table's or row's text with its cells apart, for comparing. */
function tableText(node: JSONContent): string {
  return (node.type === "table" || node.type === "tableRow" ? (node.content ?? []) : [])
    .map((child) => (child.type === "tableRow" ? tableText(child) : (child.content ?? []).map(plainText).join(" ")))
    .join(" ");
}

function plainText(node: JSONContent): string {
  return node.text ?? (node.content ?? []).map(plainText).join("");
}

const endsSection = (paragraph: OoxmlParagraph) => !!paragraph.pPrXml?.includes("sectPr");

/** Numbered paragraphs inside a table cell are shown as plain ones, so there `inCell` ignores the numbering. */
function sourceParagraphPrint(paragraph: OoxmlParagraph, inCell = false): string {
  // A page imported before the newer marks is compared as it was shown then.
  const node = paragraphNode(paragraph, {
    legacy: !exactMarks,
    theme: themeFonts,
    // Read with the page-break settings only where the import read them too.
    paragraphBreaks: exactFlow ? (styleId) => styleBreaksOf(breakRules, styleId) : undefined,
  });
  return paragraphPrint(node, !inCell && !!paragraph.numbered, false, endsSection(paragraph));
}

const cellBlocks = (cell: JSONContent) =>
  flatten(cell.content).filter((target) => target.kind === "paragraph");

function rowPrint(row: JSONContent): string {
  return JSON.stringify(
    (row.content ?? []).map((cell) => [
      Number(cell.attrs?.colspan) || 1,
      ...cellBlocks(cell).map((target) =>
        target.kind === "paragraph" ? paragraphPrint(target.node, target.list, target.quote) : "",
      ),
    ]),
  );
}

function sourceRowPrint(row: OoxmlTable["rows"][number]): string {
  return JSON.stringify(
    row.cells.map((cell) => [
      cell.colspan ?? 1,
      ...(cell.paragraphs.length > 0
        ? cell.paragraphs.map((paragraph) => sourceParagraphPrint(paragraph, true))
        : [paragraphPrint({ type: "paragraph" }, false)]),
    ]),
  );
}

function setParagraphStyle(
  paragraph: OoxmlParagraph,
  styleId: string | null,
): void {
  paragraph.pPrXml = setPPr(
    paragraph.pPrXml,
    "pStyle",
    styleId ? `<w:pStyle w:val="${styleId}"/>` : null,
  );
}

type ParagraphTarget = Extract<Target, { kind: "paragraph" }>;

/** Paragraph properties a new paragraph takes over from the one before it. */
function inheritedPPr(previous: OoxmlParagraph | undefined): string | undefined {
  let xml = previous?.pPrXml;
  for (const name of ["sectPr", "pageBreakBefore", "pPrChange", "numPr"]) xml = setPPr(xml, name, null);
  if (HEADING_STYLE.test(previous?.styleId ?? "")) xml = setPPr(xml, "pStyle", null);
  return xml;
}

/**
 * A rewritten paragraph: `source` (when it existed before) keeps everything
 * the editor doesn't show; a new one takes after its neighbour, as in Word.
 */
function writeParagraph(
  target: ParagraphTarget,
  source: OoxmlParagraph | undefined,
  context: { previous?: OoxmlParagraph; list?: OoxmlParagraph; inCell?: boolean },
): OoxmlParagraph {
  const { node } = target;
  const paragraph: OoxmlParagraph = source
    ? { ...source }
    : {
        kind: "paragraph",
        originalXml: "",
        runs: [],
        pPrXml:
          target.list && context.list
            ? setPPr(context.list.pPrXml, "sectPr", null)
            : node.type === "heading"
              ? undefined
              : inheritedPPr(context.previous),
        dirty: true,
      };
  const neighbour =
    source || node.type === "heading" || HEADING_STYLE.test(context.previous?.styleId ?? "")
      ? undefined
      : (target.list && context.list ? context.list : context.previous)?.runs.at(-1)?.rPrXml;
  // A new paragraph after a link doesn't start as one.
  const fallback = neighbour?.includes('w:rStyle') ? undefined : neighbour;
  paragraph.runs = inlineRuns(node.content, source?.runs, fallback);
  paragraph.dirty = true;

  const level =
    node.type === "heading" ? Math.min(6, Math.max(1, Number(node.attrs?.level) || 1)) : null;
  if (level) {
    if (!source || headingLevel(source.styleId) !== level) {
      setParagraphStyle(paragraph, `Heading${level}`);
      paragraph.styleId = `Heading${level}`;
    }
  } else if (source && HEADING_STYLE.test(source.styleId ?? "")) {
    setParagraphStyle(paragraph, null);
    paragraph.styleId = undefined;
  } else if (!source) {
    paragraph.styleId = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(paragraph.pPrXml ?? "")?.[1];
    // The editor shows a new paragraph in the style it carries (a body style
    // Enter kept, or none after a heading): Word gets that style.
    const wanted = node.attrs?.wordStyle;
    const known =
      typeof wanted === "string" && wordStyles?.get(wanted)?.type === "paragraph" && !headingLevel(wanted) ? wanted : undefined;
    if (exactMarks && node.type === "paragraph" && (known || !target.list)) {
      setParagraphStyle(paragraph, known ?? null);
      paragraph.styleId = known;
    }
  }

  if (target.list && !/<w:numPr[\s>/]/.test(paragraph.pPrXml ?? "")) {
    if (context.list) {
      const numPr = topLevelElements(context.list.pPrXml ?? "").find((xml) => localName(xml) === "numPr");
      paragraph.pPrXml = setPPr(paragraph.pPrXml, "numPr", numPr ?? null);
    } else {
      // The document has no list to take numbering from: a hanging bullet.
      const bullet = target.ordered ? `${target.ordered}.\t` : "\u2022\t";
      paragraph.runs.unshift({ text: bullet });
      paragraph.pPrXml = setPPr(paragraph.pPrXml, "ind", '<w:ind w:left="720" w:hanging="360"/>');
    }
  } else if (!target.list && source?.numbered && !context.inCell) {
    paragraph.pPrXml = setPPr(paragraph.pPrXml, "numPr", null);
    // A list style (List Bullet, …) numbers its paragraphs by itself.
    if (styleNumbers(paragraph.styleId)) {
      setParagraphStyle(paragraph, null);
      paragraph.styleId = undefined;
    }
  }
  paragraph.numbered =
    target.list && (/<w:numPr[\s>/]/.test(paragraph.pPrXml ?? "") || styleNumbers(paragraph.styleId));

  const align = node.attrs?.textAlign;
  if (align === "center" || align === "right" || align === "justify") {
    paragraph.pPrXml = setPPr(paragraph.pPrXml, "jc", `<w:jc w:val="${align === "justify" ? "both" : align}"/>`);
  } else if (align === "left" || (!source && align == null)) {
    paragraph.pPrXml = setPPr(paragraph.pPrXml, "jc", null);
  }
  const indent = (Number(node.attrs?.indent) || 0) * 360 + (target.quote ? 720 : 0);
  const ind = topLevelElements(paragraph.pPrXml ?? "").find((element) => localName(element) === "ind");
  if (exactMarks && source && !target.list && !target.quote) {
    // The import showed Word's left indent in steps: one left as it was
    // keeps Word's exact w:ind (hanging, first line, right).
    if ((Number(node.attrs?.indent) || 0) !== indentSteps(ind)) {
      const rest = (ind ?? "").replace(/\s+w:(left|start)(Chars)?="[^"]*"/g, "").match(/\s+w:\w+="[^"]*"/g)?.join("") ?? "";
      const next = indent > 0 ? `<w:ind w:left="${indent}"${rest}/>` : rest ? `<w:ind${rest}/>` : null;
      paragraph.pPrXml = setPPr(paragraph.pPrXml, "ind", next);
    }
  } else if (indent > 0 && !target.list) {
    paragraph.pPrXml = setPPr(paragraph.pPrXml, "ind", `<w:ind w:left="${indent}"/>`);
  }
  writeFlow(paragraph, node);
  return paragraph;
}

/**
 * Word's page-break rules for a rewritten paragraph, from its settings: each
 * rule Word would get wrong is set on the paragraph, or taken off it where its
 * style already gives the right one. Rules Word already gets right are left as
 * they are. On a page imported before OOXML_FLOW_VERSION, only settings
 * someone set are written.
 */
function writeFlow(paragraph: OoxmlParagraph, node: JSONContent): void {
  const want = paragraphFlow(node.attrs, node.type === "heading");
  const style = styleBreaksOf(breakRules, paragraph.styleId);
  const have = wordFlow(style, pPrBreakRules(paragraph.pPrXml));
  const fromStyle = wordFlow(style);
  for (const rule of FLOW_RULES) {
    if (!exactFlow && typeof node.attrs?.[rule] !== "boolean") continue;
    if (have[rule] === want[rule]) continue;
    const name = WORD_FLOW[rule];
    const element = want[rule] === fromStyle[rule] ? null : want[rule] ? `<w:${name}/>` : `<w:${name} w:val="0"/>`;
    paragraph.pPrXml = setPPr(paragraph.pPrXml, name, element);
  }
}

/** Paragraphs of a table cell: untouched ones keep their exact XML. */
function writeParagraphs(
  source: OoxmlParagraph[],
  targets: ParagraphTarget[],
  list: OoxmlParagraph | undefined,
): OoxmlParagraph[] {
  const matches = alignBlocks(
    source.map((paragraph) => ({ print: sourceParagraphPrint(paragraph, true), text: plainText(paragraphNode(paragraph)), kind: "p" })),
    targets.map((target) => ({
      print: paragraphPrint(target.node, target.list, target.quote, target.endsSection),
      text: plainText(target.node),
      kind: "p",
    })),
  );
  let previous: OoxmlParagraph | undefined;
  return targets.map((target, index) => {
    const match = matches[index];
    previous =
      match?.same
        ? source[match.source]
        : writeParagraph(target, match ? source[match.source] : undefined, { previous: previous ?? source[0], list, inCell: true });
    return previous;
  });
}

const GRID_BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
  .join("");

function writeTable(
  node: JSONContent,
  source: OoxmlTable | undefined,
  list: OoxmlParagraph | undefined,
): OoxmlTable {
  const rows = node.content ?? [];
  const sourceRows = source?.rows ?? [];
  const matches = alignBlocks(
    sourceRows.map((row) => ({
      print: sourceRowPrint(row),
      text: row.cells.flatMap((cell) => cell.paragraphs.map((p) => plainText(paragraphNode(p)))).join(" "),
      kind: "r",
    })),
    rows.map((row) => ({ print: rowPrint(row), text: tableText(row), kind: "r" })),
  );
  const columnsOf = (cells: { colspan?: number }[]) =>
    cells.reduce((sum, cell) => sum + (cell.colspan ?? 1), 0);
  const written = rows.map((row, rowIndex) => {
    const match = matches[rowIndex];
    const original = match ? sourceRows[match.source] : undefined;
    if (match?.same && original) return original;
    const cells = (row.content ?? []).map((cell, cellIndex) => {
      const originalCell =
        original?.cells[cellIndex] ??
        // A new row looks like the one before it.
        (original ? undefined : sourceRows.at(-1)?.cells[cellIndex]);
      const targets = cellBlocks(cell) as ParagraphTarget[];
      const paragraphs = writeParagraphs(original ? (originalCell?.paragraphs ?? []) : [], targets, list);
      const colspan = Number(cell.attrs?.colspan) || 1;
      let tcPrXml = originalCell?.tcPrXml;
      if ((originalCell?.colspan ?? 1) !== colspan) {
        const span = colspan > 1 ? `<w:gridSpan w:val="${colspan}"/>` : "";
        const kept = topLevelElements(tcPrXml ?? "").filter((xml) => localName(xml) !== "gridSpan");
        const at = kept.findIndex((xml) => !["cnfStyle", "tcW"].includes(localName(xml)));
        kept.splice(at === -1 ? kept.length : at, 0, span);
        tcPrXml = kept.join("");
      }
      return {
        tcPrXml: tcPrXml || undefined,
        ...(colspan > 1 ? { colspan } : {}),
        paragraphs:
          paragraphs.length > 0
            ? paragraphs
            : [{ kind: "paragraph" as const, originalXml: "", runs: [], dirty: true }],
      };
    });
    return { trPrXml: original?.trPrXml, cells };
  });
  const columns = Math.max(1, ...written.map((row) => columnsOf(row.cells)));
  const gridChanged = !source || columns !== Math.max(1, ...sourceRows.map((row) => columnsOf(row.cells)));
  return {
    kind: "table",
    originalXml: "",
    tblPrXml:
      source?.tblPrXml ?? `<w:tblW w:w="0" w:type="auto"/><w:tblBorders>${GRID_BORDERS}</w:tblBorders>`,
    tblGridXml: gridChanged
      ? `<w:gridCol w:w="${Math.floor(9360 / columns)}"/>`.repeat(columns)
      : source?.tblGridXml,
    rows: written,
    ...(source?.leadingXml ? { leadingXml: source.leadingXml } : {}),
    dirty: true,
  };
}

/**
 * Apply an edited rich document back onto the parsed OOXML body.
 *
 * The edited blocks are matched with the original ones by what they say, not by
 * position: every block that didn't change is written back exactly as it was,
 * an edited paragraph keeps the properties the editor doesn't show, and a new
 * one takes after its neighbour. `ooxmlBlock` nodes re-emit their raw XML, and
 * everything else in the package (headers/footers, media, comments, footnotes,
 * styles) is left untouched.
 */
export function applyRichDocumentToOoxml(
  parsed: OoxmlDocument,
  rich: JSONContent,
): void {
  exactMarks = Number(rich.attrs?.ooxmlVersion) >= OOXML_MARKS_VERSION;
  // (Only with the styles' rules, which the import read the settings with.)
  exactFlow = Number(rich.attrs?.ooxmlVersion) >= OOXML_FLOW_VERSION && !!parsed.breakRules;
  themeFonts = parsed.themeFonts;
  wordStyles = parsed.wordStyles;
  breakRules = parsed.breakRules;
  // Read the source's lists the way the page's import read them.
  if (exactMarks && parsed.wordStyles && parsed.numbering) {
    applyListNumbering(parsed, parsed.wordStyles, parsed.numbering);
  }
  try {
    applyBlocks(parsed, rich);
  } finally {
    exactMarks = false;
    exactFlow = false;
    themeFonts = undefined;
    wordStyles = undefined;
    breakRules = undefined;
  }
}

function applyBlocks(parsed: OoxmlDocument, rich: JSONContent): void {
  const source = parsed.blocks.filter(
    (block): block is OoxmlParagraph | OoxmlTable =>
      block.kind === "paragraph" || block.kind === "table",
  );
  const targets = flatten(rich.content);
  // The editor keeps an empty line to type in at the end; it isn't part of the
  // document unless the file already ended with one.
  const isEmptyLine = (target: Target | undefined) =>
    target?.kind === "paragraph" &&
    target.node.type === "paragraph" &&
    !target.list &&
    !target.endsSection &&
    !target.node.content?.length;
  const last = parsed.blocks.at(-1);
  const endedEmpty = last?.kind === "paragraph" && !paragraphNode(last).content?.length;
  while (!endedEmpty && targets.length > 1 && isEmptyLine(targets.at(-1))) targets.pop();
  const matches = alignBlocks(
    source.map((block) =>
      block.kind === "paragraph"
        ? { print: sourceParagraphPrint(block), text: plainText(paragraphNode(block)), kind: "p" }
        : {
            print: JSON.stringify(block.rows.map(sourceRowPrint)),
            text: block.rows
              .flatMap((row) => row.cells.flatMap((cell) => cell.paragraphs.map((p) => plainText(paragraphNode(p)))))
              .join(" "),
            kind: "t",
          },
    ),
    targets.map((target) =>
      target.kind === "paragraph"
        ? {
            print: paragraphPrint(target.node, target.list, target.quote, target.endsSection),
            text: plainText(target.node),
            kind: "p",
          }
        : target.kind === "table"
          ? {
              print: JSON.stringify((target.node.content ?? []).map(rowPrint)),
              text: tableText(target.node),
              kind: "t",
            }
          : { print: "", text: "", kind: "raw" },
    ),
  );

  const anyList = source.find(
    (block): block is OoxmlParagraph => block.kind === "paragraph" && !!block.numbered,
  );
  const firstBody = source.find(
    (block): block is OoxmlParagraph =>
      block.kind === "paragraph" && !block.numbered && !HEADING_STYLE.test(block.styleId ?? ""),
  );
  let previous = firstBody;
  let list = anyList;
  parsed.blocks = targets.map((target, index): OoxmlBlock => {
    if (target.kind === "raw") return { kind: "raw", xml: target.xml };
    const match = matches[index];
    const original = match ? source[match.source] : undefined;
    if (match?.same && original) {
      if (original.kind === "paragraph") {
        if (original.numbered) list = original;
        else if (!HEADING_STYLE.test(original.styleId ?? "")) previous = original;
      }
      return original;
    }
    if (target.kind === "table") {
      return writeTable(target.node, original?.kind === "table" ? original : undefined, list);
    }
    const paragraph = writeParagraph(
      target,
      original?.kind === "paragraph" ? original : undefined,
      { previous, list },
    );
    if (paragraph.numbered) list = paragraph;
    else if (!target.list && target.node.type === "paragraph") previous = paragraph;
    return paragraph;
  });
}
