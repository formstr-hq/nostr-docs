import { useEffect, useRef } from "react";
import { Box, Button, Typography, useTheme, Fab } from "@mui/material";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import { EditorContent, useEditorState } from "@tiptap/react";
import { pageSections, sectionLayout, type SectionSetup } from "../../lib/sections";
import type { Editor } from "@tiptap/react";
import EditIcon from "@mui/icons-material/Edit";
import AddIcon from "@mui/icons-material/Add";
import { EncryptedFilePreview } from "./EncryptedFilePreview";
import type { EncryptedFileAttrs } from "./EncryptedFilePreview";
import { FormFiller } from "./FormFiller";
import { CommentComposer } from "../comments/CommentComposer";
import { CommentSidebar } from "../comments/CommentSidebar";
import { useComments } from "../../contexts/CommentContext";
import { applyDomHighlights } from "../../utils/domHighlighting";
import { DocumentPage } from "./DocumentPage";
import { PageCanvasProvider } from "./extensions/Page";
import { wrapInPages } from "./pageSheets";
import type { PageLayout } from "../../lib/docLayout";

type Props = {
  value: string;
  editor: Editor | null;
  layout: PageLayout;
  viewMode: "fixed" | "responsive";
  mode: "edit" | "preview" | "split";
  onChange: (value: string) => void;
  onToggleMode: () => void;
  isMobile: boolean;
  canEdit: boolean;
  /** Temporarily not editable (a live session is still connecting). */
  readOnly?: boolean;
  commentsEnabled: boolean;
  showComments: boolean;
  onCloseComments: () => void;
  docEventId: string;
  onCommentClick?: (commentId: string) => void;
  activeCommentId?: string | null;
  onOpenPage?: (address: string) => void;
};

const markdownSxBase = {
  "& h1, & h2, & h3, & h4": {
    fontWeight: 800,
    marginTop: "0.6em",
    marginBottom: "0.3em",
  },
  "& p": { lineHeight: 1.7 },
  "& code": {
    background: "rgba(128,128,128,0.15)",
    borderRadius: "4px",
    padding: "0.15em 0.4em",
    fontFamily: "monospace",
    fontSize: "0.88em",
  },
  "& pre": {
    background: "rgba(128,128,128,0.12)",
    borderRadius: "8px",
    padding: "1em",
    overflowX: "auto",
  },
  "& pre code": { background: "none", padding: 0 },
  "& ul, & ol": { paddingLeft: "1.5em" },
  "& blockquote": {
    borderLeft: "3px solid rgba(128,128,128,0.35)",
    paddingLeft: "1em",
    margin: "0.5em 0",
    opacity: 0.85,
  },
  "& .md-table-scroll": {
    overflowX: "auto",
    WebkitOverflowScrolling: "touch",
    display: "block",
    margin: "1em 0",
  },
  "& table": {
    borderCollapse: "collapse",
    minWidth: "360px",
    width: "100%",
  },
  "& td, & th": {
    border: "1px solid rgba(128,128,128,0.3)",
    padding: "6px 12px",
    textAlign: "left",
    verticalAlign: "top",
    wordBreak: "break-word",
  },
  "& th": {
    background: "rgba(128,128,128,0.1)",
    fontWeight: 700,
  },
  "& [data-page-break]": {
    display: "block",
    borderTop: "2px dashed rgba(128,128,128,0.5)",
    margin: "2em 0",
    height: 0,
  },
  "& [data-columns]": {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.65fr) minmax(0, 1fr)",
    gap: "1.75rem",
    alignItems: "start",
    margin: "1em 0",
  },
  "& [data-column]": { minWidth: 0 },
  "@media (max-width: 700px)": {
    "& [data-columns]": {
      gap: "0.9rem",
    },
  },
};

/** Split the Markdown projection on explicit page-break nodes so preview page
 * view renders actual page sheets instead of one continuous canvas. */
function splitPreviewPages(value: string): string[] {
  const parts = value
    .split(/<div[^>]*\bdata-page-break\b[^>]*>\s*<\/div>|<hr[^>]*\bdata-page-break\b[^>]*\/?>/i)
    .map((part) => part.trim());
  return parts.length > 0 ? parts : [value];
}

/** Section settings each preview page starts with (from the page breaks). */
function previewSectionStarts(value: string): (SectionSetup | null)[] {
  const starts: (SectionSetup | null)[] = [null];
  const breaks = value.matchAll(
    /<div([^>]*\bdata-page-break\b[^>]*)>\s*<\/div>|<hr([^>]*\bdata-page-break\b[^>]*)\/?>/gi,
  );
  for (const match of breaks) {
    const attrs = match[1] ?? match[2] ?? "";
    const raw = attrs.match(/\bdata-section="([^"]*)"/)?.[1];
    if (raw == null) {
      starts.push(null);
      continue;
    }
    try {
      starts.push(JSON.parse(raw.replace(/&quot;/g, '"').replace(/&amp;/g, "&") || "{}"));
    } catch {
      starts.push({});
    }
  }
  return starts;
}

/** Page sheet props for each preview page: section, numbering, page setup. */
function previewPageProps(value: string, layout: PageLayout) {
  const { pages, setups, sectionPageCounts } = pageSections(previewSectionStarts(value));
  return pages.map((page) => ({
    layout: sectionLayout(layout, setups, page.sectionIndex),
    pageIndex: page.pageIndex,
    sectionIndex: page.sectionIndex,
    firstInSection: page.firstInSection,
    sectionPageCount: sectionPageCounts[page.sectionIndex],
  }));
}

// Custom component map for ReactMarkdown — handles custom HTML elements that
// tiptap-markdown serializes into the document markdown.
// Cast to any: react-markdown's Components type only covers known HTML tags,
// but rehype-raw passes custom elements through as-is.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const markdownComponents: any = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: ({ children, ...props }: any) => (
    <div className="md-table-scroll">
      <table {...props}>{children}</table>
    </div>
  ),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  "encrypted-file": (props: any) => {
    const attrs: EncryptedFileAttrs = {
      src: props["data-src"] ?? "",
      decryptionKey: props["data-key"] ?? "",
      decryptionNonce: props["data-nonce"] ?? "",
      mimeType: props["data-mime"] ?? "",
      filename: decodeURIComponent(props["data-filename"] ?? "file"),
      width: props["data-width"] ? Number(props["data-width"]) : null,
    };
    if (!attrs.src || !attrs.decryptionKey) return null;
    return <EncryptedFilePreview {...attrs} />;
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  "nostr-form": (props: any) => {
    const naddr = props["data-naddr"] ?? "";
    const nkeys = props["data-nkeys"] ?? undefined;

    if (!naddr) return null;

    return <FormFiller naddr={naddr} nkeys={nkeys} />;
  },
};

function PreviewHighlights({ containerRef, value }: { containerRef: React.RefObject<HTMLDivElement | null>; value: string }) {
  const { comments, resolvedIds, isOutdated } = useComments();

  useEffect(() => {
    if (!containerRef.current) return;
    applyDomHighlights(containerRef.current, comments, resolvedIds, isOutdated);
  }, [containerRef, comments, resolvedIds, isOutdated, value]);

  return null;
}

export function DocEditorSurface({
  value,
  editor,
  layout,
  viewMode,
  mode,
  onChange,
  onToggleMode,
  isMobile,
  canEdit,
  readOnly = false,
  commentsEnabled,
  showComments,
  onCloseComments,
  docEventId,
  onCommentClick,
  activeCommentId,
  onOpenPage,
}: Props) {
  const theme = useTheme();
  const previewRef = useRef<HTMLDivElement>(null);
  // Reactive: wrapping into pages happens in an effect without a re-render,
  // and switching branches later remounts the editor (and every node view).
  const hasPageNodes =
    useEditorState({
      editor,
      selector: ({ editor: e }) => e?.state.doc.firstChild?.type.name === "page",
    }) ?? false;

  const linkSx = {
    "& a": {
      color: theme.palette.secondary.main,
      textDecoration: "underline",
      "&:hover": { opacity: 0.8 },
    },
  };

  const handleHighlightClick = (e: React.MouseEvent): boolean => {
    const target = e.target as HTMLElement;
    const anchor = target.closest(
      'a[href^="page:"]',
    ) as HTMLAnchorElement | null;
    if (anchor) {
      e.preventDefault();
      const address = anchor.getAttribute("href")?.slice("page:".length);
      if (address && onOpenPage) onOpenPage(address);
      return true;
    }
    const span = target.closest("[data-comment-id]");
    if (!span) return false;
    const commentId = span.getAttribute("data-comment-id");
    if (commentId && onCommentClick) {
      onCommentClick(commentId);
    }
    return true;
  };

  /* ── Preview mode ─────────────────────────────────────── */
  if (mode === "preview") {
    return (
      <Box data-pages-editor sx={{ display: "flex", flex: 1, overflow: "hidden", bgcolor: "background.default" }}>
        <Box
          onClick={handleHighlightClick}
          className="pages-preview"
          sx={{
            flex: 1,
            overflowY: "auto",
            pb: 8,
            ...markdownSxBase,
            ...linkSx,
            color: theme.palette.text.primary,
          }}
        >
          {/* Sticky edit button — hidden for view-only shared links */}
          {canEdit && (
            <Fab
              size="small"
              color="secondary"
              onClick={onToggleMode}
              title="Edit document"
              sx={{ position: "sticky", top: 8, float: "right", mr: 2, zIndex: 2 }}
            >
              <EditIcon fontSize="small" />
            </Fab>
          )}

          <Box ref={previewRef}>
            {value.trim() ? (
              splitPreviewPages(value).map((page, index) => (
                // Keyed by content: applyDomHighlights mutates this rendered DOM
                // (splitting text nodes and wrapping them in highlight spans), so
                // React must never diff into the subtree after the content
                // changes — it would call removeChild/insertBefore against nodes
                // whose parents changed and crash. The key swap makes React drop
                // the old subtree wholesale and mount fresh nodes instead.
                <DocumentPage
                  key={`${index}-${value}`}
                  viewMode={viewMode}
                  {...previewPageProps(value, layout)[index]}
                >
                  {page ? (
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      rehypePlugins={[rehypeRaw]}
                      urlTransform={(url) => url}
                      components={markdownComponents}
                    >
                      {page}
                    </ReactMarkdown>
                  ) : null}
                </DocumentPage>
              ))
            ) : (
              <DocumentPage layout={layout} viewMode={viewMode}>
                <Typography color="text.secondary">
                  Nothing to preview yet —{" "}
                  {isMobile ? "tap the edit button" : "click the edit button"} to
                  start writing.
                </Typography>
              </DocumentPage>
            )}
          </Box>
        </Box>
        {commentsEnabled && (
          <>
            <PreviewHighlights containerRef={previewRef} value={value} />
            <CommentComposer editor={null} containerRef={previewRef} docEventId={docEventId} isMobile={isMobile} />
          </>
        )}
        {showComments && <CommentSidebar onClose={onCloseComments} activeCommentId={activeCommentId} isMobile={isMobile} />}
      </Box>
    );
  }

  /* ── Split mode — markdown only on mobile, split on desktop ── */
  if (mode === "split") {
    const markdownPane = (
      <Box
        component="textarea"
        value={value}
        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
          onChange(e.target.value)
        }
        readOnly={readOnly}
        spellCheck={false}
        placeholder="Start writing Markdown here…"
        sx={{
          flex: 1,
          resize: "none",
          border: "none",
          borderRight: isMobile ? "none" : "1px solid",
          borderColor: "divider",
          outline: "none",
          background: "transparent",
          color: "text.primary",
          fontSize: "14px",
          lineHeight: 1.7,
          fontFamily:
            '"Fira Code", "Cascadia Code", ui-monospace, "Menlo", monospace',
          p: 3,
          boxSizing: "border-box",
          "&::placeholder": { color: "text.secondary", opacity: 0.5 },
        }}
      />
    );

    if (isMobile) return markdownPane;

    return (
      <Box data-pages-editor sx={{ display: "flex", flex: 1, overflow: "hidden", bgcolor: "background.default" }}>
        {markdownPane}
        <Box
          className="pages-preview"
          sx={{
            flex: 1,
            overflowY: "auto",
            pb: 8,
            ...markdownSxBase,
            ...linkSx,
            color: theme.palette.text.primary,
          }}
        >
          {value.trim() ? (
            splitPreviewPages(value).map((page, index) => (
              <DocumentPage
                key={`${index}-${value}`}
                viewMode={viewMode}
                {...previewPageProps(value, layout)[index]}
              >
                {page ? (
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    rehypePlugins={[rehypeRaw]}
                    urlTransform={(url) => url}
                    components={markdownComponents}
                  >
                    {page}
                  </ReactMarkdown>
                ) : null}
              </DocumentPage>
            ))
          ) : (
            <DocumentPage layout={layout} viewMode={viewMode}>
              <Typography color="text.secondary" fontStyle="italic">
                Preview will appear here as you type…
              </Typography>
            </DocumentPage>
          )}
        </Box>
        {showComments && <CommentSidebar onClose={onCloseComments} activeCommentId={activeCommentId} isMobile={isMobile} />}
      </Box>
    );
  }

  /* ── Edit mode — TipTap WYSIWYG ───────────────────────── */
  const handleEditorClick = (e: React.MouseEvent) => {
    // Header/footer bands have their own editors; don't pull focus to the body.
    if ((e.target as Element).closest?.("[data-header-footer]")) return;
    // React bubbles clicks from portals (menus, popovers opened inside the
    // page) through here; only clicks on the page itself focus the body.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const handled = handleHighlightClick(e);
    editor?.commands.focus();
    if (!handled && isMobile && showComments) onCloseComments();
  };

  const handleAddPage = () => {
    if (!editor) return;
    const current = editor.getJSON();
    const hasPages = (current.content ?? []).some(
      (node) => node.type === "page",
    );
    if (!hasPages) {
      editor.commands.setContent(wrapInPages(current), { emitUpdate: false });
    }
    const end = editor.state.doc.content.size;
    editor
      .chain()
      .focus()
      .insertContentAt(end, {
        type: "page",
        content: [{ type: "paragraph" }],
      })
      .scrollIntoView()
      .run();
  };


  return (
    <Box data-pages-editor sx={{ display: "flex", flex: 1, overflow: "hidden", bgcolor: "background.default" }}>
      <Box
        sx={{ flex: 1, overflowY: "auto", pb: { xs: 12, sm: 8 }, cursor: "text" }}
        onClick={handleEditorClick}
      >
        {layout.canvasType === "page" && hasPageNodes ? (
          <Box
            data-page-stack
            sx={{
              display: "flex",
              flexDirection: "column",
              // Stretch, don't center: centering shrink-wraps the editor to the
              // sheet's natural width, so on narrow screens the sheets overflow
              // both edges and responsive mode can't fit them. Each page's
              // wrapper centers (or, in fixed mode, scrolls) its own sheet.
              alignItems: "stretch",
              minWidth: 0,
              gap: 3,
              py: { xs: 1, sm: 2 },
              bgcolor: (theme) =>
                theme.palette.mode === "dark"
                  ? "rgba(0,0,0,0.22)"
                  : "rgba(0,0,0,0.045)",
            }}
          >
            <PageCanvasProvider layout={layout} viewMode={viewMode}>
              <EditorContent editor={editor} />
            </PageCanvasProvider>
          </Box>
        ) : (
          <DocumentPage layout={layout} viewMode={viewMode}>
            <EditorContent editor={editor} />
          </DocumentPage>
        )}
        {canEdit && editor && layout.canvasType === "page" && (
          <Box
            data-pages-add-page
            sx={{
              display: "flex",
              justifyContent: "center",
              py: 1.5,
              bgcolor: "background.default",
            }}
          >
            <Button
              size="small"
              variant="outlined"
              startIcon={<AddIcon />}
              onClick={handleAddPage}
              aria-label="Add page"
              sx={{
                borderStyle: "dashed",
                color: "text.secondary",
                borderColor: "divider",
                "&:hover": { borderColor: "secondary.main", color: "secondary.main" },
              }}
            >
              Add page
            </Button>
          </Box>
        )}
        {commentsEnabled && (
          <CommentComposer editor={editor} docEventId={docEventId} isMobile={isMobile} />
        )}
      </Box>
      {showComments && <CommentSidebar onClose={onCloseComments} activeCommentId={activeCommentId} isMobile={isMobile} />}
    </Box>
  );
}
