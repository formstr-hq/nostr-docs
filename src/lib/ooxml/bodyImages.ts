import type { JSONContent } from "@tiptap/core";
import type { DocxPackage } from "./package";
import { ensureContentTypes, type ImageBytesLoader } from "./headerFooterWriter";
import { parseXml, serializeXml } from "./xml";
import { R_NS } from "./headerFooter";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const RELS = "word/_rels/document.xml.rels";
const IMAGE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
/** The widest a new picture is written, about a page's text width. */
const MAX_WIDTH_PX = 600;

/** External link targets of the body, by relationship id. */
export async function bodyLinks(pkg: DocxPackage): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  if (!pkg.hasPart(RELS)) return links;
  const root = parseXml(await pkg.text(RELS)).documentElement;
  for (let i = 0; root && i < root.childNodes.length; i += 1) {
    const rel = root.childNodes.item(i) as unknown as Element | null;
    if (rel?.nodeType === 1 && rel.getAttribute("TargetMode") === "External") {
      links.set(rel.getAttribute("Id") ?? "", rel.getAttribute("Target") ?? "");
    }
  }
  return links;
}

/**
 * Puts pictures added in the editor into the package, and gives each its Word
 * drawing. A picture inside a line of text becomes a paragraph of its own.
 * Pictures that came from the document keep their original drawing.
 */
export async function embedNewImages(
  pkg: DocxPackage,
  doc: JSONContent,
  loadImage: ImageBytesLoader,
): Promise<JSONContent> {
  const relsDoc = parseXml(
    pkg.hasPart(RELS)
      ? await pkg.text(RELS)
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
  );
  const types = new Map<string, string>();
  let count = 0;

  const drawing = async (attrs: Record<string, unknown>): Promise<string | null> => {
    const loaded = await loadImage(attrs);
    if (!loaded || !relsDoc.documentElement) return null;
    const ext =
      loaded.mimeType === "image/jpeg"
        ? "jpeg"
        : (loaded.mimeType.split("/")[1] ?? "png").replace(/[^a-z0-9].*$/, "");
    count += 1;
    let name = "";
    for (let n = count; !name || pkg.hasPart(`word/media/${name}`); n += 1) name = `pages_image${n}.${ext}`;
    pkg.setBytes(`word/media/${name}`, loaded.data);
    types.set(ext, loaded.mimeType);
    const id = `rIdPages${name.replace(/\W/g, "")}`;
    const rel = relsDoc.createElementNS(relsDoc.documentElement.namespaceURI, "Relationship");
    rel.setAttribute("Id", id);
    rel.setAttribute("Type", IMAGE_REL);
    rel.setAttribute("Target", `media/${name}`);
    relsDoc.documentElement.appendChild(rel);

    let width = Number(attrs.width) || loaded.width || 300;
    let height =
      loaded.width && loaded.height ? (loaded.height * width) / loaded.width : Number(attrs.height) || width * 0.75;
    const scale = Math.min(1, MAX_WIDTH_PX / width);
    width *= scale;
    height *= scale;
    const cx = Math.round(width * 9525);
    const cy = Math.round(height * 9525);
    const docId = 9000 + count;
    return (
      `<w:p xmlns:w="${W}" xmlns:r="${R_NS}"` +
      ` xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"` +
      ` xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"` +
      ` xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${docId}" name="Picture ${docId}"/>` +
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:pic><pic:nvPicPr><pic:cNvPr id="${docId}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
      `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
      `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
    );
  };

  const isPicture = (node: JSONContent) =>
    node.type === "encryptedFile" && String(node.attrs?.mimeType ?? "").startsWith("image/");

  const visit = async (node: JSONContent): Promise<JSONContent[]> => {
    if (node.type === "pageHeader" || node.type === "pageFooter") return [node];
    if (node.type === "ooxmlImage" && !node.attrs?.xml) {
      const xml = await drawing(node.attrs ?? {});
      return xml ? [{ ...node, attrs: { ...node.attrs, xml } }] : [];
    }
    if ((node.type === "paragraph" || node.type === "heading") && node.content?.some(isPicture)) {
      const out: JSONContent[] = [];
      let line: JSONContent[] = [];
      const endLine = () => {
        if (line.length > 0) out.push({ ...node, content: line });
        line = [];
      };
      for (const child of node.content) {
        if (!isPicture(child)) {
          line.push(child);
          continue;
        }
        endLine();
        const xml = await drawing(child.attrs ?? {});
        if (xml) out.push({ type: "ooxmlImage", attrs: { xml } });
        else line.push(child);
      }
      endLine();
      return out;
    }
    if (!node.content) return [node];
    const content: JSONContent[] = [];
    for (const child of node.content) content.push(...(await visit(child)));
    return [{ ...node, content }];
  };

  const [embedded] = await visit(doc);
  if (count > 0) {
    pkg.setText(RELS, serializeXml(relsDoc));
    await ensureContentTypes(pkg, [], [...types].map(([ext, type]) => ({ ext, type })));
  }
  return embedded;
}
