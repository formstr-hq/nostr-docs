import type { DocxPackage } from "./package";

/** One level of a Word list: how its number is written and where it starts. */
export interface NumberingLevel {
  /** w:numFmt: "bullet", "decimal", "lowerLetter", "upperRoman", "none", … */
  format: string;
  start: number;
  /** The level's left indent in twips, if it sets one. */
  indent?: number;
}

/** A paragraph's left indent in twips from its pPr (w:ind left or start). */
export function leftIndent(pPrXml: string | undefined): number | undefined {
  const ind = /<w:ind\b[^>]*>/.exec(pPrXml ?? "")?.[0];
  const value = Number(attr(ind, "left") ?? attr(ind, "start"));
  return ind && Number.isFinite(value) ? value : undefined;
}

/** Each list (w:num) by its numId, with its levels by ilvl. */
export type Numbering = Map<string, Map<number, NumberingLevel>>;

const attr = (tag: string | undefined, name: string) =>
  tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined;

function levelsOf(xml: string): Map<number, NumberingLevel> {
  const levels = new Map<number, NumberingLevel>();
  for (const match of xml.matchAll(/<w:lvl\b([^>]*)>([\s\S]*?)<\/w:lvl>/g)) {
    const ilvl = Number(attr(match[1], "ilvl"));
    if (!Number.isInteger(ilvl)) continue;
    const format = attr(/<w:numFmt\b[^>]*>/.exec(match[2])?.[0], "val") ?? "decimal";
    const start = Number(attr(/<w:start\b[^>]*>/.exec(match[2])?.[0], "val") ?? 1);
    const indent = leftIndent(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/.exec(match[2])?.[0]);
    levels.set(ilvl, { format, start: Number.isFinite(start) ? start : 1, ...(indent != null ? { indent } : {}) });
  }
  return levels;
}

export function numberingFromXml(xml: string | undefined): Numbering {
  const numbering: Numbering = new Map();
  if (!xml) return numbering;
  const abstracts = new Map<string, Map<number, NumberingLevel>>();
  for (const match of xml.matchAll(/<w:abstractNum\b([^>]*)>([\s\S]*?)<\/w:abstractNum>/g)) {
    const id = attr(match[1], "abstractNumId");
    if (id != null) abstracts.set(id, levelsOf(match[2]));
  }
  for (const match of xml.matchAll(/<w:num\b([^>]*)>([\s\S]*?)<\/w:num>/g)) {
    const numId = attr(match[1], "numId");
    const abstractId = attr(/<w:abstractNumId\b[^>]*>/.exec(match[2])?.[0], "val");
    if (numId == null || abstractId == null) continue;
    const levels = new Map(abstracts.get(abstractId) ?? []);
    // A list may restart or restyle some levels of the list it is based on.
    for (const override of match[2].matchAll(/<w:lvlOverride\b([^>]*)>([\s\S]*?)<\/w:lvlOverride>/g)) {
      const ilvl = Number(attr(override[1], "ilvl"));
      if (!Number.isInteger(ilvl)) continue;
      const replaced = levelsOf(override[2]).get(ilvl);
      const base = replaced ?? levels.get(ilvl) ?? { format: "decimal", start: 1 };
      const start = Number(attr(/<w:startOverride\b[^>]*>/.exec(override[2])?.[0], "val"));
      levels.set(ilvl, { ...base, ...(Number.isFinite(start) ? { start } : {}) });
    }
    numbering.set(numId, levels);
  }
  return numbering;
}

export async function readNumbering(pkg: DocxPackage): Promise<Numbering> {
  const part = "word/numbering.xml";
  return numberingFromXml(pkg.hasPart(part) ? await pkg.text(part) : undefined);
}

/** Whether a level is written with numbers (or letters), not bullets. */
export function isOrdered(level: NumberingLevel | undefined): boolean {
  return !!level && level.format !== "bullet" && level.format !== "none";
}
