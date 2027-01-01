import { Extension } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { TableMap } from "@tiptap/pm/tables";
import {
  belowColumns,
  flowPages,
  paragraphFlow,
  type FlowBlock,
  type FlowLine,
  type FlowPage,
} from "../../../lib/pageFlow";

/*
 * Pages on screen. A page sheet holds the text between two page breaks the
 * author put in; when that runs longer than a page, this splits it into pages
 * where our rules (lib/pageFlow) put the breaks, by drawing a gap (the rest of
 * the page, its footer, the space between pages, the next page's header) at
 * each one. Only the screen changes: the document, its undo history, its
 * Markdown, shared editing and the saved file never see these breaks, as Word
 * never stores where it breaks pages either.
 *
 * A pass measures the text as one continuous flow (the gaps hidden), works out
 * the breaks and, when they moved, sets them in this plugin's state; a second
 * step sizes each gap so every page is exactly a page tall.
 */

export type PageGapKind = "block" | "inline" | "row";

export type PageGap = {
  /** Where the gap sits: before a block, a table row, or a line's first character. */
  pos: number;
  kind: PageGapKind;
  /** Start of a table's header row, drawn again under the gap. */
  repeatRow?: number;
  /**
   * The same page break in the other column of a two-column section: blank
   * space beside the gap that shows it (that gap's number in its sheet).
   */
  twinOf?: number;
};

/** A gap in the state: which sheet it splits and its key there. */
export type PlacedGap = PageGap & { sheet: number; key: string };

type PaginationState = { gaps: PlacedGap[]; decorations: DecorationSet };

export const paginationKey = new PluginKey<PaginationState>("pagination");

/* ── Gap elements ─────────────────────────────────────────────────────── */

export type GapSlot = {
  /** What goes in the document: the gap, or a table row holding it. */
  outer: HTMLElement;
  root: HTMLElement;
  fill: HTMLElement;
  /** The ending page's footer goes here, */
  foot: HTMLElement;
  sep: HTMLElement;
  /** and the next page's header here. */
  head: HTMLElement;
};

const slots = new WeakMap<EditorView, Map<string, GapSlot>>();

/**
 * The elements of one gap, kept per key so redrawing a widget reuses them
 * (the footer and header bands React renders into them stay put).
 */
export function gapSlot(view: EditorView, key: string, kind: PageGapKind, twinOf?: number): GapSlot {
  let byKey = slots.get(view);
  if (!byKey) slots.set(view, (byKey = new Map()));
  const id = `${key}:${kind === "row" ? "row" : "div"}`;
  const known = byKey.get(id);
  if (known) return known;

  const part = (name: string) => {
    const element = document.createElement("div");
    element.className = name;
    return element;
  };
  const root = part(twinOf === undefined ? "pm-page-gap" : "pm-page-gap pm-page-gap-twin");
  root.setAttribute("contenteditable", "false");
  if (twinOf !== undefined) root.dataset.twinOf = String(twinOf);
  root.setAttribute("data-page-gap", "");
  const fill = part("pm-page-gap-fill");
  const foot = part("pm-page-gap-foot");
  const sep = part("pm-page-gap-sep");
  sep.setAttribute("aria-hidden", "true");
  const head = part("pm-page-gap-head");
  root.append(...(twinOf === undefined ? [fill, foot, sep, head] : [fill]));

  let outer = root;
  if (kind === "row") {
    // Between table rows the gap is a row of its own, across every column.
    outer = document.createElement("tr");
    outer.className = "pm-page-gap-row";
    outer.setAttribute("contenteditable", "false");
    const cell = document.createElement("td");
    cell.append(root);
    outer.append(cell);
  }
  const slot = { outer, root, fill, foot, sep, head };
  byKey.set(id, slot);
  return slot;
}

/* ── State ────────────────────────────────────────────────────────────── */

/** Start position and index of each page sheet. */
function sheetsOf(doc: ProseMirrorNode): { from: number; to: number }[] {
  const sheets: { from: number; to: number }[] = [];
  doc.forEach((child, offset) => {
    if (child.type.name === "page") sheets.push({ from: offset, to: offset + child.nodeSize });
  });
  return sheets;
}

function gapValid(doc: ProseMirrorNode, gap: PageGap): boolean {
  if (gap.pos <= 0 || gap.pos >= doc.content.size) return false;
  const $pos = doc.resolve(gap.pos);
  if (gap.kind === "inline") return $pos.parent.isTextblock && $pos.parentOffset > 0;
  if (gap.kind === "row") return $pos.parent.type.name === "table" && $pos.index() > 0;
  return !$pos.parent.isTextblock && $pos.depth >= 1;
}

/** How many columns the table around a row gap has. */
function tableColumns(doc: ProseMirrorNode, gap: PageGap): number {
  return gap.kind === "row" ? TableMap.get(doc.resolve(gap.pos).parent).width : 0;
}

function placeGaps(doc: ProseMirrorNode, gaps: PageGap[]): PlacedGap[] {
  const sheets = sheetsOf(doc);
  const counts = new Map<number, number>();
  const placed: PlacedGap[] = [];
  for (const gap of [...gaps].sort((a, b) => a.pos - b.pos)) {
    if (!gapValid(doc, gap)) continue;
    const sheet = sheets.findIndex((range) => gap.pos > range.from && gap.pos < range.to);
    if (sheet < 0) continue;
    const ordinal = counts.get(sheet) ?? 0;
    // A break's other column: it only shows beside the gap it belongs to.
    if (gap.twinOf !== undefined && gap.twinOf >= ordinal) continue;
    if (gap.twinOf === undefined) counts.set(sheet, ordinal + 1);
    const repeatRow =
      gap.repeatRow !== undefined && doc.nodeAt(gap.repeatRow)?.type.name === "tableRow"
        ? gap.repeatRow
        : undefined;
    placed.push({
      pos: gap.pos,
      kind: gap.kind,
      repeatRow,
      twinOf: gap.twinOf,
      sheet,
      key: gap.twinOf === undefined ? `${sheet}:${ordinal}` : `${sheet}:${gap.twinOf}:twin`,
    });
  }
  return placed;
}

function stopAll() {
  return true;
}

function decorationsFor(doc: ProseMirrorNode, gaps: PlacedGap[]): DecorationSet {
  const decorations: Decoration[] = [];
  for (const gap of gaps) {
    const columns = tableColumns(doc, gap);
    const draw = (view: EditorView) => {
      const { outer } = gapSlot(view, gap.key, gap.kind, gap.twinOf);
      // Exactly the table's own columns: one more would take width from them.
      const cell = outer.querySelector<HTMLTableCellElement>(":scope > td");
      if (cell && cell.colSpan !== columns) cell.colSpan = columns;
      return outer;
    };
    decorations.push(
      Decoration.widget(gap.pos, draw, {
        side: -2,
        key: `page-gap:${gap.key}:${gap.kind}:${columns}`,
        ignoreSelection: true,
        stopEvent: stopAll,
        marks: [],
      }),
    );
    const row = gap.repeatRow !== undefined ? doc.nodeAt(gap.repeatRow) : null;
    if (row && gap.repeatRow !== undefined) {
      const at = gap.repeatRow;
      decorations.push(
        Decoration.widget(gap.pos, (view) => repeatedRow(view, at), {
          side: -1,
          // Redrawn when the header row's text changes.
          key: `page-repeat:${gap.key}:${row.textContent}`,
          ignoreSelection: true,
          stopEvent: stopAll,
        }),
      );
    }
  }
  return DecorationSet.create(doc, decorations);
}

/** A table's header row drawn again at the top of a page (not editable there). */
function repeatedRow(view: EditorView, pos: number): HTMLElement {
  const source = view.nodeDOM(pos);
  const row =
    source instanceof HTMLElement
      ? (source.cloneNode(true) as HTMLElement)
      : document.createElement("tr");
  row.classList.add("pm-page-repeat");
  row.setAttribute("contenteditable", "false");
  row.setAttribute("aria-hidden", "true");
  row.querySelectorAll("[contenteditable]").forEach((element) => element.removeAttribute("contenteditable"));
  return row;
}

function build(doc: ProseMirrorNode, gaps: PageGap[]): PaginationState {
  const placed = placeGaps(doc, gaps);
  return { gaps: placed, decorations: decorationsFor(doc, placed) };
}

/** The gaps in each page sheet, one per page break, in order. */
export function sheetGaps(state: EditorState, sheet: number): PlacedGap[] {
  return (paginationKey.getState(state)?.gaps ?? []).filter(
    (gap) => gap.sheet === sheet && gap.twinOf === undefined,
  );
}

/** How many extra pages each page sheet runs over (index = sheet). */
export function sheetGapCounts(state: EditorState): number[] {
  const counts: number[] = [];
  for (const gap of paginationKey.getState(state)?.gaps ?? []) {
    if (gap.twinOf === undefined) counts[gap.sheet] = (counts[gap.sheet] ?? 0) + 1;
  }
  return Array.from(counts, (count) => count ?? 0);
}

/* ── Measuring ────────────────────────────────────────────────────────── */

type Lead = { pos: number; element: HTMLElement };

type Unit = {
  block: FlowBlock;
  /** The gap for a page starting at this line (null: no place for one). */
  gapAt: (line: number) => PageGap | null;
};

const CONTAINERS = new Set(["bulletList", "orderedList", "listItem", "taskList", "taskItem", "blockquote"]);

function px(value: string): number {
  const number = parseFloat(value);
  return Number.isFinite(number) ? number : 0;
}

/** The text's lines as the glyphs sit, top to bottom (viewport px). */
function glyphLines(element: HTMLElement): FlowLine[] {
  const range = document.createRange();
  range.selectNodeContents(element);
  const rects = Array.from(range.getClientRects())
    .filter((rect) => rect.height > 0)
    .sort((a, b) => a.top - b.top);
  const lines: FlowLine[] = [];
  for (const rect of rects) {
    const last = lines[lines.length - 1];
    if (last && rect.top < last.bottom - 2) {
      last.bottom = Math.max(last.bottom, rect.bottom);
    } else {
      lines.push({ top: rect.top, bottom: rect.bottom });
    }
  }
  return lines;
}

/** The first position of a textblock whose character sits on or below `top`. */
function lineStart(view: EditorView, node: ProseMirrorNode, pos: number, top: number): number | null {
  const first = pos + 1;
  const end = pos + 1 + node.content.size;
  let low = first;
  let high = end;
  try {
    while (low < high) {
      const middle = (low + high) >> 1;
      const coords = view.coordsAtPos(middle, 1);
      if ((coords.top + coords.bottom) / 2 >= top) high = middle;
      else low = middle + 1;
    }
  } catch {
    return null;
  }
  return low > first && low < end ? low : null;
}

/** A paragraph's page-break settings (its own, else its kind's default; see ParagraphFlow). */
function paragraphRules(node: ProseMirrorNode): Partial<FlowBlock> {
  const flow = paragraphFlow(node.attrs, node.type.name === "heading");
  return {
    keepWithNext: flow.keepWithNext,
    keepTogether: flow.keepLinesTogether,
    pageBreakBefore: flow.pageBreakBefore,
    widowControl: flow.widowControl,
  };
}

function measureSheet(view: EditorView, sheet: ProseMirrorNode, sheetPos: number, footGuess: number[], headGuess: number[]): PageGap[] {
  const wrapper = view.nodeDOM(sheetPos);
  if (!(wrapper instanceof HTMLElement)) return [];
  const page = wrapper.querySelector<HTMLElement>("[data-pages-page][data-page-height]");
  const content = page?.querySelector<HTMLElement>("[data-pages-content]");
  if (!page || !content) return [];
  const pageHeight = Number(page.dataset.pageHeight);
  if (!(pageHeight > 0)) return [];

  const pageBox = page.getBoundingClientRect();
  const contentBox = content.getBoundingClientRect();
  const origin = contentBox.top;
  const firstTop = contentBox.top - pageBox.top;
  const lastFoot = pageBox.bottom - contentBox.bottom;
  // Page i's footer is drawn in the gap after it (the last page's is the
  // sheet's own) and page i's header in the gap before it; a gap not drawn yet
  // counts as the sheet's own.
  const drawn = (heights: number[], index: number) => (heights[index] > 0 ? heights[index] : null);
  const bodyHeight = (index: number) =>
    pageHeight -
    (index === 0 ? firstTop : (drawn(headGuess, index - 1) ?? firstTop)) -
    (drawn(footGuess, index) ?? lastFoot);

  // Blocks one below the other; a two-column section starts a new list for
  // each of its columns, and one for what follows it.
  let units: Unit[] = [];
  const topOf = (lead: Lead) => lead.element.getBoundingClientRect().top - px(getComputedStyle(lead.element).marginTop) - origin;

  const textUnit = (node: ProseMirrorNode, pos: number, element: HTMLElement, lead: Lead) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const glyphs = glyphLines(element);
    const contentBottom = box.bottom - px(style.paddingBottom) - px(style.borderBottomWidth);
    const lines: FlowLine[] =
      glyphs.length <= 1
        ? [{ top: topOf(lead), bottom: contentBottom - origin }]
        : glyphs.map((line, index) => ({
            top: index === 0 ? topOf(lead) : (glyphs[index - 1].bottom + line.top) / 2 - origin,
            bottom:
              index === glyphs.length - 1
                ? contentBottom - origin
                : (line.bottom + glyphs[index + 1].top) / 2 - origin,
          }));
    units.push({
      block: { lines, ...paragraphRules(node) },
      gapAt: (line) => {
        if (line === 0) return { pos: lead.pos, kind: "block" };
        const at = lineStart(view, node, pos, (glyphs[line].top + glyphs[line].bottom) / 2);
        return at === null ? null : { pos: at, kind: "inline" };
      },
    });
  };

  const tableUnits = (node: ProseMirrorNode, pos: number, lead: Lead) => {
    const firstRow = node.firstChild;
    const header =
      !!firstRow && node.childCount > 1 && firstRow.childCount > 0 &&
      Array.from({ length: firstRow.childCount }, (_, i) => firstRow.child(i)).every(
        (cell) => cell.type.name === "tableHeader",
      );
    let spanUntil = -1;
    node.forEach((row, offset, index) => {
      const rowPos = pos + 1 + offset;
      const element = view.nodeDOM(rowPos);
      if (!(element instanceof HTMLElement)) return;
      const box = element.getBoundingClientRect();
      // A cell merged down from a row above: no page break before this row.
      if (index > 0 && spanUntil >= index && units.length > 0) units[units.length - 1].block.keepWithNext = true;
      row.forEach((cell) => {
        spanUntil = Math.max(spanUntil, index + (Number(cell.attrs.rowspan) || 1) - 1);
      });
      units.push({
        block: {
          lines: [{ top: index === 0 ? topOf(lead) : box.top - origin, bottom: box.bottom - origin }],
          keepTogether: true,
          keepWithNext: index === 0 && header,
        },
        gapAt: () =>
          index === 0
            ? { pos: lead.pos, kind: "block" }
            : { pos: rowPos, kind: "row", ...(header ? { repeatRow: pos + 1 } : {}) },
      });
    });
  };

  const walk = (node: ProseMirrorNode, pos: number, lead: Lead | null) => {
    const element = view.nodeDOM(pos);
    if (!(element instanceof HTMLElement) || element.getClientRects().length === 0) return;
    const start = lead ?? { pos, element };
    const name = node.type.name;
    if (node.isTextblock) {
      textUnit(node, pos, element, start);
    } else if (name === "table") {
      tableUnits(node, pos, start);
    } else if (CONTAINERS.has(name) && node.childCount > 0) {
      let first: Lead | null = start;
      node.forEach((child, offset) => {
        const before = units.length;
        walk(child, pos + 1 + offset, first);
        if (units.length > before) first = null;
      });
    } else {
      const box = element.getBoundingClientRect();
      units.push({
        block: { lines: [{ top: topOf(start), bottom: box.bottom - origin }], keepTogether: true },
        gapAt: (line) => (line === 0 ? { pos: start.pos, kind: "block" } : null),
      });
    }
  };

  const gaps: PageGap[] = [];
  let at: FlowPage | undefined;
  /** Breaks the units collected so far into pages, from where the flow is (`from`) on. */
  const flow = (from: FlowPage | undefined): { gaps: (PageGap | null)[]; end: FlowPage } => {
    const flowed = flowPages(units.map((unit) => unit.block), bodyHeight, from);
    const cuts = flowed.breaks.map((cut) => units[cut.block].gapAt(cut.line));
    units = [];
    // The sheet's own start is never a gap (it's where the page begins).
    return { gaps: cuts.map((gap) => (gap && gap.pos > sheetPos + 1 ? gap : null)), end: flowed.end };
  };
  const flowUnits = () => {
    if (units.length === 0) return;
    const flowed = flow(at);
    gaps.push(...flowed.gaps.filter((gap) => gap !== null));
    at = flowed.end;
  };

  sheet.forEach((child, offset) => {
    const pos = sheetPos + 1 + offset;
    const element = child.type.name === "columns" ? view.nodeDOM(pos) : null;
    const boxes = element instanceof HTMLElement ? columnBoxes(view, child, pos) : [];
    if (!(element instanceof HTMLElement) || boxes.length < 2) {
      walk(child, pos, null);
      return;
    }
    // Columns side by side, each split on its own.
    const before = units;
    const columns = boxes.map((column) => {
      units = [];
      column.node.forEach((block, inside) => walk(block, column.pos + 1 + inside, null));
      return { units, bottom: column.element.getBoundingClientRect().bottom - origin };
    });
    units = before;
    // What comes before may have to stay with the section's first lines, and
    // the whole section starts the next page when those don't fit.
    const top = topOf({ pos, element });
    const firstLines = columns.map((column) => column.units[0]?.block.lines[0]?.bottom ?? top);
    units.push({
      block: { lines: [{ top, bottom: Math.max(...firstLines) }], keepTogether: true },
      gapAt: () => ({ pos, kind: "block" }),
    });
    flowUnits();
    const start = at!;
    const flowed = columns.map((column) => {
      units = column.units;
      return { ...flow(start), bottom: column.bottom };
    });
    // One gap shows each page break; the other column only leaves room for it.
    const shown = new Map<number, number>();
    for (const column of flowed) {
      column.gaps.forEach((gap, index) => {
        if (!gap) return;
        const twinOf = shown.get(index);
        if (twinOf === undefined) shown.set(index, gaps.filter((known) => known.twinOf === undefined).length);
        gaps.push(twinOf === undefined ? gap : { ...gap, twinOf });
      });
    }
    at = belowColumns(flowed);
  });
  flowUnits();
  return gaps;
}

/** A two-column section's columns, when they are drawn side by side (not in a narrow window). */
function columnBoxes(view: EditorView, section: ProseMirrorNode, pos: number) {
  const boxes: { node: ProseMirrorNode; pos: number; element: HTMLElement }[] = [];
  section.forEach((node, offset) => {
    const element = view.nodeDOM(pos + 1 + offset);
    if (element instanceof HTMLElement) boxes.push({ node, pos: pos + 1 + offset, element });
  });
  const lefts = new Set(boxes.map((box) => Math.round(box.element.getBoundingClientRect().left)));
  return lefts.size === boxes.length ? boxes : [];
}

/** Heights of the footer (with the bottom margin) and header (with the top) in each drawn gap. */
function drawnBands(page: HTMLElement): { foot: number[]; head: number[] } {
  const foot: number[] = [];
  const head: number[] = [];
  for (const root of gapRoots(page)) {
    if (root.dataset.twinOf !== undefined) continue;
    foot.push((root.querySelector(".pm-page-gap-foot") as HTMLElement | null)?.offsetHeight ?? 0);
    head.push((root.querySelector(".pm-page-gap-head") as HTMLElement | null)?.offsetHeight ?? 0);
  }
  return { foot, head };
}

function gapRoots(page: HTMLElement): HTMLElement[] {
  return Array.from(page.querySelectorAll<HTMLElement>(".pm-page-gap")).filter(
    (root) => root.closest("[data-pages-page]") === page,
  );
}

function measure(view: EditorView): PageGap[] {
  const doc = view.state.doc;
  const sheets: { node: ProseMirrorNode; pos: number; foot: number[]; head: number[] }[] = [];
  doc.forEach((child, offset) => {
    if (child.type.name !== "page") return;
    const wrapper = view.nodeDOM(offset);
    const page = wrapper instanceof HTMLElement ? wrapper.querySelector<HTMLElement>("[data-pages-page]") : null;
    // A drawn gap's footer and header heights, read before the gaps are hidden.
    const bands = page ? drawnBands(page) : { foot: [], head: [] };
    sheets.push({ node: child, pos: offset, ...bands });
  });
  if (sheets.length === 0) return [];

  // Hiding the gaps must not move the reader: keep every scroll position.
  const scrolled: [Element, number][] = [];
  for (let element: Element | null = view.dom; element; element = element.parentElement) {
    if (element.scrollTop) scrolled.push([element, element.scrollTop]);
  }
  const root = document.scrollingElement;
  if (root && root.scrollTop) scrolled.push([root, root.scrollTop]);

  // On the editor's parent, not the editor itself, whose attributes
  // ProseMirror watches and owns.
  const host = view.dom.parentElement ?? view.dom;
  host.classList.add("pm-paginating");
  try {
    return sheets.flatMap((sheet) => measureSheet(view, sheet.node, sheet.pos, sheet.foot, sheet.head));
  } finally {
    host.classList.remove("pm-paginating");
    for (const [element, top] of scrolled) {
      if (element.scrollTop !== top) element.scrollTop = top;
    }
  }
}

function sameGaps(a: PageGap[], b: PageGap[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (gap, i) =>
        gap.pos === b[i].pos &&
        gap.kind === b[i].kind &&
        gap.repeatRow === b[i].repeatRow &&
        gap.twinOf === b[i].twinOf,
    )
  );
}

/* ── Sizing the drawn gaps ────────────────────────────────────────────── */

const TYPE_PROPERTIES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "color",
  "letterSpacing",
  "textTransform",
] as const;

function setStyle(element: HTMLElement, name: string, value: string) {
  if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
}

/**
 * The blank space at the end of what comes before a gap: the space after the
 * last paragraph (and the blocks it ends), which Word lets run into the
 * bottom margin rather than push the text to the next page.
 */
function trailingSpace(outer: HTMLElement): number {
  let space = 0;
  for (let element = outer.previousElementSibling; element; element = element.lastElementChild) {
    if (!(element instanceof HTMLElement) || element.matches(".pm-page-gap, .pm-page-gap-row")) break;
    const style = getComputedStyle(element);
    space += px(style.paddingBottom) + px(style.marginBottom);
  }
  return space;
}

/** Every page exactly a page tall: each gap fills its page, the sheet ends a page after the last. */
function sizeGaps(view: EditorView) {
  const pages = Array.from(view.dom.querySelectorAll<HTMLElement>("[data-pages-page]")).filter(
    (page) => !page.parentElement?.closest("[data-pages-page]"),
  );
  for (const page of pages) {
    const pageHeight = Number(page.dataset.pageHeight);
    const roots = gapRoots(page);
    if (!(pageHeight > 0)) {
      if (page.style.minHeight) page.style.minHeight = "";
      continue;
    }
    const style = getComputedStyle(page);
    const pageBox = page.getBoundingClientRect();
    for (const root of roots) {
      // Across the whole page, in the page's own type, whatever it sits in.
      for (const name of TYPE_PROPERTIES) {
        if (root.style[name] !== style[name]) root.style[name] = style[name];
      }
      const box = root.getBoundingClientRect();
      const natural = box.left - px(root.style.marginLeft);
      setStyle(root, "margin-left", `${pageBox.left - natural}px`);
      setStyle(root, "width", `${pageBox.width}px`);
      const foot = root.querySelector<HTMLElement>(".pm-page-gap-foot");
      const head = root.querySelector<HTMLElement>(".pm-page-gap-head");
      if (foot) setStyle(foot, "padding", `0 ${style.paddingRight} ${style.paddingBottom} ${style.paddingLeft}`);
      if (head) setStyle(head, "padding", `${style.paddingTop} ${style.paddingRight} 0 ${style.paddingLeft}`);
    }
    let pageTop = page.getBoundingClientRect().top;
    const shown = roots.filter((root) => root.dataset.twinOf === undefined);
    for (const root of roots) {
      const fill = root.querySelector<HTMLElement>(".pm-page-gap-fill");
      const twin = shown[Number(root.dataset.twinOf)];
      if (fill && twin) {
        // As far down as the gap it stands beside.
        const height = Math.max(0, twin.getBoundingClientRect().bottom - fill.getBoundingClientRect().top);
        if (Math.abs(fill.offsetHeight - height) > 0.5) fill.style.height = `${height}px`;
        continue;
      }
      const foot = root.querySelector<HTMLElement>(".pm-page-gap-foot");
      const sep = root.querySelector<HTMLElement>(".pm-page-gap-sep");
      if (!fill || !foot || !sep) continue;
      // Where the gap would start without being pulled up (see below).
      const pulled = -px(root.style.marginTop);
      let want = pageTop + pageHeight - foot.offsetHeight - (fill.getBoundingClientRect().top + pulled);
      let pull = 0;
      if (want < 0) {
        // Only blank space after the page's last line may sit in the margin.
        pull = Math.min(-want, trailingSpace((root.closest(".pm-page-gap-row") as HTMLElement | null) ?? root));
        want = 0;
      }
      setStyle(root, "margin-top", pull > 0.5 ? `${-pull}px` : "0px");
      if (Math.abs(fill.offsetHeight - want) > 0.5) fill.style.height = `${want}px`;
      pageTop = sep.getBoundingClientRect().bottom;
    }
    const minHeight = `${Math.round(pageTop - page.getBoundingClientRect().top + pageHeight)}px`;
    if (page.style.minHeight !== minHeight) page.style.minHeight = minHeight;
  }
}

/* ── The plugin ───────────────────────────────────────────────────────── */

class Paginator {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private frame: number | null = null;
  private readonly observer: ResizeObserver | null;
  private readonly fontsLoaded = () => this.schedule();
  private readonly view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    paginators.set(view, this);
    this.observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.schedule());
    this.observer?.observe(view.dom);
    document.fonts?.addEventListener?.("loadingdone", this.fontsLoaded);
    this.schedule(0);
  }

  update(view: EditorView, previous: EditorState) {
    if (view.state.doc !== previous.doc) this.schedule();
    else if (paginationKey.getState(view.state) !== paginationKey.getState(previous)) this.size();
  }

  /** Measure again soon (typing waits until it pauses). */
  schedule(delay = 150) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, delay);
  }

  /** Size the drawn gaps on the next frame. */
  size() {
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (!this.view.isDestroyed) sizeGaps(this.view);
    });
  }

  private run() {
    const view = this.view;
    if (view.isDestroyed) return;
    if (view.composing) {
      this.schedule();
      return;
    }
    const gaps = measure(view);
    const current = paginationKey.getState(view.state)?.gaps ?? [];
    if (!sameGaps(gaps, current)) {
      view.dispatch(view.state.tr.setMeta(paginationKey, gaps).setMeta("addToHistory", false));
    }
    this.size();
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    document.fonts?.removeEventListener?.("loadingdone", this.fontsLoaded);
    paginators.delete(this.view);
  }
}

const paginators = new WeakMap<EditorView, Paginator>();

/** Measure again: something that changes the pages' size outside the text did. */
export function repaginate(view: EditorView | null | undefined) {
  if (view) paginators.get(view)?.schedule(0);
}

/** Size the gaps again: their footers or headers were drawn. */
export function resizePageGaps(view: EditorView | null | undefined) {
  if (view) paginators.get(view)?.size();
}

export const Pagination = Extension.create({
  name: "pagination",

  addProseMirrorPlugins() {
    return [
      new Plugin<PaginationState>({
        key: paginationKey,
        state: {
          init: (_, state) => build(state.doc, []),
          apply(tr, value, _old, state) {
            const next = tr.getMeta(paginationKey) as PageGap[] | undefined;
            if (next) return build(state.doc, next);
            if (!tr.docChanged) return value;
            const mapped: PageGap[] = [];
            for (const gap of value.gaps) {
              const result = tr.mapping.mapResult(gap.pos, -1);
              if (result.deleted) continue;
              mapped.push({
                pos: result.pos,
                kind: gap.kind,
                repeatRow: gap.repeatRow === undefined ? undefined : tr.mapping.map(gap.repeatRow, 1),
                twinOf: gap.twinOf,
              });
            }
            return build(state.doc, mapped);
          },
        },
        props: {
          decorations: (state) => paginationKey.getState(state)?.decorations,
        },
        view: (view) => new Paginator(view),
      }),
    ];
  },
});
