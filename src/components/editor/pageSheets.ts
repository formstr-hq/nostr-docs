import type { JSONContent } from "@tiptap/core";

/*
 * Page sheets in the editor: the stored document is a flat list of blocks
 * with page breaks; the page canvas shows each stretch between breaks as a
 * `page` node. These convert between the two without losing what a break
 * carries (a section's settings, a Word break's own XML).
 */

export function isPageNode(node: { type?: string }): boolean {
  return node.type === "page";
}

/** Split canonical top-level blocks into page containers at page breaks. */
export function wrapInPages(doc: JSONContent): JSONContent {
  const content = doc.content ?? [];
  if (content.some((node) => isPageNode(node))) return doc;

  const pages: JSONContent[] = [];
  let current: JSONContent[] = [];
  // A section break's settings move onto the sheet that starts the section,
  // and so does a Word page break's own XML.
  let section: unknown = null;
  let breakXml: unknown = null;
  const flush = () => {
    pages.push({
      type: "page",
      ...(section || breakXml
        ? { attrs: { ...(section ? { section } : {}), ...(breakXml ? { breakXml } : {}) } }
        : {}),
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
      breakXml = node.attrs?.xml ?? null;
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
      const xml = node.attrs?.breakXml;
      next.push(
        section || xml
          ? { type: "pageBreak", attrs: { ...(section ? { section } : {}), ...(xml ? { xml } : {}) } }
          : { type: "pageBreak" },
      );
    }
    next.push(...(node.content ?? []));
  });
  return { ...doc, content: next };
}
