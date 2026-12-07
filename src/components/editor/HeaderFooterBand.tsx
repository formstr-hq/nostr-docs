import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { Box, Button, Checkbox, FormControlLabel, Menu, MenuItem } from "@mui/material";
import type { JSONContent, Editor } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  bandForPage,
  bandHasContent,
  emptyBandDoc,
  resolveBand,
  type BandKind,
  type BandVariant,
  type SectionBands,
} from "../../lib/headerFooterDoc";
import { headerFooterExtensions, type PageFieldKind } from "./headerFooter";
import { BandPageContext } from "./bandContext";
import { FIELD_LABELS } from "../../lib/fields";

/** A page margin as DocumentPage sets it: fixed px, or per breakpoint. */
export type PageSpacing = string | { xs: string; sm: string };

/**
 * Header/footer state for the page sheets. The bands come from the document;
 * every sheet shows the variant that applies to it, and the band the user
 * clicked becomes editable (the toolbar then formats it).
 */
type HeaderFooterEditing = {
  /** Bands per section (see lib/sections). */
  sections: SectionBands;
  sectionCount: number;
  pageCount: number;
  /** Values for title / author fields. */
  fieldContext: { title?: string; author?: string };
  editable: boolean;
  /** `${instance}:${band}` of the band being edited, if any. */
  activeKey: string | null;
  setActiveKey: (key: string | null) => void;
  onChange: (band: BandKind, variant: BandVariant, doc: JSONContent, section: number) => void;
  /** Turn "different first page" / "different odd & even" on or off for a section. */
  setVariantEnabled: (variant: "first" | "even", enabled: boolean, section: number) => void;
  /** Word's "Link to previous" for a section's header or footer. */
  setLinked: (band: BandKind, section: number, linked: boolean) => void;
  /** Remove a section's band entirely (all its variants). */
  removeBand: (band: BandKind, section: number) => void;
  /** The editable band editor, so the toolbar can format it. */
  setSlotEditor: (update: (current: Editor | null) => Editor | null) => void;
};

const HeaderFooterEditingContext = createContext<HeaderFooterEditing | null>(
  null,
);

export function HeaderFooterEditingProvider({
  value,
  children,
}: {
  value: HeaderFooterEditing;
  children: ReactNode;
}) {
  return (
    <HeaderFooterEditingContext.Provider value={value}>
      {children}
    </HeaderFooterEditingContext.Provider>
  );
}

const VARIANT_LABELS: Record<BandVariant, string> = {
  default: "",
  first: "First page ",
  even: "Even page ",
};

function BandEditor({
  doc,
  variant,
  active,
  label,
  onChange,
  onDone,
  setSlotEditor,
  pointer,
  editorRef,
}: {
  doc: JSONContent | undefined;
  /** Which variant this page shows; switching it reloads the editor. */
  variant: BandVariant;
  active: boolean;
  label: string;
  onChange: (doc: JSONContent) => void;
  onDone: () => void;
  setSlotEditor: HeaderFooterEditing["setSlotEditor"];
  /** Where the activating click landed, to put the caret there. */
  pointer: MutableRefObject<{ x: number; y: number } | null>;
  editorRef: MutableRefObject<Editor | null>;
}) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const editor = useEditor({
    extensions: headerFooterExtensions,
    content: doc ?? emptyBandDoc(),
    editable: false,
    editorProps: {
      attributes: { "aria-label": label, class: "header-footer-band" },
      handleKeyDown: (_view, event) => {
        if (event.key === "Escape") {
          onDoneRef.current();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) => {
      if (current.isEditable) onChangeRef.current(current.getJSON());
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor, editorRef]);

  // Activate / deactivate in place: the same editor, editable or not.
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(active, false);
    if (!active) {
      setSlotEditor((current) => (current === editor ? null : current));
      return;
    }
    setSlotEditor(() => editor);
    const at = pointer.current;
    pointer.current = null;
    const pos = at ? editor.view.posAtCoords({ left: at.x, top: at.y })?.pos : null;
    if (typeof pos === "number") {
      editor.chain().focus().setTextSelection(pos).run();
    } else {
      editor.commands.focus("start");
    }
  }, [active, editor, setSlotEditor, pointer]);

  useEffect(
    () => () => {
      if (editor) setSlotEditor((current) => (current === editor ? null : current));
    },
    [editor, setSlotEditor],
  );

  // Follow the document (edits on another page, collaborators) when idle.
  useEffect(() => {
    if (!editor || active) return;
    const next = doc ?? emptyBandDoc();
    if (JSON.stringify(editor.getJSON()) !== JSON.stringify(next)) {
      editor.commands.setContent(next, { emitUpdate: false });
    }
  }, [doc, active, editor]);

  // The page switched variant (e.g. "different first page" turned on) while
  // being edited: keep editing, now the variant this page shows.
  const shownVariant = useRef(variant);
  useEffect(() => {
    if (!editor || shownVariant.current === variant) return;
    shownVariant.current = variant;
    editor.commands.setContent(doc ?? emptyBandDoc(), { emitUpdate: false });
    if (active) editor.commands.focus("start");
  }, [variant, doc, active, editor]);

  return <EditorContent editor={editor} />;
}

function BandBar({
  band,
  variant,
  section,
  linked,
  editing,
  onInsertField,
}: {
  band: BandKind;
  variant: BandVariant;
  section: number;
  linked: boolean;
  editing: HeaderFooterEditing;
  onInsertField: (kind: PageFieldKind) => void;
}) {
  const [fieldMenu, setFieldMenu] = useState<HTMLElement | null>(null);
  const header = resolveBand(editing.sections, "header", section).set;
  const footer = resolveBand(editing.sections, "footer", section).set;
  const hasFirst = "first" in header || "first" in footer;
  const hasEven = "even" in header || "even" in footer;
  const name = band === "header" ? "header" : "footer";
  const title = `${editing.sectionCount > 1 ? `Section ${section + 1} · ` : ""}${VARIANT_LABELS[variant]}${name}`;
  return (
    <Box
      data-band-bar
      role="toolbar"
      aria-label={`${title} options`}
      // Keep focus (and the selection) in the band editor.
      onMouseDown={(event) => event.preventDefault()}
      sx={{
        position: "absolute",
        left: 0,
        ...(band === "header" ? { bottom: "100%", mb: 0.75 } : { top: "100%", mt: 0.75 }),
        display: "flex",
        alignItems: "center",
        width: "max-content",
        gap: 0.5,
        px: 0.75,
        py: 0.25,
        zIndex: 3,
        borderRadius: 1,
        fontSize: "0.72rem",
        bgcolor: "background.paper",
        color: "text.secondary",
        boxShadow: 2,
        whiteSpace: "nowrap",
        "& .MuiFormControlLabel-label, & .MuiButton-root": { fontSize: "0.72rem" },
      }}
    >
      <Box component="span" sx={{ fontWeight: 700, mr: 0.5, textTransform: "capitalize" }}>
        {title}
      </Box>
      {section > 0 && (
        <FormControlLabel
          sx={{ m: 0 }}
          control={
            <Checkbox
              size="small"
              sx={{ p: 0.25 }}
              checked={linked}
              onChange={(event) => editing.setLinked(band, section, event.target.checked)}
            />
          }
          label="Link to previous"
        />
      )}
      <FormControlLabel
        sx={{ m: 0 }}
        control={
          <Checkbox
            size="small"
            sx={{ p: 0.25 }}
            checked={hasFirst}
            onChange={(event) => editing.setVariantEnabled("first", event.target.checked, section)}
          />
        }
        label="Different first page"
      />
      <FormControlLabel
        sx={{ m: 0 }}
        control={
          <Checkbox
            size="small"
            sx={{ p: 0.25 }}
            checked={hasEven}
            onChange={(event) => editing.setVariantEnabled("even", event.target.checked, section)}
          />
        }
        label="Different odd & even"
      />
      <Button
        size="small"
        aria-haspopup="menu"
        onClick={(event) => setFieldMenu(event.currentTarget)}
      >
        Insert field
      </Button>
      <Menu
        anchorEl={fieldMenu}
        open={!!fieldMenu}
        onClose={() => setFieldMenu(null)}
        // Keep the band editor focused so the field lands at the caret.
        disableAutoFocus
        disableRestoreFocus
        slotProps={{ list: { onMouseDown: (event: React.MouseEvent) => event.preventDefault() } }}
      >
        {(Object.keys(FIELD_LABELS) as (keyof typeof FIELD_LABELS)[]).map((kind) => (
          <MenuItem
            key={kind}
            dense
            onClick={() => {
              setFieldMenu(null);
              onInsertField(kind);
            }}
          >
            {FIELD_LABELS[kind]}
          </MenuItem>
        ))}
      </Menu>
      <Button size="small" color="error" onClick={() => editing.removeBand(band, section)}>
        Remove {name}
      </Button>
    </Box>
  );
}

/**
 * A running header or footer on one page sheet: the band variant that applies
 * to this page, page fields filled in, editable in place when the document is.
 * An empty band stays out of the page flow (in the margin) so it never shifts
 * the body; once it has content it joins the page.
 */
export function HeaderFooterBand({
  band,
  pageIndex,
  sectionIndex = 0,
  firstInSection = pageIndex === 0,
  sectionPageCount,
  marginSx,
}: {
  band: BandKind;
  pageIndex: number;
  sectionIndex?: number;
  firstInSection?: boolean;
  sectionPageCount?: number;
  marginSx: Record<"top" | "right" | "bottom" | "left", PageSpacing>;
}) {
  const instance = useId();
  const editing = useContext(HeaderFooterEditingContext);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const bandRef = useRef<HTMLDivElement | null>(null);

  // Publish where this band sits on its page (and the page's size and
  // margins) as CSS variables, so floating Word images land where Word puts
  // them (see lib/imageFloat).
  useLayoutEffect(() => {
    const element = bandRef.current;
    const sheet = element?.closest("[data-pages-page]") as HTMLElement | null;
    if (!element || !sheet) return;
    const update = () => {
      const band = element.getBoundingClientRect();
      const page = sheet.getBoundingClientRect();
      const style = getComputedStyle(sheet);
      const set = (name: string, value: number) => element.style.setProperty(name, `${value}px`);
      set("--band-page-left", band.left - page.left);
      set("--band-page-top", band.top - page.top);
      set("--page-width", page.width);
      set("--page-height", page.height);
      set("--page-margin-left", parseFloat(style.paddingLeft) || 0);
      set("--page-margin-right", parseFloat(style.paddingRight) || 0);
      set("--page-margin-top", parseFloat(style.paddingTop) || 0);
      set("--page-margin-bottom", parseFloat(style.paddingBottom) || 0);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(sheet);
    observer.observe(element);
    return () => observer.disconnect();
  });

  if (!editing) return null;

  // This section's band, or the one it links to (Word's "Link to previous").
  const { set, owner, linked } = resolveBand(editing.sections, band, sectionIndex);
  const { variant, doc } = bandForPage(set, pageIndex, firstInSection);
  const key = `${instance}:${band}`;
  const active = editing.activeKey === key;
  const hasContent = bandHasContent(doc);
  if (!hasContent && !editing.editable) return null;

  const inMargin = !hasContent;
  const isHeader = band === "header";
  const name = isHeader ? "header" : "footer";
  const label = `${VARIANT_LABELS[variant]}${name}`.toLowerCase();
  const canActivate = editing.editable && !active;

  return (
    <Box
      ref={bandRef}
      data-header-footer={band}
      data-variant={variant}
      contentEditable={false}
      suppressContentEditableWarning
      role={canActivate ? "button" : undefined}
      aria-label={canActivate ? `Edit ${label}` : undefined}
      tabIndex={canActivate ? 0 : undefined}
      onMouseDown={(event) => {
        if (!canActivate) return;
        event.preventDefault();
        pointer.current = { x: event.clientX, y: event.clientY };
        editing.setActiveKey(key);
      }}
      onKeyDown={(event) => {
        if (canActivate && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          editing.setActiveKey(key);
        }
      }}
      sx={{
        flexShrink: 0,
        fontSize: "0.72em",
        letterSpacing: "0.01em",
        color: "text.secondary",
        cursor: canActivate ? "text" : undefined,
        ...(inMargin
          ? {
              position: "absolute",
              left: 0,
              right: 0,
              pl: marginSx.left,
              pr: marginSx.right,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              ...(isHeader
                ? { top: 0, height: marginSx.top }
                : { bottom: 0, height: marginSx.bottom }),
              opacity: active ? 1 : 0,
              transition: "opacity 0.15s ease",
              "&:hover, &:focus-within": { opacity: 1 },
              // Touch screens can't hover: keep the empty band discoverable.
              "@media (hover: none)": { opacity: active ? 1 : 0.6 },
            }
          : {
              position: "relative",
              pb: isHeader ? 1 : 0,
              mb: isHeader ? 1.5 : 0,
              mt: isHeader ? 0 : 1.5,
              pt: isHeader ? 0 : 1,
              borderBottom: isHeader ? "1px solid" : "none",
              borderTop: isHeader ? "none" : "1px solid",
              borderColor: "divider",
            }),
        // TipTap tags every editor `.tiptap`; undo the body editor's app-wide
        // rules (300px min-height, 17px type) for band editors.
        "& .header-footer-band": {
          outline: "none",
          minHeight: 0,
          padding: 0,
          fontSize: "inherit",
          lineHeight: 1.4,
          fontFamily: "inherit",
          // An empty band shows its "Add header" hint instead of the editor.
          ...(!hasContent && !active ? { visibility: "hidden" } : {}),
        },
        // The page's body-text style must not reach the band; the band's own
        // formatting is inline, so it still wins.
        "& p": {
          margin: 0,
          textAlign: "inherit",
          fontSize: "inherit",
          lineHeight: "inherit",
          color: "inherit",
          fontWeight: "inherit",
        },
        "& h1, & h2, & h3, & h4": { margin: 0 },
        "& [data-band-row]": {
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: 2,
          alignItems: "start",
        },
        "& [data-band-cell]:nth-of-type(1)": { textAlign: "left" },
        "& [data-band-cell]:nth-of-type(2)": { textAlign: "center" },
        "& [data-band-cell]:nth-of-type(3)": { textAlign: "right" },
        "& img": { maxHeight: "1in", width: "auto" },
        ...(editing.editable
          ? active
            ? { outline: "1px solid", outlineColor: "secondary.main", outlineOffset: "3px" }
            : {
                "&:hover": {
                  outline: "1px dashed",
                  outlineColor: "divider",
                  outlineOffset: "3px",
                },
              }
          : {}),
        ...(!hasContent && !active
          ? {
              "&::after": {
                content: `"Add ${name}"`,
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontStyle: "italic",
                opacity: 0.7,
                pointerEvents: "none",
              },
            }
          : {}),
      }}
    >
      {active && (
        <BandBar
          band={band}
          variant={variant}
          section={sectionIndex}
          linked={linked}
          editing={editing}
          onInsertField={(kind) =>
            editorRef.current?.chain().focus().insertPageField(kind).run()
          }
        />
      )}
      <BandPageContext.Provider
        value={{ pageIndex, pageCount: editing.pageCount, sectionPageCount, ...editing.fieldContext }}
      >
        <BandEditor
          doc={doc}
          variant={variant}
          active={active}
          label={label}
          onChange={(next) => editing.onChange(band, variant, next, owner)}
          onDone={() => editing.setActiveKey(null)}
          setSlotEditor={editing.setSlotEditor}
          pointer={pointer}
          editorRef={editorRef}
        />
      </BandPageContext.Provider>
    </Box>
  );
}
