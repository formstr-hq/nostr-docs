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
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { Step, StepMap } from "@tiptap/pm/transform";
import { bandDocOf, findBandNode } from "./extensions/PageHeaderFooter";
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
  /** The body editor: bands are nodes in its document. */
  bodyEditor: Editor | null;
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

/** Meta on band-editor transactions that mirror the body document. */
const FROM_BODY = "bandFromBody";

/**
 * A band's editor on one page sheet, bound to the band node in the body
 * document (ProseMirror's nested-editor pattern): local steps are mapped into
 * the body at the node's position, and body changes to the node — another
 * page's editor, or collaborators merged by Yjs — come back as a minimal diff
 * that keeps the caret. So band text merges character by character, like the
 * body.
 */
function BandEditor({
  band,
  variant,
  section,
  fallback,
  bodyEditor,
  active,
  label,
  onDone,
  setSlotEditor,
  pointerRef,
  editorRef,
}: {
  band: BandKind;
  variant: BandVariant;
  /** The section whose band this is (its own, or the one it links to). */
  section: number;
  /** Shown while the band has no node (a template's text slots, or empty). */
  fallback: JSONContent | undefined;
  bodyEditor: Editor | null;
  active: boolean;
  label: string;
  onDone: () => void;
  setSlotEditor: HeaderFooterEditing["setSlotEditor"];
  /** Where the activating click landed, to put the caret there. */
  pointerRef: MutableRefObject<{ x: number; y: number } | null>;
  editorRef: MutableRefObject<Editor | null>;
}) {
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const initial = () => {
    const target = bodyEditor ? findBandNode(bodyEditor.state.doc, band, variant, section) : null;
    return target ? bandDocOf(target.node) : (fallback ?? emptyBandDoc());
  };
  const editor = useEditor({
    extensions: headerFooterExtensions,
    content: initial(),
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
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor, editorRef]);

  // Local edits → the body document.
  useEffect(() => {
    if (!editor || !bodyEditor) return;
    let seen = !!findBandNode(bodyEditor.state.doc, band, variant, section);
    const forward = ({
      transaction,
      appendedTransactions = [],
    }: {
      transaction: Transaction;
      appendedTransactions?: Transaction[];
    }) => {
      // Every local change, including what plugins append (also after a sync
      // from the body), so this editor and the band node never drift apart.
      const local = [
        ...(transaction.getMeta(FROM_BODY) ? [] : [transaction]),
        ...appendedTransactions,
      ].filter((tr) => tr.docChanged);
      // Only the band being edited writes; read-only copies on other pages
      // are re-synced from the body by the next diff.
      if (local.length === 0 || !editor.isEditable) return;
      const target = findBandNode(bodyEditor.state.doc, band, variant, section);
      if (!target) {
        // Removed elsewhere (e.g. "different first page" turned off by a
        // collaborator): stop editing rather than bring it back.
        if (seen) {
          onDoneRef.current();
          return;
        }
        // First edit of a band that has no node yet: create it.
        bodyEditor.commands.setBand(band, variant, editor.getJSON(), section);
        seen = true;
        return;
      }
      seen = true;
      const tr = bodyEditor.state.tr;
      const offset = StepMap.offset(target.pos + 1);
      let mapped = true;
      for (const step of local.flatMap((tr) => tr.steps)) {
        try {
          const outer = Step.fromJSON(bodyEditor.schema, step.toJSON()).map(offset);
          if (!outer || tr.maybeStep(outer).failed) {
            mapped = false;
            break;
          }
        } catch {
          mapped = false;
          break;
        }
      }
      if (!mapped) {
        // Out of sync (should not happen): replace the band's content.
        bodyEditor.commands.setBand(band, variant, editor.getJSON(), section);
        return;
      }
      bodyEditor.view.dispatch(tr.setMeta("addToHistory", false));
    };
    editor.on("transaction", forward);
    return () => {
      editor.off("transaction", forward);
    };
  }, [editor, bodyEditor, band, variant, section]);

  // Body document → this editor (minimal diff, caret preserved).
  useEffect(() => {
    if (!editor || !bodyEditor) return;
    let last: ProseMirrorNode | null = null;
    const follow = () => {
      const target = findBandNode(bodyEditor.state.doc, band, variant, section);
      if (!target || target.node === last) return;
      last = target.node;
      let next: ProseMirrorNode;
      try {
        next = editor.schema.nodeFromJSON(bandDocOf(target.node));
      } catch {
        return;
      }
      const current = editor.state.doc;
      const start = current.content.findDiffStart(next.content);
      if (start == null) return;
      const end = current.content.findDiffEnd(next.content);
      if (!end) return;
      let { a: endA, b: endB } = end;
      const overlap = start - Math.min(endA, endB);
      if (overlap > 0) {
        endA += overlap;
        endB += overlap;
      }
      editor.view.dispatch(
        editor.state.tr
          .replace(start, endA, next.slice(start, endB))
          .setMeta(FROM_BODY, true)
          .setMeta("addToHistory", false),
      );
    };
    follow();
    bodyEditor.on("transaction", follow);
    return () => {
      bodyEditor.off("transaction", follow);
    };
  }, [editor, bodyEditor, band, variant, section]);

  // No node yet: show the fallback (template slots, or an empty band).
  useEffect(() => {
    if (!editor || active) return;
    if (bodyEditor && findBandNode(bodyEditor.state.doc, band, variant, section)) return;
    const next = fallback ?? emptyBandDoc();
    if (JSON.stringify(editor.getJSON()) !== JSON.stringify(next)) {
      editor.commands.setContent(next, { emitUpdate: false });
    }
  }, [editor, bodyEditor, band, variant, section, fallback, active]);

  // Activate / deactivate in place: the same editor, editable or not.
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(active, false);
    if (!active) {
      setSlotEditor((current) => (current === editor ? null : current));
      return;
    }
    setSlotEditor(() => editor);
    const at = pointerRef.current;
    pointerRef.current = null;
    const pos = at ? editor.view.posAtCoords({ left: at.x, top: at.y })?.pos : null;
    if (typeof pos === "number") {
      editor.chain().focus().setTextSelection(pos).run();
    } else {
      editor.commands.focus("start");
    }
  }, [active, editor, setSlotEditor, pointerRef]);

  useEffect(
    () => () => {
      if (editor) setSlotEditor((current) => (current === editor ? null : current));
    },
    [editor, setSlotEditor],
  );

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
  word = false,
  wordPlace,
}: {
  band: BandKind;
  pageIndex: number;
  sectionIndex?: number;
  firstInSection?: boolean;
  sectionPageCount?: number;
  marginSx: Record<"top" | "right" | "bottom" | "left", PageSpacing>;
  /** A page from Word: the band is drawn like the body text, as Word draws it. */
  word?: boolean;
  /**
   * Where Word puts this band on a fixed page: `distancePx` from the page
   * edge, in a margin `marginPx` deep. The text stays clear of the margin
   * unless the band runs out of it, as in Word.
   */
  wordPlace?: { marginPx: number; distancePx: number };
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
        fontSize: word ? "1em" : "0.72em",
        letterSpacing: word ? "normal" : "0.01em",
        color: word ? "inherit" : "text.secondary",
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
          : wordPlace
            ? {
                position: "relative",
                display: "flex",
                flexDirection: "column",
                justifyContent: isHeader ? "flex-start" : "flex-end",
                // Pulled from the text's edge to Word's distance from the page
                // edge, and as tall as the rest of the margin at least, so the
                // text moves only for a band that runs past it.
                minHeight: `${Math.max(0, wordPlace.marginPx - wordPlace.distancePx)}px`,
                ...(isHeader
                  ? { mt: `${wordPlace.distancePx - wordPlace.marginPx}px` }
                  : { mb: `${wordPlace.distancePx - wordPlace.marginPx}px` }),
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
          band={band}
          variant={variant}
          section={owner}
          fallback={doc}
          bodyEditor={editing.bodyEditor}
          active={active}
          label={label}
          onDone={() => editing.setActiveKey(null)}
          setSlotEditor={editing.setSlotEditor}
          pointerRef={pointer}
          editorRef={editorRef}
        />
      </BandPageContext.Provider>
    </Box>
  );
}
