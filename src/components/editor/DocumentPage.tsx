import React from "react";
import { Box, darken, useTheme } from "@mui/material";
import { headingLevel } from "../../lib/ooxml/rich";
import {
  blockStyleToCss,
  cssFontFamily,
  fixedPageMargins,
  wordBandPlace,
  type WordPresentation,
  getBaseTypography,
  getPageDimensions,
  type PageLayout,
} from "../../lib/docLayout";
import { HeaderFooterBand } from "./HeaderFooterBand";
import type { PageViewMode } from "../../lib/pageViewMode";

/** Typography and block rules shared by both canvases. */
function contentStyle(layout: PageLayout) {
  const typography = getBaseTypography(layout);
  return {
    fontFamily: typography.fontFamily,
    fontSize: typography.fontSizePx,
    lineHeight: typography.lineHeight,
    // App.css and the theme give `.tiptap` its own font, size and line height;
    // inside a document the page typography must win over those app defaults.
    "& .tiptap": {
      fontFamily: "inherit",
      fontSize: "inherit",
      lineHeight: "inherit",
    },
    "& p, & li": { lineHeight: typography.lineHeight },
    "& h1": blockStyleToCss(layout.styles?.h1),
    "& h2": blockStyleToCss(layout.styles?.h2),
    "& h3": blockStyleToCss(layout.styles?.h3),
    "& h4": blockStyleToCss(layout.styles?.h4),
    "& p": blockStyleToCss(layout.styles?.paragraph),
    "& blockquote": blockStyleToCss(layout.styles?.blockquote),
    "& hr": {
      border: "none",
      borderTop: `2px solid ${layout.ruleColor ?? "rgba(128,128,128,0.28)"}`,
      margin: "1.15em 0",
      opacity: 0.9,
    },
    ...(layout.word ? wordSpacing(layout.word) : {}),
  };
}

/**
 * A page imported from Word keeps only the document's own spacing: no app
 * letter spacing, and a plain paragraph's space before and after as Word
 * states it. Word adds the space after one paragraph to the space before the
 * next, where CSS margins would collapse, so the spacing is padding.
 * `&&` outranks the editor's own `.tiptap p` rule, which a page sheet sits
 * inside rather than around.
 */
function wordSpacing(word: NonNullable<PageLayout["word"]>) {
  return {
    letterSpacing: "normal",
    "&& p": {
      margin: 0,
      paddingTop: `${word.spaceBeforePt}pt`,
      paddingBottom: `${word.spaceAfterPt}pt`,
    },
    // A list item is a paragraph like any other: its own style's spacing
    // (a contextual list style takes the space between items away, below).
    "&& ul, && ol": { marginTop: 0, marginBottom: 0 },
    // Word's tables: no space around them, its cell padding (5.4pt at the
    // sides unless the table says otherwise), and in cells the spacing the
    // table style gives paragraphs. A table made here is saved with single
    // black lines; in one from Word, lines it leaves out show as faint
    // gridlines, as Word shows them, so the cells stay visible to edit.
    "&& .tableWrapper": { margin: 0 },
    "&& td, && th": {
      padding: "var(--word-cell-pad, 0 5.4pt)",
      minWidth: 0,
      border: "0.5pt solid #000000",
    },
    "&& table[data-word-table] td, && table[data-word-table] th": {
      border: "1px dashed rgba(128, 128, 128, 0.35)",
    },
    "&& td p, && th p": {
      paddingTop: `var(--word-cell-before, ${word.spaceBeforePt}pt)`,
      paddingBottom: `var(--word-cell-after, ${word.spaceAfterPt}pt)`,
      lineHeight: "var(--word-cell-line, inherit)",
    },
    // Word's Hyperlink style; a colour the document sets on the text wins.
    "&& a": { color: "#0563C1" },
    ...wordStyleRules(word.styles ?? {}),
    ...charStyleRules(word.charStyles ?? {}),
  };
}

/**
 * One rule per Word character style. Formatting set on the text itself is an
 * inline style on the same element, so it still wins, as in Word.
 */
function charStyleRules(styles: NonNullable<WordPresentation["charStyles"]>) {
  const rules: Record<string, Record<string, string | number>> = {};
  for (const [id, look] of Object.entries(styles)) {
    const decoration = [look.underline && "underline", look.strike && "line-through"].filter(Boolean).join(" ");
    rules[`&& [data-word-char="${id}"]`] = {
      ...(look.fontFamily ? { fontFamily: cssFontFamily(look.fontFamily) } : {}),
      ...(look.fontSizePt ? { fontSize: `${look.fontSizePt}pt` } : {}),
      ...(look.bold !== undefined ? { fontWeight: look.bold ? 700 : 400 } : {}),
      ...(look.italic !== undefined ? { fontStyle: look.italic ? "italic" : "normal" } : {}),
      ...(look.caps !== undefined ? { textTransform: look.caps ? "uppercase" : "none" } : {}),
      ...(look.color ? { color: look.color } : {}),
      ...(look.underline !== undefined || look.strike !== undefined ? { textDecoration: decoration || "none" } : {}),
      ...(look.verticalAlign
        ? {
            verticalAlign: look.verticalAlign,
            fontSize: look.fontSizePt ? `${Number((look.fontSizePt * 0.67).toFixed(2))}pt` : "0.67em",
            lineHeight: 0,
          }
        : {}),
    };
  }
  return rules;
}

/**
 * One rule per Word paragraph style, on the element the import gives that
 * style (Title and Heading N on headings, the rest on paragraphs), so a
 * heading made a paragraph in the editor stops looking like one.
 */
function wordStyleRules(styles: NonNullable<WordPresentation["styles"]>) {
  const rules: Record<string, Record<string, string | number>> = {};
  for (const [id, look] of Object.entries(styles)) {
    const level = headingLevel(id);
    const element = level ? `h${level}` : "p";
    const self = `${element}[data-word-style="${id}"]`;
    rules[`&& ${self}`] = {
      ...(look.fontFamily ? { fontFamily: cssFontFamily(look.fontFamily) } : {}),
      fontSize: `${look.fontSizePt}pt`,
      fontWeight: look.fontWeight ?? (look.bold ? 700 : 400),
      fontStyle: look.italic ? "italic" : "normal",
      textTransform: look.caps ? "uppercase" : "none",
      color: look.color ?? "inherit",
      lineHeight: look.lineHeight,
      letterSpacing: look.letterSpacingPt ? `${look.letterSpacingPt}pt` : "normal",
      ...(look.align ? { textAlign: look.align } : {}),
      margin: 0,
      paddingTop: `${look.spaceBeforePt}pt`,
      paddingBottom: `${look.spaceAfterPt}pt`,
    };
    if (look.contextual) {
      // Word leaves out the space between two paragraphs of this style.
      rules[`&& ${self} + ${self}`] = { paddingTop: 0 };
      rules[`&& ${self}:has(+ ${self})`] = { paddingBottom: 0 };
      // In a list of this style: none between items, the style's own after the
      // list's last one (also when that is in a list nested at the end).
      rules[`&& li > ${self}`] = { paddingTop: 0, paddingBottom: 0 };
      const lastItem = `:is(ul, ol):not(li *) > li:last-child`;
      rules[`&& ${lastItem} > ${self}:last-child, && ${lastItem} > :is(ul, ol):last-child > li:last-child > ${self}:last-child`] = {
        paddingBottom: `${look.spaceAfterPt}pt`,
      };
    }
  }
  return rules;
}

export function DocumentPage({
  layout,
  viewMode,
  children,
  contentRef,
  pageIndex = 0,
  sectionIndex = 0,
  firstInSection = pageIndex === 0,
  sectionPageCount,
  lastPageIndex = pageIndex,
}: {
  layout: PageLayout;
  viewMode: PageViewMode;
  children: React.ReactNode;
  contentRef?: React.Ref<HTMLDivElement>;
  /** 0-based page number, for header/footer variants and page fields. */
  pageIndex?: number;
  /**
   * The page this sheet ends on, when its text runs over several pages (see
   * extensions/Pagination): the footer at the sheet's bottom is that page's.
   */
  lastPageIndex?: number;
  /** Section of this page and whether it starts it (see lib/sections). */
  sectionIndex?: number;
  firstInSection?: boolean;
  sectionPageCount?: number;
}) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  const typography = contentStyle(layout);

  // ── Notes canvas (default): continuous, borderless, theme-native ──
  if (layout.canvasType !== "page") {
    return (
      <Box
        sx={{
          display: "flex",
          justifyContent: { xs: "center", md: "flex-start" },
          width: "100%",
          py: { xs: 2, sm: 3 },
          px: { xs: 2, sm: 3 },
          bgcolor: "background.default",
        }}
      >
        <Box
          data-pages-content
          ref={contentRef}
          sx={{
            width: "100%",
            maxWidth: 820,
            color: "text.primary",
            ...typography,
          }}
        >
          {children}
        </Box>
      </Box>
    );
  }

  // ── Page canvas: paginated document / letterhead / resume ──
  const dims = getPageDimensions(layout);
  const isFixed = viewMode === "fixed";
  const margin = (inches: number) => ({
    xs: `${Math.max(16, Math.round(inches * 96 * 0.5))}px`,
    sm: `${Math.max(16, Math.round(inches * 96))}px`,
  });
  const fixed = fixedPageMargins(layout);
  const pagePadding = isFixed
    ? { pt: fixed.top, pr: fixed.right, pb: fixed.bottom, pl: fixed.left }
    : {
        pt: margin(layout.margins.top),
        pr: margin(layout.margins.right),
        pb: margin(layout.margins.bottom),
        pl: margin(layout.margins.left),
      };

  const marginSx = {
    top: pagePadding.pt,
    right: pagePadding.pr,
    bottom: pagePadding.pb,
    left: pagePadding.pl,
  };
  // The canvas colour behind the sheets, opaque, for the gaps drawn between
  // the pages a sheet's text is split into.
  const canvas = darken(theme.palette.background.default, isDark ? 0.22 : 0.045);

  return (
    <Box
      sx={{
        display: "flex",
        justifyContent: isFixed ? "safe center" : "center",
        width: "100%",
        overflowX: isFixed ? "auto" : "visible",
        py: { xs: 1, sm: 2 },
        px: { xs: 0.5, sm: 2 },
        bgcolor: canvas,
      }}
    >
      <Box
        data-pages-page
        data-layout-mode={viewMode}
        // A fixed page has a real height: its text is split into pages of it.
        data-page-height={isFixed ? dims.heightPx : undefined}
        sx={{
          "--page-canvas": canvas,
          width: `${dims.widthPx}px`,
          minWidth: isFixed ? `${dims.widthPx}px` : undefined,
          maxWidth: isFixed ? "none" : "100%",
          flexShrink: 0,
          minHeight: `${dims.heightPx}px`,
          boxSizing: "border-box",
          display: "flex",
          flexDirection: "column",
          // Word's paper is white with black ("automatic") text in every app theme.
          bgcolor: isDark && !layout.word ? "#1d1d21" : "#ffffff",
          color: layout.word ? "#000000" : isDark ? "#ececec" : "#1a1a1a",
          borderRadius: 0.5,
          boxShadow: isDark
            ? "0 10px 32px rgba(0,0,0,0.45)"
            : "0 10px 32px rgba(15, 23, 42, 0.12)",
          // Anchors empty header/footer bands in the margins.
          position: "relative",
          ...pagePadding,
          ...typography,
        }}
      >
        <HeaderFooterBand
          band="header"
          pageIndex={pageIndex}
          sectionIndex={sectionIndex}
          firstInSection={firstInSection}
          sectionPageCount={sectionPageCount}
          marginSx={marginSx}
          word={!!layout.word}
          wordPlace={isFixed ? wordBandPlace(layout, "header") : undefined}
        />
        <Box
          data-pages-content
          ref={contentRef}
          sx={{
            flex: 1,
            minWidth: 0,
          }}
        >
          {children}
        </Box>
        <HeaderFooterBand
          band="footer"
          pageIndex={lastPageIndex}
          sectionIndex={sectionIndex}
          firstInSection={firstInSection && lastPageIndex === pageIndex}
          sectionPageCount={sectionPageCount}
          marginSx={marginSx}
          word={!!layout.word}
          wordPlace={isFixed ? wordBandPlace(layout, "footer") : undefined}
        />
      </Box>
    </Box>
  );
}
