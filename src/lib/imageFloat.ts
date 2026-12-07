/**
 * Floating (anchored) images, as Word positions them: relative to the page,
 * the margins, the column/paragraph, by an offset or an alignment, with a
 * wrap mode. Shared by the DOCX importer/writer, the editor and the exports.
 *
 * Rendering uses CSS variables that the containing band publishes:
 *   --band-page-left / --band-page-top   band origin within the page (px)
 *   --page-width / --page-height         page size (px)
 *   --page-margin-{left,right,top,bottom} page margins (px)
 */
export type FloatRelativeH = "page" | "margin" | "column" | "character";
export type FloatRelativeV = "page" | "margin" | "paragraph" | "line";
export type FloatAlignH = "left" | "center" | "right";
export type FloatAlignV = "top" | "center" | "bottom";
export type FloatWrap = "none" | "square" | "tight" | "topAndBottom";

export interface ImageFloat {
  h: { relative: FloatRelativeH; offset?: number; align?: FloatAlignH };
  v: { relative: FloatRelativeV; offset?: number; align?: FloatAlignV };
  wrap: FloatWrap;
  /** Behind the text (Word "behind text"). */
  behind?: boolean;
}

export const EMU_PER_PX = 9525;

/**
 * CSS (position, left/top) placing a floating image inside its band, from
 * the band's published page geometry.
 */
export function floatCss(float: ImageFloat, widthPx: number, heightPx: number): Record<string, string> {
  const left = (() => {
    const h = float.h;
    const pageOrigin = "var(--band-page-left, 0px)";
    if (h.align) {
      const [start, extent] =
        h.relative === "page"
          ? ["0px", "var(--page-width, 816px)"]
          : ["var(--page-margin-left, 96px)", "(var(--page-width, 816px) - var(--page-margin-left, 96px) - var(--page-margin-right, 96px))"];
      const offset =
        h.align === "left" ? "0px" : h.align === "center" ? `(${extent} - ${widthPx}px) / 2` : `(${extent} - ${widthPx}px)`;
      return `calc(${start} + ${offset} - ${pageOrigin})`;
    }
    const offset = `${h.offset ?? 0}px`;
    if (h.relative === "page") return `calc(${offset} - ${pageOrigin})`;
    if (h.relative === "margin") return `calc(var(--page-margin-left, 96px) + ${offset} - ${pageOrigin})`;
    return offset;
  })();
  const top = (() => {
    const v = float.v;
    const pageOrigin = "var(--band-page-top, 0px)";
    if (v.align && (v.relative === "page" || v.relative === "margin")) {
      const [start, extent] =
        v.relative === "page"
          ? ["0px", "var(--page-height, 1056px)"]
          : ["var(--page-margin-top, 96px)", "(var(--page-height, 1056px) - var(--page-margin-top, 96px) - var(--page-margin-bottom, 96px))"];
      const offset =
        v.align === "top" ? "0px" : v.align === "center" ? `(${extent} - ${heightPx}px) / 2` : `(${extent} - ${heightPx}px)`;
      return `calc(${start} + ${offset} - ${pageOrigin})`;
    }
    const offset = `${v.offset ?? 0}px`;
    if (v.relative === "page") return `calc(${offset} - ${pageOrigin})`;
    if (v.relative === "margin") return `calc(var(--page-margin-top, 96px) + ${offset} - ${pageOrigin})`;
    return offset;
  })();
  return {
    position: "absolute",
    left,
    top,
    width: `${widthPx}px`,
    zIndex: float.behind ? "0" : "2",
    margin: "0",
  };
}

export function floatCssText(float: ImageFloat, widthPx: number, heightPx: number): string {
  return Object.entries(floatCss(float, widthPx, heightPx))
    .map(([key, value]) => `${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${value}`)
    .join("; ");
}

/** `wp:anchor` XML for a floating image (the graphic is passed in). */
export function anchorXml(
  float: ImageFloat,
  cx: number,
  cy: number,
  docPr: string,
  graphic: string,
  relativeHeight: number,
): string {
  const relH = float.h.relative === "character" ? "character" : float.h.relative;
  const relV = float.v.relative;
  const axis = (tag: "positionH" | "positionV", rel: string, offset?: number, align?: string) =>
    `<wp:${tag} relativeFrom="${rel}">${
      align ? `<wp:align>${align}</wp:align>` : `<wp:posOffset>${Math.round((offset ?? 0) * EMU_PER_PX)}</wp:posOffset>`
    }</wp:${tag}>`;
  const wrap =
    float.wrap === "square" ? '<wp:wrapSquare wrapText="bothSides"/>'
      : float.wrap === "tight" ? '<wp:wrapTight wrapText="bothSides"><wp:wrapPolygon edited="0"><wp:start x="0" y="0"/><wp:lineTo x="0" y="21600"/><wp:lineTo x="21600" y="21600"/><wp:lineTo x="21600" y="0"/><wp:lineTo x="0" y="0"/></wp:wrapPolygon></wp:wrapTight>'
        : float.wrap === "topAndBottom" ? "<wp:wrapTopAndBottom/>"
          : "<wp:wrapNone/>";
  return (
    `<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="${relativeHeight}" ` +
    `behindDoc="${float.behind ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1">` +
    `<wp:simplePos x="0" y="0"/>` +
    axis("positionH", relH, float.h.offset, float.h.align) +
    axis("positionV", relV, float.v.offset, float.v.align) +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${wrap}${docPr}` +
    `<wp:cNvGraphicFramePr/>${graphic}</wp:anchor>`
  );
}
