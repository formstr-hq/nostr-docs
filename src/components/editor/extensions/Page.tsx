import { createContext, useContext, type ReactNode } from "react";
import { Node, mergeAttributes, type JSONContent } from "@tiptap/core";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import { DocumentPage } from "../DocumentPage";
import type { PageLayout } from "../../../lib/docLayout";
import { pageSections, sectionLayout } from "../../../lib/sections";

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
 * This page's position: page and section numbers, whether it starts its
 * section, and its section's settings chain (for the page setup).
 */
function pagePlacement({ editor, getPos }: NodeViewProps) {
  const starts: unknown[] = [];
  let index = 0;
  let pos: number | undefined;
  try {
    const value = getPos();
    pos = typeof value === "number" ? value : undefined;
  } catch {
    pos = undefined;
  }
  editor.state.doc.forEach((child, offset) => {
    if (child.type.name !== "page") return;
    if (pos !== undefined && offset < pos) index += 1;
    starts.push(child.attrs.section ?? null);
  });
  const { pages, setups, sectionPageCounts } = pageSections(starts.length > 0 ? starts : [null]);
  const page = pages[Math.min(index, pages.length - 1)];
  return {
    ...page,
    setups,
    sectionPageCount: sectionPageCounts[page.sectionIndex],
  };
}

function PageNodeView(props: NodeViewProps) {
  const canvas = useContext(PageCanvasContext);
  const placement = pagePlacement(props);
  if (!canvas || canvas.layout.canvasType !== "page") {
    return (
      <NodeViewWrapper className="page-section">
        <NodeViewContent />
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper className="page-section">
      <DocumentPage
        layout={sectionLayout(canvas.layout, placement.setups, placement.sectionIndex)}
        viewMode={canvas.viewMode}
        pageIndex={placement.pageIndex}
        sectionIndex={placement.sectionIndex}
        firstInSection={placement.firstInSection}
        sectionPageCount={placement.sectionPageCount}
      >
        <NodeViewContent />
      </DocumentPage>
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

export function isPageNode(node: { type?: string }): boolean {
  return node.type === "page";
}

/** Split canonical top-level blocks into page containers at page breaks. */
export function wrapInPages(doc: JSONContent): JSONContent {
  const content = doc.content ?? [];
  if (content.some((node) => isPageNode(node))) return doc;

  const pages: JSONContent[] = [];
  let current: JSONContent[] = [];
  // A section break's settings move onto the sheet that starts the section.
  let section: unknown = null;
  const flush = () => {
    pages.push({
      type: "page",
      ...(section ? { attrs: { section } } : {}),
      content:
        current.length > 0
          ? current
          : [{ type: "paragraph" }],
    });
    current = [];
  };

  for (const node of content) {
    if (node.type === "pageBreak") {
      flush();
      section = node.attrs?.section ?? null;
    } else {
      current.push(node);
    }
  }
  flush();

  return { ...doc, content: pages };
}

/** Flatten page containers back into the canonical block sequence. */
export function unwrapPages(doc: JSONContent): JSONContent {
  const content = doc.content ?? [];
  if (!content.some((node) => isPageNode(node))) return doc;

  const next: JSONContent[] = [];
  content.forEach((node, index) => {
    if (!isPageNode(node)) {
      next.push(node);
      return;
    }
    if (index > 0) {
      const section = node.attrs?.section;
      next.push(section ? { type: "pageBreak", attrs: { section } } : { type: "pageBreak" });
    }
    next.push(...(node.content ?? []));
  });
  return { ...doc, content: next };
}
