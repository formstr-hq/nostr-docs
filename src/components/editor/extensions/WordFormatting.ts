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

/**
 * Document-level facts about a page imported from Word, kept with its
 * content: `ooxmlMarks` is the version of the formatting it shows as marks
 * (see OOXML_MARKS_VERSION), so saving back knows which properties it owns.
 */
export const OoxmlDocAttrs = Extension.create({
  name: "ooxmlDocAttrs",

  addGlobalAttributes() {
    return [
      {
        types: ["doc"],
        attributes: {
          ooxmlMarks: { default: null, rendered: false },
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
