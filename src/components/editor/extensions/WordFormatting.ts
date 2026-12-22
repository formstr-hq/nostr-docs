import { Extension } from "@tiptap/core";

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
