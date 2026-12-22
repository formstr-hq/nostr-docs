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
  const breaks: FlowBreak[] = [];
  let start: Cursor | null = null;
  for (let b = 0; b < blocks.length && !start; b += 1) {
    if (blocks[b].lines.length > 0) start = { block: b, line: 0 };
  }
  // A guard against measurement that never moves on (it always does).
  const limit = blocks.reduce((sum, block) => sum + block.lines.length, 0) + 1;

  while (start && breaks.length < limit) {
    const top = lineAt(blocks, start).top;
    const bottom = top + Math.max(1, pageHeight(breaks.length));

    // The first line that starts a new page: a forced break, or the first
    // line that runs past the page's bottom.
    let overflow: Cursor | null = null;
    let forced = false;
    for (let at = next(blocks, start); at; at = next(blocks, at)) {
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
      for (let at: Cursor | null = overflow; at && after(at, start); at = previous(blocks, at)) {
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
  }
  return breaks;
}
