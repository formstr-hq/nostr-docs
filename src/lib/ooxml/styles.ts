import type { DocxPackage } from "./package";
import { runFont, runHalfPoints } from "./runFormat";
import type { ThemeFonts } from "./theme";

/** A paragraph's line spacing as Word states it. */
export type WordLineSpacing =
  | { rule: "auto"; multiple: number }
  | { rule: "exact" | "atLeast"; pt: number };

/**
 * What a plain paragraph looks like in this document: the document defaults
 * (w:docDefaults) with the default paragraph style (usually Normal) on top.
 */
export interface WordDocumentDefaults {
  fontFamily?: string;
  fontSizePt: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  line: WordLineSpacing;
}

/** What Word uses when styles.xml says nothing at all. */
const BUILT_IN: WordDocumentDefaults = {
  fontFamily: "Times New Roman",
  fontSizePt: 10,
  spaceBeforePt: 0,
  spaceAfterPt: 0,
  line: { rule: "auto", multiple: 1 },
};

const inner = (xml: string, name: string) =>
  new RegExp(`<w:${name}(?:\\s[^>]*)?>([\\s\\S]*?)</w:${name}>`).exec(xml)?.[1];

const attr = (tag: string | undefined, name: string) =>
  tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined;

/** Apply one pPr/rPr pair over `base`; only what they state changes. */
function apply(base: WordDocumentDefaults, pPr: string | undefined, rPr: string | undefined, theme: ThemeFonts) {
  const next = { ...base };
  if (rPr) {
    const font = runFont(rPr, theme);
    if (font) next.fontFamily = font;
    const half = runHalfPoints(rPr);
    if (half) next.fontSizePt = half / 2;
  }
  const spacing = pPr ? /<w:spacing\b[^>]*>/.exec(pPr)?.[0] : undefined;
  if (spacing) {
    const twips = (name: string) => {
      const value = Number(attr(spacing, name));
      return Number.isFinite(value) && attr(spacing, name) != null ? value / 20 : undefined;
    };
    // "Auto" spacing (HTML-style) is 14pt in Word.
    const before = attr(spacing, "beforeAutospacing") === "1" ? 14 : twips("before");
    const after = attr(spacing, "afterAutospacing") === "1" ? 14 : twips("after");
    if (before != null) next.spaceBeforePt = before;
    if (after != null) next.spaceAfterPt = after;
    const line = Number(attr(spacing, "line"));
    if (Number.isFinite(line) && line > 0) {
      const rule = attr(spacing, "lineRule") ?? "auto";
      next.line =
        rule === "exact" || rule === "atLeast"
          ? { rule, pt: line / 20 }
          : { rule: "auto", multiple: line / 240 };
    }
  }
  return next;
}

export function documentDefaultsFromStyles(stylesXml: string | undefined, theme: ThemeFonts = {}): WordDocumentDefaults {
  if (!stylesXml) return BUILT_IN;
  const docDefaults = inner(stylesXml, "docDefaults") ?? "";
  let result = apply(
    BUILT_IN,
    inner(inner(docDefaults, "pPrDefault") ?? "", "pPr"),
    inner(inner(docDefaults, "rPrDefault") ?? "", "rPr"),
    theme,
  );
  const normal = /<w:style\b(?=[^>]*\bw:type="paragraph")(?=[^>]*\bw:default="1")[^>]*>([\s\S]*?)<\/w:style>/.exec(stylesXml)?.[1];
  if (normal) result = apply(result, inner(normal, "pPr"), inner(normal, "rPr"), theme);
  return result;
}

export async function readDocumentDefaults(pkg: DocxPackage, theme: ThemeFonts): Promise<WordDocumentDefaults> {
  const part = "word/styles.xml";
  return documentDefaultsFromStyles(pkg.hasPart(part) ? await pkg.text(part) : undefined, theme);
}

/**
 * The height of one line of a font, as a multiple of its size: what Word
 * calls "single" spacing (the font's ascent, descent and line gap). Browsers
 * can't multiply `line-height: normal`, so Word's multiples need this.
 */
const SINGLE_LINE: Record<string, number> = {
  calibri: 1.22,
  "calibri light": 1.22,
  carlito: 1.22,
  cambria: 1.172,
  caladea: 1.172,
  aptos: 1.2,
  "aptos display": 1.2,
  arial: 1.15,
  "times new roman": 1.15,
  "courier new": 1.133,
  georgia: 1.136,
  verdana: 1.215,
  tahoma: 1.207,
  "segoe ui": 1.33,
  consolas: 1.17,
  garamond: 1.12,
};

/** Word's line spacing for this font and size, as a unitless CSS line-height. */
export function cssLineHeight(line: WordLineSpacing, fontFamily: string | undefined, fontSizePt: number): number {
  const single = SINGLE_LINE[(fontFamily ?? "").toLowerCase()] ?? 1.2;
  const value =
    line.rule === "auto"
      ? line.multiple * single
      : line.rule === "exact"
        ? line.pt / fontSizePt
        : Math.max(line.pt / fontSizePt, single);
  return Math.round(value * 1000) / 1000;
}
