import { alpha } from "@mui/material/styles";
import {
  Box,
  Button,
  ButtonBase,
  IconButton,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
  Divider,
  Tooltip,
  Typography,
  FormControl,
  Select,
} from "@mui/material";
import VpnKeyIcon from "@mui/icons-material/VpnKey";
import EditIcon from "@mui/icons-material/Edit";
import VisibilityIcon from "@mui/icons-material/Visibility";
import EditNoteIcon from "@mui/icons-material/EditNote";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import SaveAltIcon from "@mui/icons-material/SaveAlt";
import DeleteIcon from "@mui/icons-material/Delete";
import ShareIcon from "@mui/icons-material/Share";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import { useNavigate } from "react-router-dom";
import CloudOffIcon from "@mui/icons-material/CloudOff";
import SmartphoneIcon from "@mui/icons-material/Smartphone";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import FullscreenExitIcon from "@mui/icons-material/FullscreenExit";
import CropFreeIcon from "@mui/icons-material/CropFree";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import type { Event } from "nostr-tools";
import RelayPresenceIndicator from "../RelayPresenceIndicator";
import FormatBoldIcon from "@mui/icons-material/FormatBold";
import FormatItalicIcon from "@mui/icons-material/FormatItalic";
import HorizontalSplitIcon from "@mui/icons-material/HorizontalSplit";
import InsertPageBreakIcon from "@mui/icons-material/InsertPageBreak";
import TuneIcon from "@mui/icons-material/Tune";
import StickyNote2OutlinedIcon from "@mui/icons-material/StickyNote2Outlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import FormatListBulletedIcon from "@mui/icons-material/FormatListBulleted";
import FormatListNumberedIcon from "@mui/icons-material/FormatListNumbered";
import CodeIcon from "@mui/icons-material/Code";
import LinkIcon from "@mui/icons-material/Link";
import FormatQuoteIcon from "@mui/icons-material/FormatQuote";
import UndoIcon from "@mui/icons-material/Undo";
import RedoIcon from "@mui/icons-material/Redo";
import FormatIndentIncreaseIcon from "@mui/icons-material/FormatIndentIncrease";
import FormatIndentDecreaseIcon from "@mui/icons-material/FormatIndentDecrease";
import TableChartIcon from "@mui/icons-material/TableChart";
import AttachFileIcon from "@mui/icons-material/AttachFile";
import FileDownloadIcon from "@mui/icons-material/FileDownload";
import DescriptionIcon from "@mui/icons-material/Description";
import HtmlIcon from "@mui/icons-material/Html";
import TextSnippetIcon from "@mui/icons-material/TextSnippet";
import PictureAsPdfIcon from "@mui/icons-material/PictureAsPdf";
import ArticleOutlinedIcon from "@mui/icons-material/ArticleOutlined";
import { useState, useRef, useEffect } from "react";
import { InputBase } from "@mui/material";
import { useUser } from "../../contexts/UserContext";
import { useDocMetadata } from "../../contexts/DocMetadataContext";
import { useRelays } from "../../contexts/RelayContext";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import DictationButton from "../dictation/DictationButton";
import TextSuggestButton from "../textSuggest/TextSuggestButton";
import ParagraphFlowMenu from "./ParagraphFlowMenu";
import type { TextSuggestState } from "../../lib/textSuggest/types";
import type { ProofreadStatus } from "../../hooks/textSuggest/useProofreadRequest";
import { sha256Hex } from "../../utils/fileEncryption";
import { useBlossomServers } from "../../contexts/BlossomContext";
import { loadFontResources, saveFontResource } from "../../lib/fontStore";
import {
  SYSTEM_FONT_FAMILY,
  cssFontFamily,
  type CanvasMode,
} from "../../lib/docLayout";
import { uploadBinaryToBlossom } from "../../blossom/client";
import { registerFontFaceFromBlob } from "../../lib/fontRegister";
import { blossomFetch } from "../../blossom/request";

const DEFAULT_FONT_FAMILIES = [
  SYSTEM_FONT_FAMILY,
  "Inter",
  "Arial",
  "Comic Sans MS",
  "Courier New",
  "Georgia",
  "Impact",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
];

const FONT_SIZES_PT = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];

/** Read a TipTap fontSize attribute ("12pt", legacy "16px") as points. */
function parseFontSizePt(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^([\d.]+)\s*(pt|px)?$/i);
  if (!match) return null;
  const size = Number(match[1]);
  if (!Number.isFinite(size) || size <= 0) return null;
  const pt = match[2]?.toLowerCase() === "px" ? (size * 72) / 96 : size;
  return Math.round(pt * 2) / 2;
}

const FONT_FILE_FORMATS = {
  ".woff2": { format: "woff2" },
  ".woff": { format: "woff" },
  ".ttf": { format: "truetype" },
  ".otf": { format: "opentype" },
} as const;

function makeUniqueFontFamily(baseName: string, existingFamilies: string[]) {
  let candidate = baseName.trim() || "Uploaded Font";
  let suffix = 2;

  while (existingFamilies.includes(candidate)) {
    candidate = `${baseName.trim() || "Uploaded Font"} ${suffix}`;
    suffix += 1;
  }

  return candidate;
}

async function resolveStoredFontBlob(entry: { blob: Blob; mimeType: string; blossomUrl?: string }) {
  if (entry.blossomUrl) {
    try {
      const response = await blossomFetch(entry.blossomUrl);
      if (response.ok) {
        const blob = await response.blob();
        if (blob.size > 0) {
          return blob;
        }
      }
    } catch (error) {
      console.warn("Failed to fetch stored font from Blossom, falling back to local copy:", error);
    }
  }

  return entry.blob;
}

type EditorMode = "edit" | "preview" | "split";

type Props = {
  mode: EditorMode;
  saving: boolean;
  /** Saving is blocked (the page body hasn't loaded). */
  saveDisabled?: boolean;
  /** Shown on the Save button while it is disabled. */
  saveDisabledReason?: string;
  onSetMode: (mode: EditorMode) => void;
  onSave: () => void;
  handleDelete: () => void;
  onShare: () => void;
  editor: Editor | null;
  /** Formatting is unavailable for now (a live session is still connecting). */
  formattingDisabled?: boolean;
  focusMode: boolean;
  onToggleFocusMode: () => void;
  isViewOnly: boolean;
  /** Latest signed event for this page, for the relay-coverage indicator. */
  relayEvent?: Event | null;
  /** Decrypted content of relayEvent, for the Blossom storage mark. */
  relayContent?: string | null;
  onAttachFile?: (files: FileList) => void;
  uploading?: boolean;
  isLocalOnly?: boolean;
  onToggleLocalOnly?: () => void;
  showLocalOnlyToggle?: boolean;
  /** Desktop: the open document is a file on this computer. */
  localFile?: { reveal: () => void; forget: () => void };
  onSaveToComputer?: () => void;
  /** Desktop: shows the page's Word copy in its folder. */
  onShowFolderCopy?: () => void;
  onExportMarkdown?: () => void;
  onExportHtml?: () => void;
  onExportPlainText?: () => void;
  onExportPdf?: () => void;
  onExportDoc?: () => void;
  showComments?: boolean;
  onToggleComments?: () => void;
  documentAddress?: string;
  heuristicTitle?: string;
  hasEditKey?: boolean;
  textSuggestState?: TextSuggestState;
  textSuggestEnabled?: boolean;
  onToggleTextSuggest?: (next: boolean) => void;
  onTextSuggestSettingsSaved?: () => void | Promise<void>;
  onOpenPageSetup?: () => void;
  canvasType?: CanvasMode;
  onToggleCanvas?: () => void;
  pageViewMode?: "fixed" | "responsive";
  onTogglePageViewMode?: () => void;
  onInsertPageLink?: () => void;
  baseFontFamily?: string;
  onBaseFontChange?: (family: string) => void;
  baseFontSizePt?: number;
  onBaseFontSizeChange?: (sizePt: number) => void;
  accentColor?: string;
  onAccentColorChange?: (color: string) => void;
  onTextColorChange?: (color: string) => void;
  proofreadDocumentLength?: number;
  proofreadStatus?: ProofreadStatus;
  onProofread?: (instruction: string) => Promise<void>;
  onCancelProofread?: () => void;
};

export function EditorToolbar({
  mode,
  saving,
  saveDisabled = false,
  saveDisabledReason,
  onSetMode,
  onSave,
  handleDelete,
  onShare,
  editor,
  formattingDisabled = false,
  focusMode,
  onToggleFocusMode,
  isViewOnly,
  relayEvent = null,
  relayContent = null,
  onAttachFile,
  uploading,
  isLocalOnly = false,
  onToggleLocalOnly,
  showLocalOnlyToggle = false,
  onExportMarkdown,
  onExportHtml,
  onExportPlainText,
  onExportPdf,
  onExportDoc,
  showComments,
  onToggleComments,
  localFile,
  onSaveToComputer,
  onShowFolderCopy,
  documentAddress,
  heuristicTitle,
  hasEditKey = false,
  textSuggestState = { kind: "disabled" },
  textSuggestEnabled = false,
  onToggleTextSuggest,
  onTextSuggestSettingsSaved,
  onOpenPageSetup,
  canvasType = "notes",
  onToggleCanvas,
  pageViewMode = "fixed",
  onTogglePageViewMode,
  onInsertPageLink,
  baseFontFamily = SYSTEM_FONT_FAMILY,
  onBaseFontChange,
  baseFontSizePt = 11,
  onBaseFontSizeChange,
  accentColor = "#2563EB",
  onAccentColorChange,
  onTextColorChange,
  proofreadDocumentLength = 0,
  proofreadStatus = { kind: "idle" },
  onProofread,
  onCancelProofread,
}: Props) {
  const navigate = useNavigate();
  const { user, loginModal } = useUser();
  const { relays } = useRelays();
  const { servers: blossomServers } = useBlossomServers();
  const [availableFonts, setAvailableFonts] = useState<string[]>([
    ...DEFAULT_FONT_FAMILIES,
  ]);
  const uploadedFontResourcesRef = useRef<
    { family: string; objectUrl: string; styleEl: HTMLStyleElement }[]
  >([]);
  const fontUploadInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      uploadedFontResourcesRef.current.forEach(({ objectUrl, styleEl }) => {
        URL.revokeObjectURL(objectUrl);
        styleEl.remove();
      });
      uploadedFontResourcesRef.current = [];
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const storedFonts = await loadFontResources().catch(() => []);
      if (cancelled || storedFonts.length === 0) return;

      const families = new Set<string>();
      const existingFamilies = new Set(uploadedFontResourcesRef.current.map((resource) => resource.family));

      for (const entry of storedFonts) {
        if (existingFamilies.has(entry.family)) continue;
        const blob = await resolveStoredFontBlob(entry);
        const { objectUrl, styleEl } = registerFontFaceFromBlob(entry.family, blob, entry.format);
        uploadedFontResourcesRef.current.push({ family: entry.family, objectUrl, styleEl });
        families.add(entry.family);
      }

      if (families.size > 0) {
        setAvailableFonts((current) => Array.from(new Set([...current, ...families])));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleUploadFontFile = async (file: File) => {
    const extension = `.${file.name.split(".").pop()?.toLowerCase() || ""}`;
    const fontFormat = Object.prototype.hasOwnProperty.call(FONT_FILE_FORMATS, extension)
      ? FONT_FILE_FORMATS[extension as keyof typeof FONT_FILE_FORMATS]
      : undefined;

    if (!fontFormat) {
      window.alert("Upload a font file in .woff2, .woff, .ttf, or .otf format.");
      return;
    }

    const baseName = file.name.replace(/\.[^.]+$/, "").replace(/[ _]+/g, " ").trim();
    const family = makeUniqueFontFamily(baseName, availableFonts);
    const { objectUrl, styleEl } = registerFontFaceFromBlob(family, file, fontFormat.format);
    uploadedFontResourcesRef.current.push({ family, objectUrl, styleEl });
    setAvailableFonts((fonts) => (fonts.includes(family) ? fonts : [...fonts, family]));
    applyFontFamily(family);

    await saveFontResource({
      family,
      blob: file,
      format: fontFormat.format,
      mimeType: file.type || "application/octet-stream",
      addedAt: Date.now(),
    });

    if (blossomServers.length > 0) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const sha256 = await sha256Hex(bytes);

      try {
        const blossomUrl = await uploadBinaryToBlossom(
          blossomServers,
          bytes,
          sha256,
          file.type || "application/octet-stream",
        );
        await saveFontResource({
          family,
          blob: file,
          format: fontFormat.format,
          mimeType: file.type || "application/octet-stream",
          addedAt: Date.now(),
          blossomUrl,
        });
      } catch (error) {
        console.warn("Font uploaded locally, but Blossom mirror failed:", error);
      }
    }
  };

  const openFontFilePicker = () => {
    fontUploadInputRef.current?.click();
  };

  const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null);
  const [tableMenuAnchor, setTableMenuAnchor] = useState<null | HTMLElement>(null);
  const tableMenuOpen = Boolean(tableMenuAnchor);

  const exportButtonRef = useRef<HTMLLIElement>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const menuOpen = Boolean(menuAnchor);

  const showFormatting = (mode === "edit" || mode === "split") && !!editor;
  const isInTable = useEditorState({
    editor,
    selector: ({ editor: e }) => e?.isActive("table") ?? false,
  });
  const activeTextColor =
    useEditorState({
      editor,
      selector: ({ editor: e }) =>
        (e?.getAttributes("textStyle").color as string | undefined) ??
        "#111827",
    }) || "#111827";
  // Font and size apply to the selected text as inline textStyle marks. With
  // nothing selected they change the document defaults in Page setup, so the
  // pickers stay useful for whole-document restyling.
  const hasTextSelection =
    useEditorState({
      editor,
      selector: ({ editor: e }) => (e ? !e.state.selection.empty : false),
    }) ?? false;
  const inlineFontFamily = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      (e?.getAttributes("textStyle").fontFamily as string | undefined) ?? null,
  });
  const inlineFontSize = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      (e?.getAttributes("textStyle").fontSize as string | undefined) ?? null,
  });
  const activeFontFamily = inlineFontFamily || baseFontFamily;
  const fontOptions = activeFontFamily && !availableFonts.includes(activeFontFamily)
    ? [...availableFonts, activeFontFamily]
    : availableFonts;
  const activeFontSizePt = parseFontSizePt(inlineFontSize) ?? baseFontSizePt;
  const fontSizeOptions = FONT_SIZES_PT.includes(activeFontSizePt)
    ? FONT_SIZES_PT
    : [...FONT_SIZES_PT, activeFontSizePt].sort((a, b) => a - b);

  const applyFontFamily = (family: string) => {
    if (editor && !editor.state.selection.empty) {
      const chain = editor.chain().focus();
      // Picking the document font (or the system default) clears the override
      // instead of pinning it, so the text follows the document font.
      (family === baseFontFamily || family === SYSTEM_FONT_FAMILY
        ? chain.unsetFontFamily()
        : chain.setFontFamily(family)
      ).run();
      return;
    }
    onBaseFontChange?.(family);
  };

  const applyFontSize = (sizePt: number) => {
    if (editor && !editor.state.selection.empty) {
      const chain = editor.chain().focus();
      (sizePt === baseFontSizePt
        ? chain.unsetFontSize()
        : chain.setFontSize(`${sizePt}pt`)
      ).run();
      return;
    }
    onBaseFontSizeChange?.(sizePt);
  };

  const handleLink = () => {
    if (!editor) return;
    const url = window.prompt("Enter URL");
    if (url) {
      editor.chain().focus().setLink({ href: url }).run();
    }
  };

  return (
    <>
      {/* ── Top Navigation & Action Header (Attached to Editor Box) ── */}
      <Box
        sx={{
          py: 1,
          px: { xs: 1.5, sm: 2 },
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1.5,
          minHeight: 56,
          bgcolor: (t) =>
            t.palette.mode === "dark"
              ? alpha(t.palette.common.black, 0.45)
              : alpha(t.palette.common.black, 0.04),
          borderBottom: "1px solid",
          borderColor: "divider",
          flexShrink: 0,
        }}
      >
        {/* Left: Breadcrumbs / Title + Mobile Back */}
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, flex: 1, minWidth: 0 }}>
          <IconButton
            size="small"
            aria-label="Back to pages"
            onClick={() => navigate("/")}
            sx={{
              display: { xs: "inline-flex", md: "none" },
              p: 0.5,
              borderRadius: 1,
              color: "text.secondary",
              "&:hover": { color: "text.primary" },
              flexShrink: 0,
            }}
          >
            <ArrowBackIcon sx={{ fontSize: 20 }} />
          </IconButton>

          {documentAddress ? (
            <ToolbarTitle
              address={documentAddress}
              heuristicTitle={heuristicTitle || "Untitled"}
              canEdit={!isViewOnly}
            />
          ) : (
            <Typography
              variant="body2"
              sx={{ fontWeight: 700, fontSize: "0.92rem", color: "text.primary" }}
            >
              {heuristicTitle || "Untitled"}
            </Typography>
          )}
        </Box>

        {/* Right: Exit Focus + Avatars + 3 relays + Broadcast + History + Share */}
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexShrink: 0 }}>
          {/* Focus Toggle Button */}
          <Button
            size="small"
            onClick={onToggleFocusMode}
            startIcon={
              focusMode ? (
                <FullscreenExitIcon sx={{ fontSize: 17 }} />
              ) : (
                <CropFreeIcon sx={{ fontSize: 16 }} />
              )
            }
            sx={{
              display: { xs: "none", sm: "inline-flex" },
              bgcolor: (t) => alpha(t.palette.secondary.main, 0.18),
              color: "secondary.main",
              fontWeight: 600,
              fontSize: "0.8rem",
              borderRadius: 1,
              px: 1.5,
              py: 0.5,
              textTransform: "none",
              boxShadow: "none",
              "&:hover": {
                bgcolor: (t) => alpha(t.palette.secondary.main, 0.28),
                boxShadow: "none",
              },
            }}
          >
            {focusMode ? "Exit Focus" : "Focus"}
          </Button>

          {/* Document tools: canvas + page setup, visible without opening the
              overflow menu (and available in preview). */}
          {onToggleCanvas && (
            <Tooltip
              title={
                canvasType === "page"
                  ? "Switch to notes view"
                  : "Switch to page view"
              }
            >
              <IconButton
                size="small"
                aria-label={
                  canvasType === "page"
                    ? "Switch to notes view"
                    : "Switch to page view"
                }
                onClick={onToggleCanvas}
                sx={{ display: { xs: "none", sm: "inline-flex" }, color: "text.secondary", p: 0.6 }}
              >
                {canvasType === "page" ? (
                  <StickyNote2OutlinedIcon sx={{ fontSize: 19 }} />
                ) : (
                  <DescriptionOutlinedIcon sx={{ fontSize: 19 }} />
                )}
              </IconButton>
            </Tooltip>
          )}

          {canvasType === "page" && onTogglePageViewMode && (
            <Tooltip
              title={
                pageViewMode === "fixed"
                  ? "Switch to responsive layout"
                  : "Switch to fixed page layout"
              }
            >
              <IconButton
                size="small"
                aria-label={
                  pageViewMode === "fixed"
                    ? "Switch to responsive layout"
                    : "Switch to fixed page layout"
                }
                onClick={onTogglePageViewMode}
                sx={{ display: { xs: "none", sm: "inline-flex" }, color: "text.secondary", p: 0.6 }}
              >
                {pageViewMode === "fixed" ? (
                  <FitScreenIcon sx={{ fontSize: 19 }} />
                ) : (
                  <CropFreeIcon sx={{ fontSize: 19 }} />
                )}
              </IconButton>
            </Tooltip>
          )}

          {onOpenPageSetup && (
            <Tooltip title="Page setup">
              <IconButton
                size="small"
                aria-label="Page setup"
                onClick={onOpenPageSetup}
                sx={{ display: { xs: "none", sm: "inline-flex" }, color: "text.secondary", p: 0.6 }}
              >
                <TuneIcon sx={{ fontSize: 19 }} />
              </IconButton>
            </Tooltip>
          )}

          {/* Preview is read-only; make the way into editing explicit. */}
          {mode === "preview" && !isViewOnly && (
            <Button
              size="small"
              variant="contained"
              color="secondary"
              startIcon={<EditIcon sx={{ fontSize: 15 }} />}
              onClick={() => onSetMode("edit")}
              sx={{
                fontWeight: 600,
                px: 1.5,
                py: 0.5,
                fontSize: "0.8rem",
                borderRadius: 1,
                boxShadow: "none",
                "&:hover": { boxShadow: "none" },
              }}
            >
              Edit
            </Button>
          )}

          {/* Relay coverage for this page — one indicator that both shows
              coverage and offers a re-broadcast (replaces the old static dots
              + separate "live broadcast" button). */}
          {relayEvent && (
            <Box
              sx={{
                display: { xs: "none", sm: "inline-flex" },
                alignItems: "center",
              }}
            >
              <RelayPresenceIndicator event={relayEvent} relays={relays} content={relayContent} />
            </Box>
          )}

          {/* Share Button */}
          <Button
            variant="outlined"
            size="small"
            onClick={onShare}
            sx={{
              color: "text.primary",
              borderColor: (t) => alpha(t.palette.text.primary, 0.15),
              bgcolor: (t) => alpha(t.palette.text.primary, 0.03),
              borderRadius: 1,
              px: 1.75,
              py: 0.5,
              fontSize: "0.82rem",
              fontWeight: 600,
              textTransform: "none",
              "&:hover": {
                borderColor: (t) => alpha(t.palette.text.primary, 0.3),
                bgcolor: (t) => alpha(t.palette.text.primary, 0.06),
              },
            }}
          >
            Share
          </Button>

          {/* Save Action (if logged in / has edit key) */}
          {!isViewOnly && (user || hasEditKey || localFile ? (
            <Tooltip title={saveDisabled && saveDisabledReason ? saveDisabledReason : hasEditKey ? "Saving with shared key" : isLocalOnly ? "Saving to device only" : ""}>
              {/* A disabled button gets no hover events: the span carries the tooltip. */}
              <span>
              <Button
                variant="contained"
                color="secondary"
                size="small"
                onClick={onSave}
                disabled={saveDisabled}
                startIcon={hasEditKey ? <VpnKeyIcon sx={{ fontSize: 14 }} /> : isLocalOnly ? <SmartphoneIcon sx={{ fontSize: 14 }} /> : undefined}
                sx={{
                  fontWeight: 600,
                  px: 1.5,
                  py: 0.5,
                  fontSize: "0.8rem",
                  borderRadius: 1,
                  boxShadow: "none",
                  "&:hover": { boxShadow: "none" },
                }}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
              </span>
            </Tooltip>
          ) : (
            <Button
              variant="contained"
              color="secondary"
              size="small"
              onClick={() => loginModal()}
              sx={{
                fontWeight: 600,
                px: 1.5,
                py: 0.5,
                fontSize: "0.8rem",
                borderRadius: 1,
                boxShadow: "none",
              }}
            >
              Login
            </Button>
          ))}

          {/* Overflow Menu */}
          <IconButton
            size="small"
            aria-label="More actions"
            onClick={(e) => setMenuAnchor(e.currentTarget)}
            sx={{ color: "text.secondary", p: 0.5 }}
          >
            <MoreVertIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </Box>
      </Box>

          <Menu
            anchorEl={menuAnchor}
            open={menuOpen}
            onClose={() => setMenuAnchor(null)}
            slotProps={{
              paper: {
                sx: {
                  minWidth: 200,
                  p: 0.5,
                },
              },
            }}
          >
            {/* Mode items */}
            {!isViewOnly && (
              <>
                <MenuItem
                  selected={mode === "edit"}
                  onClick={() => {
                    onSetMode("edit");
                    setMenuAnchor(null);
                  }}
                >
                  <ListItemIcon>
                    <EditIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText
                    primary="Visual editor"
                    primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  />
                </MenuItem>
                <MenuItem
                  selected={mode === "split"}
                  onClick={() => {
                    onSetMode("split");
                    setMenuAnchor(null);
                  }}
                >
                  <ListItemIcon>
                    <EditNoteIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText
                    primary="Markdown source"
                    primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  />
                </MenuItem>
                <MenuItem
                  selected={mode === "preview"}
                  onClick={() => {
                    onSetMode("preview");
                    setMenuAnchor(null);
                  }}
                >
                  <ListItemIcon>
                    <VisibilityIcon fontSize="small" />
                  </ListItemIcon>
                  <ListItemText
                    primary="Rendered preview"
                    primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  />
                </MenuItem>
                <Divider sx={{ my: 0.5 }} />
              </>
            )}

            {onToggleCanvas && (
              <MenuItem
                onClick={() => {
                  onToggleCanvas();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  {canvasType === "page" ? (
                    <StickyNote2OutlinedIcon fontSize="small" />
                  ) : (
                    <DescriptionOutlinedIcon fontSize="small" />
                  )}
                </ListItemIcon>
                <ListItemText
                  primary={canvasType === "page" ? "Notes view" : "Page view"}
                  secondary={
                    canvasType === "page"
                      ? "Continuous, borderless canvas"
                      : "Paginated document canvas"
                  }
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}

            {canvasType === "page" && onTogglePageViewMode && (
              <MenuItem
                onClick={() => {
                  onTogglePageViewMode();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  {pageViewMode === "fixed" ? (
                    <FitScreenIcon fontSize="small" />
                  ) : (
                    <CropFreeIcon fontSize="small" />
                  )}
                </ListItemIcon>
                <ListItemText
                  primary={
                    pageViewMode === "fixed"
                      ? "Responsive layout"
                      : "Fixed page layout"
                  }
                  secondary={
                    pageViewMode === "fixed"
                      ? "Reflow to the viewport width"
                      : "Preserve page geometry and scroll horizontally"
                  }
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}

            {onOpenPageSetup && (
              <MenuItem
                onClick={() => {
                  onOpenPageSetup();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  <TuneIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary="Page setup"
                  secondary="Size, margins, header & footer"
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}

            {onInsertPageLink && (
              <MenuItem
                onClick={() => {
                  onInsertPageLink();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  <LinkIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary="Link to another page"
                  secondary="Link or create another page"
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}

            {/* Comments Toggle */}
            {onToggleComments && (
              <MenuItem
                onClick={() => {
                  onToggleComments();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  <ChatBubbleOutlineIcon fontSize="small" color={showComments ? "secondary" : "inherit"} />
                </ListItemIcon>
                <ListItemText
                  primary={showComments ? "Hide Comments" : "Show Comments"}
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                />
              </MenuItem>
            )}

            <MenuItem
              onClick={() => {
                onShare();
                setMenuAnchor(null);
              }}
            >
              <ListItemIcon>
                <ShareIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="Share"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
              />
            </MenuItem>

            <MenuItem
              ref={exportButtonRef}
              onClick={(e) => {
                e.stopPropagation();
                // Open the submenu on press (not hover) to avoid it popping open
                // just from the pointer passing over the item.
                setExportOpen((v) => !v);
              }}
            >
              <ListItemIcon>
                <FileDownloadIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="Export"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
              />
              <ChevronRightIcon
                sx={{
                  fontSize: 18,
                  color: "text.secondary",
                  ml: "auto",
                }}
              />
            </MenuItem>

            {onSaveToComputer && (
              <MenuItem
                onClick={() => {
                  onSaveToComputer();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  <SaveAltIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary={localFile ? "Save as…" : "Save to this computer…"}
                  secondary="Ctrl+Shift+S"
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}
            {(localFile || onShowFolderCopy) && (
              <MenuItem
                onClick={() => {
                  if (localFile) localFile.reveal();
                  else onShowFolderCopy?.();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  <FolderOpenIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText
                  primary="Show in folder"
                  secondary={localFile ? undefined : "This page's Word copy"}
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}

            {showLocalOnlyToggle && (
              <MenuItem
                onClick={() => {
                  onToggleLocalOnly?.();
                  setMenuAnchor(null);
                }}
              >
                <ListItemIcon>
                  <CloudOffIcon fontSize="small" color={isLocalOnly ? "secondary" : "inherit"} />
                </ListItemIcon>
                <ListItemText
                  primary="Device only"
                  primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                  secondary={isLocalOnly ? "On · won't sync to relays" : "Off · syncs to relays"}
                  secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                />
              </MenuItem>
            )}

            <Divider sx={{ my: 0.5 }} />

            <MenuItem
              onClick={() => {
                if (localFile) localFile.forget();
                else handleDelete();
                setMenuAnchor(null);
              }}
              sx={{ color: localFile ? "text.primary" : "error.main" }}
            >
              <ListItemIcon sx={{ color: localFile ? "text.secondary" : "error.main" }}>
                <DeleteIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={localFile ? "Remove from list" : "Delete"}
                secondary={localFile ? "The file stays where it is" : undefined}
                secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500, color: "inherit" }}
              />
            </MenuItem>
          </Menu>

          <Menu
            anchorEl={exportButtonRef.current}
            open={exportOpen}
            onClose={() => setExportOpen(false)}
            anchorOrigin={{ vertical: "top", horizontal: "right" }}
            transformOrigin={{ vertical: "top", horizontal: "left" }}
            slotProps={{
              paper: {
                style: {
                  pointerEvents: "auto",
                },
                sx: {
                  minWidth: 200,
                  p: 0.5,
                },
              },
            }}
          >
            <MenuItem
              onClick={() => {
                onExportPdf?.();
                setExportOpen(false);
                setMenuAnchor(null);
              }}
            >
              <ListItemIcon>
                <PictureAsPdfIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="PDF"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                secondary="Print / Save as PDF"
                secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
              />
            </MenuItem>
            <MenuItem
              onClick={() => {
                onExportDoc?.();
                setExportOpen(false);
                setMenuAnchor(null);
              }}
            >
              <ListItemIcon>
                <ArticleOutlinedIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="Word (.docx)"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                secondary="Microsoft Word / Google Docs"
                secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
              />
            </MenuItem>
            <Divider sx={{ my: 0.5 }} />
            <MenuItem
              onClick={() => {
                onExportMarkdown?.();
                setExportOpen(false);
                setMenuAnchor(null);
              }}
            >
              <ListItemIcon>
                <DescriptionIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="Markdown (.md)"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                secondary="Raw markdown source"
                secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
              />
            </MenuItem>
            <MenuItem
              onClick={() => {
                onExportHtml?.();
                setExportOpen(false);
                setMenuAnchor(null);
              }}
            >
              <ListItemIcon>
                <HtmlIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="HTML (.html)"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                secondary="Styled web page"
                secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
              />
            </MenuItem>
            <MenuItem
              onClick={() => {
                onExportPlainText?.();
                setExportOpen(false);
                setMenuAnchor(null);
              }}
            >
              <ListItemIcon>
                <TextSnippetIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary="Plain Text (.txt)"
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                secondary="No formatting"
                secondaryTypographyProps={{ sx: { fontSize: "0.72rem" } }}
              />
            </MenuItem>
          </Menu>


      {/* ── Row 2: formatting buttons (edit/split only) ───── */}
      {showFormatting && (
        <>
          <Divider />
          <Box
            sx={{
              position: "fixed",
              bottom: { xs: 0, sm: 16 },
              left: { xs: 0, sm: "50%" },
              transform: { xs: "none", sm: "translateX(-50%)" },
              width: { xs: "100%", sm: "auto" },
              maxWidth: { xs: "100vw", sm: "calc(100vw - 32px)" },
              zIndex: 1300,
              display: "flex",
              alignItems: "center",
              gap: 0.25,
              flexWrap: "nowrap",
              overflowX: "auto",
              overflowY: "hidden",
              WebkitOverflowScrolling: "touch",
              scrollbarWidth: "none",
              "&::-webkit-scrollbar": { display: "none" },
              px: { xs: 1.25, sm: 1.5 },
              py: { xs: 0.75, sm: 0.5 },
              borderRadius: { xs: 0, sm: 1.5 },
              bgcolor: (t) => alpha(t.palette.background.paper, 0.95),
              border: "1px solid",
              borderColor: (t) => alpha(t.palette.text.primary, 0.08),
              borderBottom: { xs: "none", sm: "1px solid" },
              borderLeft: { xs: "none", sm: "1px solid" },
              borderRight: { xs: "none", sm: "1px solid" },
              borderTop: "1px solid",
              backdropFilter: "blur(16px)",
              boxShadow: (t) => `0 8px 32px ${alpha(t.palette.common.black, 0.35)}`,
              boxSizing: "border-box",
              "& > *": {
                flexShrink: 0,
              },
              ...(formattingDisabled ? { opacity: 0.5, pointerEvents: "none" } : {}),
            }}
            aria-disabled={formattingDisabled || undefined}
          >
            {/* Undo / Redo */}
            <Tooltip title="Undo">
              <span>
                <IconButton
                  size="small"
                  onClick={() => editor.chain().focus().undo().run()}
                  disabled={!editor.can().undo()}
                  sx={{ p: 0.75 }}
                >
                  <UndoIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Redo">
              <span>
                <IconButton
                  size="small"
                  onClick={() => editor.chain().focus().redo().run()}
                  disabled={!editor.can().redo()}
                  sx={{ p: 0.75 }}
                >
                  <RedoIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </span>
            </Tooltip>

            <Divider orientation="vertical" flexItem sx={{ mx: 0.25, borderColor: (t) => alpha(t.palette.text.primary, 0.08) }} />

            {/* Font Family */}
            <Tooltip
              title={hasTextSelection ? "Font (selection)" : "Font (whole document)"}
              placement="top"
            >
              <FormControl size="small" sx={{ minWidth: { xs: 90, sm: 110 } }}>
                <Select
                  value={activeFontFamily}
                  inputProps={{ "aria-label": "Font" }}
                  renderValue={(value) => (
                    <span style={{ fontFamily: cssFontFamily(String(value)), fontSize: "0.78rem" }}>{String(value)}</span>
                  )}
                  onChange={(e) => {
                    const font = e.target.value;
                    if (font === "__UPLOAD_FONT__") {
                      openFontFilePicker();
                    } else {
                      applyFontFamily(String(font));
                    }
                  }}
                  sx={{
                    height: 28,
                    fontSize: "0.75rem",
                    ".MuiSelect-select": { py: 0.25, px: 1 },
                    bgcolor: (t) => alpha(t.palette.action.hover, 0.04),
                    borderRadius: 1,
                    "& .MuiOutlinedInput-notchedOutline": {
                      borderColor: (t) => alpha(t.palette.text.primary, 0.1),
                    },
                  }}
                >
                  {fontOptions.map((font) => (
                    <MenuItem key={font} value={font} style={{ fontFamily: cssFontFamily(font) }}>
                      {font}
                    </MenuItem>
                  ))}
                  <Divider />
                  <MenuItem value="__UPLOAD_FONT__">
                    <em>Upload font (.woff2, .woff, .ttf, .otf)...</em>
                  </MenuItem>
                </Select>
              </FormControl>
            </Tooltip>

            {/* Font size */}
            <Tooltip
              title={hasTextSelection ? "Font size (selection)" : "Font size (whole document)"}
              placement="top"
            >
              <FormControl size="small" sx={{ minWidth: 56 }}>
                <Select
                  value={activeFontSizePt}
                  inputProps={{ "aria-label": "Font size" }}
                  onChange={(e) => applyFontSize(Number(e.target.value))}
                  sx={{
                    height: 28,
                    fontSize: "0.75rem",
                    ".MuiSelect-select": { py: 0.25, px: 1 },
                    bgcolor: (t) => alpha(t.palette.action.hover, 0.04),
                    borderRadius: 1,
                    "& .MuiOutlinedInput-notchedOutline": {
                      borderColor: (t) => alpha(t.palette.text.primary, 0.1),
                    },
                  }}
                >
                  {fontSizeOptions.map((size) => (
                    <MenuItem key={size} value={size}>
                      {size}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Tooltip>

            <input
              ref={fontUploadInputRef}
              type="file"
              accept=".woff2,.woff,.ttf,.otf"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  handleUploadFontFile(file);
                  e.target.value = "";
                }
              }}
            />

            {onAccentColorChange && (
              <Tooltip title="Accent colour">
                <IconButton
                  component="label"
                  size="small"
                  aria-label="Accent colour"
                  sx={{ p: 0.6 }}
                >
                  <Box
                    sx={{
                      width: 16,
                      height: 16,
                      borderRadius: "50%",
                      bgcolor: accentColor,
                      border: "1px solid",
                      borderColor: "divider",
                    }}
                  />
                  <input
                    type="color"
                    value={accentColor}
                    onChange={(e) => onAccentColorChange(e.target.value)}
                    style={{ display: "none" }}
                  />
                </IconButton>
              </Tooltip>
            )}

            {onTextColorChange && (
              <Tooltip title="Text colour (selection)">
                <IconButton
                  component="label"
                  size="small"
                  aria-label="Text colour"
                  sx={{ p: 0.6 }}
                >
                  <Box
                    sx={{
                      fontWeight: 800,
                      fontSize: 16,
                      lineHeight: 1,
                      color: activeTextColor,
                    }}
                  >
                    A
                  </Box>
                  <input
                    type="color"
                    value={activeTextColor}
                    onChange={(e) => onTextColorChange(e.target.value)}
                    style={{ display: "none" }}
                  />
                </IconButton>
              </Tooltip>
            )}

            <Divider orientation="vertical" flexItem sx={{ mx: 0.25, borderColor: (t) => alpha(t.palette.text.primary, 0.08) }} />

            {/* Text style */}
            <Tooltip title="Bold (Ctrl+B)">
              <IconButton
                size="small"
                onClick={() => editor.chain().focus().toggleBold().run()}
                color={editor.isActive("bold") ? "secondary" : "default"}
                sx={{ p: 0.75 }}
              >
                <FormatBoldIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Italic (Ctrl+I)">
              <IconButton
                size="small"
                onClick={() => editor.chain().focus().toggleItalic().run()}
                color={editor.isActive("italic") ? "secondary" : "default"}
                sx={{ p: 0.75 }}
              >
                <FormatItalicIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Inline code">
              <IconButton
                size="small"
                onClick={() => editor.chain().focus().toggleCode().run()}
                color={editor.isActive("code") ? "secondary" : "default"}
                sx={{ p: 0.75 }}
              >
                <CodeIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Link">
              <IconButton
                size="small"
                onClick={handleLink}
                color={editor.isActive("link") ? "secondary" : "default"}
                sx={{ p: 0.75 }}
              >
                <LinkIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>

            <Divider orientation="vertical" flexItem sx={{ mx: 0.25, borderColor: (t) => alpha(t.palette.text.primary, 0.08) }} />

            {/* Headings */}
            {([1, 2, 3] as const).map((level) => (
              <Tooltip key={level} title={`Heading ${level}`}>
                <ButtonBase
                  onClick={() =>
                    editor.chain().focus().toggleHeading({ level }).run()
                  }
                  sx={{
                    width: 26,
                    height: 26,
                    borderRadius: 1,
                    fontSize: "0.65rem",
                    fontWeight: 800,
                    fontFamily: "inherit",
                    color: editor.isActive("heading", { level })
                      ? "secondary.main"
                      : "text.secondary",
                    "&:hover": { bgcolor: "action.hover" },
                    transition: "background-color 0.15s, color 0.15s",
                  }}
                >
                  H{level}
                </ButtonBase>
              </Tooltip>
            ))}

            <Divider orientation="vertical" flexItem sx={{ mx: 0.25, borderColor: (t) => alpha(t.palette.text.primary, 0.08) }} />

            {/* Lists */}
            <Tooltip title="Bullet list">
              <IconButton
                size="small"
                onClick={() => editor.chain().focus().toggleBulletList().run()}
                color={editor.isActive("bulletList") ? "secondary" : "default"}
                sx={{ p: 0.75 }}
              >
                <FormatListBulletedIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Numbered list">
              <IconButton
                size="small"
                onClick={() => editor.chain().focus().toggleOrderedList().run()}
                color={
                  editor.isActive("orderedList") ? "secondary" : "default"
                }
                sx={{ p: 0.75 }}
              >
                <FormatListNumberedIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Indent (Tab)">
              <IconButton
                size="small"
                onClick={() => {
                  if (editor.isActive("listItem")) {
                    editor.chain().focus().sinkListItem("listItem").run();
                  } else {
                    editor.chain().focus().indent().run();
                  }
                }}
                sx={{ p: 0.75 }}
              >
                <FormatIndentIncreaseIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Outdent (Shift+Tab)">
              <IconButton
                size="small"
                onClick={() => {
                  if (editor.isActive("listItem")) {
                    editor.chain().focus().liftListItem("listItem").run();
                  } else {
                    editor.chain().focus().outdent().run();
                  }
                }}
                sx={{ p: 0.75 }}
              >
                <FormatIndentDecreaseIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title="Blockquote">
              <IconButton
                size="small"
                onClick={() => editor.chain().focus().toggleBlockquote().run()}
                color={
                  editor.isActive("blockquote") ? "secondary" : "default"
                }
                sx={{ p: 0.75 }}
              >
                <FormatQuoteIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>

            <Divider orientation="vertical" flexItem sx={{ mx: 0.25, borderColor: (t) => alpha(t.palette.text.primary, 0.08) }} />

            {/* Code block */}
            <Tooltip title="Code block">
              <ButtonBase
                onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                sx={{
                  width: 30,
                  height: 26,
                  borderRadius: 1,
                  fontSize: "0.6rem",
                  fontWeight: 700,
                  fontFamily: "monospace",
                  color: editor.isActive("codeBlock")
                    ? "secondary.main"
                    : "text.secondary",
                  "&:hover": { bgcolor: "action.hover" },
                  transition: "background-color 0.15s, color 0.15s",
                }}
              >
                {"</>"}
              </ButtonBase>
            </Tooltip>

            {/* Table (body only: header/footer slots have no tables) */}
            {"insertTable" in editor.commands && (
            <Tooltip title="Insert table">
              <IconButton
                size="small"
                onClick={() =>
                  editor
                    .chain()
                    .focus()
                    .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                    .run()
                }
                color={isInTable ? "secondary" : "default"}
                sx={{ p: 0.75 }}
              >
                <TableChartIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            )}
            {isInTable && (
              <>
                <Tooltip title="Table options">
                  <ButtonBase
                    onClick={(e) => setTableMenuAnchor(e.currentTarget)}
                    sx={{
                      height: 26,
                      px: 0.5,
                      borderRadius: 1,
                      fontSize: "0.65rem",
                      fontWeight: 700,
                      fontFamily: "inherit",
                      color: "secondary.main",
                      bgcolor: "action.selected",
                      "&:hover": { bgcolor: "action.hover" },
                      transition: "background-color 0.15s, color 0.15s",
                    }}
                  >
                    Table ▾
                  </ButtonBase>
                </Tooltip>
                <Menu
                  anchorEl={tableMenuAnchor}
                  open={tableMenuOpen}
                  onClose={() => setTableMenuAnchor(null)}
                  slotProps={{
                    paper: {
                      sx: {
                        minWidth: 180,
                        p: 0.5,
                      },
                    },
                  }}
                >
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().addRowBefore().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Add row above"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().addRowAfter().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Add row below"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().deleteRow().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Delete row"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <Divider sx={{ my: 0.5 }} />
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().addColumnBefore().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Add column before"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().addColumnAfter().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Add column after"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().deleteColumn().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Delete column"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <Divider sx={{ my: 0.5 }} />
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().toggleHeaderRow().run();
                      setTableMenuAnchor(null);
                    }}
                  >
                    <ListItemText
                      primary="Toggle header row"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                    />
                  </MenuItem>
                  <Divider sx={{ my: 0.5 }} />
                  <MenuItem
                    onClick={() => {
                      editor.chain().focus().deleteTable().run();
                      setTableMenuAnchor(null);
                    }}
                    sx={{ color: "error.main" }}
                  >
                    <ListItemIcon sx={{ color: "error.main" }}>
                      <DeleteIcon fontSize="small" />
                    </ListItemIcon>
                    <ListItemText
                      primary="Delete table"
                      primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500, color: "inherit" }}
                    />
                  </MenuItem>
                </Menu>
              </>
            )}

            {/* Page break (body only) */}
            {"setPageBreak" in editor.commands && (
            <Tooltip title="Page break">
              <IconButton
                size="small"
                aria-label="Page break"
                onClick={() => editor.chain().focus().setPageBreak().run()}
                sx={{ p: 0.75 }}
              >
                <InsertPageBreakIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            )}

            {/* Section break: a new page with its own page setup and
                headers/footers (body only) */}
            {"insertSectionBreak" in editor.commands && (
            <Tooltip title="Section break (new page)">
              <IconButton
                size="small"
                aria-label="Section break"
                onClick={() => editor.chain().focus().insertSectionBreak().run()}
                sx={{ p: 0.75 }}
              >
                <HorizontalSplitIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>
            )}

            {/* Keep with next, keep lines together, … (body only) */}
            {"setParagraphFlow" in editor.commands && <ParagraphFlowMenu editor={editor} />}

            <Divider orientation="vertical" flexItem sx={{ mx: 0.25, borderColor: (t) => alpha(t.palette.text.primary, 0.08) }} />

            {/* Dictation */}
            <DictationButton
              size="small"
              tooltip="Dictate"
              onTranscript={(text) =>
                editor.chain().focus().insertContent(text + " ").run()
              }
            />

            {/* AI text suggestions */}
            {onToggleTextSuggest && (
              <TextSuggestButton
                size="small"
                state={textSuggestState}
                enabled={textSuggestEnabled}
                onSettingsSaved={onTextSuggestSettingsSaved ?? (() => {})}
                documentLength={proofreadDocumentLength}
                proofreadStatus={proofreadStatus}
                onProofread={onProofread ?? (async () => {})}
                onCancelProofread={onCancelProofread ?? (() => {})}
              />
            )}

            {/* Attach file */}
            {onAttachFile && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="*/*"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      onAttachFile(e.target.files);
                      e.target.value = "";
                    }
                  }}
                />
                <Tooltip title={uploading ? "Uploading…" : "Attach file"}>
                  <span>
                    <IconButton
                      size="small"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploading}
                      color="default"
                      sx={{ p: 0.75 }}
                    >
                      <AttachFileIcon sx={{ fontSize: 18 }} />
                    </IconButton>
                  </span>
                </Tooltip>
              </>
            )}
          </Box>
        </>
      )}
    </>
  );
}

function ToolbarTitle({
  address,
  heuristicTitle,
  canEdit,
}: {
  address: string;
  heuristicTitle: string;
  canEdit: boolean;
}) {
  const { docTitles, setDocTitle, docTags } = useDocMetadata();
  const customTitle = docTitles.get(address) || "";
  const displayTitle = customTitle || heuristicTitle;
  const primaryCategory = (address ? docTags.get(address)?.[0] : null) || "Workspace";

  const [input, setInput] = useState(displayTitle);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) {
      setInput(displayTitle);
    }
  }, [displayTitle, editing]);

  const handleSave = async () => {
    let newTitle = input.trim();
    if (newTitle === "" || newTitle === heuristicTitle) {
      newTitle = "";
    }
    if (newTitle === customTitle) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await setDocTitle(address, newTitle);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        flex: 1,
        minWidth: 0,
        gap: 0.75,
        "&:hover .edit-icon": { opacity: 1 },
      }}
      onDoubleClick={() => canEdit && setEditing(true)}
    >
      <Typography
        variant="body2"
        sx={{
          color: "text.secondary",
          fontSize: "0.86rem",
          fontWeight: 500,
          whiteSpace: "nowrap",
          letterSpacing: "-0.01em",
        }}
      >
        {primaryCategory}
      </Typography>
      <Typography
        variant="body2"
        sx={{
          color: "text.disabled",
          fontSize: "0.86rem",
          userSelect: "none",
        }}
      >
        /
      </Typography>

      {editing ? (
        <InputBase
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onBlur={handleSave}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleSave();
            if (e.key === "Escape") {
              setInput(displayTitle);
              setEditing(false);
            }
          }}
          disabled={saving}
          placeholder="Enter document title..."
          sx={{
            fontSize: "0.92rem",
            fontWeight: 700,
            width: "100%",
            maxWidth: 360,
          }}
          inputProps={{ style: { textAlign: "left" } }}
        />
      ) : (
        <Box sx={{ display: "flex", alignItems: "center", minWidth: 0 }}>
          <Typography
            variant="body2"
            sx={{
              fontWeight: 700,
              fontSize: "0.92rem",
              color: "text.primary",
              cursor: canEdit ? "text" : "default",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              maxWidth: { xs: 140, sm: 240, md: 380 },
            }}
            title={displayTitle}
          >
            {displayTitle}
          </Typography>
          {canEdit && (
            <Tooltip title="Rename Document">
              <IconButton
                className="edit-icon"
                size="small"
                onClick={() => setEditing(true)}
                sx={{
                  opacity: 0,
                  transition: "opacity 0.2s",
                  p: 0.25,
                  ml: 0.5,
                }}
              >
                <EditIcon sx={{ fontSize: 13 }} />
              </IconButton>
            </Tooltip>
          )}
        </Box>
      )}
    </Box>
  );
}
