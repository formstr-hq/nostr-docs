import type { WordCharLook, WordStyleLook } from "./ooxml/styles";
import type { JSONContent } from "@tiptap/core";

/**
 * Document layout + style model.
 *
 * The document body stays plain, semantic Markdown that any Nostr client can
 * parse. Page geometry and typography live in the encrypted kind-34579 metadata
 * (and, for shared v2 documents, the owner-authored roster) — never in the
 * Markdown body.
 *
 * Inline formatting that Markdown does not represent (alignment, size, line
 * height, fonts) is applied through document-level block styles. This keeps the
 * content free of `<span style=…>` noise and lets templates restyle a document
 * without rewriting its text.
 */

export const PAGE_SIZES = {
  A4: { widthIn: 8.27, heightIn: 11.69 },
  Letter: { widthIn: 8.5, heightIn: 11 },
  Legal: { widthIn: 8.5, heightIn: 14 },
} as const;

export type PageSize = keyof typeof PAGE_SIZES;
export type PageOrientation = "portrait" | "landscape";
export type PageMargin = "top" | "right" | "bottom" | "left";
export type TextAlign = "left" | "center" | "right" | "justify";
export type CanvasMode = "notes" | "page";

export const HEADER_FOOTER_SLOTS = ["left", "center", "right"] as const;
export type HeaderFooterSlot = (typeof HEADER_FOOTER_SLOTS)[number];

/**
 * Running header/footer: up to three rich slots on one line (left, center,
 * right), repeated on every page. Each slot is a small ProseMirror doc, so it
 * takes the same inline formatting as the body (fonts, sizes, colour, bold).
 */
export type PageHeaderFooter = Partial<Record<HeaderFooterSlot, JSONContent>>;

/** A one-paragraph slot doc holding plain text. */
export function slotDocFromText(text: string): JSONContent {
  const trimmed = text.trim();
  return {
    type: "doc",
    content: [
      trimmed
        ? { type: "paragraph", content: [{ type: "text", text: trimmed }] }
        : { type: "paragraph" },
    ],
  };
}

/** Build a header/footer from plain-text slots (templates, DOCX import). */
export function headerFooterFromText(
  slots: Partial<Record<HeaderFooterSlot, string>> | undefined,
): PageHeaderFooter | undefined {
  if (!slots) return undefined;
  const result: PageHeaderFooter = {};
  for (const key of HEADER_FOOTER_SLOTS) {
    const text = slots[key]?.trim();
    if (text) result[key] = slotDocFromText(text);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function slotHasContent(doc: JSONContent): boolean {
  if (doc.type === "text") return !!doc.text?.trim();
  if (doc.type !== "doc" && doc.type !== "paragraph" && doc.type !== "hardBreak") {
    return true; // images and other non-text content count as content
  }
  return (doc.content ?? []).some(slotHasContent);
}

/** Style applied to one semantic block type (h1/h2/p/…). */
export interface BlockStyle {
  fontFamily?: string;
  fontSizePt?: number;
  fontWeight?: number;
  fontStyle?: "normal" | "italic";
  align?: TextAlign;
  lineHeight?: number;
  color?: string;
  textTransform?: "none" | "uppercase";
  marginTopPt?: number;
  marginBottomPt?: number;
}

export interface DocumentStyles {
  h1?: BlockStyle;
  h2?: BlockStyle;
  h3?: BlockStyle;
  h4?: BlockStyle;
  paragraph?: BlockStyle;
  blockquote?: BlockStyle;
}

export interface PageLayout {
  version: 1;
  /** Screen presentation. Notes is the default continuous editor; page is the
   *  paginated document canvas used by letterheads/resumes. Print/export always
   *  uses the page geometry below. */
  canvasType: CanvasMode;
  pageSize: PageSize;
  orientation: PageOrientation;
  /** Page margins in inches. */
  margins: Record<PageMargin, number>;
  fontFamily: string;
  /** Base body font size in points. */
  fontSizePt: number;
  /** Unitless line height (e.g. 1.5). */
  lineHeight: number;
  /** Optional per-block overrides; templates use these for letterheads/resumes. */
  styles?: DocumentStyles;
  /** Accent colour for horizontal rules and template dividers. */
  ruleColor?: string;
  header?: PageHeaderFooter;
  footer?: PageHeaderFooter;
  /**
   * Set on a page imported from Word: it is shown as Word shows it, on white
   * paper with its own colours in every app theme, without the editor's own
   * spacing, and with Word's space before and after a plain paragraph.
   */
  word?: WordPresentation;
}

export interface WordPresentation {
  spaceBeforePt: number;
  spaceAfterPt: number;
  /** The look of each Word paragraph style the page uses, by style id. */
  styles?: Record<string, WordStyleLook>;
  /** The look of each Word character style the page uses, by style id. */
  charStyles?: Record<string, WordCharLook>;
  /**
   * How far Word draws the header from the page's top edge and the footer
   * from its bottom edge, in the margins (pt).
   */
  headerPt?: number;
  footerPt?: number;
}

function normalizeCharStyles(input: unknown): Record<string, WordCharLook> | undefined {
  if (!input || typeof input !== "object") return undefined;
  const out: Record<string, WordCharLook> = {};
  for (const [id, raw] of Object.entries(input as Record<string, Partial<WordCharLook>>)) {
    if (!STYLE_ID.test(id) || !raw || typeof raw !== "object") continue;
    const look: WordCharLook = {};
    const font = typeof raw.fontFamily === "string" ? raw.fontFamily.replace(/["\\;<>{}]/g, "").trim().slice(0, 64) : "";
    if (font) look.fontFamily = font;
    if (Number.isFinite(Number(raw.fontSizePt)) && raw.fontSizePt) look.fontSizePt = clamp(Number(raw.fontSizePt), 1, 200, 11);
    for (const key of ["bold", "italic", "underline", "strike", "caps"] as const) {
      if (typeof raw[key] === "boolean") look[key] = raw[key];
    }
    if (typeof raw.color === "string" && /^#[0-9A-Fa-f]{6}$/.test(raw.color)) look.color = raw.color;
    if (raw.verticalAlign === "super" || raw.verticalAlign === "sub") look.verticalAlign = raw.verticalAlign;
    out[id] = look;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const STYLE_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const ALIGNS = new Set(["left", "center", "right", "justify"]);

function normalizeWordStyles(input: unknown): Record<string, WordStyleLook> | undefined {
  if (!input || typeof input !== "object") return undefined;
  const out: Record<string, WordStyleLook> = {};
  for (const [id, raw] of Object.entries(input as Record<string, Partial<WordStyleLook>>)) {
    if (!STYLE_ID.test(id) || !raw || typeof raw !== "object") continue;
    const font = typeof raw.fontFamily === "string" ? raw.fontFamily.replace(/["\\;<>{}]/g, "").trim().slice(0, 64) : "";
    const color = typeof raw.color === "string" && /^#[0-9A-Fa-f]{6}$/.test(raw.color) ? raw.color : undefined;
    out[id] = {
      ...(font ? { fontFamily: font } : {}),
      fontSizePt: clamp(Number(raw.fontSizePt), 1, 200, 11),
      bold: raw.bold === true,
      ...(Number.isFinite(Number(raw.fontWeight)) && raw.fontWeight
        ? { fontWeight: clamp(Number(raw.fontWeight), 100, 900, 400) }
        : {}),
      italic: raw.italic === true,
      caps: raw.caps === true,
      ...(color ? { color } : {}),
      spaceBeforePt: clamp(Number(raw.spaceBeforePt), 0, 200, 0),
      spaceAfterPt: clamp(Number(raw.spaceAfterPt), 0, 200, 0),
      lineHeight: clamp(Number(raw.lineHeight), 0.5, 5, 1.2),
      ...(typeof raw.align === "string" && ALIGNS.has(raw.align) ? { align: raw.align } : {}),
      ...(Number.isFinite(Number(raw.letterSpacingPt)) && raw.letterSpacingPt
        ? { letterSpacingPt: clamp(Number(raw.letterSpacingPt), -10, 20, 0) }
        : {}),
      contextual: raw.contextual === true,
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export const DEFAULT_STYLES: DocumentStyles = {
  h1: { fontSizePt: 22, fontWeight: 800, align: "left", marginTopPt: 6, marginBottomPt: 4 },
  h2: { fontSizePt: 16.5, fontWeight: 700, align: "left", marginTopPt: 14, marginBottomPt: 4 },
  h3: { fontSizePt: 12.9, fontWeight: 600, align: "left", marginTopPt: 10, marginBottomPt: 3 },
  h4: { fontSizePt: 11, fontWeight: 700, align: "left", marginTopPt: 8, marginBottomPt: 2 },
  paragraph: { align: "left" },
  blockquote: { fontStyle: "italic" },
};

/**
 * Base font meaning "no document font": the editor keeps the app theme's font
 * and exports use the platform UI font stack.
 */
export const SYSTEM_FONT_FAMILY = "System default";

/** Platform UI fonts; the fallback behind every document font. */
export const SYSTEM_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/**
 * Free fonts drawn with the same widths as a common Office font, so a
 * document's lines break in the same places where the Office font is missing.
 */
const METRIC_CLONES: Record<string, string[]> = {
  calibri: ["Carlito"],
  cambria: ["Caladea"],
  arial: ["Liberation Sans", "Arimo"],
  "times new roman": ["Liberation Serif", "Tinos"],
  "courier new": ["Liberation Mono", "Cousine"],
};

/**
 * CSS font-family for a document font, with its metric-compatible stand-ins
 * and the system stack behind it, so a font that is not installed degrades
 * to the UI font instead of the browser's serif default.
 */
export function cssFontFamily(family: string): string {
  if (family === SYSTEM_FONT_FAMILY) return SYSTEM_FONT_STACK;
  const name = family.replace(/["\\]/g, "");
  const clones = (METRIC_CLONES[name.toLowerCase()] ?? []).map((clone) => `"${clone}", `).join("");
  return `"${name}", ${clones}${SYSTEM_FONT_STACK}`;
}

export const DEFAULT_PAGE_LAYOUT: PageLayout = {
  version: 1,
  canvasType: "notes",
  pageSize: "A4",
  orientation: "portrait",
  margins: { top: 1, right: 1, bottom: 1, left: 1 },
  fontFamily: SYSTEM_FONT_FAMILY,
  fontSizePt: 11,
  lineHeight: 1.6,
  styles: DEFAULT_STYLES,
};

export const MIN_MARGIN_IN = 0;
export const MAX_MARGIN_IN = 3;
export const MIN_FONT_SIZE_PT = 6;
export const MAX_FONT_SIZE_PT = 72;
export const MIN_LINE_HEIGHT = 1;
export const MAX_LINE_HEIGHT = 3;

const BLOCK_KEYS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "paragraph",
  "blockquote",
] as const;

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function optionalNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number | undefined,
): number | undefined {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

/**
 * Keep non-empty slots. Plain-text slots (layouts saved before rich headers)
 * are upgraded to slot docs.
 */
function cleanHeaderFooter(value: unknown): PageHeaderFooter | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const cleaned: PageHeaderFooter = {};
  for (const key of HEADER_FOOTER_SLOTS) {
    const slot = raw[key];
    if (typeof slot === "string") {
      if (slot.trim()) cleaned[key] = slotDocFromText(slot);
      continue;
    }
    const doc = slot as JSONContent | undefined;
    if (
      doc &&
      typeof doc === "object" &&
      doc.type === "doc" &&
      Array.isArray(doc.content) &&
      slotHasContent(doc)
    ) {
      cleaned[key] = doc;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

function cleanColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(trimmed) ? trimmed : undefined;
}

function normalizeBlockStyle(
  input: BlockStyle | undefined,
  fallback: BlockStyle | undefined,
): BlockStyle | undefined {
  if (!input) return fallback;
  const base = fallback ?? {};
  const align =
    input.align === "center" ||
    input.align === "right" ||
    input.align === "justify" ||
    input.align === "left"
      ? input.align
      : base.align;
  const fontStyle =
    input.fontStyle === "italic" || input.fontStyle === "normal"
      ? input.fontStyle
      : base.fontStyle;
  const textTransform =
    input.textTransform === "uppercase" || input.textTransform === "none"
      ? input.textTransform
      : base.textTransform;

  const style: BlockStyle = {
    fontFamily:
      typeof input.fontFamily === "string" && input.fontFamily.trim()
        ? input.fontFamily.trim()
        : base.fontFamily,
    // Size and line height stay unset unless the style (or its default) sets
    // them, so blocks inherit the page's base typography instead of a
    // hard-coded fallback that would shadow it.
    fontSizePt: optionalNumber(
      input.fontSizePt,
      MIN_FONT_SIZE_PT,
      MAX_FONT_SIZE_PT,
      base.fontSizePt,
    ),
    fontWeight:
      Number.isFinite(Number(input.fontWeight)) && Number(input.fontWeight) > 0
        ? clamp(Number(input.fontWeight), 100, 900, base.fontWeight ?? 400)
        : base.fontWeight,
    fontStyle,
    align,
    lineHeight: optionalNumber(
      input.lineHeight,
      MIN_LINE_HEIGHT,
      MAX_LINE_HEIGHT,
      base.lineHeight,
    ),
    color: cleanColor(input.color) ?? base.color,
    textTransform,
    marginTopPt: optionalNumber(input.marginTopPt, 0, 200, base.marginTopPt),
    marginBottomPt: optionalNumber(
      input.marginBottomPt,
      0,
      200,
      base.marginBottomPt,
    ),
  };

  // Drop undefined values so persisted JSON stays compact and stable.
  return Object.fromEntries(
    Object.entries(style).filter(([, value]) => value !== undefined),
  ) as BlockStyle;
}

function normalizeStyles(input: DocumentStyles | undefined): DocumentStyles {
  const styles: DocumentStyles = {};
  for (const key of BLOCK_KEYS) {
    const normalized = normalizeBlockStyle(input?.[key], DEFAULT_STYLES[key]);
    if (normalized) styles[key] = normalized;
  }
  return styles;
}

/** Coerce arbitrary persisted/partial data into a safe PageLayout. */
export function normalizePageLayout(input: unknown): PageLayout {
  const raw = (input ?? {}) as Partial<PageLayout> & {
    margins?: Partial<Record<PageMargin, number>>;
    /** Pre-rename key, still read for layouts saved before `canvasType`. */
    canvas?: unknown;
  };
  const pageSize: PageSize =
    raw.pageSize && raw.pageSize in PAGE_SIZES
      ? (raw.pageSize as PageSize)
      : DEFAULT_PAGE_LAYOUT.pageSize;
  const orientation: PageOrientation =
    raw.orientation === "landscape" ? "landscape" : "portrait";
  const margins = (raw.margins ?? {}) as Partial<Record<PageMargin, number>>;
  const fontFamily =
    typeof raw.fontFamily === "string" && raw.fontFamily.trim()
      ? raw.fontFamily.trim()
      : DEFAULT_PAGE_LAYOUT.fontFamily;

  return {
    version: 1,
    canvasType: (raw.canvasType ?? raw.canvas) === "page" ? "page" : "notes",
    pageSize,
    orientation,
    margins: {
      top: clamp(
        Number(margins.top),
        MIN_MARGIN_IN,
        MAX_MARGIN_IN,
        DEFAULT_PAGE_LAYOUT.margins.top,
      ),
      right: clamp(
        Number(margins.right),
        MIN_MARGIN_IN,
        MAX_MARGIN_IN,
        DEFAULT_PAGE_LAYOUT.margins.right,
      ),
      bottom: clamp(
        Number(margins.bottom),
        MIN_MARGIN_IN,
        MAX_MARGIN_IN,
        DEFAULT_PAGE_LAYOUT.margins.bottom,
      ),
      left: clamp(
        Number(margins.left),
        MIN_MARGIN_IN,
        MAX_MARGIN_IN,
        DEFAULT_PAGE_LAYOUT.margins.left,
      ),
    },
    fontFamily,
    fontSizePt: clamp(
      Number(raw.fontSizePt),
      MIN_FONT_SIZE_PT,
      MAX_FONT_SIZE_PT,
      DEFAULT_PAGE_LAYOUT.fontSizePt,
    ),
    lineHeight: clamp(
      Number(raw.lineHeight),
      MIN_LINE_HEIGHT,
      MAX_LINE_HEIGHT,
      DEFAULT_PAGE_LAYOUT.lineHeight,
    ),
    styles: normalizeStyles(raw.styles),
    ruleColor: cleanColor(raw.ruleColor),
    header: cleanHeaderFooter(raw.header),
    footer: cleanHeaderFooter(raw.footer),
    ...(raw.word && typeof raw.word === "object"
      ? {
          word: {
            spaceBeforePt: clamp(Number(raw.word.spaceBeforePt), 0, 200, 0),
            spaceAfterPt: clamp(Number(raw.word.spaceAfterPt), 0, 200, 0),
            ...(normalizeWordStyles(raw.word.styles) ? { styles: normalizeWordStyles(raw.word.styles) } : {}),
            ...(normalizeCharStyles(raw.word.charStyles) ? { charStyles: normalizeCharStyles(raw.word.charStyles) } : {}),
            ...(typeof raw.word.headerPt === "number" ? { headerPt: clamp(raw.word.headerPt, 0, 400, 36) } : {}),
            ...(typeof raw.word.footerPt === "number" ? { footerPt: clamp(raw.word.footerPt, 0, 400, 36) } : {}),
          },
        }
      : {}),
  };
}

export interface PageDimensions {
  widthIn: number;
  heightIn: number;
  widthPx: number;
  heightPx: number;
}

const LEGACY_LAYOUT_RE =
  /^\s*<!--pages-layout:([A-Za-z0-9+/=\s]+?)-->\s*/;

function fromBase64(value: string): string {
  const binary = atob(value.replace(/\s+/g, ""));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Compatibility with the short-lived layout-in-content format. Strips the
 * comment from the Markdown body and returns the layout so it can be migrated
 * into kind-34579 metadata on first open.
 */
export function extractLegacyLayout(plaintext: string): {
  markdown: string;
  layout?: PageLayout;
} {
  const match = plaintext.match(LEGACY_LAYOUT_RE);
  if (!match) return { markdown: plaintext };

  const markdown = plaintext.slice(match[0].length);
  try {
    return {
      markdown,
      layout: normalizePageLayout(JSON.parse(fromBase64(match[1]))),
    };
  } catch {
    return { markdown };
  }
}

/** Physical + CSS-pixel page dimensions for the given layout (96dpi). */
/**
 * Where a Word page's header or footer sits on a fixed page: its distance
 * from the page edge inside a margin this deep (px). Undefined off Word pages.
 */
export function wordBandPlace(
  layout: PageLayout,
  band: "header" | "footer",
): { marginPx: number; distancePx: number } | undefined {
  const distancePt = band === "header" ? layout.word?.headerPt : layout.word?.footerPt;
  if (distancePt === undefined) return undefined;
  const marginIn = band === "header" ? layout.margins.top : layout.margins.bottom;
  return {
    marginPx: Math.max(0, Math.round(marginIn * 96)),
    distancePx: Math.max(0, Math.round((distancePt * 96) / 72)),
  };
}

/** A fixed page's margins in px, as its padding and its bands use them. */
export function fixedPageMargins(layout: PageLayout) {
  const margin = (inches: number) => `${Math.max(0, Math.round(inches * 96))}px`;
  return {
    top: margin(layout.margins.top),
    right: margin(layout.margins.right),
    bottom: margin(layout.margins.bottom),
    left: margin(layout.margins.left),
  };
}

export function getPageDimensions(layout: PageLayout): PageDimensions {
  const base = PAGE_SIZES[layout.pageSize] ?? PAGE_SIZES.A4;
  const landscape = layout.orientation === "landscape";
  const widthIn = landscape ? base.heightIn : base.widthIn;
  const heightIn = landscape ? base.widthIn : base.heightIn;
  return {
    widthIn,
    heightIn,
    widthPx: Math.round(widthIn * 96),
    heightPx: Math.round(heightIn * 96),
  };
}

/** Base body typography in CSS units. */
export function getBaseTypography(layout: PageLayout) {
  return {
    // System default leaves the font unset so the theme's font is inherited.
    fontFamily:
      layout.fontFamily === SYSTEM_FONT_FAMILY
        ? undefined
        : cssFontFamily(layout.fontFamily),
    fontSizePx: `${(layout.fontSizePt * 96) / 72}px`,
    lineHeight: layout.lineHeight,
  };
}

/** Convert a block style to CSS properties for the on-screen page. */
export function blockStyleToCss(style: BlockStyle | undefined) {
  if (!style) return {};
  return {
    fontFamily: style.fontFamily ? cssFontFamily(style.fontFamily) : undefined,
    fontSize: style.fontSizePt
      ? `${(style.fontSizePt * 96) / 72}px`
      : undefined,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    textAlign: style.align,
    lineHeight: style.lineHeight,
    color: style.color,
    textTransform: style.textTransform,
    marginTop: style.marginTopPt
      ? `${(style.marginTopPt * 96) / 72}px`
      : undefined,
    marginBottom: style.marginBottomPt
      ? `${(style.marginBottomPt * 96) / 72}px`
      : undefined,
  };
}

/* ── Page setup on a page from Word ──────────────────────────────────────
 * Its paragraphs are drawn from their Word styles' looks (layout.word.styles),
 * so what the user picks in Page setup goes into those.
 */

type HeadingKey = "h1" | "h2" | "h3" | "h4";

/** The Page setup row a Word style belongs to: Heading 1 to 4 (Title and Subtitle have none). */
function headingKeyOf(styleId: string): HeadingKey | null {
  const level = /^heading([1-4])$/i.exec(styleId.replace(/[\s_-]/g, ""))?.[1];
  return level ? (`h${level}` as HeadingKey) : null;
}

const isTitleStyle = (styleId: string) => /^(sub)?title$/i.test(styleId);

const weightOf = (look: WordStyleLook) => look.fontWeight ?? (look.bold ? 700 : 400);

/** The layout as Page setup shows it: headings as the page's Word styles draw them. */
export function pageSetupLayout(layout: PageLayout): PageLayout {
  if (!layout.word?.styles) return layout;
  const styles: DocumentStyles = { ...layout.styles };
  for (const [id, look] of Object.entries(layout.word.styles)) {
    const key = headingKeyOf(id);
    if (!key) continue;
    styles[key] = {
      ...styles[key],
      fontSizePt: look.fontSizePt,
      fontWeight: weightOf(look),
      align: look.align ?? "left",
      textTransform: look.caps ? "uppercase" : "none",
      ...(look.color ? { color: look.color } : {}),
    };
  }
  return { ...layout, styles };
}

/**
 * `next` with every text setting the user changed since `before` carried into
 * the page's Word style looks. What they left alone stays as Word has it.
 */
export function withChangedStyles(before: PageLayout, next: PageLayout): PageLayout {
  const looks = next.word?.styles;
  if (!looks) return next;
  const was = normalizePageLayout(before);
  const now = normalizePageLayout(next);
  const fontChanged = now.fontFamily !== was.fontFamily;
  const lineHeightOf = (layout: PageLayout) => layout.styles?.paragraph?.lineHeight ?? layout.lineHeight;
  const sizeOf = (layout: PageLayout) => layout.styles?.paragraph?.fontSizePt ?? layout.fontSizePt;
  const changed: Record<string, WordStyleLook> = {};
  for (const [id, look] of Object.entries(looks)) {
    const key = headingKeyOf(id);
    const heading = !!key || isTitleStyle(id);
    const own: WordStyleLook = { ...look };
    // The base font and line height are the whole document's; a body style
    // with a font of its own (code, say) keeps it.
    if (fontChanged && (heading || !own.fontFamily || own.fontFamily === was.fontFamily)) delete own.fontFamily;
    if (lineHeightOf(now) !== lineHeightOf(was)) own.lineHeight = lineHeightOf(now);
    if (!heading && sizeOf(now) !== sizeOf(was) && own.fontSizePt === sizeOf(was)) own.fontSizePt = sizeOf(now);
    if (key || !heading) {
      const a = was.styles?.[key ?? "paragraph"] ?? {};
      const b = now.styles?.[key ?? "paragraph"] ?? {};
      if (b.align && b.align !== a.align && (key || (own.align ?? "left") === (a.align ?? "left"))) own.align = b.align;
      if (b.fontWeight && b.fontWeight !== a.fontWeight && (key || weightOf(own) === (a.fontWeight ?? 400))) {
        own.fontWeight = b.fontWeight;
        own.bold = b.fontWeight >= 600;
      }
      if (key && b.fontSizePt && b.fontSizePt !== a.fontSizePt) own.fontSizePt = b.fontSizePt;
      if (b.color && b.color !== a.color) own.color = b.color;
      if (b.textTransform && b.textTransform !== a.textTransform) own.caps = b.textTransform === "uppercase";
    }
    changed[id] = own;
  }
  return { ...next, word: { ...next.word!, styles: changed } };
}

export function layoutEquals(a: PageLayout, b: PageLayout): boolean {
  return JSON.stringify(normalizePageLayout(a)) === JSON.stringify(normalizePageLayout(b));
}
