import {
  normalizePageLayout,
  type PageLayout,
  type PageMargin,
  type PageOrientation,
  type PageSize,
} from "./docLayout";

/**
 * Word-style sections. A section starts at a section break (a page break, or
 * page sheet, carrying `section` settings) and can override the page setup;
 * a section without overrides keeps the previous section's setup. Section 0
 * is the document's base PageLayout.
 */
export interface SectionSetup {
  pageSize?: PageSize;
  orientation?: PageOrientation;
  margins?: Partial<Record<PageMargin, number>>;
}

/** Effective layout of a section: the base plus every override up to it. */
export function sectionLayout(
  base: PageLayout,
  setups: (SectionSetup | null | undefined)[],
  index: number,
): PageLayout {
  let layout = base;
  for (let i = 1; i <= index && i < setups.length; i += 1) {
    const setup = setups[i];
    if (!setup) continue;
    layout = normalizePageLayout({
      ...layout,
      ...(setup.pageSize ? { pageSize: setup.pageSize } : {}),
      ...(setup.orientation ? { orientation: setup.orientation } : {}),
      margins: { ...layout.margins, ...(setup.margins ?? {}) },
    });
  }
  return layout;
}

/** Overrides that turn layout `from` into layout `to` (geometry only). */
export function setupDiff(from: PageLayout, to: PageLayout): SectionSetup {
  const setup: SectionSetup = {};
  if (from.pageSize !== to.pageSize) setup.pageSize = to.pageSize;
  if (from.orientation !== to.orientation) setup.orientation = to.orientation;
  const margins: Partial<Record<PageMargin, number>> = {};
  for (const side of ["top", "right", "bottom", "left"] as const) {
    if (Math.abs(from.margins[side] - to.margins[side]) > 0.005) margins[side] = to.margins[side];
  }
  if (Object.keys(margins).length > 0) setup.margins = margins;
  return setup;
}

export interface PageSectionInfo {
  /** 0-based index among all pages. */
  pageIndex: number;
  sectionIndex: number;
  /** The first page of its section (where a "first page" header applies). */
  firstInSection: boolean;
  /** 0-based index within the section. */
  pageInSection: number;
}

/**
 * Section info for each page, from the section settings of each page start
 * (null = continues the current section; page 0 always starts section 0).
 */
export function pageSections(starts: (unknown | null)[]): {
  pages: PageSectionInfo[];
  setups: (SectionSetup | null)[];
  sectionPageCounts: number[];
} {
  const pages: PageSectionInfo[] = [];
  const setups: (SectionSetup | null)[] = [null];
  const counts: number[] = [];
  let section = 0;
  let inSection = 0;
  starts.forEach((start, index) => {
    if (index > 0 && start) {
      section += 1;
      inSection = 0;
      setups.push(start as SectionSetup);
    }
    pages.push({
      pageIndex: index,
      sectionIndex: section,
      firstInSection: inSection === 0,
      pageInSection: inSection,
    });
    counts[section] = (counts[section] ?? 0) + 1;
    inSection += 1;
  });
  return { pages, setups, sectionPageCounts: counts };
}
