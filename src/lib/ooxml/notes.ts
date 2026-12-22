import type { DocxPackage } from "./package";
import { descendants, elements, parseXml, wAttr } from "./xml";

const PARTS = { footnote: "word/footnotes.xml", endnote: "word/endnotes.xml" } as const;

/**
 * The text of every footnote and endnote, keyed "footnote:1" / "endnote:2",
 * for showing a note on its reference. The note parts themselves are never
 * rewritten here, so they export unchanged.
 */
export async function readNoteTexts(pkg: DocxPackage): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const [kind, part] of Object.entries(PARTS)) {
    if (!pkg.hasPart(part)) continue;
    const root = parseXml(await pkg.text(part)).documentElement;
    if (!root) continue;
    for (const note of elements(root, kind)) {
      // Separators are Word's own lines, not notes.
      if (wAttr(note, "type")) continue;
      const id = wAttr(note, "id");
      if (id == null) continue;
      const text = descendants(note, "p")
        .map((paragraph) => descendants(paragraph, "t").map((t) => t.textContent ?? "").join(""))
        .join("\n")
        .trim();
      if (text) texts.set(`${kind}:${id}`, text);
    }
  }
  return texts;
}
