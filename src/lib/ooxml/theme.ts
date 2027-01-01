import type { DocxPackage } from "./package";
import { parseXml } from "./xml";

/** The theme's heading (major) and body (minor) Latin fonts. */
export interface ThemeFonts {
  major?: string;
  minor?: string;
}

const RELS = "word/_rels/document.xml.rels";
const THEME_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";

/** The document's theme part: from its relationship, else Word's usual name. */
async function themePart(pkg: DocxPackage): Promise<string | undefined> {
  if (pkg.hasPart(RELS)) {
    const root = parseXml(await pkg.text(RELS)).documentElement;
    for (let i = 0; root && i < root.childNodes.length; i += 1) {
      const rel = root.childNodes.item(i) as unknown as Element | null;
      if (rel?.nodeType !== 1 || rel.getAttribute("Type") !== THEME_REL) continue;
      const target = (rel.getAttribute("Target") ?? "").replace(/^\//, "");
      const part = target.startsWith("word/") ? target : `word/${target}`;
      if (pkg.hasPart(part)) return part;
    }
  }
  return pkg.hasPart("word/theme/theme1.xml") ? "word/theme/theme1.xml" : undefined;
}

export async function readThemeFonts(pkg: DocxPackage): Promise<ThemeFonts> {
  const part = await themePart(pkg);
  if (!part) return {};
  const xml = await pkg.text(part);
  const latin = (kind: "major" | "minor") =>
    new RegExp(`<a:${kind}Font\\b[^>]*>\\s*<a:latin\\b[^>]*\\btypeface="([^"]+)"`).exec(xml)?.[1];
  const major = latin("major");
  const minor = latin("minor");
  return { ...(major ? { major } : {}), ...(minor ? { minor } : {}) };
}
