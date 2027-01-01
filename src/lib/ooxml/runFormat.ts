import type { ThemeFonts } from "./theme";

/**
 * Character formatting the editor shows beyond bold/italic/colour, read from a
 * run's properties (`w:rPr` inner XML) and written back into them.
 */

/** Word's highlighter colours (w:highlight), as the editor's background colours. */
export const HIGHLIGHT_HEX: Record<string, string> = {
  yellow: "FFFF00",
  green: "00FF00",
  cyan: "00FFFF",
  magenta: "FF00FF",
  blue: "0000FF",
  red: "FF0000",
  darkBlue: "000080",
  darkCyan: "008080",
  darkGreen: "008000",
  darkMagenta: "800080",
  darkRed: "800000",
  darkYellow: "808000",
  darkGray: "808080",
  lightGray: "C0C0C0",
  black: "000000",
  white: "FFFFFF",
};

/**
 * A colour as Word writes it ("RRGGBB"), from what the editor holds: "#RRGGBB",
 * "#RGB", or the "rgb(…)" a browser turns it into when text is pasted.
 * undefined for anything else, see-through colours included.
 */
export function wordColor(value: string | null | undefined): string | undefined {
  const text = value?.trim() ?? "";
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text)?.[1];
  if (hex) return (hex.length === 3 ? hex.replace(/./g, "$&$&") : hex).toUpperCase();
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i.exec(text);
  if (!rgb || (rgb[4] !== undefined && Number(rgb[4]) < (rgb[5] ? 100 : 1))) return undefined;
  return [rgb[1], rgb[2], rgb[3]]
    .map((part) => Math.min(255, Number(part)).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

export type VerticalAlign = "super" | "sub";

export interface RunFormat {
  underline: boolean;
  strike: boolean;
  /** Highlight or shading, as "#RRGGBB". */
  background?: string;
  verticalAlign?: VerticalAlign;
}

const OFF = /\bw:val="(0|false|off)"/;

/** The element `name` among the run properties, if present. */
function element(rPrXml: string, name: string): string | undefined {
  return new RegExp(`<w:${name}(?=[\\s/>])[^>]*>`).exec(rPrXml)?.[0];
}

function on(rPrXml: string, name: string): boolean {
  const tag = element(rPrXml, name);
  return !!tag && !OFF.test(tag);
}

export function runFormatOf(rPrXml: string | undefined): RunFormat {
  const xml = rPrXml ?? "";
  const u = element(xml, "u");
  const highlight = /\bw:val="([A-Za-z]+)"/.exec(element(xml, "highlight") ?? "")?.[1];
  const shd = element(xml, "shd");
  const fill = /\bw:fill="([0-9A-Fa-f]{6})"/.exec(shd ?? "")?.[1];
  const background = highlight && HIGHLIGHT_HEX[highlight]
    ? HIGHLIGHT_HEX[highlight]
    : fill && !/\bw:val="nil"/.test(shd ?? "")
      ? fill.toUpperCase()
      : undefined;
  const vertAlign = /\bw:val="(superscript|subscript)"/.exec(element(xml, "vertAlign") ?? "")?.[1];
  return {
    underline: !!u && !/\bw:val="none"/.test(u),
    strike: on(xml, "strike") || on(xml, "dstrike"),
    ...(background ? { background: `#${background}` } : {}),
    ...(vertAlign ? { verticalAlign: vertAlign === "superscript" ? "super" : "sub" } : {}),
  };
}

const unescape = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * The font the run sets for Latin text, if it sets one: its ascii font (or
 * hAnsi), where a theme reference wins over a name as in Word. A run that
 * sets only an East Asian or complex-script font sets none here.
 */
export function runFont(rPrXml: string | undefined, theme: ThemeFonts = {}): string | undefined {
  const tag = element(rPrXml ?? "", "rFonts");
  if (!tag) return undefined;
  const attr = (name: string) => new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1];
  for (const slot of ["ascii", "hAnsi"]) {
    const themed = attr(`${slot}Theme`);
    if (themed) {
      const font = /^major/.test(themed) ? theme.major : /^minor/.test(themed) ? theme.minor : undefined;
      if (font) return font;
      continue;
    }
    const name = attr(slot);
    if (name) return unescape(name);
  }
  return undefined;
}

/** The run's font size in half-points (w:sz), if it sets one. */
export function runHalfPoints(rPrXml: string | undefined): number | undefined {
  const value = Number(/\bw:val="(\d+)"/.exec(element(rPrXml ?? "", "sz") ?? "")?.[1]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A background colour as Word writes it: a highlighter colour when it is one, else shading. */
export function backgroundXml(hex: string): string {
  const value = hex.replace(/^#/, "").toUpperCase();
  const name = Object.entries(HIGHLIGHT_HEX).find(([, color]) => color === value)?.[0];
  return name
    ? `<w:highlight w:val="${name}"/>`
    : `<w:shd w:val="clear" w:color="auto" w:fill="${value}"/>`;
}

export function verticalAlignXml(value: VerticalAlign): string {
  return `<w:vertAlign w:val="${value === "super" ? "superscript" : "subscript"}"/>`;
}
