import type { OoxmlDocument, OoxmlParagraph } from "./body";
import { isOrdered, leftIndent, type Numbering } from "./numbering";
import { styleIndent, styleNumbering, type WordStyles } from "./paragraphStyles";

const attr = (tag: string | undefined, name: string) =>
  tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined;

/** The list a paragraph is in, as Word decides it, or undefined for none. */
export function paragraphList(
  paragraph: OoxmlParagraph,
  styles: WordStyles,
  numbering: Numbering,
): NonNullable<OoxmlParagraph["list"]> | undefined {
  const numPr = /<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/.exec(paragraph.pPrXml ?? "")?.[1];
  const ownNumId = numPr != null ? attr(/<w:numId\b[^>]*>/.exec(numPr)?.[0], "val") : undefined;
  const ownLevel = numPr != null ? attr(/<w:ilvl\b[^>]*>/.exec(numPr)?.[0], "val") : undefined;
  const fromStyle = styleNumbering(styles, paragraph.styleId);
  const numId = ownNumId ?? fromStyle.numId;
  // numId 0 is Word's "no list", even inside a list style.
  if (!numId || numId === "0") return undefined;
  const levels = numbering.get(numId);
  if (!levels) return undefined;
  const ilvl = Math.min(8, Math.max(0, Number(ownLevel ?? fromStyle.ilvl ?? 0) || 0));
  const level = levels.get(ilvl);
  if (level?.format === "none") return undefined;
  // Where Word draws it: the paragraph's own indent, its style's, its level's.
  const indent = leftIndent(paragraph.pPrXml) ?? styleIndent(styles, paragraph.styleId) ?? level?.indent ?? 720 * (ilvl + 1);
  return { numId, ilvl, ordered: isOrdered(level), start: level?.start ?? 1, viaStyle: ownNumId == null, indent };
}

function paragraphsOf(parsed: OoxmlDocument): OoxmlParagraph[] {
  const out: OoxmlParagraph[] = [];
  for (const block of parsed.blocks) {
    if (block.kind === "paragraph") out.push(block);
    else if (block.kind === "table") {
      for (const row of block.rows) for (const cell of row.cells) out.push(...cell.paragraphs);
    }
  }
  return out;
}

/**
 * Decide, for every paragraph, whether Word shows it in a list: its own
 * numbering or its style's (List Bullet, List Number, …), with numId 0
 * meaning none. Sets `numbered` and `list` on each paragraph.
 */
export function applyListNumbering(parsed: OoxmlDocument, styles: WordStyles, numbering: Numbering): void {
  for (const paragraph of paragraphsOf(parsed)) {
    const list = paragraphList(paragraph, styles, numbering);
    paragraph.numbered = !!list;
    paragraph.list = list;
  }
}
