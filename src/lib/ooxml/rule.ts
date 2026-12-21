/**
 * Word's "horizontal line" (Insert → Borders → Horizontal Line, or a line
 * pasted from the web): a VML rectangle marked `o:hr="t"` alone in its
 * paragraph. It has no picture behind it, so it is drawn as a plain line.
 */
export const HORIZONTAL_LINE = "horizontal line";

/** Whether a preserved Word block is only a horizontal line. */
export function isHorizontalLine(xml: string): boolean {
  return (
    /<v:rect\b[^>]*\bo:hr="t"/.test(xml) &&
    !/<w:t[\s>]/.test(xml) &&
    !/<w:sectPr\b/.test(xml) &&
    (xml.match(/<w:pict\b/g) ?? []).length === 1 &&
    !/<w:drawing\b/.test(xml)
  );
}

/** The line's colour and thickness, as CSS for an `<hr>`. */
export function horizontalLineStyle(xml: string): string {
  const rect = /<v:rect\b[^>]*>/.exec(xml)?.[0] ?? "";
  const fill = /\bfillcolor="#?([0-9a-f]{6}|[0-9a-f]{3})"/i.exec(rect)?.[1];
  const height = Number(/\bstyle="[^"]*\bheight:([\d.]+)pt/i.exec(rect)?.[1]);
  const thickness = Number.isFinite(height) && height > 0 ? Math.min(height, 20) : 1;
  return `border:0;margin:0;height:${thickness}pt;background:#${fill ?? "a0a0a0"};`;
}
