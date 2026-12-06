/**
 * Viewport presentation for the page canvas. This is a view preference, not
 * document content: a fixed page preserves the document's real geometry
 * (page size, margins, columns) and scrolls horizontally when the viewport is
 * narrower; responsive reflows the page for the available width.
 */
export type PageViewMode = "fixed" | "responsive";

const STORAGE_KEY = "formstr:page-view-mode";

/** Below this width a real page sheet can't be shown without side-scrolling. */
const NARROW_VIEWPORT_PX = 900;

/**
 * Saved preference, else fixed on wide screens and responsive on phones, where
 * a fixed sheet would need sideways panning for every line.
 */
export function loadPageViewMode(): PageViewMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "responsive" || saved === "fixed") return saved;
  } catch {
    // Storage unavailable — fall through to the viewport default.
  }
  return typeof window !== "undefined" && window.innerWidth < NARROW_VIEWPORT_PX
    ? "responsive"
    : "fixed";
}

export function savePageViewMode(mode: PageViewMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // View preference only — never fatal.
  }
}
