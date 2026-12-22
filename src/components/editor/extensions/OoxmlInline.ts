import { Node, mergeAttributes } from "@tiptap/core";

/**
 * An inline piece of a Word paragraph the editor keeps as Word wrote it: a
 * footnote or endnote reference (Word's superscript number, the note's text
 * on hover) or a page or column break inside a line of text (a marked line).
 * Its raw XML goes back into the file unchanged.
 */
export const OoxmlInline = Node.create({
  name: "ooxmlInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      xml: { default: "", rendered: false },
      kind: { default: "object", rendered: false },
      noteId: { default: null, rendered: false },
      /** The number Word shows (1, 2 … for footnotes; i, ii … for endnotes). */
      mark: { default: "", rendered: false },
      /** The note's own text. */
      note: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [{ tag: "sup[data-ooxml-inline]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const { kind, mark, note } = node.attrs as { kind: string; mark: string; note: string | null };
    if (kind === "pageBreak" || kind === "columnBreak") {
      // Word breaks the page (or column) here; the text after it goes on.
      return [
        "span",
        mergeAttributes(HTMLAttributes, {
          "data-ooxml-inline": "true",
          "data-break": kind === "pageBreak" ? "page" : "column",
          class: "ooxml-break",
          title: kind === "pageBreak" ? "Page break" : "Column break",
        }),
      ];
    }
    const what = kind === "endnote" ? "Endnote" : kind === "footnote" ? "Footnote" : "Word content";
    return [
      "sup",
      mergeAttributes(HTMLAttributes, {
        "data-ooxml-inline": "true",
        class: "ooxml-note-ref",
        title: note ? `${what} ${mark}: ${note}` : what,
      }),
      mark || "*",
    ];
  },

  renderText({ node }) {
    if (node.attrs.kind === "pageBreak" || node.attrs.kind === "columnBreak") return "\n";
    return node.attrs.mark ? `[${node.attrs.mark}]` : "";
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: { write(text: string): void }, node: { attrs?: { mark?: string } }) {
          // A note number: digits or roman numerals only, never markup.
          const mark = String(node.attrs?.mark ?? "").replace(/[^0-9a-z]/gi, "");
          if (mark) state.write(`<sup>${mark}</sup>`);
        },
      },
    };
  },
});
