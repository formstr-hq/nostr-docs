import type { JSONContent } from "@tiptap/core";
import { ensureContentTypes } from "./headerFooterWriter";
import { noteReferenceXml, STYLES, type NoteKind } from "./noteReference";
import { readNoteTexts } from "./notes";
import type { DocxPackage } from "./package";
import { elements, parseFragment, parseXml, serializeXml, setWAttr, wAttr, W_NS } from "./xml";

const RELS = "word/_rels/document.xml.rels";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const escapeXml = (value: string) =>
  value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

function newNoteXml(kind: NoteKind, id: number, text: string): string {
  const [textStyle, referenceStyle] = STYLES[kind];
  const lines = text.split("\n");
  return (
    `<w:${kind} w:id="${id}">` +
    lines
      .map(
        (line, index) =>
          `<w:p><w:pPr><w:pStyle w:val="${textStyle}"/></w:pPr>` +
          (index === 0
            ? `<w:r><w:rPr><w:rStyle w:val="${referenceStyle}"/><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Ref/></w:r>`
            : "") +
          `<w:r><w:t xml:space="preserve">${index === 0 ? " " : ""}${escapeXml(line)}</w:t></w:r></w:p>`,
      )
      .join("") +
    `</w:${kind}>`
  );
}

function emptyPart(kind: NoteKind): string {
  const line = (type: string, id: number, mark: string) =>
    `<w:${kind} w:type="${type}" w:id="${id}"><w:p><w:r><w:${mark}/></w:r></w:p></w:${kind}>`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    `<w:${kind}s xmlns:w="${W_NS}">${line("separator", -1, "separator")}` +
    `${line("continuationSeparator", 0, "continuationSeparator")}</w:${kind}s>`
  );
}

/** Lists a new notes part in the package. */
async function registerPart(pkg: DocxPackage, kind: NoteKind): Promise<void> {
  await ensureContentTypes(
    pkg,
    [{ partName: `word/${kind}s.xml`, type: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml` }],
    [],
  );
  const rels = parseXml(
    pkg.hasPart(RELS)
      ? await pkg.text(RELS)
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
  );
  const root = rels.documentElement;
  if (!root) return;
  const rel = rels.createElementNS(root.namespaceURI, "Relationship");
  rel.setAttribute("Id", `rIdPages${kind}s`);
  rel.setAttribute("Type", `${OFFICE}/${kind}s`);
  rel.setAttribute("Target", `${kind}s.xml`);
  root.appendChild(rel);
  pkg.setText(RELS, serializeXml(rels));
}

/**
 * The document with every footnote and endnote reference pointing at a note of
 * its own, as Word does when one is copied: a second reference to a note, or
 * one pasted from another document, gets a new note with the same text.
 * References that came with the document stay as they are.
 */
export async function giveCopiedNotesTheirOwn(pkg: DocxPackage, doc: JSONContent): Promise<JSONContent> {
  const references: { kind: NoteKind; attrs: Record<string, unknown> }[] = [];
  const collect = (node: JSONContent) => {
    const kind = node.type === "ooxmlInline" ? node.attrs?.kind : null;
    if ((kind === "footnote" || kind === "endnote") && node.attrs?.noteId != null) {
      references.push({ kind, attrs: node.attrs });
    }
    node.content?.forEach(collect);
  };
  collect(doc);
  if (references.length === 0) return doc;

  const texts = await readNoteTexts(pkg);
  const replaced = new Map<Record<string, unknown>, Record<string, unknown>>();
  for (const kind of ["footnote", "endnote"] as const) {
    const part = `word/${kind}s.xml`;
    const known = pkg.hasPart(part);
    const notes = parseXml(known ? await pkg.text(part) : emptyPart(kind));
    const root = notes.documentElement;
    if (!root) continue;
    const byId = new Map(elements(root, kind).map((note) => [wAttr(note, "id") ?? "", note]));
    let nextId = Math.max(0, ...[...byId.keys()].map(Number).filter(Number.isFinite)) + 1;
    const used = new Set<string>();
    let added = false;
    for (const { attrs } of references.filter((reference) => reference.kind === kind)) {
      const id = String(attrs.noteId);
      const note = attrs.note == null ? null : String(attrs.note);
      const own = byId.get(id);
      const same = !!own && !wAttr(own, "type") && (note === null || note === (texts.get(`${kind}:${id}`) ?? ""));
      if (same && !used.has(id)) {
        used.add(id);
        continue;
      }
      const copy = same
        ? (own.cloneNode(true) as typeof own)
        : (parseFragment(notes, newNoteXml(kind, nextId, note ?? ""))[0] as typeof root);
      setWAttr(copy, "id", String(nextId));
      root.appendChild(copy);
      const ownMark = /\bw:customMarkFollows="(1|true|on)"/.test(String(attrs.xml));
      replaced.set(attrs, { ...attrs, noteId: String(nextId), xml: noteReferenceXml(kind, nextId, ownMark) });
      nextId += 1;
      added = true;
    }
    if (!added) continue;
    pkg.setText(part, serializeXml(notes));
    if (!known) await registerPart(pkg, kind);
  }
  if (replaced.size === 0) return doc;
  const rewrite = (node: JSONContent): JSONContent => {
    const attrs = node.attrs && replaced.get(node.attrs);
    return attrs ? { ...node, attrs } : node.content ? { ...node, content: node.content.map(rewrite) } : node;
  };
  return rewrite(doc);
}
