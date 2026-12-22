import { Node, mergeAttributes } from "@tiptap/core";

/**
 * An inline piece of a Word paragraph the editor keeps as Word wrote it: a
 * footnote or endnote reference. It shows as Word's superscript number, with
 * the note's text on hover; its raw XML goes back into the file unchanged.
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
