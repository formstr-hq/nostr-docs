import type { OoxmlTable } from "./body";
import { cssLineHeight, type WordLineSpacing } from "./styles";

/**
 * How Word draws a table: its column widths, cell padding, borders, fills
 * and the text formatting its table style gives regions of it (header row,
 * first column, banded rows, …). Drawn only: saving keeps the table's XML.
 */
export interface WordTableLook {
  /** Grid column widths in px. */
  columnsPx: number[];
  table: {
    /** Cell padding, top right bottom left, in pt. */
    padPt: [number, number, number, number];
    align?: "center" | "right";
    /** What the table style sets on the paragraphs in it. */
    cellBeforePt?: number;
    cellAfterPt?: number;
    cellLine?: number;
  };
  rows: { heightPt?: number; cells: WordCellLook[] }[];
}

export interface WordCellLook {
  /** "#RRGGBB" */
  fill?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  /** CSS borders; a side left out has no border in Word. */
  borders?: { top?: string; right?: string; bottom?: string; left?: string };
  valign?: "middle" | "bottom";
}

type Side = "top" | "left" | "bottom" | "right" | "insideH" | "insideV";
type Borders = Partial<Record<Side, string>>;

interface Format {
  fill?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  borders: Borders;
}

interface TableStyle {
  basedOn?: string;
  tblPr?: string;
  pPr?: string;
  rPr?: string;
  tcPr?: string;
  conditional: Map<string, { rPr?: string; tcPr?: string }>;
}

const attr = (tag: string | undefined, name: string) =>
  tag ? new RegExp(`\\bw:${name}="([^"]*)"`).exec(tag)?.[1] : undefined;

const inner = (xml: string | undefined, name: string) =>
  xml ? new RegExp(`<w:${name}(?:\\s[^>]*)?>([\\s\\S]*?)</w:${name}>`).exec(xml)?.[1] : undefined;

const tag = (xml: string | undefined, name: string) =>
  xml ? new RegExp(`<w:${name}(?=[\\s/>])[^>]*>`).exec(xml)?.[0] : undefined;

const onOff = (xml: string | undefined, name: string): boolean | undefined => {
  const found = tag(xml, name);
  return found ? !/\bw:val="(0|false|off)"/.test(found) : undefined;
};

const hex = (value: string | undefined) =>
  value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toUpperCase()}` : undefined;

const BORDER_STYLE: Record<string, string> = {
  single: "solid",
  thick: "solid",
  double: "double",
  dotted: "dotted",
  dashed: "dashed",
  dashSmallGap: "dashed",
  dotDash: "dashed",
  dotDotDash: "dotted",
};

/** A Word border element as CSS; "none" for nil/none. */
function borderCss(element: string): string {
  const value = attr(element, "val") ?? "single";
  if (value === "nil" || value === "none") return "none";
  const width = Math.max(0.25, Number(attr(element, "sz") ?? 4) / 8);
  const style = BORDER_STYLE[value] ?? "solid";
  const color = hex(attr(element, "color")) ?? "#000000";
  return `${style === "double" ? Math.max(width * 3, 1.5) : width}pt ${style} ${color}`;
}

/** The sides a w:tblBorders / w:tcBorders sets (start/end as left/right). */
function bordersOf(xml: string | undefined): Borders {
  const out: Borders = {};
  if (!xml) return out;
  for (const match of xml.matchAll(/<w:(top|left|start|bottom|right|end|insideH|insideV)\b[^>]*\/?>/g)) {
    const side = (match[1] === "start" ? "left" : match[1] === "end" ? "right" : match[1]) as Side;
    out[side] = borderCss(match[0]);
  }
  return out;
}

function fillOf(tcPr: string | undefined): string | undefined {
  return hex(attr(tag(tcPr, "shd"), "fill"));
}

function formatOf(rPr: string | undefined, tcPr: string | undefined): Format {
  return {
    fill: fillOf(tcPr),
    color: hex(attr(tag(rPr, "color"), "val")),
    bold: onOff(rPr, "b"),
    italic: onOff(rPr, "i"),
    borders: bordersOf(inner(tcPr, "tcBorders")),
  };
}

export function tableStylesFromXml(stylesXml: string | undefined): { styles: Map<string, TableStyle>; defaultId?: string } {
  const styles = new Map<string, TableStyle>();
  let defaultId: string | undefined;
  if (!stylesXml) return { styles };
  for (const match of stylesXml.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    if (attr(match[1], "type") !== "table") continue;
    const id = attr(match[1], "styleId");
    if (!id) continue;
    if (attr(match[1], "default") === "1") defaultId = id;
    const body = match[2];
    const conditional = new Map<string, { rPr?: string; tcPr?: string }>();
    for (const part of body.matchAll(/<w:tblStylePr\b([^>]*)>([\s\S]*?)<\/w:tblStylePr>/g)) {
      const type = attr(part[1], "type");
      if (type) conditional.set(type, { rPr: inner(part[2], "rPr"), tcPr: inner(part[2], "tcPr") });
    }
    const own = body.replace(/<w:tblStylePr\b[\s\S]*?<\/w:tblStylePr>/g, "");
    styles.set(id, {
      basedOn: attr(tag(own, "basedOn"), "val"),
      tblPr: inner(own, "tblPr"),
      pPr: inner(own, "pPr"),
      rPr: inner(own, "rPr"),
      tcPr: inner(own, "tcPr"),
      conditional,
    });
  }
  return { styles, defaultId };
}

/** A style and what it is based on, base first. */
function chainOf(styles: Map<string, TableStyle>, id: string | undefined): TableStyle[] {
  const chain: TableStyle[] = [];
  const seen = new Set<string>();
  for (let current = id; current && !seen.has(current); ) {
    const style = styles.get(current);
    if (!style) break;
    seen.add(current);
    chain.unshift(style);
    current = style.basedOn;
  }
  return chain;
}

const merge = (base: Format, top: Format): Format => ({
  fill: top.fill ?? base.fill,
  color: top.color ?? base.color,
  bold: top.bold ?? base.bold,
  italic: top.italic ?? base.italic,
  borders: { ...base.borders, ...top.borders },
});

const EMPTY: Format = { borders: {} };

/** Which conditional formats a table turns on (w:tblLook). */
function lookOf(tblPr: string | undefined) {
  const look = tag(tblPr, "tblLook");
  const bits = parseInt(attr(look, "val") ?? "", 16);
  const flag = (name: string, bit: number, fallback: boolean) => {
    const value = attr(look, name);
    if (value != null) return value === "1" || value === "true" || value === "on";
    return Number.isFinite(bits) ? (bits & bit) !== 0 : fallback;
  };
  return {
    firstRow: flag("firstRow", 0x20, true),
    lastRow: flag("lastRow", 0x40, false),
    firstColumn: flag("firstColumn", 0x80, true),
    lastColumn: flag("lastColumn", 0x100, false),
    hBand: !flag("noHBand", 0x200, false),
    vBand: !flag("noVBand", 0x400, true),
  };
}

const twipsPt = (element: string | undefined) => {
  const value = Number(attr(element, "w"));
  const type = attr(element, "type") ?? "dxa";
  return type === "dxa" && Number.isFinite(value) ? value / 20 : undefined;
};

/**
 * The look of one table, given the document's table styles and the font a
 * plain paragraph is drawn in (for the table style's line spacing).
 */
export function tableLook(
  table: OoxmlTable,
  tableStyles: ReturnType<typeof tableStylesFromXml>,
  bodyFont: { fontFamily?: string; fontSizePt: number },
): WordTableLook {
  const styleId = attr(tag(table.tblPrXml, "tblStyle"), "val") ?? tableStyles.defaultId;
  const chain = chainOf(tableStyles.styles, styleId);

  // Table properties: the style chain, then the table's own.
  let tableBorders: Borders = {};
  const pad: [number, number, number, number] = [0, 5.4, 0, 5.4];
  let rowBand = 1;
  let colBand = 1;
  const applyTblPr = (tblPr: string | undefined) => {
    tableBorders = { ...tableBorders, ...bordersOf(inner(tblPr, "tblBorders")) };
    const margins = inner(tblPr, "tblCellMar");
    for (const [index, names] of [["top"], ["right", "end"], ["bottom"], ["left", "start"]].entries()) {
      for (const name of names) {
        const value = twipsPt(tag(margins, name));
        if (value != null) pad[index] = value;
      }
    }
    rowBand = Number(attr(tag(tblPr, "tblStyleRowBandSize"), "val")) || rowBand;
    colBand = Number(attr(tag(tblPr, "tblStyleColBandSize"), "val")) || colBand;
  };
  let whole = EMPTY;
  const conditional = new Map<string, Format>();
  let paragraph: { before?: number; after?: number; line?: WordLineSpacing } = {};
  for (const style of chain) {
    applyTblPr(style.tblPr);
    whole = merge(whole, formatOf(style.rPr, style.tcPr));
    for (const [type, part] of style.conditional) {
      conditional.set(type, merge(conditional.get(type) ?? EMPTY, formatOf(part.rPr, part.tcPr)));
    }
    const spacing = tag(style.pPr, "spacing");
    if (spacing) {
      const pt = (name: string) => (attr(spacing, name) != null ? Number(attr(spacing, name)) / 20 : undefined);
      const line = Number(attr(spacing, "line"));
      const rule = attr(spacing, "lineRule") ?? "auto";
      paragraph = {
        before: pt("before") ?? paragraph.before,
        after: pt("after") ?? paragraph.after,
        line:
          Number.isFinite(line) && line > 0
            ? rule === "exact" || rule === "atLeast"
              ? { rule, pt: line / 20 }
              : { rule: "auto", multiple: line / 240 }
            : paragraph.line,
      };
    }
  }
  applyTblPr(table.tblPrXml);
  const look = lookOf(table.tblPrXml);
  const jc = attr(tag(table.tblPrXml, "jc"), "val");

  const columnsPx = [...(table.tblGridXml ?? "").matchAll(/<w:gridCol\b[^>]*>/g)].map(
    (match) => Math.round((Number(attr(match[0], "w")) || 0) / 15),
  );
  const columnCount = Math.max(
    columnsPx.length,
    ...table.rows.map((row) => row.cells.reduce((sum, cell) => sum + (cell.colspan ?? 1), 0)),
  );
  const lastRow = table.rows.length - 1;

  const rows = table.rows.map((row, r) => {
    const height = tag(row.trPrXml, "trHeight");
    const heightPt = height && attr(height, "hRule") !== "auto" ? Number(attr(height, "val")) / 20 : undefined;
    let column = 0;
    const cells = row.cells.map((cell) => {
      const first = column;
      const last = column + (cell.colspan ?? 1) - 1;
      column = last + 1;
      const isFirstRow = look.firstRow && r === 0;
      const isLastRow = look.lastRow && r === lastRow && lastRow > 0;
      const isFirstCol = look.firstColumn && first === 0;
      const isLastCol = look.lastColumn && last === columnCount - 1;
      // Regions, lowest precedence first, each with its bounds for borders.
      const regions: { type: string; rows: [number, number]; cols: [number, number] }[] = [
        { type: "", rows: [0, lastRow], cols: [0, columnCount - 1] },
      ];
      if (look.vBand && !isFirstCol && !isLastCol) {
        const index = Math.floor((first - (look.firstColumn ? 1 : 0)) / colBand);
        regions.push({ type: index % 2 === 0 ? "band1Vert" : "band2Vert", rows: [0, lastRow], cols: [first, last] });
      }
      if (look.hBand && !isFirstRow && !isLastRow) {
        const index = Math.floor((r - (look.firstRow ? 1 : 0)) / rowBand);
        regions.push({ type: index % 2 === 0 ? "band1Horz" : "band2Horz", rows: [r, r], cols: [0, columnCount - 1] });
      }
      if (isFirstCol) regions.push({ type: "firstCol", rows: [0, lastRow], cols: [0, 0] });
      if (isLastCol) regions.push({ type: "lastCol", rows: [0, lastRow], cols: [columnCount - 1, columnCount - 1] });
      if (isFirstRow) regions.push({ type: "firstRow", rows: [0, 0], cols: [0, columnCount - 1] });
      if (isLastRow) regions.push({ type: "lastRow", rows: [lastRow, lastRow], cols: [0, columnCount - 1] });
      if (isFirstRow && isFirstCol) regions.push({ type: "nwCell", rows: [0, 0], cols: [0, 0] });
      if (isFirstRow && isLastCol) regions.push({ type: "neCell", rows: [0, 0], cols: [columnCount - 1, columnCount - 1] });
      if (isLastRow && isFirstCol) regions.push({ type: "swCell", rows: [lastRow, lastRow], cols: [0, 0] });
      if (isLastRow && isLastCol) regions.push({ type: "seCell", rows: [lastRow, lastRow], cols: [columnCount - 1, columnCount - 1] });

      let format: Format = EMPTY;
      const sides: Record<"top" | "right" | "bottom" | "left", string | undefined> = {
        top: undefined,
        right: undefined,
        bottom: undefined,
        left: undefined,
      };
      const placeBorders = (borders: Borders, rowsOf: [number, number], colsOf: [number, number]) => {
        const pick = (edge: boolean, outer: Side, innerSide: Side) => (edge ? borders[outer] : borders[innerSide]);
        sides.top = pick(r === rowsOf[0], "top", "insideH") ?? sides.top;
        sides.bottom = pick(r === rowsOf[1], "bottom", "insideH") ?? sides.bottom;
        sides.left = pick(first === colsOf[0], "left", "insideV") ?? sides.left;
        sides.right = pick(last === colsOf[1], "right", "insideV") ?? sides.right;
      };
      placeBorders(tableBorders, [0, lastRow], [0, columnCount - 1]);
      for (const region of regions) {
        const part = region.type ? conditional.get(region.type) : whole;
        if (!part) continue;
        format = merge(format, part);
        placeBorders(part.borders, region.rows, region.cols);
      }
      // The cell's own properties win.
      const own = formatOf(undefined, cell.tcPrXml);
      if (own.fill) format = { ...format, fill: own.fill };
      for (const side of ["top", "right", "bottom", "left"] as const) {
        if (own.borders[side]) sides[side] = own.borders[side];
      }
      const vAlign = attr(tag(cell.tcPrXml, "vAlign"), "val");
      const borders = Object.fromEntries(
        Object.entries(sides).filter((entry): entry is [string, string] => !!entry[1] && entry[1] !== "none"),
      );
      const result: WordCellLook = {
        ...(format.fill ? { fill: format.fill } : {}),
        ...(format.color ? { color: format.color } : {}),
        ...(format.bold !== undefined ? { bold: format.bold } : {}),
        ...(format.italic !== undefined ? { italic: format.italic } : {}),
        ...(Object.keys(borders).length > 0 ? { borders } : {}),
        ...(vAlign === "center" ? { valign: "middle" as const } : vAlign === "bottom" ? { valign: "bottom" as const } : {}),
      };
      return result;
    });
    return { ...(heightPt && Number.isFinite(heightPt) ? { heightPt } : {}), cells };
  });

  return {
    columnsPx,
    table: {
      padPt: pad,
      ...(jc === "center" ? { align: "center" as const } : jc === "right" || jc === "end" ? { align: "right" as const } : {}),
      ...(paragraph.before != null ? { cellBeforePt: paragraph.before } : {}),
      ...(paragraph.after != null ? { cellAfterPt: paragraph.after } : {}),
      ...(paragraph.line ? { cellLine: cssLineHeight(paragraph.line, bodyFont.fontFamily, bodyFont.fontSizePt) } : {}),
    },
    rows,
  };
}
