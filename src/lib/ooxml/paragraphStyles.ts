import type { DocxPackage } from "./package";

/** A style from styles.xml, as written (properties are inner XML). */
export interface WordStyle {
  id: string;
  type: string;
  name?: string;
  basedOn?: string;
  pPrXml?: string;
  rPrXml?: string;
}

export type WordStyles = Map<string, WordStyle>;

const attr = (tag: string | undefined, name: string) =>
  tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined;

const inner = (xml: string, name: string) =>
  new RegExp(`<w:${name}(?:\\s[^>]*)?>([\\s\\S]*?)</w:${name}>`).exec(xml)?.[1];

export function stylesFromXml(xml: string | undefined): WordStyles {
  const styles: WordStyles = new Map();
  if (!xml) return styles;
  for (const match of xml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = attr(match[1], "styleId");
    if (!id) continue;
    styles.set(id, {
      id,
      type: attr(match[1], "type") ?? "paragraph",
      name: attr(/<w:name\b[^>]*>/.exec(match[2])?.[0], "val"),
      basedOn: attr(/<w:basedOn\b[^>]*>/.exec(match[2])?.[0], "val"),
      pPrXml: inner(match[2], "pPr"),
      rPrXml: inner(match[2], "rPr"),
    });
  }
  return styles;
}

/** The style and the styles it is based on, nearest first (cycles cut). */
export function styleChain(styles: WordStyles, id: string | undefined): WordStyle[] {
  const chain: WordStyle[] = [];
  const seen = new Set<string>();
  for (let style = id ? styles.get(id) : undefined; style && !seen.has(style.id); style = style.basedOn ? styles.get(style.basedOn) : undefined) {
    seen.add(style.id);
    chain.push(style);
  }
  return chain;
}

/** The list a paragraph style puts its paragraphs in: its own numPr, or one it inherits. */
export function styleNumbering(styles: WordStyles, id: string | undefined): { numId?: string; ilvl?: number } {
  let numId: string | undefined;
  let ilvl: number | undefined;
  for (const style of styleChain(styles, id)) {
    const numPr = inner(style.pPrXml ?? "", "numPr");
    if (numPr == null) continue;
    numId ??= attr(/<w:numId\b[^>]*>/.exec(numPr)?.[0], "val");
    const level = attr(/<w:ilvl\b[^>]*>/.exec(numPr)?.[0], "val");
    if (ilvl == null && level != null) ilvl = Number(level);
    if (numId != null && ilvl != null) break;
  }
  return { numId, ilvl };
}

export async function readWordStyles(pkg: DocxPackage): Promise<WordStyles> {
  const part = "word/styles.xml";
  return stylesFromXml(pkg.hasPart(part) ? await pkg.text(part) : undefined);
}

/** The left indent (twips) a paragraph style gives, its own or inherited. */
export function styleIndent(styles: WordStyles, id: string | undefined): number | undefined {
  for (const style of styleChain(styles, id)) {
    const ind = /<w:ind\b[^>]*>/.exec(style.pPrXml ?? "")?.[0];
    const value = Number(attr(ind, "left") ?? attr(ind, "start"));
    if (ind && Number.isFinite(value)) return value;
  }
  return undefined;
}
