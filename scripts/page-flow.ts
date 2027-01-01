/*
 * Page-break rules (src/lib/pageFlow): where a continuous flow of measured
 * lines is cut into pages. Run with `npm run test:page-flow`.
 */
import { flowAttrs, flowBreaks, flowFromHtml, flowToHtml, paragraphFlow, type FlowBlock } from "../src/lib/pageFlow";

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `\n      ${detail}` : ""}`);
  if (!ok) failures += 1;
}

const LINE = 20;
/** Blocks laid end to end: each spec is a line count (and rules). */
function flow(specs: (number | (Partial<FlowBlock> & { count: number; gap?: number }))[]): FlowBlock[] {
  let y = 0;
  return specs.map((spec) => {
    const { count, gap = 0, ...rules } = typeof spec === "number" ? { count: spec } : spec;
    y += gap;
    const lines = Array.from({ length: count }, (_, i) => ({ top: y + i * LINE, bottom: y + (i + 1) * LINE }));
    y += count * LINE;
    return { widowControl: true, ...rules, lines };
  });
}
const pages = (height: number) => () => height;
const show = (value: unknown) => JSON.stringify(value);

{
  // 10 one-line paragraphs, 4 lines a page.
  const breaks = flowBreaks(flow(Array(10).fill(1)), pages(80));
  check("short paragraphs fill each page", show(breaks) === show([{ block: 4, line: 0 }, { block: 8, line: 0 }]), show(breaks));
}
{
  // A 6-line paragraph after 2 lines, 5 lines a page: 3 lines fit, 3 move.
  const breaks = flowBreaks(flow([2, 6]), pages(100));
  check("a long paragraph splits between lines", show(breaks) === show([{ block: 1, line: 3 }]), show(breaks));
}
{
  // 4 lines used, a 5-line paragraph: only its first line would fit.
  const breaks = flowBreaks(flow([4, 5]), pages(100));
  check("no first line left alone at a page bottom", show(breaks) === show([{ block: 1, line: 0 }]), show(breaks));
}
{
  // 1 line used, a 5-line paragraph: 4 lines fit, the last would be alone.
  const breaks = flowBreaks(flow([1, 5]), pages(100));
  check("no last line left alone at a page top", show(breaks) === show([{ block: 1, line: 3 }]), show(breaks));
}
{
  // A heading as the last line that fits moves down with its paragraph.
  const breaks = flowBreaks(flow([4, { count: 1, keepWithNext: true }, 3]), pages(100));
  check("a heading stays with the text after it", show(breaks) === show([{ block: 1, line: 0 }]), show(breaks));
}
{
  // A table row (kept whole) that runs past the bottom moves as a whole.
  const breaks = flowBreaks(flow([3, { count: 3, keepTogether: true }]), pages(100));
  check("a whole row moves to the next page", show(breaks) === show([{ block: 1, line: 0 }]), show(breaks));
}
{
  const breaks = flowBreaks(flow([1, { count: 1, pageBreakBefore: true }, 1]), pages(1000));
  check("page break before starts a new page", show(breaks) === show([{ block: 1, line: 0 }]), show(breaks));
}
{
  // A row taller than a page: it takes the page, the flow moves on.
  const blocks: FlowBlock[] = [
    { lines: [{ top: 0, bottom: 160 }], keepTogether: true },
    { lines: [{ top: 160, bottom: 180 }] },
  ];
  const breaks = flowBreaks(blocks, pages(100));
  check("a block taller than a page still moves on", show(breaks) === show([{ block: 1, line: 0 }]), show(breaks));
}
{
  // Kept-together lines longer than a page split at last, as Word does.
  const breaks = flowBreaks(flow([{ count: 8, keepTogether: true }]), pages(100));
  check("kept-together text longer than a page still splits", show(breaks) === show([{ block: 0, line: 5 }]), show(breaks));
}
{
  // Headings chained past a whole page: the rules give way.
  const blocks = flow(Array.from({ length: 8 }, () => ({ count: 1, keepWithNext: true })));
  const breaks = flowBreaks(blocks, pages(100));
  check("an unbreakable chain still breaks somewhere", breaks.length === 1 && breaks[0].block === 5, show(breaks));
}
{
  // Pages of different heights: the first holds 2 lines, the rest 4.
  const breaks = flowBreaks(flow(Array(8).fill(1)), (page) => (page === 0 ? 40 : 80));
  check("each page uses its own height", show(breaks) === show([{ block: 2, line: 0 }, { block: 6, line: 0 }]), show(breaks));
}
{
  // Space between blocks counts.
  const breaks = flowBreaks(flow([1, { count: 1, gap: 50 }, 1]), pages(80));
  check("space before a block counts", show(breaks) === show([{ block: 1, line: 0 }]), show(breaks));
}
{
  check("an empty flow has no breaks", flowBreaks([], pages(100)).length === 0);
}

{
  // A paragraph's own settings over its kind's defaults; only differences are stored.
  const heading = paragraphFlow({ keepWithNext: false, pageBreakBefore: true, other: 1 }, true);
  check("settings: own over default", show(heading) === show({ keepWithNext: false, keepLinesTogether: false, pageBreakBefore: true, widowControl: true }), show(heading));
  check("settings: a heading keeps with next by default", paragraphFlow(null, true).keepWithNext && !paragraphFlow(null, false).keepWithNext);
  const stored = flowAttrs({ keepWithNext: true, keepLinesTogether: false, widowControl: false }, true);
  check("settings: only differences are stored", show(stored) === show({ widowControl: false }), show(stored));
  check("settings: HTML values", flowToHtml(false) === "false" && flowToHtml(null) === undefined && flowFromHtml("true") === true && flowFromHtml("yes") === null);
}

console.log(failures ? `\n${failures} failed` : "\nall passed");
if (failures) process.exit(1);
