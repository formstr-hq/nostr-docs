import { useState } from "react";
import {
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControlLabel,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import {
  MAX_FONT_SIZE_PT,
  MAX_LINE_HEIGHT,
  MAX_MARGIN_IN,
  MIN_FONT_SIZE_PT,
  MIN_LINE_HEIGHT,
  MIN_MARGIN_IN,
  DEFAULT_PAGE_LAYOUT,
  PAGE_SIZES,
  layoutEquals,
  normalizePageLayout,
  type BlockStyle,
  type DocumentStyles,
  type PageLayout,
  type PageMargin,
  type PageSize,
  type TextAlign,
} from "../../lib/docLayout";

const MARGIN_FIELDS: { key: PageMargin; label: string }[] = [
  { key: "top", label: "Top" },
  { key: "right", label: "Right" },
  { key: "bottom", label: "Bottom" },
  { key: "left", label: "Left" },
];

const STYLE_ROWS: { key: keyof DocumentStyles; label: string }[] = [
  { key: "h1", label: "Heading 1" },
  { key: "h2", label: "Heading 2" },
  { key: "h3", label: "Heading 3" },
  { key: "paragraph", label: "Body text" },
];

const ALIGN_OPTIONS: { value: TextAlign; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
  { value: "justify", label: "Justify" },
];

const WEIGHT_OPTIONS = [
  { value: 400, label: "Normal" },
  { value: 600, label: "Semibold" },
  { value: 700, label: "Bold" },
  { value: 800, label: "Extra bold" },
];

export type PageSetupScope = "document" | "section";

export function PageSetupDialog({
  open,
  layout,
  sections,
  onClose,
  onSave,
}: {
  open: boolean;
  /** The layout of the section being set up (the document's when one). */
  layout: PageLayout;
  /** With several sections: how many, and which one the cursor is in. */
  sections?: { count: number; current: number };
  onClose: () => void;
  onSave: (layout: PageLayout, scope: PageSetupScope) => void;
}) {
  const [draft, setDraft] = useState<PageLayout>(layout);
  const multiSection = !!sections && sections.count > 1;
  const [scope, setScope] = useState<PageSetupScope>("section");

  // Starts from the page's settings when it opens, and again if they change.
  // The page just being drawn again (a save, someone typing) leaves the fields.
  const [startedFrom, setStartedFrom] = useState<PageLayout | null>(null);
  if (open && (!startedFrom || !layoutEquals(startedFrom, layout))) {
    setStartedFrom(layout);
    setDraft(normalizePageLayout(layout));
    setScope("section");
  } else if (!open && startedFrom) {
    setStartedFrom(null);
  }

  const setMargin = (key: PageMargin, raw: string) => {
    const value = Number(raw);
    setDraft((current) => ({
      ...current,
      margins: {
        ...current.margins,
        [key]: Number.isFinite(value) ? value : current.margins[key],
      },
    }));
  };

  const setStyle = (key: keyof DocumentStyles, patch: Partial<BlockStyle>) => {
    setDraft((current) => ({
      ...current,
      styles: {
        ...current.styles,
        [key]: { ...(current.styles?.[key] ?? {}), ...patch },
      },
    }));
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ fontWeight: 700 }}>Page setup</DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {multiSection && (
          <Box sx={{ pt: 1 }}>
            <TextField
              select
              size="small"
              fullWidth
              label="Apply page size, orientation and margins to"
              value={scope}
              onChange={(event) => setScope(event.target.value as PageSetupScope)}
              helperText="Fonts and text styles always apply to the whole document."
            >
              <MenuItem value="section">This section (section {sections!.current + 1})</MenuItem>
              <MenuItem value="document">Whole document</MenuItem>
            </TextField>
          </Box>
        )}
        {/* MUI zeroes DialogContent's top padding after a title, which clips
            the floating labels of the first row; pad the row itself instead. */}
        <Box>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" }, gap: 1.25, pt: 1 }}>
            <TextField
              select
              size="small"
              label="Canvas"
              value={draft.canvasType}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  canvasType: event.target.value === "page" ? "page" : "notes",
                }))
              }
            >
              <MenuItem value="notes">Notes</MenuItem>
              <MenuItem value="page">Page</MenuItem>
            </TextField>
            <TextField
              select
              size="small"
              label="Page size"
              value={draft.pageSize}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  pageSize: event.target.value as PageSize,
                }))
              }
            >
              {(Object.keys(PAGE_SIZES) as PageSize[]).map((size) => (
                <MenuItem key={size} value={size}>
                  {size}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              select
              size="small"
              label="Orientation"
              value={draft.orientation}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  orientation: event.target.value as PageLayout["orientation"],
                }))
              }
            >
              <MenuItem value="portrait">Portrait</MenuItem>
              <MenuItem value="landscape">Landscape</MenuItem>
            </TextField>
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.75 }}>
            Page size, orientation, margins, header and footer apply to the Page
            canvas and to exports.
          </Typography>
        </Box>

        <Box>
          <Typography
            variant="caption"
            sx={{ fontWeight: 700, color: "text.secondary", textTransform: "uppercase", letterSpacing: "0.06em" }}
          >
            Margins (inches)
          </Typography>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(2, 1fr)", sm: "repeat(4, 1fr)" }, gap: 1, mt: 0.75 }}>
            {MARGIN_FIELDS.map(({ key, label }) => (
              <TextField
                key={key}
                size="small"
                type="number"
                label={label}
                value={draft.margins[key]}
                onChange={(event) => setMargin(key, event.target.value)}
                inputProps={{ min: MIN_MARGIN_IN, max: MAX_MARGIN_IN, step: 0.05 }}
              />
            ))}
          </Box>
        </Box>

        <Divider />

        <Box>
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "2fr 1fr" }, gap: 1.25 }}>
            <TextField
              size="small"
              label="Base font"
              value={draft.fontFamily}
              onChange={(event) =>
                setDraft((current) => ({ ...current, fontFamily: event.target.value }))
              }
            />
            <TextField
              size="small"
              type="number"
              label="Line height"
              value={draft.styles?.paragraph?.lineHeight ?? draft.lineHeight}
              onChange={(event) => {
                const lineHeight = Number(event.target.value);
                // The base line height drives body text; drop any paragraph
                // override so the two can never disagree.
                setDraft((current) => ({
                  ...current,
                  lineHeight,
                  styles: {
                    ...current.styles,
                    paragraph: { ...current.styles?.paragraph, lineHeight: undefined },
                  },
                }));
              }}
              inputProps={{ min: MIN_LINE_HEIGHT, max: MAX_LINE_HEIGHT, step: 0.05 }}
            />
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.75 }}>
            Any installed or uploaded font family. Select text to change its
            font or size from the toolbar.
          </Typography>
        </Box>

        <Divider />

        <Box>
          <Typography
            variant="caption"
            sx={{ fontWeight: 700, color: "text.secondary", textTransform: "uppercase", letterSpacing: "0.06em" }}
          >
            Text styles
          </Typography>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1, mt: 0.75 }}>
            {STYLE_ROWS.map(({ key, label }) => {
              const style = draft.styles?.[key] ?? {};
              return (
                <Box
                  key={key}
                  sx={{
                    display: "grid",
                    gridTemplateColumns: { xs: "1fr 1fr", sm: "120px 1fr 0.8fr 1fr 80px" },
                    gap: 1,
                    alignItems: "center",
                  }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 600, fontSize: "0.8rem" }}>
                    {label}
                  </Typography>
                  <TextField
                    select
                    size="small"
                    label="Align"
                    value={style.align ?? "left"}
                    onChange={(event) =>
                      setStyle(key, { align: event.target.value as TextAlign })
                    }
                    inputProps={{ "aria-label": `${label} alignment` }}
                  >
                    {ALIGN_OPTIONS.map((option) => (
                      <MenuItem key={option.value} value={option.value}>
                        {option.label}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    size="small"
                    type="number"
                    label="Size (pt)"
                    value={
                      style.fontSizePt ??
                      (key === "paragraph" ? draft.fontSizePt : DEFAULT_PAGE_LAYOUT.fontSizePt)
                    }
                    onChange={(event) => {
                      const fontSizePt = Number(event.target.value);
                      if (key === "paragraph") {
                        // Body text size is the document's base size.
                        setDraft((current) => ({
                          ...current,
                          fontSizePt,
                          styles: {
                            ...current.styles,
                            paragraph: { ...current.styles?.paragraph, fontSizePt: undefined },
                          },
                        }));
                      } else {
                        setStyle(key, { fontSizePt });
                      }
                    }}
                    inputProps={{
                      min: MIN_FONT_SIZE_PT,
                      max: MAX_FONT_SIZE_PT,
                      step: 0.5,
                      "aria-label": `${label} size`,
                    }}
                  />
                  <TextField
                    select
                    size="small"
                    label="Weight"
                    value={style.fontWeight ?? 400}
                    onChange={(event) =>
                      setStyle(key, { fontWeight: Number(event.target.value) })
                    }
                    inputProps={{ "aria-label": `${label} weight` }}
                  >
                    {WEIGHT_OPTIONS.map((option) => (
                      <MenuItem key={option.value} value={option.value}>
                        {option.label}
                      </MenuItem>
                    ))}
                  </TextField>
                  {key === "paragraph" ? (
                    <Box />
                  ) : (
                    <FormControlLabel
                      control={
                        <Checkbox
                          size="small"
                          checked={style.textTransform === "uppercase"}
                          onChange={(event) =>
                            setStyle(key, {
                              textTransform: event.target.checked
                                ? "uppercase"
                                : "none",
                            })
                          }
                          inputProps={{
                            "aria-label": `${label} uppercase`,
                          }}
                        />
                      }
                      label="Caps"
                      sx={{ m: 0, "& .MuiFormControlLabel-label": { fontSize: "0.75rem" } }}
                    />
                  )}
                </Box>
              );
            })}
          </Box>
        </Box>

        <Divider />

        <Box>
          <Typography
            variant="caption"
            sx={{ fontWeight: 700, color: "text.secondary", textTransform: "uppercase", letterSpacing: "0.06em" }}
          >
            Header &amp; footer
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, fontSize: "0.8rem" }}>
            They're part of the document: in the Page canvas, click the top or
            bottom of any page to edit them like the body (text, images,
            tables), add page numbers, or use a different first page or
            different odd and even pages.
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="contained"
          color="secondary"
          onClick={() => onSave(normalizePageLayout(draft), multiSection ? scope : "document")}
        >
          Apply
        </Button>
      </DialogActions>
    </Dialog>
  );
}
