import { createContext } from "react";

/**
 * Which page a header/footer is being shown on, so page-number fields can
 * render that page's number (and the page count).
 */
export const BandPageContext = createContext<{
  pageIndex: number;
  pageCount: number;
  sectionPageCount?: number;
  /** For title / author fields. */
  title?: string;
  author?: string;
}>({ pageIndex: 0, pageCount: 1 });
