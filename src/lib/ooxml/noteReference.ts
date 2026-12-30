export type NoteKind = "footnote" | "endnote";

/** Word's paragraph style of a note's text, and the character style of its number. */
export const STYLES = {
  footnote: ["FootnoteText", "FootnoteReference"],
  endnote: ["EndnoteText", "EndnoteReference"],
} as const;

/**
 * The run of a reference that was copied and pasted: made anew from what the
 * page knows about it, since nothing pasted is trusted as raw Word XML.
 */
export function noteReferenceXml(kind: NoteKind, id: string | number, ownMark = false): string {
  return (
    `<w:r><w:rPr><w:rStyle w:val="${STYLES[kind][1]}"/><w:vertAlign w:val="superscript"/></w:rPr>` +
    `<w:${kind}Reference${ownMark ? ' w:customMarkFollows="1"' : ""} w:id="${Number(id)}"/></w:r>`
  );
}

export function breakXml(kind: "page" | "column"): string {
  return `<w:r><w:br w:type="${kind}"/></w:r>`;
}
