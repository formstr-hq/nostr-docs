import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Node, mergeAttributes } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import { NodeRange } from "@tiptap/pm/model";
import { Plugin, TextSelection, type EditorState } from "@tiptap/pm/state";
import { DocumentPage } from "../DocumentPage";
import { HeaderFooterBand } from "../HeaderFooterBand";
import { fixedPageMargins, wordBandPlace, type PageLayout } from "../../../lib/docLayout";
import { pageSections, sectionLayout } from "../../../lib/sections";
import {
  gapSlot,
  repaginate,
  resizePageGaps,
  sheetGapCounts,
  sheetGaps,
  type PlacedGap,
} from "./Pagination";

type PageCanvasState = {
  layout: PageLayout;
  viewMode: "fixed" | "responsive";
};

export const PageCanvasContext = createContext<PageCanvasState | null>(null);

export function PageCanvasProvider({
  layout,
  viewMode,
  children,
}: PageCanvasState & { children: ReactNode }) {
  return (
    <PageCanvasContext.Provider value={{ layout, viewMode }}>
      {children}
    </PageCanvasContext.Provider>
  );
}

/**
 * This sheet's position: the numbers of the pages it runs over (a sheet's
 * text can fill several, see ./Pagination), its section and whether it starts
 * it, its section's settings chain (for the page setup) and its page gaps.
 */
function pagePlacement(state: EditorState, pos: number | undefined) {
  const starts: unknown[] = [];
  let index = 0;
  state.doc.forEach((child, offset) => {
    if (child.type.name !== "page") return;
    if (pos !== undefined && offset < pos) index += 1;
    starts.push(child.attrs.section ?? null);
  });
  // Every page each sheet runs over, in order: only a sheet's first can start a section.
  const gapCounts = sheetGapCounts(state);
  const pageStarts: unknown[] = [];
  let first = 0;
  (starts.length > 0 ? starts : [null]).forEach((start, sheet) => {
    if (sheet < index) first += 1 + (gapCounts[sheet] ?? 0);
    pageStarts.push(start);
    for (let extra = 0; extra < (gapCounts[sheet] ?? 0); extra += 1) pageStarts.push(null);
  });
  const { pages, setups, sectionPageCounts } = pageSections(pageStarts);
  const page = pages[Math.min(first, pages.length - 1)];
  const gaps = sheetGaps(state, index);
  return {
    ...page,
    lastPageIndex: page.pageIndex + gaps.length,
    setups,
    sectionPageCount: sectionPageCounts[page.sectionIndex],
    gaps,
  };
}

function nodePos(getPos: NodeViewProps["getPos"]): number | undefined {
  try {
    const value = getPos();
    return typeof value === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The footer ending one page and the header starting the next, drawn in their page gap. */
function PageGapBands({
  props,
  gap,
  layout,
  pageIndex,
  sectionIndex,
  firstInSection,
  sectionPageCount,
}: {
  props: NodeViewProps;
  gap: PlacedGap;
  layout: PageLayout;
  pageIndex: number;
  sectionIndex: number;
  firstInSection: boolean;
  sectionPageCount: number;
}) {
  const slot = gapSlot(props.editor.view, gap.key, gap.kind);
  const marginSx = fixedPageMargins(layout);
  const shared = { sectionIndex, sectionPageCount, marginSx, word: !!layout.word };
  return (
    <>
      {createPortal(
        <HeaderFooterBand
          band="footer"
          pageIndex={pageIndex}
          firstInSection={firstInSection}
          wordPlace={wordBandPlace(layout, "footer")}
          {...shared}
        />,
        slot.foot,
      )}
      {createPortal(
        <HeaderFooterBand
          band="header"
          pageIndex={pageIndex + 1}
          firstInSection={false}
          wordPlace={wordBandPlace(layout, "header")}
          {...shared}
        />,
        slot.head,
      )}
    </>
  );
}

function PageNodeView(props: NodeViewProps) {
  const canvas = useContext(PageCanvasContext);
  const placement = useEditorState({
    editor: props.editor,
    selector: ({ editor }) => pagePlacement(editor.state, nodePos(props.getPos)),
  });
  const view = props.editor.view;
  const fixed = canvas?.layout.canvasType === "page" && canvas.viewMode === "fixed";
  // A new page size or view mode changes where pages break; drawn bands
  // change how tall the gaps must be.
  useLayoutEffect(() => {
    repaginate(view);
  }, [view, fixed, canvas?.layout]);
  useLayoutEffect(() => {
    resizePageGaps(view);
  });
  if (!canvas || canvas.layout.canvasType !== "page") {
    return (
      <NodeViewWrapper className="page-section">
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  const layout = sectionLayout(canvas.layout, placement.setups, placement.sectionIndex);
  return (
    <NodeViewWrapper className="page-section">
      <DocumentPage
        layout={layout}
        viewMode={canvas.viewMode}
        pageIndex={placement.pageIndex}
        lastPageIndex={fixed ? placement.lastPageIndex : placement.pageIndex}
        sectionIndex={placement.sectionIndex}
        firstInSection={placement.firstInSection}
        sectionPageCount={placement.sectionPageCount}
      >
        <NodeViewContent />
      </DocumentPage>
      {fixed &&
        placement.gaps.map((gap, index) => (
          <PageGapBands
            key={`${gap.key}:${gap.kind}`}
            props={props}
            gap={gap}
            layout={layout}
            pageIndex={placement.pageIndex + index}
            sectionIndex={placement.sectionIndex}
            firstInSection={placement.firstInSection && index === 0}
            sectionPageCount={placement.sectionPageCount}
          />
        ))}
    </NodeViewWrapper>
  );
}

/** A real page sheet in the page canvas. */
export const Page = Node.create({
  name: "page",
  group: "block",
  content: "block+",
  isolating: true,
  selectable: false,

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
      /** The Word page break this sheet starts after, written back unchanged. */
      breakXml: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-page-sheet="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-page-sheet": "true",
        class: "page-section",
      }),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(PageNodeView, {
      // Header/footer bands have their own editors: the body editor must not
      // handle their clicks, keys or selection.
      stopEvent: ({ event }) =>
        !!(event.target as Element | null)?.closest?.("[data-header-footer]"),
    });
  },

  addProseMirrorPlugins() {
    const { type } = this;
    return [
      new Plugin({
        // Deleting everything (select all) takes the sheets away with the
        // text. A page stays a page: what is left goes back on a sheet.
        appendTransaction(transactions, before, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          // Content set by the app (the Notes canvas has no sheets) and edits
          // from other people, whose own editor puts the sheet back.
          if (transactions.some((tr) => tr.getMeta("preventUpdate") !== undefined || tr.getMeta("y-sync$"))) return null;
          const first = before.doc.children.find((node) => node.type === type);
          if (!first || state.doc.children.some((node) => node.type === type)) return null;
          const { doc } = state;
          const tr = state.tr.wrap(new NodeRange(doc.resolve(0), doc.resolve(doc.content.size), 0), [
            { type, attrs: { section: first.attrs.section } },
          ]);
          // The caret on the sheet: "everything" is no place to type in.
          if (!(state.selection instanceof TextSelection)) tr.setSelection(TextSelection.atStart(tr.doc));
          return tr;
        },
      }),
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize(
          state: {
            renderContent(node: unknown): void;
            write(text: string): void;
            closeBlock(node: unknown): void;
          },
          node: unknown,
          parent: {
            childCount: number;
            child(index: number): { type: { name: string }; attrs: { section?: unknown } };
          },
          index: number,
        ) {
          state.renderContent(node);
          // Only between sheets (StarterKit's trailing paragraph may follow the
          // last one).
          const next = index < parent.childCount - 1 ? parent.child(index + 1) : null;
          if (next?.type.name === "page") {
            // A sheet starting a new section keeps its settings on the break.
            const section = next.attrs.section;
            const data = section
              ? ` data-section="${JSON.stringify(section).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`
              : "";
            state.write(`<div data-page-break="true"${data}></div>`);
          }
          state.closeBlock(node);
        },
      },
    };
  },
});
