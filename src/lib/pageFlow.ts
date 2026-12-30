/*
 * Where pages break: the document's blocks laid out as one continuous flow
 * (lines measured in px from the flow's top), cut into pages by our own rules.
 *
 *   - A heading (or a paragraph set to "keep with next") stays on the same
 *     page as the start of the block after it.
 *   - A paragraph never leaves its first line alone at the bottom of a page
 *     or its last line alone at the top of the next one.
 *   - A block that must stay whole (a table row, a picture, a paragraph set
 *     to "keep lines together") moves to the next page instead of splitting.
 *   - A block set to "page break before" starts a new page.
 *
 * When the rules leave nothing that fits (a heading chain or a row taller than
 * a page), the page takes what fits, or one line, so the flow always moves on.
 */

export type FlowLine = { top: number; bottom: number };

export type FlowBlock = {
  /** The block's lines in order; one for a block that never splits. */
  lines: FlowLine[];
  /** Lines may not be split over two pages. */
  keepTogether?: boolean;
  /** The next block must start on the same page as this one ends. */
  keepWithNext?: boolean;
  /** The block always starts a new page. */
  pageBreakBefore?: boolean;
  /** Paragraph text: no single first or last line stranded on a page. */
  widowControl?: boolean;
};

/** A page start: the block and line that begin it. */
export type FlowBreak = { block: number; line: number };

/** A place in the flow: the page it is on, and where in the flow that page's body starts. */
export type FlowPage = { page: number; top: number };

type Cursor = { block: number; line: number };

function next(blocks: FlowBlock[], at: Cursor): Cursor | null {
  if (at.line + 1 < blocks[at.block].lines.length) return { block: at.block, line: at.line + 1 };
  for (let b = at.block + 1; b < blocks.length; b += 1) {
    if (blocks[b].lines.length > 0) return { block: b, line: 0 };
  }
  return null;
}

function previous(blocks: FlowBlock[], at: Cursor): Cursor | null {
  if (at.line > 0) return { block: at.block, line: at.line - 1 };
  for (let b = at.block - 1; b >= 0; b -= 1) {
    const count = blocks[b].lines.length;
    if (count > 0) return { block: b, line: count - 1 };
  }
  return null;
}

function after(a: Cursor, b: Cursor): boolean {
  return a.block > b.block || (a.block === b.block && a.line > b.line);
}

function lineAt(blocks: FlowBlock[], at: Cursor): FlowLine {
  return blocks[at.block].lines[at.line];
}

/** May a page start at this line under the rules? */
function breakAllowed(blocks: FlowBlock[], at: Cursor): boolean {
  const block = blocks[at.block];
  if (at.line === 0) {
    const before = previous(blocks, at);
    return !before || !blocks[before.block].keepWithNext;
  }
  if (block.keepTogether) return false;
  if (block.widowControl) {
    const count = block.lines.length;
    // Two lines at least on each side of the break.
    return at.line >= 2 && count - at.line >= 2;
  }
  return true;
}

/**
 * The page starts after the first page, in order. `pageHeight(i)` is the body
 * height page i holds (pages can differ, e.g. a first-page header).
 */
export function flowBreaks(
  blocks: FlowBlock[],
  pageHeight: (page: number) => number,
): FlowBreak[] {
  return flowPages(blocks, pageHeight).breaks;
}

/**
 * flowBreaks for a part of a flow: with `from`, the first block goes on a page
 * that is already begun, so it may itself start the next one. Also tells
 * where the part ends, for the part after it to go on from.
 */
export function flowPages(
  blocks: FlowBlock[],
  pageHeight: (page: number) => number,
  from?: FlowPage,
): { breaks: FlowBreak[]; end: FlowPage } {
  const breaks: FlowBreak[] = [];
  const firstPage = from?.page ?? 0;
  let start: Cursor | null = null;
  for (let b = 0; b < blocks.length && !start; b += 1) {
    if (blocks[b].lines.length > 0) start = { block: b, line: 0 };
  }
  // A guard against measurement that never moves on (it always does).
  const limit = blocks.reduce((sum, block) => sum + block.lines.length, 0) + 1;
  let top = from?.top ?? (start ? lineAt(blocks, start).top : 0);
  /** The page was begun before these blocks: their first line may be the one to break at. */
  let begun = !!from;

  while (start && breaks.length < limit) {
    const page: Cursor = start;
    const bottom = top + Math.max(1, pageHeight(firstPage + breaks.length));

    // The first line that starts a new page: a forced break, or the first
    // line that runs past the page's bottom.
    let overflow: Cursor | null = null;
    let forced = false;
    for (let at = begun ? page : next(blocks, page); at; at = next(blocks, at)) {
      if (at.line === 0 && blocks[at.block].pageBreakBefore) {
        overflow = at;
        forced = true;
        break;
      }
      if (lineAt(blocks, at).bottom > bottom + 0.5) {
        overflow = at;
        break;
      }
    }
    if (!overflow) break;
    // The page's own first line may already run past the bottom (taller than a
    // page): it still takes that line.

    let cut: Cursor | null = null;
    if (forced) {
      cut = overflow;
    } else {
      for (let at: Cursor | null = overflow; at && (begun || after(at, page)); at = previous(blocks, at)) {
        if (breakAllowed(blocks, at)) {
          cut = at;
          break;
        }
      }
      // Nothing the rules allow fits: take what fits.
      cut ??= overflow;
    }
    breaks.push({ block: cut.block, line: cut.line });
    start = cut;
    top = lineAt(blocks, cut).top;
    begun = false;
  }
  return { breaks, end: { page: firstPage + breaks.length, top } };
}

/** Where the flow goes on below columns set side by side: under the one that reaches furthest. */
export function belowColumns(columns: { end: FlowPage; bottom: number }[]): FlowPage {
  const page = Math.max(...columns.map((column) => column.end.page));
  const used = Math.max(
    ...columns.filter((column) => column.end.page === page).map((column) => column.bottom - column.end.top),
  );
  return { page, top: Math.max(...columns.map((column) => column.bottom)) - used };
}

/*
 * A paragraph's page-break settings: the editor's own, kept on paragraphs and
 * headings as attributes. Word's keepNext, keepLines, pageBreakBefore and
 * widowControl are read into them on import and written from them on save;
 * pages that never came from Word have them too.
 */

export const FLOW_RULES = ["keepWithNext", "keepLinesTogether", "pageBreakBefore", "widowControl"] as const;
export type FlowRule = (typeof FLOW_RULES)[number];
export type ParagraphFlow = Record<FlowRule, boolean>;

/** How each setting is written in HTML (copy, paste, PDF and Word export). */
export const FLOW_HTML: Record<FlowRule, string> = {
  keepWithNext: "data-keep-with-next",
  keepLinesTogether: "data-keep-lines-together",
  // Not data-page-break-…: page break nodes are found by that name.
  pageBreakBefore: "data-break-before",
  widowControl: "data-widow-control",
};

/** The settings a paragraph has when it sets none: a heading keeps with the next block. */
export function defaultFlow(heading: boolean): ParagraphFlow {
  return { keepWithNext: heading, keepLinesTogether: false, pageBreakBefore: false, widowControl: true };
}

/** A paragraph's settings: each one its attributes set, else its kind's default. */
export function paragraphFlow(attrs: Record<string, unknown> | null | undefined, heading: boolean): ParagraphFlow {
  const flow = defaultFlow(heading);
  for (const rule of FLOW_RULES) {
    const value = attrs?.[rule];
    if (typeof value === "boolean") flow[rule] = value;
  }
  return flow;
}

/** The attributes that store `flow`: only the settings that differ from the default. */
export function flowAttrs(flow: Partial<ParagraphFlow>, heading: boolean): Partial<ParagraphFlow> {
  const base = defaultFlow(heading);
  const attrs: Partial<ParagraphFlow> = {};
  for (const rule of FLOW_RULES) {
    const value = flow[rule];
    if (typeof value === "boolean" && value !== base[rule]) attrs[rule] = value;
  }
  return attrs;
}

/** A setting as an HTML attribute value, and back ("true"/"false"; anything else is unset). */
export const flowToHtml = (value: unknown): string | undefined =>
  typeof value === "boolean" ? String(value) : undefined;
export const flowFromHtml = (value: string | null | undefined): boolean | null =>
  value === "true" ? true : value === "false" ? false : null;
