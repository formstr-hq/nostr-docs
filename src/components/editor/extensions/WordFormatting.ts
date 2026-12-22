import { Extension } from "@tiptap/core";
import { FontFamily } from "@tiptap/extension-font-family";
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
            renderHTML: (attributes: { verticalAlign?: string | null }) =>
              attributes.verticalAlign === "super" || attributes.verticalAlign === "sub"
                ? {
                    // Smaller and raised like Word's, without spacing its line.
                    style: `vertical-align: ${attributes.verticalAlign}; font-size: 0.67em; line-height: 0`,
                  }
                : {},
          },
        },
      },
    ];
  },
});

type WordLayout = { before?: number; after?: number; line?: number; firstLine?: number };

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
              ].filter(Boolean);
              return css.length > 0 ? { style: css.join("; ") } : {};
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
