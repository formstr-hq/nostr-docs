import type { WordCellLook, WordTableLook } from "../../../lib/ooxml/tables";
import { Extension } from "@tiptap/core";
import { FontFamily } from "@tiptap/extension-font-family";
import { FontSize } from "@tiptap/extension-text-style";
import { cssFontFamily } from "../../../lib/docLayout";

/**
 * Superscript and subscript, as an attribute of the text style (like colour),
 * so Word's w:vertAlign shows and round-trips without a mark of its own.
 */
export const VerticalAlign = Extension.create({
  name: "verticalAlign",

  addGlobalAttributes() {
    return [
      {
        types: ["textStyle"],
        attributes: {
          verticalAlign: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              const value = element.style.verticalAlign;
              return value === "super" || value === "sub" ? value : null;
            },
            renderHTML: (attributes: { verticalAlign?: string | null; fontSize?: string | null }) => {
              const { verticalAlign, fontSize } = attributes;
              if (verticalAlign !== "super" && verticalAlign !== "sub") return {};
              // Smaller and raised like Word's, without spacing its line: two
              // thirds of the text's own size where it has one (kept beside
              // it, for the size to be read back from).
              const own = /^[\d.]+\s*(pt|px)?$/i.test(fontSize ?? "") ? fontSize! : null;
              const size = own ? `${Number((parseFloat(own) * 0.67).toFixed(2))}${/px|pt/i.exec(own)?.[0] ?? "px"}` : "0.67em";
              return {
                style: `vertical-align: ${verticalAlign}; font-size: ${size}; line-height: 0`,
                ...(own ? { "data-font-size": own } : {}),
              };
            },
          },
        },
      },
    ];
  },
});

type WordLayout = {
  before?: number;
  after?: number;
  line?: number;
  firstLine?: number;
  /** An empty paragraph's mark: the font and size it is as tall as. */
  markPt?: number;
  markFont?: string;
};

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const css = (value: unknown) => (typeof value === "string" && /^[\w.#\s-]{1,60}$/.test(value) ? value : undefined);

/** How Word draws a table: padding and the table style's paragraph spacing, as CSS variables the page reads. */
function tableStyle(look: Partial<WordTableLook["table"]> | null | undefined): string {
  if (!look || typeof look !== "object") return "";
  const pad = Array.isArray(look.padPt) && look.padPt.length === 4 && look.padPt.every((v) => num(v) != null) ? look.padPt : undefined;
  return [
    pad && `--word-cell-pad: ${pad.map((v) => `${v}pt`).join(" ")}`,
    num(look.cellBeforePt) != null && `--word-cell-before: ${look.cellBeforePt}pt`,
    num(look.cellAfterPt) != null && `--word-cell-after: ${look.cellAfterPt}pt`,
    num(look.cellLine) != null && `--word-cell-line: ${look.cellLine}`,
    look.align === "center" && "margin-left: auto; margin-right: auto",
    look.align === "right" && "margin-left: auto; margin-right: 0",
  ]
    .filter(Boolean)
    .join("; ");
}

/** A cell's fill, borders and the table style's text formatting for it. */
function cellStyle(look: Partial<WordCellLook> | null | undefined): string {
  if (!look || typeof look !== "object") return "";
  const borders = look.borders && typeof look.borders === "object" ? look.borders : {};
  return [
    css(look.fill)?.startsWith("#") && `background-color: ${look.fill}`,
    css(look.color)?.startsWith("#") && `color: ${look.color}`,
    look.bold === true && "font-weight: 700",
    look.bold === false && "font-weight: 400",
    look.italic === true && "font-style: italic",
    look.italic === false && "font-style: normal",
    ...(["top", "right", "bottom", "left"] as const).map((side) => css(borders[side]) && `border-${side}: ${borders[side]}`),
    (look.valign === "middle" || look.valign === "bottom") && `vertical-align: ${look.valign}`,
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * Document-level facts about a page imported from Word, kept with its
 * content: `ooxmlVersion` is how the import read it (see OOXML_IMPORT_VERSION),
 * so saving back reads the source the same way and knows what it owns.
 */
export const OoxmlDocAttrs = Extension.create({
  name: "ooxmlDocAttrs",

  addGlobalAttributes() {
    return [
      {
        types: ["doc"],
        attributes: {
          ooxmlVersion: { default: null, rendered: false },
        },
      },
      {
        // The Word paragraph style a paragraph is drawn in; the page's layout
        // holds each style's look. Enter keeps it, as Word keeps a body style.
        types: ["textStyle"],
        attributes: {
          // A run's Word character style (Hyperlink, Strong, …), drawn from the page's looks.
          wordStyle: {
            default: null,
            parseHTML: (element: HTMLElement) => element.getAttribute("data-word-char"),
            renderHTML: (attributes: { wordStyle?: string | null }) =>
              attributes.wordStyle ? { "data-word-char": attributes.wordStyle } : {},
          },
        },
      },
      {
        types: ["table"],
        attributes: {
          wordTable: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (attributes: { wordTable?: WordTableLook["table"] | null }) => {
              if (!attributes.wordTable) return {};
              const style = tableStyle(attributes.wordTable);
              return { "data-word-table": "", ...(style ? { style } : {}) };
            },
          },
        },
      },
      {
        types: ["tableRow"],
        attributes: {
          wordRow: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (attributes: { wordRow?: { heightPt?: number } | null }) => {
              const height = num(attributes.wordRow?.heightPt);
              return height ? { style: `height: ${height}pt` } : {};
            },
          },
        },
      },
      {
        types: ["tableCell", "tableHeader"],
        attributes: {
          wordCell: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (attributes: { wordCell?: WordCellLook | null }) => {
              const style = cellStyle(attributes.wordCell);
              return style ? { style } : {};
            },
          },
        },
      },
      {
        // What a Word paragraph sets on itself beyond its style (pt; line as a
        // CSS line height). Drawn only: saving keeps the paragraph's own XML.
        types: ["paragraph", "heading"],
        attributes: {
          wordLayout: {
            default: null,
            rendered: true,
            parseHTML: () => null,
            renderHTML: (attributes: { wordLayout?: WordLayout | null }) => {
              const layout = attributes.wordLayout;
              if (!layout || typeof layout !== "object") return {};
              const css = [
                Number.isFinite(layout.before) && `padding-top: ${layout.before}pt`,
                Number.isFinite(layout.after) && `padding-bottom: ${layout.after}pt`,
                Number.isFinite(layout.line) && `line-height: ${layout.line}`,
                Number.isFinite(layout.firstLine) && `text-indent: ${layout.firstLine}pt`,
                // Used only while the paragraph is empty (App.css): typed text
                // is saved without the mark's font, so it must not show in it.
                num(layout.markPt) && layout.markPt! > 0 && layout.markPt! <= 400 && `--word-mark-size: ${layout.markPt}pt`,
                typeof layout.markFont === "string" &&
                  /^[\w .-]{1,64}$/.test(layout.markFont) &&
                  `--word-mark-font: ${cssFontFamily(layout.markFont)}`,
              ].filter(Boolean);
              const mark = num(layout.markPt) !== undefined || typeof layout.markFont === "string";
              return css.length > 0 ? { style: css.join("; "), ...(mark ? { "data-word-mark": "" } : {}) } : {};
            },
          },
        },
      },
      {
        types: ["paragraph", "heading"],
        attributes: {
          wordStyle: {
            default: null,
            parseHTML: (element: HTMLElement) => element.getAttribute("data-word-style"),
            renderHTML: (attributes: { wordStyle?: string | null }) =>
              attributes.wordStyle ? { "data-word-style": attributes.wordStyle } : {},
          },
        },
      },
    ];
  },
});

/** The text style's size; super- and subscript are drawn smaller than the size they have. */
export const DocumentFontSize = FontSize.extend({
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              const size = element.style.fontSize || null;
              if (!/^(super|sub)$/.test(element.style.verticalAlign)) return size;
              // Drawn here, the size is beside the smaller one. Text from
              // another app has its own size, or one relative to the line's.
              return element.getAttribute("data-font-size") ?? (/^[\d.]+(pt|px)$/.test(size ?? "") ? size : null);
            },
            renderHTML: (attributes: { fontSize?: string | null }) =>
              attributes.fontSize ? { style: `font-size: ${attributes.fontSize}` } : {},
          },
        },
      },
    ];
  },
});

/**
 * The text style's font, drawn with stand-ins behind it (see cssFontFamily):
 * a Word font the browser lacks, such as Aptos, falls back to the UI font
 * rather than the browser's default serif. The stored value stays the one
 * font name, so the toolbar and saving to Word see what the document says.
 */
export const DocumentFontFamily = FontFamily.extend({
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontFamily: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              element.style.fontFamily.split(",")[0]?.trim().replace(/^["']|["']$/g, "") || null,
            renderHTML: (attributes: { fontFamily?: string | null }) =>
              attributes.fontFamily ? { style: `font-family: ${cssFontFamily(attributes.fontFamily)}` } : {},
          },
        },
      },
    ];
  },
});
