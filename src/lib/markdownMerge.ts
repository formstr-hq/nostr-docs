// Saving a Markdown file edited in the visual editor: the editor writes Markdown its own way (its own bullets, line
// wrapping, escapes), so the file would change everywhere after editing one word. Here every block that still says
// the same keeps its original text, and only edited blocks take the editor's.

import MarkdownIt from "markdown-it";
import { alignBlocks } from "./ooxml/align";

const markdown = new MarkdownIt({ html: true, linkify: true });

interface Block {
  /** The block's lines, without the blank lines after it. */
  text: string;
  /** What is between this block and the next: blank lines, link definitions. */
  gap: string;
  print: string;
}

/** Rendered HTML without what doesn't show: white space, and paragraphs inside loose list items. */
function normalize(html: string): string {
  return html
    .replace(/<\/?p>/g, " ")
    .replace(/<br>/g, "<br> ")
    .replace(/\s+/g, " ")
    .replace(/ ?(<[^>]+>) ?/g, "$1")
    .trim();
}

function blocksOf(source: string): { lead: string; blocks: Block[] } {
  const env = {};
  const tokens = markdown.parse(source, env);
  const lines = source.split("\n");
  const ranges: { start: number; end: number; print: string }[] = [];
  for (let i = 0; i < tokens.length; ) {
    let end = i + 1;
    if (tokens[i].nesting === 1) {
      let depth = 1;
      while (end < tokens.length && depth > 0) {
        depth += tokens[end].nesting;
        end += 1;
      }
    }
    const map = tokens[i].map;
    if (map) {
      let last = map[1];
      while (last > map[0] + 1 && !lines[last - 1]?.trim()) last -= 1;
      ranges.push({
        start: map[0],
        end: last,
        print: normalize(markdown.renderer.render(tokens.slice(i, end), markdown.options, env)),
      });
    }
    i = end;
  }
  return {
    lead: ranges.length > 0 ? lines.slice(0, ranges[0].start).map((line) => `${line}\n`).join("") : source,
    blocks: ranges.map((range, index) => {
      const next = ranges[index + 1]?.start ?? lines.length;
      return {
        text: lines.slice(range.start, range.end).join("\n"),
        gap: range.end < lines.length ? `\n${lines.slice(range.end, next).map((line, i, all) => (index === ranges.length - 1 && i === all.length - 1 ? line : `${line}\n`)).join("")}` : "",
        print: range.print,
      };
    }),
  };
}

/** Whether two Markdown texts show the same thing. */
export function sameMarkdown(a: string, b: string): boolean {
  return normalize(markdown.render(a)) === normalize(markdown.render(b));
}

/** `edited` (as the editor writes it), with `original`'s own text wherever nothing changed. */
export function mergeMarkdown(original: string, edited: string): string {
  if (!original.trim()) return edited;
  const before = blocksOf(original);
  const after = blocksOf(edited);
  const matches = alignBlocks(
    before.blocks.map((block) => ({ print: block.print, text: block.text, kind: "block" })),
    after.blocks.map((block) => ({ print: block.print, text: block.text, kind: "block" })),
  );
  const kept = new Set<number>();
  let out = before.lead;
  after.blocks.forEach((block, index) => {
    const match = matches[index];
    const source = match ? before.blocks[match.source] : undefined;
    if (match) kept.add(match.source);
    out += match?.same && source ? source.text : block.text;
    const last = index === after.blocks.length - 1;
    const lastBefore = !!match && match.source === before.blocks.length - 1;
    if (last) return;
    out += source && !lastBefore && source.gap.trim() + source.gap.replace(/[^\n]/g, "") ? source.gap : "\n\n";
  });
  // Link definitions next to removed (or last) blocks may still be used elsewhere.
  before.blocks.forEach((block, index) => {
    const isLast = index === before.blocks.length - 1;
    if (block.gap.trim() && (!kept.has(index) || isLast)) out += `\n\n${block.gap.trim()}`;
  });
  const ending = /\n*$/.exec(original)?.[0] ?? "";
  return out.replace(/\n*$/, "") + ending;
}
