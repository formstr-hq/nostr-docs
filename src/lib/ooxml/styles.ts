import type { DocxPackage } from "./package";
import { runFont, runHalfPoints } from "./runFormat";
import type { ThemeFonts } from "./theme";
import { FLOW_RULES, type FlowRule, type ParagraphFlow } from "../pageFlow";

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

/**
 * How a paragraph style looks: what its chain (basedOn, from the document
 * defaults up) sets, resolved to values the editor can draw.
 */
export interface WordStyleLook {
  fontFamily?: string;
  fontSizePt: number;
  bold: boolean;
  /** A weight chosen in Page setup, finer than Word's bold or not. */
  fontWeight?: number;
  italic: boolean;
  caps: boolean;
  /** "#RRGGBB"; absent for Word's automatic colour. */
  color?: string;
  spaceBeforePt: number;
  spaceAfterPt: number;
  /** Unitless CSS line height for the style's font. */
  lineHeight: number;
  align?: "left" | "center" | "right" | "justify";
  letterSpacingPt?: number;
  /** No space between paragraphs of this same style (w:contextualSpacing). */
  contextual: boolean;
}

const onOff = (xml: string | undefined, name: string): boolean | undefined => {
  const tag = xml ? new RegExp(`<w:${name}(?=[\\s/>])[^>]*>`).exec(xml)?.[0] : undefined;
  if (!tag) return undefined;
  return !/\bw:val="(0|false|off)"/.test(tag);
};

/** Where Word lets a paragraph's page break fall (w:keepNext and the rest). */
export interface WordBreakRules {
  keepNext?: boolean;
  keepLines?: boolean;
  pageBreakBefore?: boolean;
  widowControl?: boolean;
}

const BREAK_RULES = ["keepNext", "keepLines", "pageBreakBefore", "widowControl"] as const;

/** Word's name for each of the editor's page-break settings (lib/pageFlow). */
export const WORD_FLOW: Record<FlowRule, keyof WordBreakRules> = {
  keepWithNext: "keepNext",
  keepLinesTogether: "keepLines",
  pageBreakBefore: "pageBreakBefore",
  widowControl: "widowControl",
};

/**
 * What Word does with a paragraph: its own pPr's rules over its style's, and
 * Word's defaults for the rest (widow control on, the others off).
 */
export function wordFlow(style: WordBreakRules, own: WordBreakRules = {}): ParagraphFlow {
  const flow = {} as ParagraphFlow;
  for (const rule of FLOW_RULES) {
    const name = WORD_FLOW[rule];
    flow[rule] = own[name] ?? style[name] ?? name === "widowControl";
  }
  return flow;
}

/** A paragraph style's break rules; a style Word doesn't know draws as the default one. */
export function styleBreaksOf(rules: Record<string, WordBreakRules> | undefined, styleId: string | undefined): WordBreakRules {
  return rules?.[styleId ?? ""] ?? rules?.[""] ?? {};
}

/** Break rules a pPr states itself (a tracked change's old pPr left out). */
export function pPrBreakRules(pPr: string | undefined): WordBreakRules {
  const own = (pPr ?? "").replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/g, "");
  const rules: WordBreakRules = {};
  for (const name of BREAK_RULES) {
    const value = onOff(own, name);
    if (value !== undefined) rules[name] = value;
  }
  return rules;
}

/**
 * The break rules of each paragraph style, through its basedOn chain from the
 * document defaults; "" is the default paragraph style (a paragraph with none).
 */
export function styleBreakRules(stylesXml: string | undefined, ids: Iterable<string>): Record<string, WordBreakRules> {
  const result: Record<string, WordBreakRules> = {};
  if (!stylesXml) return result;
  const basePPr = inner(inner(inner(stylesXml, "docDefaults") ?? "", "pPrDefault") ?? "", "pPr");
  const styles = new Map<string, { basedOn?: string; pPr?: string }>();
  let defaultId: string | undefined;
  for (const match of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = attr(match[1], "styleId");
    if (!id || attr(match[1], "type") !== "paragraph") continue;
    if (/\bw:default="(1|true|on)"/.test(match[1])) defaultId = id;
    styles.set(id, { basedOn: attr(/<w:basedOn\b[^>]*>/.exec(match[2])?.[0], "val"), pPr: inner(match[2], "pPr") });
  }
  for (const id of ["", ...ids]) {
    const chain: (string | undefined)[] = [];
    const seen = new Set<string>();
    for (let current: string | undefined = id || defaultId; current && !seen.has(current); ) {
      const style = styles.get(current);
      if (!style) break;
      seen.add(current);
      chain.unshift(style.pPr);
      current = style.basedOn;
    }
    result[id] = Object.assign({}, pPrBreakRules(basePPr), ...chain.map(pPrBreakRules));
  }
  return result;
}

/** The look of each named paragraph style, resolved through its basedOn chain. */
export function styleLooks(
  stylesXml: string | undefined,
  theme: ThemeFonts,
  ids: Iterable<string>,
): Record<string, WordStyleLook> {
  const looks: Record<string, WordStyleLook> = {};
  if (!stylesXml) return looks;
  const docDefaults = inner(stylesXml, "docDefaults") ?? "";
  const basePPr = inner(inner(docDefaults, "pPrDefault") ?? "", "pPr");
  const baseRPr = inner(inner(docDefaults, "rPrDefault") ?? "", "rPr");
  const styles = new Map<string, { basedOn?: string; pPr?: string; rPr?: string; type?: string }>();
  for (const match of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = attr(match[1], "styleId");
    if (!id) continue;
    styles.set(id, {
      type: attr(match[1], "type"),
      basedOn: attr(/<w:basedOn\b[^>]*>/.exec(match[2])?.[0], "val"),
      pPr: inner(match[2], "pPr"),
      rPr: inner(match[2], "rPr"),
    });
  }
  for (const id of ids) {
    // The style and what it is based on, base first (a cycle stops the walk).
    const chain: { pPr?: string; rPr?: string }[] = [];
    const seen = new Set<string>();
    for (let current: string | undefined = id; current && !seen.has(current); ) {
      const style = styles.get(current);
      if (!style) break;
      seen.add(current);
      chain.unshift(style);
      current = style.basedOn;
    }
    if (chain.length === 0 || styles.get(id)?.type !== "paragraph") continue;
    const layers = [{ pPr: basePPr, rPr: baseRPr }, ...chain];
    let base = BUILT_IN;
    let bold = false;
    let italic = false;
    let caps = false;
    let color: string | undefined;
    let align: WordStyleLook["align"];
    let letterSpacingPt: number | undefined;
    let contextual = false;
    for (const layer of layers) {
      base = apply(base, layer.pPr, layer.rPr, theme);
      bold = onOff(layer.rPr, "b") ?? bold;
      italic = onOff(layer.rPr, "i") ?? italic;
      caps = onOff(layer.rPr, "caps") ?? caps;
      contextual = onOff(layer.pPr, "contextualSpacing") ?? contextual;
      const colorTag = layer.rPr ? /<w:color\b[^>]*>/.exec(layer.rPr)?.[0] : undefined;
      const value = attr(colorTag, "val");
      if (value === "auto") color = undefined;
      else if (value && /^[0-9a-f]{6}$/i.test(value)) color = `#${value.toUpperCase()}`;
      const jc = attr(layer.pPr ? /<w:jc\b[^>]*>/.exec(layer.pPr)?.[0] : undefined, "val");
      if (jc) align = jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : jc === "both" || jc === "distribute" ? "justify" : "left";
      const spacing = Number(attr(layer.rPr ? /<w:spacing\b[^>]*>/.exec(layer.rPr)?.[0] : undefined, "val"));
      if (Number.isFinite(spacing)) letterSpacingPt = spacing / 20;
    }
    looks[id] = {
      ...(base.fontFamily ? { fontFamily: base.fontFamily } : {}),
      fontSizePt: base.fontSizePt,
      bold,
      italic,
      caps,
      ...(color ? { color } : {}),
      spaceBeforePt: base.spaceBeforePt,
      spaceAfterPt: base.spaceAfterPt,
      lineHeight: cssLineHeight(base.line, base.fontFamily, base.fontSizePt),
      ...(align ? { align } : {}),
      ...(letterSpacingPt ? { letterSpacingPt } : {}),
      contextual,
    };
  }
  return looks;
}

export async function readStyleLooks(pkg: DocxPackage, theme: ThemeFonts, ids: Iterable<string>) {
  const part = "word/styles.xml";
  return styleLooks(pkg.hasPart(part) ? await pkg.text(part) : undefined, theme, ids);
}

/** What a character style (w:rStyle) sets; only what it states. */
export interface WordCharLook {
  fontFamily?: string;
  fontSizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  caps?: boolean;
  /** "#RRGGBB" */
  color?: string;
  verticalAlign?: "super" | "sub";
}

/** The look of each named character style, resolved through its basedOn chain. */
export function charStyleLooks(
  stylesXml: string | undefined,
  theme: ThemeFonts,
  ids: Iterable<string>,
): Record<string, WordCharLook> {
  const looks: Record<string, WordCharLook> = {};
  if (!stylesXml) return looks;
  const styles = new Map<string, { basedOn?: string; rPr?: string; type?: string }>();
  for (const match of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    const id = attr(match[1], "styleId");
    if (!id) continue;
    styles.set(id, {
      type: attr(match[1], "type"),
      basedOn: attr(/<w:basedOn\b[^>]*>/.exec(match[2])?.[0], "val"),
      rPr: inner(match[2], "rPr"),
    });
  }
  for (const id of ids) {
    if (styles.get(id)?.type !== "character") continue;
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let current: string | undefined = id; current && !seen.has(current); ) {
      const style = styles.get(current);
      if (!style) break;
      seen.add(current);
      chain.unshift(style.rPr ?? "");
      current = style.basedOn;
    }
    const look: WordCharLook = {};
    for (const rPr of chain) {
      const font = runFont(rPr, theme);
      if (font) look.fontFamily = font;
      const half = runHalfPoints(rPr);
      if (half) look.fontSizePt = half / 2;
      for (const [name, key] of [["b", "bold"], ["i", "italic"], ["strike", "strike"], ["caps", "caps"]] as const) {
        const value = onOff(rPr, name);
        if (value !== undefined) look[key] = value;
      }
      const u = attr(/<w:u\b[^>]*>/.exec(rPr)?.[0], "val");
      if (/<w:u\b/.test(rPr)) look.underline = u !== "none";
      const color = attr(/<w:color\b[^>]*>/.exec(rPr)?.[0], "val");
      if (color && /^[0-9a-f]{6}$/i.test(color)) look.color = `#${color.toUpperCase()}`;
      const vert = attr(/<w:vertAlign\b[^>]*>/.exec(rPr)?.[0], "val");
      if (vert === "superscript") look.verticalAlign = "super";
      else if (vert === "subscript") look.verticalAlign = "sub";
    }
    looks[id] = look;
  }
  return looks;
}

export async function readCharStyleLooks(pkg: DocxPackage, theme: ThemeFonts, ids: Iterable<string>) {
  const part = "word/styles.xml";
  return charStyleLooks(pkg.hasPart(part) ? await pkg.text(part) : undefined, theme, ids);
}
