import { Node, mergeAttributes } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

/**
 * A block-level page break. It is content, not layout: the author decides where
 * a page ends, while page size/margins live in the document's PageLayout.
 *
 * It serializes through tiptap-markdown's HTML-node fallback, so the Markdown
 * snapshot contains `<div data-page-break="true"></div>` and round-trips.
 */
export const PageBreak = Node.create({
  name: "pageBreak",
  group: "block",
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      /**
       * Set when a new Word-style section starts here: its page setup
       * overrides ({ pageSize?, orientation?, margins? }, {} = same as before).
       */
      section: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const raw = element.getAttribute("data-section");
          if (raw == null) return null;
          try {
            return JSON.parse(raw || "{}");
          } catch {
            return {};
          }
        },
        renderHTML: (attributes: { section?: unknown }) =>
          attributes.section ? { "data-section": JSON.stringify(attributes.section) } : {},
      },
      /** A break imported from Word: its paragraph, written back unchanged. */
      xml: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [
      { tag: 'div[data-page-break]' },
      { tag: 'hr[data-page-break]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-page-break": "true",
        class: HTMLAttributes["data-section"] ? "page-break section-break" : "page-break",
      }),
    ];
  },

  addCommands() {
    return {
      setPageBreak:
        () =>
        ({ commands }) =>
          commands.insertContent({ type: this.name }),
      insertSectionBreak:
        () =>
        ({ state, tr, dispatch }) => {
          // Page canvas: a new sheet after the current one starts the section.
          const { $from } = state.selection;
          for (let depth = $from.depth; depth > 0; depth -= 1) {
            if ($from.node(depth).type.name === "page") {
              const after = $from.after(depth);
              if (dispatch) {
                const page = state.schema.nodes.page.create(
                  { section: {} },
                  state.schema.nodes.paragraph.create(),
                );
                tr.insert(after, page);
                tr.setSelection(TextSelection.near(tr.doc.resolve(after + 2)));
                tr.scrollIntoView();
              }
              return true;
            }
          }
          // Continuous canvas: a section-break node at the cursor.
          if (dispatch) {
            tr.replaceSelectionWith(state.schema.nodes.pageBreak.create({ section: {} }));
          }
          return true;
        },
    };
  },
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageBreak: {
      setPageBreak: () => ReturnType;
      /** Start a new section (own page setup and headers/footers) on a new page. */
      insertSectionBreak: () => ReturnType;
    };
  }
}
