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
  return new RegExp(`<w:${name}\\b[^>]*>`).exec(rPrXml)?.[0];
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
