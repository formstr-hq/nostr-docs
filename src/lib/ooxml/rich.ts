import type { JSONContent } from "@tiptap/core";
import type {
  OoxmlDocument,
  OoxmlParagraph,
  OoxmlRun,
  OoxmlTable,
} from "./body";
import { HORIZONTAL_LINE, isHorizontalLine } from "./rule";
import { runFont, runFormatOf, runHalfPoints } from "./runFormat";
import type { ThemeFonts } from "./theme";
import { cssLineHeight, pPrBreakRules, type WordBreakRules } from "./styles";
import type { WordTableLook } from "./tables";

export function headingLevel(styleId: string | undefined): number | null {
  if (!styleId) return null;
  const normalized = styleId.replace(/[\s_-]/g, "").toLowerCase();
  if (normalized === "title") return 1;
  if (normalized === "subtitle") return 2;
  const match = normalized.match(/^heading([1-4])$/);
  return match ? Number(match[1]) : null;
}

/**
 * How an import reads a Word document, stored on the page's doc as
 * `ooxmlVersion`. Version 2 shows underline, strike, highlight/shading,
 * super/subscript and the run's own font and size as marks, and puts
 * paragraphs in the lists their styles give them (List Bullet, …), nested
 * and numbered as Word draws them. A page imported earlier has no version:
 * saving it reads the source as version 1 did.
 */
export const OOXML_IMPORT_VERSION = 2;

/**
 * How runs become marks. `legacy`: as a page imported before
 * OOXML_IMPORT_VERSION 2 shows them. `theme`: the fonts a run may name.
 */
export interface RunMarkOptions {
  legacy?: boolean;
  theme?: ThemeFonts;
  /** The font and size a paragraph of this style is drawn in, for its line spacing. */
  paragraphFont?: (styleId: string | undefined) => { fontFamily?: string; fontSizePt: number };
  /** The page-break rules a paragraph of this style has from it. */
  paragraphBreaks?: (styleId: string | undefined) => WordBreakRules;
}

/**
 * Where the page may break around a paragraph (its style's rules, then its
 * own), kept only where they differ from the editor's own: a heading keeps
 * with the next paragraph, and every paragraph has widow control.
 */
function paragraphBreaks(paragraph: OoxmlParagraph, heading: boolean, options: RunMarkOptions) {
  if (!options.paragraphBreaks) return undefined;
  const rules = { ...options.paragraphBreaks(paragraph.styleId), ...pPrBreakRules(paragraph.pPrXml) };
  const editor: Required<WordBreakRules> = { keepNext: heading, keepLines: false, pageBreakBefore: false, widowControl: true };
  const differs: WordBreakRules = {};
  for (const name of Object.keys(editor) as (keyof WordBreakRules)[]) {
    const value = rules[name] ?? (name === "widowControl" ? true : false);
    if (value !== editor[name]) differs[name] = value;
  }
  return Object.keys(differs).length > 0 ? differs : undefined;
}

const pAttr = (tag: string | undefined, name: string) =>
  tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined;

/**
 * What a paragraph sets on itself for its layout, beyond its style: its left
 * indent in the editor's steps, and (drawn only; the paragraph keeps its XML)
 * its space before and after, line spacing and first-line indent.
 */
function paragraphLayout(paragraph: OoxmlParagraph, options: RunMarkOptions) {
  const pPr = paragraph.pPrXml ?? "";
  const ind = /<w:ind\b[^>]*>/.exec(pPr)?.[0];
  const left = Number(pAttr(ind, "left") ?? pAttr(ind, "start"));
  // A list item's indent is the list's to draw.
  const indent = !paragraph.list && Number.isFinite(left) && left > 0 ? Math.min(8, Math.round(left / 360)) : 0;
  const layout: {
    before?: number;
    after?: number;
    line?: number;
    firstLine?: number;
    markPt?: number;
    markFont?: string;
  } = {};
  // A paragraph with no text is as tall as its paragraph mark's font, as in Word.
  const markRPr = paragraph.runs.some((run) => run.text.length > 0)
    ? undefined
    : /<w:rPr\b[^>]*>[\s\S]*?<\/w:rPr>/.exec(pPr.replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/g, ""))?.[0];
  const markHalfPoints = runHalfPoints(markRPr);
  const markFont = runFont(markRPr, options.theme);
  if (markHalfPoints) layout.markPt = markHalfPoints / 2;
  if (markFont) layout.markFont = markFont;
  const spacing = /<w:spacing\b[^>]*>/.exec(pPr)?.[0];
  if (spacing) {
    const pt = (name: string) => {
      const value = Number(pAttr(spacing, name));
      return pAttr(spacing, name) != null && Number.isFinite(value) ? value / 20 : undefined;
    };
    const before = pAttr(spacing, "beforeAutospacing") === "1" ? 14 : pt("before");
    const after = pAttr(spacing, "afterAutospacing") === "1" ? 14 : pt("after");
    if (before != null) layout.before = before;
    if (after != null) layout.after = after;
    const line = Number(pAttr(spacing, "line"));
    if (Number.isFinite(line) && line > 0) {
      const base = options.paragraphFont?.(paragraph.styleId) ?? { fontSizePt: 11 };
      const first = paragraph.runs.find((run) => run.text.trim());
      const font = runFont(first?.rPrXml, options.theme) ?? markFont ?? base.fontFamily;
      const size = (runHalfPoints(first?.rPrXml) ?? markHalfPoints ?? base.fontSizePt * 2) / 2;
      const rule = pAttr(spacing, "lineRule") ?? "auto";
      layout.line = cssLineHeight(
        rule === "exact" || rule === "atLeast" ? { rule, pt: line / 20 } : { rule: "auto", multiple: line / 240 },
        font,
        size,
      );
    }
  }
  const firstLine = Number(pAttr(ind, "firstLine"));
  const hanging = Number(pAttr(ind, "hanging"));
  if (Number.isFinite(hanging) && hanging > 0) layout.firstLine = -hanging / 20;
  else if (Number.isFinite(firstLine) && firstLine !== 0) layout.firstLine = firstLine / 20;
  return { indent, layout };
}

function marksForRun(run: OoxmlRun, options: RunMarkOptions = {}): JSONContent["marks"] | undefined {
  const marks: NonNullable<JSONContent["marks"]> = [];
  const legacy = !!options.legacy;
  const format = legacy ? null : runFormatOf(run.rPrXml);
  const fontFamily = legacy ? undefined : runFont(run.rPrXml, options.theme);
  const halfPoints = legacy ? undefined : runHalfPoints(run.rPrXml);
  if (run.bold) marks.push({ type: "bold" });
  if (run.italic) marks.push({ type: "italic" });
  if (format?.underline) marks.push({ type: "underline" });
  if (format?.strike) marks.push({ type: "strike" });
  const style = {
    ...(run.color ? { color: `#${run.color}` } : {}),
    ...(fontFamily ? { fontFamily } : {}),
    ...(halfPoints ? { fontSize: `${halfPoints / 2}pt` } : {}),
    ...(format?.background ? { backgroundColor: format.background } : {}),
    ...(format?.verticalAlign ? { verticalAlign: format.verticalAlign } : {}),
    // The character style it is drawn in (see the page's Word style looks).
    ...(!legacy && run.styleId ? { wordStyle: run.styleId } : {}),
  };
  if (Object.keys(style).length > 0) marks.push({ type: "textStyle", attrs: style });
  if (run.href) marks.push({ type: "link", attrs: { href: run.href } });
  return marks.length > 0 ? marks : undefined;
}

/** An inline object kept as Word wrote it (a footnote or endnote reference). */
function inlineObject(run: OoxmlRun): JSONContent {
  const xml = run.rawXml ?? "";
  const hardBreak = /<w:br\b[^>]*w:type="(page|column)"/.exec(xml)?.[1];
  if (hardBreak) return { type: "ooxmlInline", attrs: { xml, kind: `${hardBreak}Break` } };
  const reference = /<w:(footnote|endnote)Reference\b([^>]*)>/.exec(xml);
  return {
    type: "ooxmlInline",
    attrs: {
      xml,
      kind: reference?.[1] ?? "object",
      noteId: /\bw:id="(-?\d+)"/.exec(reference?.[2] ?? "")?.[1] ?? null,
    },
  };
}

function textFromRuns(runs: OoxmlRun[], options: RunMarkOptions = {}): JSONContent[] {
  return runs
    .filter((run) => run.text.length > 0)
    .map((run) =>
      run.rawXml
        ? inlineObject(run)
        : {
            type: "text" as const,
            text: run.text,
            ...(marksForRun(run, options) ? { marks: marksForRun(run, options) } : {}),
          },
    );
}

/** Word's default note numbers: 1, 2, 3 for footnotes; i, ii, iii for endnotes. */
function noteMark(kind: string, number: number): string {
  if (kind !== "endnote") return String(number);
  const numerals: [number, string][] = [
    [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
    [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  let rest = number;
  let mark = "";
  for (const [value, numeral] of numerals) {
    while (rest >= value) {
      mark += numeral;
      rest -= value;
    }
  }
  return mark;
}

/**
 * Number the note references in reading order, as Word does, and attach each
 * note's text (shown on hover). A reference with its own mark (customMarkFollows)
 * takes no number.
 */
function numberNotes(
  nodes: JSONContent[] | undefined,
  noteText: ((kind: string, id: string) => string) | undefined,
  counters: Record<string, number> = {},
): void {
  for (const node of nodes ?? []) {
    if (node.type === "ooxmlInline" && (node.attrs?.kind === "footnote" || node.attrs?.kind === "endnote")) {
      const kind = String(node.attrs.kind);
      const custom = /\bw:customMarkFollows="(1|true|on)"/.test(String(node.attrs.xml));
      if (!custom) counters[kind] = (counters[kind] ?? 0) + 1;
      node.attrs.mark = custom ? "" : noteMark(kind, counters[kind]);
      const id = node.attrs.noteId;
      const text = id != null && noteText ? noteText(kind, String(id)).trim() : "";
      if (text) node.attrs.note = text;
    }
    numberNotes(node.content, noteText, counters);
  }
}

/** Alignment set on the paragraph itself (w:jc), as the editor names it. */
export function paragraphAlign(pPrXml: string | undefined): string | null {
  const value = /<w:jc\b[^>]*w:val="([^"]+)"/.exec(pPrXml ?? "")?.[1];
  if (value === "center") return "center";
  if (value === "right" || value === "end") return "right";
  if (value === "both") return "justify";
  return null;
}

export function paragraphNode(paragraph: OoxmlParagraph, options: RunMarkOptions = {}): JSONContent {
  const level = headingLevel(paragraph.styleId);
  const content = textFromRuns(paragraph.runs, options);
  const textAlign = paragraphAlign(paragraph.pPrXml);
  // The Word style it is drawn in (see the page's Word style looks).
  const wordStyle = options.legacy ? undefined : paragraph.styleId;
  const own = options.legacy ? undefined : paragraphLayout(paragraph, options);
  const breaks = options.legacy ? undefined : paragraphBreaks(paragraph, !!level, options);
  const attrs = {
    ...(level ? { level } : {}),
    ...(textAlign ? { textAlign } : {}),
    ...(wordStyle ? { wordStyle } : {}),
    ...(own?.indent ? { indent: own.indent } : {}),
    ...(own && Object.keys(own.layout).length > 0 ? { wordLayout: own.layout } : {}),
    ...(breaks ? { wordBreak: breaks } : {}),
  };
  return {
    type: level ? "heading" : "paragraph",
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    ...(level || content.length > 0 ? { content } : {}),
  };
}

/** Word's number formats that an HTML list can draw. */
const LIST_TYPE: Record<string, string> = {
  lowerLetter: "a",
  upperLetter: "A",
  lowerRoman: "i",
  upperRoman: "I",
};

/**
 * Word's numbering continues through a list (numId) wherever its items are,
 * and a level restarts under each new item of the level above it.
 */
export type ListCounters = Map<string, number>;

/**
 * Consecutive list paragraphs as editor lists: nested by level, bullets or
 * numbers as each level is written, numbered lists starting where Word's
 * count is. Paragraphs without `list` (numbering read from the paragraph
 * alone) make one flat bullet list, as pages imported earlier show them.
 */
function listNodes(
  paragraphs: OoxmlParagraph[],
  options: RunMarkOptions,
  counters: ListCounters,
  formats: (numId: string, ilvl: number) => string | undefined,
): JSONContent[] {
  const out: JSONContent[] = [];
  const stack: { level: number; ordered: boolean; numId?: string; node: JSONContent }[] = [];
  for (const paragraph of paragraphs) {
    // Nesting follows where Word draws each item: a deeper indent is a list
    // inside the item above, whether it is a deeper level or another list
    // (List Number 2 under List Number).
    const level = paragraph.list?.indent ?? 0;
    const ordered = !!paragraph.list?.ordered;
    const numId = paragraph.list?.numId;
    let number = 1;
    if (paragraph.list) {
      const { numId, ilvl, start } = paragraph.list;
      for (const key of [...counters.keys()]) {
        const [id, deeper] = key.split(":");
        if (id === numId && Number(deeper) > ilvl) counters.delete(key);
      }
      const key = `${numId}:${ilvl}`;
      number = (counters.get(key) ?? start - 1) + 1;
      counters.set(key, number);
    }
    while (stack.length > 0 && stack[stack.length - 1].level > level) stack.pop();
    const top = stack[stack.length - 1];
    if (top && top.level === level && (top.ordered !== ordered || top.numId !== numId)) stack.pop();
    if (!stack.length || stack[stack.length - 1].level < level) {
      const format = paragraph.list ? formats(paragraph.list.numId, paragraph.list.ilvl) : undefined;
      const node: JSONContent = ordered
        ? {
            type: "orderedList",
            attrs: { start: number, ...(format && LIST_TYPE[format] ? { type: LIST_TYPE[format] } : {}) },
            content: [],
          }
        : { type: "bulletList", content: [] };
      const parent = stack[stack.length - 1];
      const parentItem = parent?.node.content?.at(-1);
      if (parentItem) parentItem.content!.push(node);
      else out.push(node);
      stack.push({ level, ordered, numId, node });
    }
    stack[stack.length - 1].node.content!.push({
      type: "listItem",
      content: [paragraphNode(paragraph, options)],
    });
  }
  return out;
}

function tableNode(table: OoxmlTable, options: RunMarkOptions, look?: WordTableLook): JSONContent {
  return {
    type: "table",
    ...(look ? { attrs: { wordTable: look.table } } : {}),
    content: table.rows.map((row, r) => {
      const rowLook = look?.rows[r];
      let column = 0;
      return {
        type: "tableRow",
        ...(rowLook?.heightPt ? { attrs: { wordRow: { heightPt: rowLook.heightPt } } } : {}),
        content: row.cells.map((cell, c) => {
          const content = cell.paragraphs.map((paragraph) => paragraphNode(paragraph, options));
          const span = cell.colspan ?? 1;
          // Word's column widths, when the grid gives every column of the cell.
          const widths = look?.columnsPx.slice(column, column + span);
          column += span;
          const cellLook = rowLook?.cells[c];
          const attrs = {
            ...(cell.colspan ? { colspan: cell.colspan } : {}),
            ...(widths && widths.length === span && widths.every((width) => width > 0) ? { colwidth: widths } : {}),
            ...(cellLook && Object.keys(cellLook).length > 0 ? { wordCell: cellLook } : {}),
          };
          return {
            type: "tableCell",
            ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
            content: content.length > 0 ? content : [{ type: "paragraph" }],
          };
        }),
      };
    }),
  };
}

/** Elements a paragraph that only breaks the page may hold (with their properties). */
const PAGE_BREAK_PARTS = new Set([
  "p", "pPr", "rPr", "r", "br", "lastRenderedPageBreak", "proofErr",
  "bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd", "permStart", "permEnd",
]);

/**
 * Whether a preserved block is just a page break: one paragraph whose only
 * content is page breaks (and invisible marks), not a section break.
 */
export function isPageBreakOnly(xml: string): boolean {
  if (!/<w:br\b[^>]*w:type="page"/.test(xml) || /<w:sectPr\b/.test(xml)) return false;
  if ((xml.match(/<w:p[\s>]/g) ?? []).length !== 1) return false;
  // Property contents (fonts, spacing, …) say nothing about what is shown.
  const shown = xml.replace(/<w:(pPr|rPr)\b[^>]*>[\s\S]*?<\/w:\1>/g, "");
  for (const [, name] of shown.matchAll(/<\/?w:([\w.-]+)/g)) {
    if (!PAGE_BREAK_PARTS.has(name)) return false;
  }
  for (const [tag] of shown.matchAll(/<w:br\b[^>]*>/g)) {
    if (!/w:type="page"/.test(tag)) return false;
  }
  // No element from another namespace (drawings, math, markup compatibility).
  return !/<(?!w:)[\w.-]+:/.test(shown);
}

function rawLabel(xml: string): string {
  if (isHorizontalLine(xml)) return HORIZONTAL_LINE;
  if (
    /<w:drawing[\s>]|<w:pict[\s>]|<mc:AlternateContent[\s>]|v:shape[\s>]|wps:wsp[\s>]/.test(
      xml,
    )
  ) {
    return "image or drawing";
  }
  if (/<w:br\b[^>]*w:type="page"/.test(xml)) return "page break";
  if (/<w:tbl[\s>]/.test(xml)) return "table";
  if (/<w:footnoteReference[\s>]/.test(xml)) return "footnote";
  if (/<w:commentReference[\s>]/.test(xml)) return "comment";
  if (/<w:ins[\s>]|<w:del[\s>]/.test(xml)) return "tracked change";
  if (/<w:sdt[\s>]/.test(xml)) return "content control";
  return "Word content";
}

/**
 * Map the OOXML body AST into the canonical rich model.
 *
 * Supported: paragraphs, headings, simple tables and numbered lists.
 * Unsupported blocks remain `ooxmlBlock` nodes carrying their raw XML, so they
 * are visible as placeholders and preserved for writing back.
 */
export function ooxmlToRichDocument(
  parsed: OoxmlDocument,
  options: {
    /**
     * Settings for the section that starts after the `index`-th section
     * break (a paragraph carrying sectPr), for an imported section break.
     */
    sectionBreak?: (index: number) => Record<string, unknown>;
    /** The text of a footnote or endnote, by its id, shown on its reference. */
    noteText?: (kind: string, id: string) => string;
    /** The font and size a paragraph of a style is drawn in (for line spacing). */
    paragraphFont?: RunMarkOptions["paragraphFont"];
    /** The page-break rules a paragraph of a style has from it. */
    paragraphBreaks?: RunMarkOptions["paragraphBreaks"];
    /** How Word draws a table (widths, padding, borders, fills). */
    tableLook?: (table: OoxmlTable) => WordTableLook | undefined;
  } = {},
): JSONContent {
  const content: JSONContent[] = [];
  const marks: RunMarkOptions = {
    theme: parsed.themeFonts,
    paragraphFont: options.paragraphFont,
    paragraphBreaks: options.paragraphBreaks,
  };
  const counters: ListCounters = new Map();
  const formatOf = (numId: string, ilvl: number) => parsed.numbering?.get(numId)?.get(ilvl)?.format;
  let index = 0;
  let sectionBreaks = 0;

  while (index < parsed.blocks.length) {
    const block = parsed.blocks[index];

    if (block.kind === "raw" && isPageBreakOnly(block.xml)) {
      // A real break: the next sheet starts here. Its own XML goes back as it was.
      content.push({ type: "pageBreak", attrs: { xml: block.xml } });
      index += 1;
      continue;
    }

    if (block.kind === "raw") {
      content.push({
        type: "ooxmlBlock",
        attrs: { xml: block.xml, label: rawLabel(block.xml) },
      });
      index += 1;
      continue;
    }

    if (block.kind === "image") {
      content.push({
        type: "ooxmlImage",
        attrs: {
          src: block.src,
          alt: "",
          width: block.width ?? null,
          height: block.height ?? null,
          xml: block.xml,
        },
      });
      index += 1;
      continue;
    }

    if (block.kind === "table") {
      content.push(tableNode(block, marks, options.tableLook?.(block)));
      index += 1;
      continue;
    }

    if (block.numbered) {
      const list: OoxmlParagraph[] = [];
      while (index < parsed.blocks.length) {
        const next = parsed.blocks[index];
        if (next.kind !== "paragraph" || !next.numbered) break;
        list.push(next);
        index += 1;
      }
      content.push(...listNodes(list, marks, counters, formatOf));
      continue;
    }

    content.push(paragraphNode(block, marks));
    index += 1;
    // A paragraph carrying sectPr ends a Word section: the next one starts
    // after it (marked imported: its sectPr already exists in the body).
    if (options.sectionBreak && block.pPrXml?.includes("sectPr")) {
      sectionBreaks += 1;
      content.push({
        type: "pageBreak",
        attrs: { section: { ...options.sectionBreak(sectionBreaks), imported: true } },
      });
    }
  }

  numberNotes(content, options.noteText);
  return {
    type: "doc",
    attrs: { ooxmlVersion: OOXML_IMPORT_VERSION },
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}
