import {
  dropRecovery,
  formatOf,
  rememberLocalFile,
  type LocalFormat,
  type LocalSnapshot,
} from "../../lib/localFiles";
import { forgetDeletedPage } from "../../lib/storage/forgetDeletedPage";
import { mergeMarkdown, sameMarkdown } from "../../lib/markdownMerge";
import {
  beforeAppClose,
  isDesktopApp,
  onDroppedAttachment,
  pickSavePath,
  readFileAt,
  revealFile,
  saveFile,
  writeFileAt,
} from "../../lib/platform";
import {
  acceptFolderCopy,
  changedFolderCopy,
  fileNameFor,
  folderCopyOf,
  removeFolderCopy,
  writeFolderCopy,
  type FolderCopy,
} from "../../lib/storage/pagesFolder";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Paper,
  Snackbar,
  Alert,
  useMediaQuery,
  Typography,
  Chip,
  InputBase,
  CircularProgress,
  IconButton,
  Tooltip,
  useTheme,
  alpha,
} from "@mui/material";
import InsertDriveFileIcon from "@mui/icons-material/InsertDriveFile";
import LabelOutlinedIcon from "@mui/icons-material/LabelOutlined";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import SmartphoneIcon from "@mui/icons-material/Smartphone";
import ChatBubbleOutlineIcon from "@mui/icons-material/ChatBubbleOutline";
import CropFreeIcon from "@mui/icons-material/CropFree";
import { useDocMetadata } from "../../contexts/DocMetadataContext";
import { getDocumentTags } from "../AllPagesView";
import { useNavigate, useBlocker } from "react-router-dom";
import { finalizeEvent, generateSecretKey, getPublicKey, getEventHash, nip19, type Event } from "nostr-tools";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import { useEditor, useEditorState, type Editor } from "@tiptap/react";
import {
  DOMParser as ProseMirrorDOMParser,
  type Node as ProseMirrorNode,
} from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import StarterKit from "@tiptap/starter-kit";
import { TextStyle, LineHeight, BackgroundColor } from "@tiptap/extension-text-style";
import { DocumentFontFamily, DocumentFontSize, OoxmlDocAttrs, VerticalAlign } from "./extensions/WordFormatting";
import TextAlign from "@tiptap/extension-text-align";
import { Markdown } from "tiptap-markdown";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import CharacterCount from "@tiptap/extension-character-count";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableCell } from "@tiptap/extension-table-cell";
import { Columns, Column } from "./extensions/Columns";
import { MarkdownColor } from "./extensions/MarkdownColor";
import { OoxmlBlock } from "./extensions/OoxmlBlock";
import { OoxmlInline } from "./extensions/OoxmlInline";
import { OoxmlImage } from "./extensions/OoxmlImage";
import { Page } from "./extensions/Page";
import { Pagination, sheetGapCounts } from "./extensions/Pagination";
import { ParagraphFlowExtension } from "./extensions/ParagraphFlow";
import { unwrapPages, wrapInPages } from "./pageSheets";
import { EncryptedFileNode } from "./extensions/EncryptedFileNode";
import { CommentHighlight } from "./extensions/CommentHighlight";
import { FormNode } from "./extensions/FormNode";
import { SlashCommand } from "./extensions/SlashCommand";
import { Indent } from "./extensions/Indent";
import { TableHandles } from "./extensions/TableHandles";
import { AlignableParagraph, AlignableHeading } from "./extensions/AlignableBlocks";
import { PageBreak } from "./extensions/PageBreak";
import {
  PageHeaderFooter,
  bandsFromEditorDoc,
  pageCountOf,
  pageSectionStarts,
} from "./extensions/PageHeaderFooter";
import {
  pageSections,
  sectionLayout,
  setupDiff,
  type SectionSetup,
} from "../../lib/sections";
import { HeaderFooterEditingProvider } from "./HeaderFooterBand";
import { bandSchemaExtensions } from "./headerFooter";
import {
  bandDocFromSlots,
  emptyBandDoc,
  resolveBand,
  type BandKind,
  type BandVariant,
  type SectionBands,
} from "../../lib/headerFooterDoc";
import {
  GhostTextSuggestion,
  setGhostSuggestion,
  setGhostLoading,
  clearGhostSuggestion,
  ghostSuggestionPluginKey,
} from "./extensions/GhostTextSuggestion";
import type { TextSuggestHook } from "../../hooks/useTextSuggest";
import { ProofreadDiffView } from "../textSuggest/ProofreadDiffView";
import { hasSameProtectedEmbeds } from "../../lib/textSuggest/textDiff";
import { assertProofreadFormattingPreserved } from "../../lib/textSuggest/wllama/markdownPreservation";
import { SlashCommandMenu } from "./SlashCommandMenu";
import type { SlashCommandItem } from "./extensions/SlashCommand";
import type { SlashCommandMenuHandle } from "./SlashCommandMenu";
import CreateFormDialog from "../CreateFormDialog";
import MyFormsPickerDialog from "../MyFormsPickerDialog";
import { PageLinkDialog } from "../PageLinkDialog";
import type { FormsSigner } from "@formstr/sdk";
import { createPortal } from "react-dom";

import { useDocumentContext } from "../../contexts/DocumentContext";
import { useUser } from "../../contexts/UserContext";
import { useSharedPages } from "../../contexts/SharedDocsContext";
import { CommentProvider, useComments } from "../../contexts/CommentContext";
import { signerManager } from "../../signer";
import { useRelays } from "../../contexts/RelayContext";
import { publishEvent } from "../../nostr/publish";
import { makeTag } from "../../utils/makeTag";
import {
  saveLocalDocState,
  markBroadcast,
  removeLocalEvent,
  setLocalOnlyFlag,
  clearVisitedFlag,
} from "../../lib/localStore";
import { clearDraft, loadDraft, saveDraft } from "../../lib/draftStore";
import { cacheLocalEvents } from "../../dataLayer";

import { EditorToolbar } from "./EditorToolbar";
import { DocEditorSurface } from "./DocEditorSurface";
import { PageSetupDialog } from "./PageSetupDialog";
import { PresenceAvatars } from "./PresenceAvatars";
import { createCollaborationCaretRenderers } from "./extensions/collaborationCaret";
import { useCollabSession } from "../../collab/useCollabSession";
import { useTrustedCollaborators } from "../../collab/useTrustedCollaborators";
import { deleteEvent } from "../../nostr/deleteRequest";
import { fetchDocumentByNaddr } from "../../nostr/fetchFile";
import ConfirmModal from "../common/ConfirmModal";
import ShareModal from "../ShareModal";
import PublishArticleDialog from "../PublishArticleDialog";
import { buildShareUrl, buildSharedDocPath, handleGeneratePrivateLink, handleSharePublic } from "./utils";
import { encryptContent } from "../../utils/encryption";
import { encryptFileSegmented } from "../../utils/segmentedFile";
import { uploadToBlossom } from "../../blossom/client";
import { useBlossomServers } from "../../contexts/BlossomContext";
import {
  KIND_FILE,
  KIND_RICH_DOCUMENT,
  upgradedDocumentAddress,
} from "../../nostr/kinds";
import { getLatestVersion } from "../../utils/helpers";
import { enableGroupSharing, updateRosterMembers, upsertMember, removeMember } from "../../nostr/shareV2";
import {
  fetchRoster,
  parseRootAddress,
  collabRoom,
  type DocMember,
  type DocMode,
  type DocRoster,
} from "../../nostr/sharedDoc";
import { fetchSharedLayout } from "../../nostr/docMetadata";
import { fetchProfile } from "../../nostr/fetchProfile";
import { encodeNKeys } from "../../utils/nkeys";
import {
  exportAsMarkdown,
  exportAsHtml,
  exportAsPlainText,
  exportAsPdf,
  htmlToDocxBlob,
} from "../../utils/exportDocument";
import {
  parseDocumentContent,
  serializeRichDocument,
  type OoxmlSource,
  type ParsedDocumentContent,
} from "../../lib/documentFormat";
import { confirmPublished, queueReplacedBlobs } from "../../lib/pageBlobs";
import { BlobDownloadError } from "../../lib/encryptedBlob";
import {
  prepareRichDocumentForStorage,
  parseWithKnownBody,
  resolveRichDocument,
} from "../../lib/bodyChunking";
import {
  resolveOoxmlPackageBase64,
  docxToRichDocument,
  richDocumentToDocxBlob,
} from "../../lib/docxToDocument";
import { heuristicTitle } from "../../lib/docSearch";
import {
  DEFAULT_PAGE_LAYOUT,
  layoutEquals,
  pageSetupLayout,
  withChangedStyles,
  type PageLayout,
} from "../../lib/docLayout";
import {
  loadPageViewMode,
  savePageViewMode,
  type PageViewMode,
} from "../../lib/pageViewMode";

// Delay after the last edit before auto-save fires (ms)
const AUTO_SAVE_DELAY_MS = 30_000;
// How long a collab session's last sync-step round-trip is trusted as "still
// connected" for the autosave gate below.
const RESYNC_FRESHNESS_MS = 2 * 60_000;

// Session flag set when the user hits Share on an unsaved draft. Saving the
// draft navigates to the document's own URL, which remounts this controller —
// so the intent to open the Share dialog once that lands has to outlive the
// instance. Session storage carries it across the remount.
export const REOPEN_SHARE_KEY = "formstr:reopenShareAfterSave";

/** Wall-clock seconds. Extracted to module scope so the React Compiler does not
 *  treat a raw `Date.now()` inside component-scope helpers as a render-time
 *  impurity. */
function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Next content `created_at`: strictly greater than the document's newest known
 *  version, since relays drop replaceable events that are not strictly newer. */
function nextContentCreatedAt(prevAt: number | undefined): number {
  return Math.max(nowSeconds(), (prevAt ?? 0) + 1);
}

type EditorMode = "edit" | "preview" | "split";

type MarkdownStorage = {
  markdown: {
    getMarkdown(): string;
    parser: { parse(content: string): string };
  };
};

function getEditorMarkdown(editor: Editor): string {
  return (editor.storage as unknown as MarkdownStorage).markdown.getMarkdown();
}

function parseMarkdownDocument(editor: Editor, markdown: string): ProseMirrorNode {
  const storage = (editor.storage as unknown as MarkdownStorage).markdown;
  const html = storage.parser.parse(markdown);
  // Parse in an inert document: assigning innerHTML on an element of the live
  // document would load resources and fire handlers like <img onerror>.
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const parsed = ProseMirrorDOMParser.fromSchema(editor.schema).parse(body);
  // Markdown has no headers/footers; keep the band nodes the editor holds.
  const headers: ProseMirrorNode[] = [];
  const footers: ProseMirrorNode[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "pageHeader") headers.push(node);
    else if (node.type.name === "pageFooter") footers.push(node);
    return node.type.name === "page";
  });
  if (headers.length === 0 && footers.length === 0) return parsed;
  const blocks: ProseMirrorNode[] = [];
  parsed.content.forEach((node) => blocks.push(node));
  return editor.schema.nodes.doc.create(null, [...headers, ...blocks, ...footers]);
}

/** A legacy page's rich-kind copy already exists, so it must not be rewritten. */
class LegacyUpgradeConflictError extends Error {
  constructor() {
    super(
      "This page was already upgraded on another device. Copy your changes, then reload to open the latest version.",
    );
    this.name = "LegacyUpgradeConflictError";
  }
}

/** Insert a Markdown-native internal link: [title](page:<kind:pubkey:d>). */
function insertPageLinkMark(
  target: Editor,
  address: string,
  title: string,
): void {
  target
    .chain()
    .focus()
    .insertContent({
      type: "text",
      text: title,
      marks: [{ type: "link", attrs: { href: `page:${address}` } }],
    })
    .run();
}

function TagRow({ address }: { address: string }) {
  const { docTags, setDocTags } = useDocMetadata();
  const tags = getDocumentTags(address, docTags);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);

  const handleAdd = async () => {
    const tag = input.trim().toLowerCase().replace(/^#/, "");
    if (!tag || tags.includes(tag)) { setInput(""); return; }
    setSaving(true);
    try { await setDocTags(address, [...tags, tag]); }
    finally { setSaving(false); setInput(""); }
  };

  const handleRemove = async (tag: string) => {
    setSaving(true);
    try { await setDocTags(address, tags.filter((t) => t !== tag)); }
    finally { setSaving(false); }
  };

  return (
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 0.75,
        px: 1.5,
        py: 0.75,
        borderBottom: "1px solid",
        borderColor: "divider",
      }}
    >
      <LabelOutlinedIcon sx={{ fontSize: 15, opacity: 0.4, flexShrink: 0 }} />
      {tags.map((tag) => (
        <Chip
          key={tag}
          label={tag}
          size="small"
          onDelete={saving ? undefined : () => handleRemove(tag)}
          sx={{ height: 20, fontSize: "0.7rem", "& .MuiChip-label": { px: 1 } }}
        />
      ))}
      <InputBase
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") handleAdd();
          if (e.key === "Escape") setInput("");
        }}
        disabled={saving}
        placeholder="add tag…"
        sx={{
          fontSize: "0.72rem",
          color: "text.secondary",
          "& input": { p: 0 },
          "& input::placeholder": { opacity: 0.5 },
          minWidth: 70,
          flex: 1,
        }}
      />
    </Box>
  );
}

function CommentHighlightEffect({ editor, mode }: { editor: Editor | null; mode: EditorMode }) {
  const { comments, resolvedIds, applyHighlights } = useComments();

  useEffect(() => {
    if (!editor || mode !== "edit") return;

    const raf = requestAnimationFrame(() => {
      applyHighlights(editor);
    });

    return () => cancelAnimationFrame(raf);
  }, [comments, resolvedIds, editor, mode, applyHighlights]);

  return null;
}

/** Desktop: a file on this computer opened in the editor (see LocalFilePage). */
export interface LocalFileSession {
  id: string;
  name: string;
  format: LocalFormat;
  /** What to show: the file, or edits not saved to it yet. */
  raw: string;
  /** What the file holds. */
  savedRaw: string;
  layout: PageLayout;
  packageBase64?: string;
  recovered: boolean;
  /** The file is in the editor. */
  onReady: (snapshot: LocalSnapshot) => void;
  /** Keeps unsaved edits in case the app closes (null: there are none). */
  keep: (snapshot: LocalSnapshot | null) => void;
  /** Writes the file. Resolves false when the user chose not to. */
  save: (snapshot: LocalSnapshot) => Promise<boolean>;
  /** Uploads the file as a page, and opens that to share it. */
  share: (snapshot: LocalSnapshot) => Promise<void>;
  reveal: () => void;
  forget: () => void;
}

const now = () => Date.now();

export function DocumentEditorController({
  viewKey,
  editKey,
  textSuggest,
  localFile,
}: {
  viewKey?: string;
  editKey?: string;
  textSuggest: TextSuggestHook;
  localFile?: LocalFileSession;
}) {
  const {
    documents,
    selectedDocumentId: contextDocumentId,
    setSelectedDocumentId,
    removeDocument,
    deleteDocument,
    addDocument,
    addImportedDocument,
    localOnlyAddresses,
    markLocalOnly,
    unmarkVisited,
  } = useDocumentContext();
  const { addSharedDoc, getKeys } = useSharedPages();
  const {
    setDocSharedAs,
    docSharedAs,
    docTags,
    docLayouts,
    docTitles,
    setDocLayout,
    moveDocMetadata,
  } = useDocMetadata();

  const navigate = useNavigate();
  const { relays } = useRelays();

  // A file on this computer is neither a page nor a draft.
  const selectedDocumentId = localFile ? null : contextDocumentId;
  const isDraft = selectedDocumentId === null && !localFile;
  const isLocalText = !!localFile && localFile.format !== "docx";
  // New drafts are rich documents. Legacy KIND_FILE pages load as Markdown;
  // personal ones are upgraded to the rich kind on their next save (see
  // upgradeLegacyDocument), shared ones stay Markdown.
  const selectedKind = selectedDocumentId
    ? Number(selectedDocumentId.split(":")[0])
    : null;
  const documentKind =
    selectedKind === KIND_FILE || selectedKind === KIND_RICH_DOCUMENT
      ? selectedKind
      : KIND_RICH_DOCUMENT;
  const isRichDocument = documentKind === KIND_RICH_DOCUMENT && !isLocalText;

  const isMobile = useMediaQuery("(max-width:900px)");
  const theme = useTheme();

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--tbl-menu-bg", theme.palette.background.paper);
    root.style.setProperty("--tbl-menu-text", theme.palette.text.primary);
    root.style.setProperty("--tbl-menu-text-secondary", theme.palette.text.secondary);
    root.style.setProperty("--tbl-menu-border", theme.palette.divider);
    root.style.setProperty("--tbl-menu-hover", theme.palette.action.hover);
    root.style.setProperty("--tbl-menu-danger", theme.palette.error.main);
  }, [theme]);

  // viewKey present but no editKey = shared read-only link
  const { user, loginModal } = useUser();
  const history = selectedDocumentId ? documents.get(selectedDocumentId) : null;
  const activeVersion = history ? getLatestVersion(history) : null;
  const docOwner = history?.owner ?? history?.versions[0]?.event.pubkey;
  const isOwner = !!user?.pubkey && !!docOwner && user.pubkey === docOwner;
  const sharedAsAddress = selectedDocumentId ? (docSharedAs.get(selectedDocumentId) ?? null) : null;

  // v2 write permission: a non-owner may edit a group document when the doc is
  // in `open` mode or their pubkey is a roster `editor`. Fetched once per doc,
  // signed in or not, so a signed-out visitor can be offered to sign in to
  // edit; legacy docs (editKey / no roster) keep their existing behavior.
  const [groupRoster, setGroupRoster] = useState<DocRoster | null>(null);
  useEffect(() => {
    setGroupRoster(null);
    if (!selectedDocumentId || !viewKey) return;
    if (isOwner || editKey) return;
    const target = parseRootAddress(selectedDocumentId);
    if (!target) return;
    let cancelled = false;
    (async () => {
      const roster = await fetchRoster(target.owner, target.d, viewKey, relays, target.kind).catch(() => null);
      if (!cancelled) setGroupRoster(roster);
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedDocumentId, viewKey, isOwner, editKey, relays]);
  // Edits are signed with the user's own key, so even an open page needs a
  // signed-in user.
  const groupCanWrite =
    !!user?.pubkey &&
    !!groupRoster &&
    (groupRoster.mode === "open" ||
      groupRoster.members.some((m) => m.pubkey === user.pubkey && m.role === "editor"));
  // A signed-out visitor who could edit once signed in: anyone on an open
  // page, or possibly one of the invited editors.
  const signInCanEdit =
    !user && !isDraft && !!groupRoster &&
    (groupRoster.mode === "open" || groupRoster.members.some((m) => m.role === "editor"));

  const canWrite = isOwner || !!editKey || groupCanWrite;
  // Only shared documents (a viewKey or a legacy backup link) can be view-only;
  // drafts and personal docs must keep their editing UI (the original rule).
  const isViewOnly = (!!viewKey && !canWrite) || !!sharedAsAddress;
  // Layout is owner-controlled for v2 group docs (like the roster/title). A
  // non-owner editor can still edit content, but must not silently keep a
  // different page setup. Legacy edit-key shares keep their old local behavior.
  const canEditLayout = !isViewOnly && !isLocalText && (!viewKey || isOwner || !!editKey);
  const commentsEnabled = !!viewKey && !!selectedDocumentId;

  // Realtime collaboration (Yjs over Nostr) on a shared document. Starts only
  // once the document's snapshot is loaded, so the Yjs doc can be seeded from
  // it (an empty seed would blank the editor). Viewers join read-only to follow
  // writers' live edits and cursors. Solo/draft docs never touch this and keep
  // the plain markdown path.
  const isCollabDoc =
    !!viewKey && !!selectedDocumentId && !isDraft && !!activeVersion;
  const collabReadOnly = !canWrite;
  const { session: collab, failed: collabFailed } = useCollabSession(
    isCollabDoc ? selectedDocumentId : null,
    isCollabDoc ? viewKey : undefined,
    relays,
    isCollabDoc ? editKey : undefined,
    collabReadOnly,
  );
  const isCollabReady = isCollabDoc && !!collab?.ready;
  // Whether the page shows the live Yjs doc rather than the Markdown snapshot.
  // A viewer shows the snapshot until a writer's live state arrives.
  const isLiveDoc = isCollabDoc && (!collabReadOnly || isCollabReady);
  // While the live session starts, the editor is read-only: it is re-created
  // bound to the shared doc once the session is ready, and anything typed into
  // the pre-session editor could not be merged into it. If the session can't
  // start, the page is edited without live collaboration.
  const isCollabConnecting =
    isCollabDoc && !collabReadOnly && !isCollabReady && !collabFailed;
  const isCollabConnectingRef = useRef(isCollabConnecting);
  isCollabConnectingRef.current = isCollabConnecting;
  // Where the user clicked while the editor was locked, to put the caret there
  // once it unlocks.
  const connectingClickRef = useRef<{ x: number; y: number } | null>(null);
  const { collaborators, collaboratorsRef } = useTrustedCollaborators(
    collab?.awareness,
    isCollabDoc ? selectedDocumentId : null,
    isCollabDoc ? viewKey : undefined,
    relays,
  );

  const sharedAsUrl = sharedAsAddress ? buildSharedDocPath(sharedAsAddress, getKeys) : null;

  // A view-only visitor to someone else's shared link that isn't yet in their
  // Shared list may bookmark it. Writers are filed automatically on first save
  // (see handleSave), so they never see this.
  const alreadyShared = selectedDocumentId ? getKeys(selectedDocumentId).length > 0 : false;
  const isVisitedPage =
    !!user && !isOwner && !!viewKey && !!selectedDocumentId && !alreadyShared && !canWrite;

  const initialContent = activeVersion?.decryptedContent ?? "";

  // A draft typed before login (or before a reload) is restored from the session
  // draft store. Logging in remounts the account subtree, which would otherwise
  // discard an unsaved draft entirely.
  const restoredDraft = useMemo(
    () => (isDraft ? loadDraft() : null),
    // Re-read only when entering or leaving the draft state.
    [isDraft],
  );
  const draftContent = restoredDraft?.content ?? "";
  const draftLayout = restoredDraft?.layout ?? DEFAULT_PAGE_LAYOUT;
  const legacyLayout = activeVersion?.legacyLayout;
  const savedLayout =
    localFile?.layout ??
    (selectedDocumentId ? docLayouts.get(selectedDocumentId) : undefined) ??
    legacyLayout;
  const initialRawContent = localFile ? localFile.raw : draftContent || initialContent;
  // A body this tab already holds (just saved, or opened before) is used
  // straight away, so the editor never mounts empty while it downloads.
  const initialParsed: ReturnType<typeof parseWithKnownBody> = isLocalText
    ? { kind: "markdown", markdown: initialRawContent, raw: initialRawContent }
    : parseWithKnownBody(initialRawContent);
  const initialMarkdown =
    initialParsed.kind === "markdown" ? initialParsed.markdown : "";
  // TipTap accepts either a Markdown string (legacy) or a ProseMirror JSON doc.
  const initialEditorContent =
    initialParsed.kind === "rich"
      ? (savedLayout ?? draftLayout).canvasType === "page"
        ? wrapInPages(
            initialParsed.doc ?? {
              type: "doc",
              content: [{ type: "paragraph" }],
            },
          )
        : initialParsed.doc ?? {
            type: "doc",
            content: [{ type: "paragraph" }],
          }
      : initialParsed.markdown;

  const [md, setMd] = useState(initialMarkdown);
  const [layout, setLayout] = useState<PageLayout>(
    savedLayout ?? draftLayout,
  );
  // Layout changes are rare but must still mark the page dirty and trigger a
  // save (the Markdown body alone is unchanged when only page setup changes).
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [pageViewMode, setPageViewMode] = useState<PageViewMode>(loadPageViewMode);
  const togglePageViewMode = () => {
    setPageViewMode((current) => {
      const next: PageViewMode =
        current === "fixed" ? "responsive" : "fixed";
      savePageViewMode(next);
      return next;
    });
  };
  const [mode, setMode] = useState<EditorMode>(
    localFile
      ? localFile.format === "txt"
        ? "split"
        : "edit"
      : isViewOnly || !isDraft
        ? "preview"
        : "edit",
  );
  const [saving, setSaving] = useState(false);
  // Set synchronously, so effects and a second save see a save in flight
  // before React re-renders.
  const savingRef = useRef(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(
    activeVersion ? new Date(activeVersion.event.created_at * 1000) : null,
  );
  // Whether the last save was an auto-save (vs a manual save)
  const [wasAutoSaved, setWasAutoSaved] = useState(false);
  // Display name of the author of the currently rendered version (who last
  // edited), resolved from their kind-0 profile; "you" when it's the user.
  const [lastEditName, setLastEditName] = useState<string | null>(null);

  useEffect(() => {
    const ev = activeVersion?.event;
    if (!ev) {
      setLastEditName(null);
      return;
    }
    if (user?.pubkey && ev.pubkey === user.pubkey) {
      setLastEditName("you");
      return;
    }
    let cancelled = false;
    setLastEditName(null);
    (async () => {
      const profile = await fetchProfile(ev.pubkey, relays).catch(() => null);
      if (cancelled) return;
      const name =
        profile?.display_name ||
        profile?.name ||
        `${ev.pubkey.slice(0, 8)}…${ev.pubkey.slice(-4)}`;
      setLastEditName(name as string);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeVersion?.event, user?.pubkey, relays]);
  const [focusMode, setFocusMode] = useState(false);
  const [focusAnimation, setFocusAnimation] = useState<"enter" | "exit" | null>(null);
  const [showFocusHint, setShowFocusHint] = useState(false);
  const focusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusHintTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleToggleFocusMode = useCallback(() => {
    if (focusTimeoutRef.current) clearTimeout(focusTimeoutRef.current);
    if (focusHintTimeoutRef.current) clearTimeout(focusHintTimeoutRef.current);

    if (!focusMode) {
      // ENTER FOCUS MODE: slight 100ms deliberate delay & smooth ease-in animation
      setFocusAnimation("enter");
      setShowFocusHint(true);

      focusTimeoutRef.current = setTimeout(() => {
        setFocusMode(true);
      }, 100);

      // Auto-hide floating hint after 2.6s
      focusHintTimeoutRef.current = setTimeout(() => {
        setShowFocusHint(false);
      }, 2600);
    } else {
      // EXIT FOCUS MODE: smooth 240ms exit animation before unmounting fixed overlay
      setFocusAnimation("exit");
      setShowFocusHint(false);

      focusTimeoutRef.current = setTimeout(() => {
        setFocusMode(false);
        setFocusAnimation(null);
      }, 240);
    }
  }, [focusMode]);

  useEffect(() => {
    return () => {
      if (focusTimeoutRef.current) clearTimeout(focusTimeoutRef.current);
      if (focusHintTimeoutRef.current) clearTimeout(focusHintTimeoutRef.current);
    };
  }, []);

  const handleApplyLayout = (changed: PageLayout, before: PageLayout = layout) => {
    setPageSetupOpen(false);
    const next = withChangedStyles(before, changed);
    if (layoutEquals(next, layout)) return;
    setLayout(next);
  };

  /* ── Running header/footer ───────────────────────────────
     They are document content (pageHeader/pageFooter nodes). A layout may
     still carry them (template, DOCX import, older layouts): it is shown
     until the first save moves them into the document. */
  const [activeSlotKey, setActiveSlotKey] = useState<string | null>(null);
  const [slotEditor, setSlotEditor] = useState<Editor | null>(null);

  const accentColor =
    layout.ruleColor ?? layout.styles?.h2?.color ?? "#2563EB";
  const handleAccentColorChange = (color: string) => {
    handleApplyLayout({
      ...layout,
      ruleColor: color,
      styles: {
        ...layout.styles,
        h2: { ...layout.styles?.h2, color },
        h3: { ...layout.styles?.h3, color },
      },
    });
  };

  const [wordCount, setWordCount] = useState(0);
  const [charCount, setCharCount] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Address captured at delete-click time so the modal always deletes the right doc,
  // even if selectedDocumentId in context changes before the user confirms.
  const pendingDeleteAddressRef = useRef<string | null>(null);
  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    severity: "success" | "error";
  }>({ open: false, message: "", severity: "success" });
  const [shareOpen, setShareOpen] = useState(false);
  const [shareMembers, setShareMembers] = useState<DocMember[]>([]);
  const [shareMode, setShareMode] = useState<DocMode | undefined>(undefined);

  // Load the v2 roster (members + mode) for the share dialog (owner only).
  // Reuses the viewKey the owner already holds; no-ops for legacy/personal docs.
  useEffect(() => {
    if (!shareOpen || !isOwner || !viewKey || !selectedDocumentId) {
      setShareMembers([]);
      setShareMode(undefined);
      return;
    }
    const parsed = selectedDocumentId.split(":");
    if (parsed.length < 3) return;
    const owner = parsed[1];
    const d = parsed.slice(2).join(":");
    const kind = Number(parsed[0]);
    let cancelled = false;
    (async () => {
      const roster = await fetchRoster(owner, d, viewKey, relays, kind).catch(() => null);
      if (!cancelled) {
        setShareMembers(roster?.members ?? []);
        setShareMode(roster?.mode);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shareOpen, isOwner, viewKey, selectedDocumentId, relays]);

  // Reopen the Share dialog after a draft was saved from the Share button.
  useEffect(() => {
    if (sessionStorage.getItem(REOPEN_SHARE_KEY) === "1") {
      sessionStorage.removeItem(REOPEN_SHARE_KEY);
      setShareOpen(true);
    }
  }, []);

  /** Share button: on a draft, save it first (which navigates and remounts),
   *  then the effect above reopens this dialog on the saved document. */
  const handleShareClick = async () => {
    if (localFile) {
      // Only a page of the account can be shared: upload the file as one.
      if (!user) {
        await loginModal();
        return;
      }
      const snapshot = localSnapshot();
      if (!snapshot) return;
      setToast({ open: true, message: "Uploading this file to your account to share it…", severity: "success" });
      try {
        await localFile.share(snapshot);
      } catch (err) {
        setToast({ open: true, message: err instanceof Error ? err.message : String(err), severity: "error" });
      }
      return;
    }
    if (!isDraft) {
      setShareOpen(true);
      return;
    }
    const content = mode === "edit" && editor ? getEditorMarkdown(editor) : mdRef.current;
    if (!content.trim()) {
      setToast({
        open: true,
        message: "Write something before sharing your page.",
        severity: "error",
      });
      return;
    }
    sessionStorage.setItem(REOPEN_SHARE_KEY, "1");
    const ok = await handleSave(false);
    if (!ok) sessionStorage.removeItem(REOPEN_SHARE_KEY);
  };

  const parseShareTarget = () => {
    if (!selectedDocumentId) return null;
    const [kindStr, owner, ...rest] = selectedDocumentId.split(":");
    if (!owner || rest.length === 0) return null;
    return { kind: Number(kindStr), owner, d: rest.join(":") };
  };

  const decodeEditorInput = (input: string): string | null => {
    const value = input.trim();
    if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
    try {
      const decoded = nip19.decode(value);
      return decoded.type === "npub" ? decoded.data : null;
    } catch {
      return null;
    }
  };

  const handleAddEditor = async (input: string) => {
    const target = parseShareTarget();
    if (!target || !viewKey) throw new Error("Share this page first, then add editors.");
    const hex = decodeEditorInput(input);
    if (!hex) throw new Error("Enter a valid npub or 64-character hex pubkey.");
    const next = upsertMember(shareMembers, hex, "editor");
    await updateRosterMembers(target.owner, target.d, viewKey, next, relays, "restricted", target.kind);
    setShareMembers(next);
    setShareMode("restricted");
    setToast({ open: true, message: "Editor added.", severity: "success" });
  };

  const handleRemoveEditor = async (pubkey: string) => {
    const target = parseShareTarget();
    if (!target || !viewKey) throw new Error("This page isn't shared yet.");
    const next = removeMember(shareMembers, pubkey);
    await updateRosterMembers(target.owner, target.d, viewKey, next, relays, undefined, target.kind);
    setShareMembers(next);
    setToast({ open: true, message: "Editor removed.", severity: "success" });
  };
  const [publishTarget, setPublishTarget] = useState<"longform" | "communityNip" | null>(null);
  const [savingToShared, setSavingToShared] = useState(false);
  // Device-only state: for drafts tracked locally; for saved docs derived from context
  const [draftLocalOnly, setDraftLocalOnly] = useState(
    restoredDraft?.localOnly ?? false,
  );
  const isLocalOnly = isDraft
    ? draftLocalOnly
    : (selectedDocumentId ? localOnlyAddresses.has(selectedDocumentId) : false);
  const [syncConfirmOpen, setSyncConfirmOpen] = useState(false);
  const [localOnlyConfirmOpen, setLocalOnlyConfirmOpen] = useState(false);
  // Capture isLocalOnly at delete-click time so the modal always uses the right value
  const pendingDeleteLocalOnlyRef = useRef<boolean>(false);
  const [showComments, setShowComments] = useState(false);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [proofreadReview, setProofreadReview] = useState<{
    before: string;
    after: string;
    instruction: string;
    documentId: string | null;
  } | null>(null);

  // Promote a visited page into the user's Shared list. Writes the metadata
  // (once) so it syncs across devices, clears the local visited flag, and drops
  // it from the Visited tab.
  const handleSaveToShared = async () => {
    if (!selectedDocumentId || !viewKey) return;
    setSavingToShared(true);
    try {
      const tag = [selectedDocumentId, viewKey];
      if (editKey) tag.push(editKey);
      await clearVisitedFlag(selectedDocumentId).catch(() => {});
      unmarkVisited(selectedDocumentId);
      await addSharedDoc(tag);
      setToast({ open: true, message: "Saved to your Shared pages.", severity: "success" });
    } catch (err) {
      console.error("Failed to save to Shared:", err);
      setToast({ open: true, message: "Failed to save to Shared. Please try again.", severity: "error" });
    } finally {
      setSavingToShared(false);
    }
  };
  const [formDialogOpen, setFormDialogOpen] = useState(false);
  const [formsPickerOpen, setFormsPickerOpen] = useState(false);
  const [pageLinkOpen, setPageLinkOpen] = useState(false);

  // Slash command menu state
  const slashMenuRef = useRef<SlashCommandMenuHandle | null>(null);
  const [slashMenuProps, setSlashMenuProps] = useState<{
    items: SlashCommandItem[];
    command: (item: SlashCommandItem) => void;
    rect: DOMRect;
  } | null>(null);

  const { servers: blossomServers, requireUploadServers } = useBlossomServers();

  // Each in-flight upload gets a unique entry so multiple concurrent uploads
  // are all visible and the button stays disabled until all finish.
  const [uploadQueue, setUploadQueue] = useState<{ id: string; filename: string }[]>([]);
  const uploading = uploadQueue.length > 0;

  const lastSavedMdRef = useRef<string>(initialMarkdown);
  // Canonical stored payload for the last save/load. For rich docs this is the
  // JSON envelope; for legacy docs it is the Markdown body.
  const lastSavedContentRef = useRef<string>(initialRawContent);
  // Original imported DOCX package, retained so rich edits can be written back
  // into the OOXML package on export.
  const sourcePackageRef = useRef<OoxmlSource | undefined>(
    initialParsed.kind === "rich" &&
      (initialParsed.package || initialParsed.packageRef)
      ? {
          ...(initialParsed.package ? { package: initialParsed.package } : {}),
          ...(initialParsed.packageRef
            ? { packageRef: initialParsed.packageRef }
            : {}),
        }
      : undefined,
  );
  // The newest version of each page this tab signed, by page address. The
  // version list fills in asynchronously, so a save right after another one
  // would otherwise not see its own previous version yet.
  const ownSignedRef = useRef(new Map<string, { content: string; createdAt: number }>());
  const lastSavedDocRef = useRef<string>(
    initialParsed.kind === "rich" && initialParsed.doc
      ? JSON.stringify(initialParsed.doc)
      : "",
  );
  const [hydratingBody, setHydratingBody] = useState(
    initialParsed.kind === "rich" &&
      !!initialParsed.bodyManifest &&
      !initialParsed.doc,
  );
  // The page body on Blossom couldn't be downloaded. The editor then holds an
  // empty placeholder, so editing and saving stay blocked until it loads:
  // saving would replace the real page with that placeholder.
  const [bodyLoadError, setBodyLoadError] = useState<string | null>(null);
  const [bodyLoadAttempt, setBodyLoadAttempt] = useState(0);
  const bodyBlocked = hydratingBody || !!bodyLoadError;
  const bodyLoadHost = (() => {
    const src = initialParsed.kind === "rich" ? initialParsed.bodyManifest?.chunks[0]?.src : undefined;
    try {
      return src ? new URL(src).host : "";
    } catch {
      return "";
    }
  })();
  const bodyBlockedRef = useRef(bodyBlocked);
  bodyBlockedRef.current = bodyBlocked;
  // Parts downloaded so far while a big page loads, for the loading notice.
  const [bodyLoadProgress, setBodyLoadProgress] = useState<{ done: number; total: number } | null>(null);
  // Another device saved this page while this one had unsaved typing. Holds
  // that version's content until the user loads it or keeps their own;
  // autosave waits meanwhile so it doesn't silently replace their changes.
  const [remoteChange, setRemoteChange] = useState<string | null>(null);
  const remoteChangeRef = useRef<string | null>(null);
  remoteChangeRef.current = remoteChange;
  // Which document's body has been loaded into this editor. Later versions of
  // the same document arrive through the resync effect, which checks for
  // unsaved typing; the first load must not run again for them.
  const hydratedDocRef = useRef<string | null>(null);
  // Always-current markdown projection — avoids stale closures in effects/save
  const mdRef = useRef<string>(initialMarkdown);
  const editorRef = useRef<Editor | null>(null);
  // Always-current layout / dirty flag for save paths and the nav blocker.
  const lastSavedLayoutRef = useRef<PageLayout>(
    savedLayout ?? draftLayout,
  );
  // Always-current mode — used in onUpdate to guard against split-mode clobber
  const modeRef = useRef<EditorMode>(mode);
  const previousModeRef = useRef<EditorMode>(mode);
  // Accepting a review from split mode already replaces TipTap with the final
  // candidate. Skip the normal split→edit sync once so Undo stays atomic.
  const skipNextEditModeSyncRef = useRef(false);
  // Track whether first-mount effect has run (skip re-setting content on init)
  const isFirstMount = useRef(true);
  // Always-current flags read by the auto-save timer at fire time
  const isDraftRef = useRef(isDraft);
  const isViewOnlyRef = useRef(isViewOnly);
  const selectedDocIdRef = useRef(selectedDocumentId);
  const isCollabDocRef = useRef(isLiveDoc);
  const collabRef = useRef(collab);

  // Keep all synchronous refs current on every render
  modeRef.current = mode;
  isDraftRef.current = isDraft;
  isViewOnlyRef.current = isViewOnly;
  selectedDocIdRef.current = selectedDocumentId;
  isCollabDocRef.current = isLiveDoc;
  collabRef.current = collab;

  // Migrate a layout recovered from the short-lived in-content format into the
  // document's encrypted metadata the first time it is opened.
  useEffect(() => {
    if (!selectedDocumentId || !legacyLayout) return;
    if (docLayouts.get(selectedDocumentId)) return;
    void setDocLayout(selectedDocumentId, legacyLayout).catch(() => {});
  }, [selectedDocumentId, legacyLayout, docLayouts, setDocLayout]);

  // Apply layout loaded from the document's metadata (personal docs, or the
  // owner's roster once DocMetadataContext has decrypted it). Never clobber an
  // unsaved local layout change.
  useEffect(() => {
    const next = selectedDocumentId
      ? docLayouts.get(selectedDocumentId)
      : undefined;
    if (!next) return;
    if (!layoutEquals(layout, lastSavedLayoutRef.current)) return;
    if (layoutEquals(next, layout)) {
      lastSavedLayoutRef.current = next;
      return;
    }
    lastSavedLayoutRef.current = next;
    setLayout(next);
  }, [selectedDocumentId, docLayouts, layout]);

  // A viewer of a shared document may not own the roster metadata, so fetch it
  // explicitly to pick up the owner's layout.
  useEffect(() => {
    if (!selectedDocumentId || !viewKey) return;
    // A locally-known metadata layout (owner metadata or a previous local
    // choice) wins over the roster; only viewers without metadata need this.
    if (docLayouts.get(selectedDocumentId)) return;
    const target = parseRootAddress(selectedDocumentId);
    if (!target) return;
    let cancelled = false;
    fetchSharedLayout(target.owner, target.d, viewKey, relays, target.kind)
      .then((sharedLayout) => {
        if (cancelled || !sharedLayout) return;
        if (!layoutEquals(layout, lastSavedLayoutRef.current)) return;
        if (layoutEquals(sharedLayout, layout)) return;
        lastSavedLayoutRef.current = sharedLayout;
        setLayout(sharedLayout);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedDocumentId, viewKey, relays, layout, docLayouts]);

  /* ── A file on this computer (desktop app) ─────────────── */
  const localFileRef = useRef(localFile);
  localFileRef.current = localFile;
  const [localEdited, setLocalEdited] = useState(!!localFile?.recovered);
  // Bumped on every edit: formatting changes may leave the Markdown as it was.
  const [localTick, setLocalTick] = useState(0);
  // The Markdown text the visual editor was loaded from: what it didn't
  // change keeps that text.
  const localBaseRef = useRef(localFile?.raw ?? "");
  const localSavedRef = useRef(localFile?.savedRaw ?? "");
  const localReadyRef = useRef(false);

  // Always-current upload function — avoids stale closures in editorProps handlers
  const uploadFileRef = useRef<(file: File) => Promise<void>>(async () => { });

  /* ── Local-AI text suggestions (ghost text) ────────────── */
  // Always-current — read inside the TipTap onUpdate handler below, which is
  // captured once when useEditor first builds the editor instance. Synced
  // via effect (not written during render) so re-renders never observe a
  // half-updated ref.
  const requestSuggestionRef = useRef(textSuggest.requestSuggestion);
  const clearSuggestionRef = useRef(textSuggest.clearSuggestion);
  const notifyCursorPosRef = useRef(textSuggest.notifyCursorPos);
  // Mirrors prefs.enabled for the onUpdate handler (the hook's state value
  // can lag a render behind a just-toggled setting).
  const textSuggestEnabledRef = useRef(false);
  useEffect(() => {
    requestSuggestionRef.current = textSuggest.requestSuggestion;
    clearSuggestionRef.current = textSuggest.clearSuggestion;
    notifyCursorPosRef.current = textSuggest.notifyCursorPos;
    textSuggestEnabledRef.current = textSuggest.prefs?.enabled ?? false;
  }, [
    textSuggest.requestSuggestion,
    textSuggest.clearSuggestion,
    textSuggest.notifyCursorPos,
    textSuggest.prefs,
  ]);

  /* ── Internal page links ───────────────────────────────── */
  const handleOpenPageLink = useCallback(
    (address: string) => {
      const [kindStr, pubkey, ...rest] = address.split(":");
      const identifier = rest.join(":");
      if (!kindStr || !pubkey || !identifier) return;
      const naddr = nip19.naddrEncode({
        kind: Number(kindStr),
        pubkey,
        identifier,
      });
      const keys = getKeys(address);
      let path = `/doc/${naddr}`;
      if (keys[0]) {
        const nkeys: Record<string, string> = { viewKey: keys[0] };
        if (keys[1]) nkeys.editKey = keys[1];
        path += `#${encodeNKeys(nkeys)}`;
      }
      navigate(path);
    },
    [getKeys, navigate],
  );
  const openPageLinkRef = useRef(handleOpenPageLink);
  openPageLinkRef.current = handleOpenPageLink;

  const createLinkedPage = async (
    target: Editor,
    title: string,
    markdown: string,
  ) => {
    const address = await addImportedDocument(markdown, { publish: true });
    insertPageLinkMark(target, address, title);
    setToast({
      open: true,
      message: "Page created and linked. Save this page to keep the link.",
      severity: "success",
    });
    return address;
  };

  const createJournalEntry = async (target: Editor) => {
    const date = new Date().toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    const title = `Journal — ${date}`;
    const markdown = `# ${title}

Date: ${date} · Mood: ____

---

## Today I'm grateful for
- A person
- A moment
- Something small

## What happened


## What I learned


## Tomorrow
- One thing to look forward to
- One thing to make easier

---

> A thought to keep:`;
    await createLinkedPage(target, title, markdown);
  };

  /* ── TipTap editor instance ────────────────────────────── */
  const editor = useEditor({
    extensions: [
      // Collaboration's plugin construction throws on a null/undefined document,
      // so for solo docs (and collab docs still connecting) it — and
      // CollaborationCaret — must be absent, not configured empty. StarterKit's
      // undo/redo is incompatible with Collaboration, so only the collab path
      // disables it. Paragraph/heading variants keep old aligned blocks intact
      // when an existing document is re-saved.
      StarterKit.configure({
        ...(isCollabReady ? { undoRedo: false } : {}),
        paragraph: false,
        heading: false,
      }),
      ...(isCollabReady && collab
        ? [
            collab.CollaborationExt.configure({ document: collab.ydoc }),
            collab.CollaborationCaretExt.configure({
              provider: collab.provider,
              user: { sessionPubkey: collab.provider.sessionPubkey },
              ...createCollaborationCaretRenderers(collaboratorsRef),
            }),
          ]
        : []),
      AlignableParagraph,
      AlignableHeading,
      TextStyle,
      DocumentFontFamily,
      // FontFamily/FontSize back the toolbar's selection pickers; document-wide
      // typography lives in the kind-34579 layout metadata. Inline LineHeight
      // is not exposed but stays registered so older documents round-trip.
      DocumentFontSize,
      LineHeight,
      MarkdownColor,
      // Word highlight/shading and super/subscript, shown on imported text.
      BackgroundColor,
      VerticalAlign,
      OoxmlDocAttrs,
      // Keep with next, keep lines together, page break before, widow control.
      ParagraphFlowExtension,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      // html: true so <encrypted-file> tags round-trip through markdown storage.
      // transformPastedText: plain-text clipboard content (no text/html, e.g.
      // copied from a markdown file, README, chat, or terminal) is parsed as
      // markdown before insertion, so "# Title" etc. renders formatted instead
      // of landing as literal syntax. Rich paste (text/html, e.g. copying from
      // a webpage or another doc) is unaffected — that already parses as HTML.
      Markdown.configure({ html: true, tightLists: true, transformPastedText: true }),
      Link.configure({
        openOnClick: false,
        // Allow our internal `page:` links without re-registering linkify's
        // built-in protocols (which would emit "already initialized" warnings).
        isAllowedUri: (url, { defaultValidate }) =>
          url.startsWith("page:") || defaultValidate(url),
      }),
      Placeholder.configure({
        placeholder: "Start writing your page here…",
      }),
      CharacterCount,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Columns,
      Column,
      OoxmlBlock,
      OoxmlInline,
      OoxmlImage,
      Page,
      Pagination,
      PageHeaderFooter,
      // Band content (three-column rows, page fields, source info) lives in
      // this document as children of the header/footer nodes.
      ...bandSchemaExtensions,
      Indent,
      PageBreak,
      GhostTextSuggestion,
      TableHandles,
      EncryptedFileNode,
      CommentHighlight,
      FormNode,
      SlashCommand.configure({
        suggestion: {
          items: ({ query }) => {
            const all: SlashCommandItem[] = [
              {
                id: "h1",
                label: "Heading 1",
                description: "Large section heading",
                icon: "H₁",
                keywords: ["h1", "heading", "title", "large"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleHeading({ level: 1 }).run(),
              },
              {
                id: "h2",
                label: "Heading 2",
                description: "Medium section heading",
                icon: "H₂",
                keywords: ["h2", "heading", "subtitle", "medium"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleHeading({ level: 2 }).run(),
              },
              {
                id: "h3",
                label: "Heading 3",
                description: "Small section heading",
                icon: "H₃",
                keywords: ["h3", "heading", "subheading", "small"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleHeading({ level: 3 }).run(),
              },
              {
                id: "bullet",
                label: "Bullet list",
                description: "Simple unordered list",
                icon: "•",
                keywords: ["bullet", "list", "unordered", "ul"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleBulletList().run(),
              },
              {
                id: "numbered",
                label: "Numbered list",
                description: "Ordered list with numbers",
                icon: "1.",
                keywords: ["numbered", "ordered", "list", "ol"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleOrderedList().run(),
              },
              {
                id: "quote",
                label: "Quote",
                description: "Capture a quotation",
                icon: "❝",
                keywords: ["quote", "blockquote", "callout"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleBlockquote().run(),
              },
              {
                id: "code",
                label: "Code block",
                description: "Monospace code snippet",
                icon: "</>",
                keywords: ["code", "codeblock", "pre", "snippet", "mono"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).toggleCodeBlock().run(),
              },
              {
                id: "divider",
                label: "Divider",
                description: "Horizontal separator line",
                icon: "—",
                keywords: ["divider", "hr", "separator", "rule"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).setHorizontalRule().run(),
              },
              {
                id: "page-break",
                label: "Page break",
                description: "Start the next page here",
                icon: "⤓",
                keywords: ["page break", "break", "new page", "paginate"],
                command: ({ editor, range }) =>
                  editor.deleteRange(range).setPageBreak().run(),
              },
              {
                id: "page-link",
                label: "Link to another page",
                description: "Link or create another page",
                icon: "🔗",
                keywords: ["page", "link", "internal", "wiki", "reference"],
                command: ({ editor, range }) => {
                  editor.deleteRange(range).run();
                  setPageLinkOpen(true);
                },
              },
              {
                id: "journal-entry",
                label: "Journal entry",
                description: "Create today's journal page and link it",
                icon: "📔",
                keywords: ["journal", "diary", "today", "daily", "entry"],
                command: ({ editor, range }) => {
                  editor.deleteRange(range).run();
                  if (editorRef.current) {
                    void createJournalEntry(editorRef.current);
                  }
                },
              },
              {
                id: "table",
                label: "Table",
                description: "Insert a 3×3 table",
                icon: "⊞",
                keywords: ["table", "grid", "rows", "columns", "spreadsheet"],
                command: ({ editor, range }) =>
                  editor
                    .deleteRange(range)
                    .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                    .run(),
              },
              {
                id: "form",
                label: "Form",
                description: "Create and embed a Nostr form",
                icon: "📋",
                keywords: ["form", "survey", "nostr", "embed", "questionnaire", "create"],
                command: ({ editor, range }) => {
                  editor.deleteRange(range).run();
                  setFormDialogOpen(true);
                },
              },
              {
                id: "my-forms",
                label: "My forms",
                description: "Embed one of your existing forms",
                icon: "📂",
                keywords: ["my forms", "existing", "reuse", "embed", "library"],
                command: ({ editor, range }) => {
                  editor.deleteRange(range).run();
                  setFormsPickerOpen(true);
                },
              },
            ];
            if (!query) return all;
            const q = query.toLowerCase();
            return all.filter(
              (item) =>
                item.label.toLowerCase().includes(q) ||
                item.keywords.some((k) => k.includes(q)),
            );
          },
          render: () => {
            let component: SlashCommandMenuHandle | null = null;

            return {
              onStart(props) {
                const rect = props.clientRect?.();
                if (!rect) return;
                setSlashMenuProps({
                  items: props.items as SlashCommandItem[],
                  command: (item) => props.command(item),
                  rect,
                });
              },
              onUpdate(props) {
                const rect = props.clientRect?.();
                if (!rect) return;
                setSlashMenuProps({
                  items: props.items as SlashCommandItem[],
                  command: (item) => props.command(item),
                  rect,
                });
                component = slashMenuRef.current;
              },
              onKeyDown(props) {
                if (props.event.key === "Escape") {
                  setSlashMenuProps(null);
                  return true;
                }
                component = slashMenuRef.current;
                return component?.onKeyDown(props.event) ?? false;
              },
              onExit() {
                setSlashMenuProps(null);
              },
            };
          },
        },
      }),
    ],
    editorProps: {
      attributes: { class: "tiptap" },
      handleDOMEvents: {
        mousedown(_view, event) {
          if (isCollabConnectingRef.current) {
            connectingClickRef.current = { x: event.clientX, y: event.clientY };
          }
          return false;
        },
      },
      handleClick(_view, _pos, event) {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest?.(
          'a[href^="page:"]',
        ) as HTMLAnchorElement | null;
        if (anchor && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          const address = anchor.getAttribute("href")?.slice("page:".length);
          if (address) openPageLinkRef.current(address);
          return true;
        }
        return false;
      },
      handlePaste(_view, event) {
        if (isViewOnlyRef.current) return false;
        const files = event.clipboardData?.files;
        if (!files?.length) return false;
        Array.from(files).forEach((f) => uploadFileRef.current(f));
        return true;
      },
      handleDrop(_view, event, _slice, moved) {
        if (moved || isViewOnlyRef.current) return false;
        const files = (event as DragEvent).dataTransfer?.files;
        if (!files?.length) return false;
        Array.from(files).forEach((f) => uploadFileRef.current(f));
        return true;
      },
    },
    // Collab docs get their content from the Yjs doc (via Collaboration), not
    // from the markdown snapshot.
    content: isCollabReady ? undefined : initialEditorContent,
    // Read-only while a collab session is still connecting (see
    // isCollabConnecting); the editor is re-created when it becomes ready.
    editable: mode !== "preview" && !isCollabConnecting,
    onUpdate: ({ editor }) => {
      // Only trust TipTap as the source of truth in WYSIWYG mode. Spurious
      // onUpdate calls fire during mode transitions (EditorContent remount,
      // setEditable dispatch) and would clobber textarea content with TipTap's
      // stale internal document. For collab docs the editor's content is the
      // authoritative Yjs state (local AND remote changes), so we must also
      // refresh the markdown snapshot in preview — otherwise a collaborator
      // watching in preview never sees live edits.
      if (modeRef.current !== "edit" && !isCollabDocRef.current) return;
      const newMd = getEditorMarkdown(editor);
      mdRef.current = newMd;
      setMd(newMd);
      if (localFileRef.current) setLocalTick((tick) => tick + 1);
      if (modeRef.current !== "edit") {
        // Remote-driven change while in preview: the user made no local edit, so
        // don't flag the document as having unsaved changes (or block navigation).
        lastSavedMdRef.current = newMd;
      }
      setWordCount(editor.storage.characterCount.words());
      setCharCount(editor.storage.characterCount.characters());

      // ── Local-AI writing tools trigger ──────────────────────────────
      // Plain-text slices around the cursor (not markdown — re-serializing
      // the whole doc on every keystroke just to get plain text would be
      // wasteful, and the model only needs to read prose, not markdown
      // syntax). Skipped entirely when the user hasn't turned this on.
      if (!textSuggestEnabledRef.current) return;
      const { selection } = editor.state;
      if (!selection.empty) {
        clearSuggestionRef.current();
        return;
      }
      // Cap how much context we ship to the model per request — keeps
      // prompt re-evaluation fast (especially with WebGPU serialization).
      const CONTEXT_CHARS = 800;
      const prefix = editor.state.doc.textBetween(
        Math.max(0, selection.from - CONTEXT_CHARS),
        selection.from,
        "\n",
      );

      requestSuggestionRef.current(prefix, selection.from);
    },
    onSelectionUpdate: ({ editor }) => {
      if (!textSuggestEnabledRef.current) return;
      const { selection } = editor.state;
      if (!selection.empty) {
        clearSuggestionRef.current();
        return;
      }
      // Cursor moved without typing — drop stale pending/shown suggestions.
      notifyCursorPosRef.current(selection.from);
    },
    // Solo docs never change this dep (editor created once). Collab docs
    // recreate the editor exactly once, when the session flips to ready.
  }, [isCollabReady]);

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  /* ── Sync word/char count on editor ready ──────────────── */
  useEffect(() => {
    if (editor) {
      setWordCount(editor.storage.characterCount.words());
      setCharCount(editor.storage.characterCount.characters());
    }
  }, [editor]);

  /* ── Derive the Markdown projection for rich documents ── */
  // Search, preview, proofreading and public articles still consume Markdown.
  // That is an adapter view; the canonical body stays ProseMirror JSON.
  const initialProjectionLoadedRef = useRef(false);
  useEffect(() => {
    if (!editor || initialProjectionLoadedRef.current) return;
    initialProjectionLoadedRef.current = true;
    const markdown = getEditorMarkdown(editor);
    if (isLocalText) {
      // The file's own text stays what is saved. If the visual editor can't
      // show all of it (pictures, HTML, tables with alignment…), edit the text.
      if (localFile?.format === "md" && !sameMarkdown(initialMarkdown, markdown)) {
        setMode("split");
        setToast({
          open: true,
          message: "Opened as Markdown source: the visual editor can't keep everything in this file.",
          severity: "success",
        });
      }
      return;
    }
    mdRef.current = markdown;
    setMd(markdown);
    if (!lastSavedMdRef.current) lastSavedMdRef.current = markdown;
  }, [editor]);

  useEffect(() => {
    if (!activeVersion) return;
    const parsed = parseDocumentContent(activeVersion.decryptedContent ?? "");
    sourcePackageRef.current =
      parsed.kind === "rich" && (parsed.package || parsed.packageRef)
        ? {
            ...(parsed.package ? { package: parsed.package } : {}),
            ...(parsed.packageRef ? { packageRef: parsed.packageRef } : {}),
          }
        : undefined;
  }, [activeVersion?.event.id]);

  /* ── Hydrate a chunked body from Blossom ───────────────── */
  const initialBodyManifest =
    initialParsed.kind === "rich" && !initialParsed.doc
      ? initialParsed.bodyManifest
      : undefined;
  const initialBodyManifestKey = initialBodyManifest ? initialRawContent : "";
  useEffect(() => {
    if (!editor) return;
    const docKey = selectedDocumentId ?? "";
    if (!initialBodyManifestKey) {
      // The body came with the content (inline, or already held by this
      // tab): it is loaded.
      if (initialRawContent) hydratedDocRef.current = docKey;
      return;
    }
    // This tab's own save: the editor already shows exactly this body.
    if (lastSavedContentRef.current === initialRawContent && lastSavedDocRef.current) {
      hydratedDocRef.current = docKey;
      setHydratingBody(false);
      return;
    }
    // Already loaded: a newer version is a remote update, which the resync
    // effect applies only when there is no unsaved typing to lose.
    if (hydratedDocRef.current === docKey) return;
    let cancelled = false;
    setHydratingBody(true);
    setBodyLoadError(null);
    setBodyLoadProgress(null);
    (async () => {
      try {
        const resolved = await resolveRichDocument(initialRawContent, (done, total) => {
          if (!cancelled) setBodyLoadProgress({ done, total });
        });
        if (cancelled) return;
        if (resolved.kind !== "rich" || !resolved.doc) {
          throw new Error("The stored page has no content");
        }
        editor.commands.setContent(
          layout.canvasType === "page" ? wrapInPages(resolved.doc) : resolved.doc,
          { emitUpdate: false },
        );
        const markdown = getEditorMarkdown(editor);
        mdRef.current = markdown;
        setMd(markdown);
        lastSavedMdRef.current = markdown;
        lastSavedContentRef.current = initialRawContent;
        lastSavedDocRef.current = JSON.stringify(resolved.doc);
        hydratedDocRef.current = docKey;
      } catch (err) {
        console.error("Could not load page body:", err);
        if (!cancelled) {
          setBodyLoadError(
            typeof navigator !== "undefined" && navigator.onLine === false
              ? "You're offline. It will load by itself once you're back online."
              : err instanceof BlobDownloadError && err.missing
                ? "The storage server no longer has part of it."
                : "The storage server didn't send it. It may be busy or down for a moment.",
          );
        }
      } finally {
        if (!cancelled) setHydratingBody(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [editor, initialBodyManifestKey, initialRawContent, bodyLoadAttempt]);

  // After a failed load, try again by itself when the connection comes back
  // or the user returns to this tab; the Retry button covers the rest.
  useEffect(() => {
    if (!bodyLoadError) return;
    const retry = () => {
      if (document.visibilityState === "hidden") return;
      setBodyLoadError(null);
      setBodyLoadAttempt((attempt) => attempt + 1);
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [bodyLoadError]);

  /* ── Header/footer: shown from the document, editable in place ─── */
  // Values for title / author fields in headers and footers.
  const bandFieldContext = {
    title:
      (selectedDocumentId ? docTitles.get(selectedDocumentId) : undefined) ||
      heuristicTitle(md, 80) ||
      "Untitled",
    author: user?.name || "",
  };
  const editorBands =
    useEditorState({
      editor,
      selector: ({ editor: e }) =>
        e
          ? {
              sections: bandsFromEditorDoc(e.state.doc),
              pageCount: pageCountOf(e.state.doc, sheetGapCounts(e.state)),
              starts: pageSectionStarts(e.state.doc, sheetGapCounts(e.state)),
            }
          : null,
    }) ?? { sections: [] as SectionBands, pageCount: 1, starts: [null] as unknown[] };
  // The document's bands per section; a layout may still carry plain-text
  // slots (template, older layouts) until the first save moves them in.
  const sectionBands: SectionBands = editorBands.sections.map((bands) => ({
    header: { ...bands.header },
    footer: { ...bands.footer },
  }));
  const firstSection = (sectionBands[0] ??= { header: {}, footer: {} });
  if (!("default" in firstSection.header) && layout.header) {
    firstSection.header.default = bandDocFromSlots(layout.header);
  }
  if (!("default" in firstSection.footer) && layout.footer) {
    firstSection.footer.default = bandDocFromSlots(layout.footer);
  }
  const sectionInfo = pageSections(editorBands.starts);
  const sectionCount = sectionInfo.setups.length;

  // Clicking back into the body ends header/footer editing.
  useEffect(() => {
    if (!editor) return;
    const endSlotEditing = () => setActiveSlotKey(null);
    editor.on("focus", endSlotEditing);
    return () => {
      editor.off("focus", endSlotEditing);
    };
  }, [editor]);

  const headerFooterEditing = {
    sections: sectionBands,
    sectionCount,
    pageCount: editorBands.pageCount,
    fieldContext: bandFieldContext,
    // Content, not layout: anyone who can edit the body can edit them.
    // Markdown (legacy) pages have nowhere to store them.
    editable: isRichDocument && !isViewOnly && mode === "edit" && !isCollabConnecting,
    activeKey: activeSlotKey,
    setActiveKey: setActiveSlotKey,
    bodyEditor: editor,
    setVariantEnabled: (variant: "first" | "even", enabled: boolean, section: number) => {
      if (!editor) return;
      // Like Word, the choice applies to the header and the footer together,
      // in the section that owns each (the section itself unless linked).
      let chain = editor.chain();
      for (const band of ["header", "footer"] as const) {
        const { set, owner } = resolveBand(sectionBands, band, section);
        const present = variant in set;
        if (enabled && !present) chain = chain.setBand(band, variant, emptyBandDoc(), owner);
        if (!enabled && present) chain = chain.removeBand(band, variant, owner);
      }
      chain.run();
    },
    setLinked: (band: BandKind, section: number, linked: boolean) => {
      if (!editor || section === 0) return;
      let chain = editor.chain();
      const own = editorBands.sections[section]?.[band] ?? {};
      if (linked) {
        // Back to the previous section's band: drop this section's own.
        for (const variant of Object.keys(own) as BandVariant[]) {
          chain = chain.removeBand(band, variant, section);
        }
      } else {
        // Unlinked: start from a copy of what the section showed.
        const { set } = resolveBand(sectionBands, band, section - 1);
        const variants = Object.keys(set) as BandVariant[];
        for (const variant of variants.length > 0 ? variants : (["default"] as BandVariant[])) {
          chain = chain.setBand(band, variant, set[variant] ?? emptyBandDoc(), section);
        }
      }
      chain.run();
    },
    removeBand: (band: BandKind, section: number) => {
      if (!editor) return;
      const { owner } = resolveBand(sectionBands, band, section);
      let chain = editor.chain();
      for (const variant of ["default", "first", "even"] as const) {
        if (variant in (editorBands.sections[owner]?.[band] ?? {})) {
          chain = chain.removeBand(band, variant, owner);
        }
      }
      chain.run();
      if (owner === 0 && layout[band]) {
        const { [band]: _removed, ...rest } = layout;
        setLayout(rest as PageLayout);
      }
      setActiveSlotKey(null);
    },
    setSlotEditor,
  };
  /* ── Page setup per section ─────────────────────────────── */
  const [setupSection, setSetupSection] = useState(0);
  /** Section of the page holding the cursor. */
  const cursorSection = () => {
    if (!editor) return 0;
    const { $from } = editor.state.selection;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      if ($from.node(depth).type.name !== "page") continue;
      const pageIndex = $from.index(depth - 1);
      return sectionInfo.pages[pageIndex]?.sectionIndex ?? 0;
    }
    // Continuous canvas: count section breaks before the cursor.
    let section = 0;
    editor.state.doc.nodesBetween(0, $from.pos, (node) => {
      if (node.type.name === "pageBreak" && node.attrs.section) section += 1;
      return node.type.name === "doc";
    });
    return section;
  };
  const openPageSetup = () => {
    setSetupSection(Math.min(cursorSection(), sectionCount - 1));
    setPageSetupOpen(true);
  };
  /** Set the page-setup overrides of section `index` (≥ 1). */
  const setSectionStart = (
    tr: import("@tiptap/pm/state").Transaction,
    index: number,
    setup: SectionSetup,
  ) => {
    let seen = 0;
    tr.doc.forEach((node, offset) => {
      const starts =
        (node.type.name === "page" && node.attrs.section && offset > 0) ||
        (node.type.name === "pageBreak" && node.attrs.section);
      if (!starts) return;
      seen += 1;
      if (seen === index) tr.setNodeMarkup(offset, undefined, { ...node.attrs, section: setup });
    });
  };
  const handleApplyPageSetup = (next: PageLayout, scope: "document" | "section") => {
    const setups = sectionInfo.setups;
    // Fonts and styles are document-wide; geometry follows the scope.
    const geometry = (value: PageLayout) => ({
      pageSize: value.pageSize,
      orientation: value.orientation,
      margins: value.margins,
    });
    const tr = editor?.state.tr;
    let base: PageLayout = { ...next, ...geometry(layout) };
    if (scope === "document" || sectionCount === 1) {
      base = next;
      for (let index = 1; index < sectionCount; index += 1) {
        if (tr) setSectionStart(tr, index, {});
      }
    } else if (setupSection === 0) {
      base = next;
      // Keep the following section as it was (it would inherit the change).
      if (tr && sectionCount > 1) {
        setSectionStart(tr, 1, setupDiff(next, sectionLayout(layout, setups, 1)));
      }
    } else if (tr) {
      const before = sectionLayout(base, setups, setupSection - 1);
      setSectionStart(tr, setupSection, setupDiff(before, next));
      if (setupSection + 1 < sectionCount) {
        setSectionStart(
          tr,
          setupSection + 1,
          setupDiff(next, sectionLayout(layout, setups, setupSection + 1)),
        );
      }
    }
    if (editor && tr?.docChanged) editor.view.dispatch(tr);
    // As the dialog showed it, so only what was changed there counts.
    const shown = pageSetupLayout(layout);
    if (!layoutEquals(base, shown)) handleApplyLayout(base, shown);
    setPageSetupOpen(false);
  };

  /** The editor the toolbar formats: the header/footer slot being edited, or the body. */
  const formattingEditor = slotEditor ?? editor;

  /* ── Keep page containers in sync with the canvas mode ─── */
  useEffect(() => {
    if (!editor) return;
    const json = editor.getJSON();
    const hasPages = (json.content ?? []).some((node) => node.type === "page");
    if (layout.canvasType === "page" && !hasPages) {
      editor.commands.setContent(wrapInPages(json), { emitUpdate: false });
    } else if (layout.canvasType !== "page" && hasPages) {
      editor.commands.setContent(unwrapPages(json), { emitUpdate: false });
    }
  }, [layout.canvasType, editor]);

  /* ── A file on this computer: what would be saved, and keeping it safe ── */
  const localSnapshot = (): LocalSnapshot | null => {
    if (!localFile || !editor) return null;
    if (isLocalText) {
      const markdown =
        modeRef.current === "edit"
          ? mergeMarkdown(localBaseRef.current, getEditorMarkdown(editor))
          : mdRef.current;
      return { markdown, layout };
    }
    const json = editor.getJSON();
    return {
      doc: layout.canvasType === "page" ? unwrapPages(json) : json,
      markdown: getEditorMarkdown(editor),
      layout,
    };
  };
  const localSnapshotRef = useRef(localSnapshot);
  localSnapshotRef.current = localSnapshot;
  const localChanged = (snapshot: LocalSnapshot) =>
    snapshot.doc
      ? JSON.stringify(snapshot.doc) !== lastSavedDocRef.current ||
        !layoutEquals(snapshot.layout, lastSavedLayoutRef.current)
      : snapshot.markdown !== localSavedRef.current;
  /** Compares with the file and keeps a recovery copy of what isn't in it. */
  const keepLocalEditsRef = useRef<() => void>(() => {});
  keepLocalEditsRef.current = () => {
    const snapshot = localReadyRef.current ? localSnapshot() : null;
    if (!snapshot || !localFile) return;
    const changed = localChanged(snapshot);
    setLocalEdited(changed);
    localFile.keep(changed ? snapshot : null);
  };
  useEffect(() => {
    if (!localFile || !editor || localReadyRef.current) return;
    // After the page sheets above are in place.
    const timer = setTimeout(() => {
      const snapshot = localSnapshotRef.current();
      if (!snapshot) return;
      localReadyRef.current = true;
      if (localFile.recovered) return;
      lastSavedDocRef.current = JSON.stringify(snapshot.doc);
      localFile.onReady(isLocalText ? { ...snapshot, markdown: localFile.savedRaw } : snapshot);
    }, 0);
    return () => clearTimeout(timer);
  }, [localFile, editor, isLocalText]);
  useEffect(() => {
    if (!localFile || !localReadyRef.current) return;
    const timer = setTimeout(() => keepLocalEditsRef.current(), 600);
    return () => clearTimeout(timer);
  }, [localFile, localTick, md, layout, mode]);
  useEffect(() => {
    if (!localFile) return;
    const stop = beforeAppClose(async () => keepLocalEditsRef.current());
    return () => {
      stop();
      keepLocalEditsRef.current();
    };
  }, [localFile]);

  /* ── Persist the in-progress draft ───────────────────────── */
  // A draft has no address until it is saved, so it lives only in component
  // state. Stash it (debounced) so the account-subtree remount on login/logout
  // doesn't discard it. Cleared as soon as the page is saved or emptied.
  useEffect(() => {
    if (localFile) return;
    if (!isDraft || !md.trim()) {
      clearDraft();
      return;
    }
    const timer = setTimeout(
      () =>
        saveDraft({
          content:
            isRichDocument && editor
              ? serializeRichDocument(editor.getJSON(), sourcePackageRef.current)
              : md,
          format: isRichDocument ? "prosemirror-json" : "markdown",
          localOnly: draftLocalOnly,
          layout,
        }),
      300,
    );
    return () => clearTimeout(timer);
  }, [isDraft, md, draftLocalOnly, isRichDocument, editor, layout, localFile]);

  /* ── Seed a fresh Yjs doc from the existing snapshot ───── */
  // A brand-new collab session's Y.Doc starts empty and the Collaboration
  // extension can't know the pre-collab markdown snapshot. Give the initial
  // sync-step round-trip a chance to pull a peer's history first (the
  // isCollabReady grace period); only seed if the doc is still empty. Runs at
  // most once per editor instance so it never clobbers collaborators' content.
  const seededCollabDocRef = useRef(false);
  useEffect(() => {
    seededCollabDocRef.current = false;
  }, [editor]);
  useEffect(() => {
    if (!isCollabReady || !editor || seededCollabDocRef.current) return;
    seededCollabDocRef.current = true;
    // A viewer's live doc only ever holds writers' state; seeding it would
    // duplicate the content.
    if (collabReadOnly) return;
    if (editor.getText().trim()) return;
    const seedSource =
      initialParsed.kind === "rich"
        ? initialParsed.doc
        : mdRef.current.trim()
          ? mdRef.current
          : initialParsed.markdown;
    if (
      seedSource &&
      (typeof seedSource === "string" ? seedSource.trim() : true)
    ) {
      editor.commands.setContent(
        typeof seedSource === "string" || layout.canvasType !== "page"
          ? seedSource
          : wrapInPages(seedSource),
      );
    }
  }, [isCollabReady, editor, initialParsed, collabReadOnly]);

  // Once the editor bound to the live session exists (not the pre-session one
  // still rendered for a moment), put the caret where the user clicked while
  // the editor was locked.
  useEffect(() => {
    if (!editor || !isCollabReady || !connectingClickRef.current) return;
    if (!editor.extensionManager.extensions.some((ext) => ext.name === "collaboration")) return;
    const click = connectingClickRef.current;
    connectingClickRef.current = null;
    // After the re-created editor's view is laid out.
    requestAnimationFrame(() => {
      if (editor.isDestroyed || !editor.isEditable) return;
      const pos = editor.view.posAtCoords({ left: click.x, top: click.y })?.pos;
      if (typeof pos === "number") editor.chain().focus().setTextSelection(pos).run();
      else editor.commands.focus();
    });
  }, [isCollabReady, editor]);

  const activeTextSuggestion = textSuggest.suggestion;
  const localAIPrefs = textSuggest.prefs;
  const clearTextSuggestion = textSuggest.clearSuggestion;
  const cancelProofread = textSuggest.cancelProofread;

  /* ── Push local-AI suggestions into the ghost-text decoration ──── */
  // The useTextSuggest hook owns *when* to suggest (debounce, model
  // loading, abort-on-keystroke); this effect just reflects its result
  // into the editor view whenever it changes — and only if the caret is
  // still at the position the suggestion was requested for.
  useEffect(() => {
    if (!editor) return;
    if (activeTextSuggestion) {
      const { text, pos } = activeTextSuggestion;
      const { selection } = editor.state;
      if (selection.empty && selection.from === pos) {
        if (activeTextSuggestion.loading) {
          setGhostLoading(editor.view, pos);
        } else {
          setGhostSuggestion(editor.view, text, pos);
        }
      } else {
        // Cursor moved while the model was thinking — ignore.
        clearTextSuggestion();
      }
    } else {
      clearGhostSuggestion(editor.view);
    }
  }, [editor, activeTextSuggestion, clearTextSuggestion]);

  useEffect(() => {
    if (!editor) return;
    if (!localAIPrefs?.enabled) {
      clearGhostSuggestion(editor.view);
      clearTextSuggestion();
    }
  }, [
    editor,
    localAIPrefs?.enabled,
    clearTextSuggestion,
  ]);

  /* ── Accept/dismiss feedback for the ghost-text extension ───────── */
  // Tap/Tab/Escape inside GhostTextSuggestion clear the ProseMirror
  // decoration directly (so the UI reacts instantly without waiting on this
  // hook's state). This effect mirrors that back into useTextSuggest's state
  // so a stale `textSuggest.suggestion` doesn't get re-applied by the effect
  // above on the next render.
  useEffect(() => {
    if (!editor) return;
    const onTransaction = () => {
      const ghost = ghostSuggestionPluginKey.getState(editor.state);
      if (!ghost?.text && activeTextSuggestion) {
        clearTextSuggestion();
      }
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, activeTextSuggestion, clearTextSuggestion]);

  /* ── Lock the editor during preview/review ────────────── */
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(
      mode !== "preview" && !proofreadReview && !isCollabConnecting && !bodyBlocked,
      false,
    );
  }, [mode, editor, proofreadReview, isCollabConnecting, bodyBlocked]);

  /* ── Sync split-mode Markdown when returning to edit ──── */
  useEffect(() => {
    const previous = previousModeRef.current;
    previousModeRef.current = mode;
    if (!editor || mode !== "edit" || previous !== "split") return;
    if (skipNextEditModeSyncRef.current) {
      skipNextEditModeSyncRef.current = false;
      setWordCount(editor.storage.characterCount.words());
      setCharCount(editor.storage.characterCount.characters());
      return;
    }
    // Switching back to WYSIWYG: sync TipTap with whatever was typed in the
    // split textarea. Preview→edit keeps the canonical rich JSON untouched so
    // images, columns and opaque OOXML nodes are not round-tripped through
    // Markdown.
    const nextContent = isRichDocument
      ? parseMarkdownDocument(editor, mdRef.current).toJSON()
      : mdRef.current;
    if (isLocalText) localBaseRef.current = mdRef.current;
    editor.commands.setContent(
      typeof nextContent !== "string" && layout.canvasType === "page"
        ? wrapInPages(nextContent)
        : nextContent,
      { emitUpdate: false },
    );
    setWordCount(editor.storage.characterCount.words());
    setCharCount(editor.storage.characterCount.characters());
  }, [mode, editor, isRichDocument]);

  const handleProofread = async (instruction: string) => {
    const before = mdRef.current;
    if (!before.trim()) throw new Error("Start writing before proofreading.");
    const documentId = selectedDocIdRef.current;
    const result = await textSuggest.requestProofread(before, instruction);

    if (
      mdRef.current !== before ||
      selectedDocIdRef.current !== documentId
    ) {
      throw new Error(
        "The document changed while proofreading. Run the review again on the current text.",
      );
    }

    if (result.text === before) {
      setToast({
        open: true,
        message: "No changes suggested.",
        severity: "success",
      });
      return;
    }

    setProofreadReview({
      before,
      after: result.text,
      instruction,
      documentId,
    });
  };

  const rejectProofread = () => {
    setProofreadReview(null);
    setToast({
      open: true,
      message: "Proofreading changes rejected. Your document was not changed.",
      severity: "success",
    });
  };

  const acceptProofread = (acceptedDocument: string) => {
    if (!editor || !proofreadReview) return;
    if (
      mdRef.current !== proofreadReview.before ||
      selectedDocIdRef.current !== proofreadReview.documentId
    ) {
      setProofreadReview(null);
      setToast({
        open: true,
        message: "The document changed. Run proofreading again before accepting.",
        severity: "error",
      });
      return;
    }

    if (acceptedDocument === proofreadReview.before) {
      setProofreadReview(null);
      setToast({
        open: true,
        message: "No proofreading changes accepted. Your document was not changed.",
        severity: "success",
      });
      return;
    }

    if (!hasSameProtectedEmbeds(proofreadReview.before, acceptedDocument)) {
      setToast({
        open: true,
        message:
          "Those selections would alter a protected file or form embed. Restore the related change or reject all.",
        severity: "error",
      });
      return;
    }

    try {
      assertProofreadFormattingPreserved(
        proofreadReview.before,
        acceptedDocument,
        proofreadReview.instruction,
      );
    } catch (error) {
      setToast({
        open: true,
        message:
          error instanceof Error
            ? error.message
            : "Those selections would change Markdown formatting. Restore the related change or reject all.",
        severity: "error",
      });
      return;
    }

    try {
      const currentEditorMarkdown = getEditorMarkdown(editor);

      // Split-mode edits live in mdRef until TipTap is shown again. Sync that
      // exact reviewed base without adding a separate undo step.
      if (currentEditorMarkdown !== proofreadReview.before) {
        const baseDoc = parseMarkdownDocument(editor, proofreadReview.before);
        editor.view.dispatch(
          editor.state.tr
            .replaceWith(0, editor.state.doc.content.size, baseDoc.content)
            .setMeta("addToHistory", false)
            .setMeta("preventUpdate", true),
        );
      }

      const candidateDoc = parseMarkdownDocument(editor, acceptedDocument);
      if (modeRef.current !== "edit") skipNextEditModeSyncRef.current = true;
      modeRef.current = "edit";
      setMode("edit");
      editor.setEditable(true, false);
      editor.view.dispatch(
        closeHistory(editor.state.tr).replaceWith(
          0,
          editor.state.doc.content.size,
          candidateDoc.content,
        ),
      );
      // Close the accepted rewrite on both sides so the next keystroke is a
      // separate undo event even if it happens immediately.
      editor.view.dispatch(closeHistory(editor.state.tr));
      textSuggest.clearSuggestion();
      setProofreadReview(null);
      setToast({
        open: true,
        message: "Proofreading changes accepted.",
        severity: "success",
      });
    } catch (error) {
      setToast({
        open: true,
        message:
          error instanceof Error
            ? `Could not apply proofreading: ${error.message}`
            : "Could not apply proofreading.",
        severity: "error",
      });
    }
  };

  useEffect(() => {
    cancelProofread();
    setProofreadReview(null);
  }, [selectedDocumentId, cancelProofread]);

  /* ── Plain-text view of the doc for the comment layer ──── */
  // Comments anchor to plain rendered text, but `md` is the markdown source
  // (with `**`/`_`/`[](…)` markers and `\n\n` block breaks). Matching a
  // plain-text quote against markdown wrongly flags comments on bold/italic/
  // link/multi-paragraph text as outdated and hides their highlight. Use the
  // editor's plain text instead. Recomputed whenever `md` changes so it stays
  // current in edit and preview.
  const docPlainText = useMemo(
    () => editor?.getText() ?? "",
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor, md],
  );

  /* ── Keyboard shortcuts ─────────────────────────────────── */
  // Use a ref so the keydown listener always calls the latest handleSave
  // without needing to re-register on every render.
  const handleSaveRef = useRef<(silent?: boolean) => Promise<boolean>>(
    async () => true,
  );
  const saveToComputerRef = useRef<() => Promise<unknown>>(async () => {});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && focusMode && focusAnimation !== "exit") {
        handleToggleFocusMode();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (e.shiftKey && isDesktopApp()) void saveToComputerRef.current();
        else handleSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusMode, focusAnimation, handleToggleFocusMode]);

  /* ── Warn on browser close / refresh ───────────────────── */
  const hasUnsavedChanges = localFile ? localEdited :
    md !== lastSavedMdRef.current ||
    !layoutEquals(layout, lastSavedLayoutRef.current);

  useEffect(() => {
    // The desktop app keeps unsaved edits itself (recovery copies, drafts).
    if (isDesktopApp()) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedChanges]);

  /* ── Block in-app navigation when there are unsaved changes  */
  // useBlocker intercepts React Router navigations (sidebar clicks, back
  // button, navigate() calls) before they happen. When blocked we show a
  // confirmation modal; the user can then call blocker.proceed() to allow
  // the navigation or blocker.reset() to stay on the page.
  // Evaluated from refs at navigation time so a handler that just persisted
  // the content can mark it saved and navigate in the same tick (see the
  // view-only share path) — a plain boolean would be stale from the previous
  // render and still block.
  const blocker = useBlocker(
    () =>
      // Unsaved edits to a file are kept and come back with it.
      localFile ? false :
      mdRef.current !== lastSavedMdRef.current ||
      !layoutEquals(layout, lastSavedLayoutRef.current),
  );

  /* ── Auto-save: debounced 30s after last content change ── */
  // Only fires for existing (non-draft) documents that the user can edit.
  // The timer is reset on every md change, so it only fires 30s after the
  // *last* keystroke. All conditions are re-checked at fire time via refs
  // to avoid stale closure issues.
  useEffect(() => {
    // Don't even set the timer if there's nothing to save
    if (
      md === lastSavedMdRef.current &&
      layoutEquals(layout, lastSavedLayoutRef.current)
    ) {
      return;
    }

    // Bind this timer to the document that was active when the edit was made.
    // If the active document changes before the timer fires (e.g. the user
    // switched pages or created a new one), we must NOT flush this content into
    // whatever doc is now selected — that would overwrite an unrelated page.
    const armedDocId = selectedDocIdRef.current;

    const timer = setTimeout(() => {
      if (localFileRef.current) return;    // files are saved when asked
      if (isDraftRef.current) return;      // never auto-create new documents
      if (isViewOnlyRef.current) return;   // never save read-only views
      if (!mdRef.current.trim()) return;   // don't save blank content
      if (selectedDocIdRef.current !== armedDocId) return; // doc switched — abort
      if (remoteChangeRef.current) return; // the user hasn't chosen which version to keep
      if (isCollabDocRef.current) {
        // A partitioned/stale collab client shouldn't snapshot a regressed view
        // over the others' work: only save when recently sync-stepped (kept fresh
        // by the provider's periodic re-broadcast).
        const provider = collabRef.current?.provider;
        const synced =
          !!provider?.lastSyncRequestAt &&
          Date.now() - provider.lastSyncRequestAt <= RESYNC_FRESHNESS_MS;
        if (!synced) return;
      }
      handleSaveRef.current(true);         // silent = true (no toast)
    }, AUTO_SAVE_DELAY_MS);

    return () => clearTimeout(timer);
  }, [md, layout, remoteChange]);

  /** Show another device's version of this page, replacing the editor's content. */
  // Set in an effect (not during render) because it writes the editor's refs.
  const applyRemoteContentRef = useRef<(parsed: ParsedDocumentContent, content: string) => void>(
    () => {},
  );
  useEffect(() => {
    applyRemoteContentRef.current = (parsed: ParsedDocumentContent, content: string) => {
      if (!editor) return;
      const { from, to } = editor.state.selection;
      if (parsed.kind === "rich") {
        if (!parsed.doc) return;
        editor.commands.setContent(
          layout.canvasType === "page" ? wrapInPages(parsed.doc) : parsed.doc,
          { emitUpdate: false },
        );
        lastSavedDocRef.current = JSON.stringify(parsed.doc);
      } else {
        editor.commands.setContent(parsed.markdown, { emitUpdate: false });
        lastSavedDocRef.current = "";
      }
      const markdown = getEditorMarkdown(editor);
      mdRef.current = markdown;
      setMd(markdown);
      lastSavedMdRef.current = markdown;
      lastSavedContentRef.current = content;
      // Restore cursor, clamped to new doc length in case content shrank
      const docSize = editor.state.doc.content.size;
      editor.commands.setTextSelection({
        from: Math.min(from, docSize),
        to: Math.min(to, docSize),
      });
      setWordCount(editor.storage.characterCount.words());
      setCharCount(editor.storage.characterCount.characters());
      setRemoteChange(null);
    };
  });

  const loadRemoteChange = async () => {
    const content = remoteChange;
    if (!content) return;
    try {
      applyRemoteContentRef.current(await resolveRichDocument(content), content);
    } catch (err) {
      console.error("Could not load the other version:", err);
      setToast({
        open: true,
        message: "Couldn't load the other device's version. Try again in a moment.",
        severity: "error",
      });
    }
  };

  /* ── Resync when active version changes (relay updates) ── */
  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      return;
    }
    // Collab docs get remote content via live Yjs merge, not via activeVersion
    // changes — running this would clobber live-merged content with a lagging
    // Markdown snapshot.
    if (isCollabDocRef.current) return;
    if (!activeVersion) return;
    const content = activeVersion.decryptedContent ?? "";
    // This tab's own save coming back: the editor already shows it, and
    // re-applying a big page would freeze the editor for nothing.
    if (content === lastSavedContentRef.current) return;
    // Never clobber unsaved changes: tell the user instead, so they choose.
    if (mdRef.current !== lastSavedMdRef.current) {
      setRemoteChange(content);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const parsed = await resolveRichDocument(content);
        if (cancelled || !editor) return;
        // The download can take seconds. Typing (or a save) during it wins:
        // applying the remote version now would wipe it, so the user is
        // asked instead.
        if (savingRef.current || mdRef.current !== lastSavedMdRef.current) {
          if (content !== lastSavedContentRef.current) setRemoteChange(content);
          return;
        }
        applyRemoteContentRef.current(parsed, content);
      } catch (err) {
        console.error("Could not resync page body:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeVersion?.event.id]);

  /* ── File upload ───────────────────────────────────────── */

  /** Into a Word file, pictures go as part of it: nothing is uploaded. */
  const insertIntoLocalFile = async (file: File) => {
    if (!localFile || !editor) return;
    if (localFile.format !== "docx" || !file.type.startsWith("image/")) {
      setToast({
        open: true,
        message:
          localFile.format === "docx"
            ? "Only pictures can be added to a Word file."
            : "Text files can't hold attachments.",
        severity: "error",
      });
      return;
    }
    const src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const size = await new Promise<{ width: number; height: number } | null>((resolve) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve(null);
      image.src = src;
    });
    const scale = size ? Math.min(1, 600 / size.width) : 1;
    editor
      .chain()
      .setTextSelection(editor.state.selection.to)
      .insertContent({
        type: "ooxmlImage",
        attrs: {
          src,
          filename: file.name,
          mimeType: file.type,
          ...(size ? { width: Math.round(size.width * scale), height: Math.round(size.height * scale) } : {}),
        },
      })
      .run();
  };

  const handleFileUpload = async (file: File) => {
    if (localFile) return insertIntoLocalFile(file);
    // Into the header/footer band being edited (a logo), else the body.
    const target = formattingEditor ?? editor;
    if (!target) return;

    let uploadServers: string[];
    try {
      uploadServers = await requireUploadServers();
    } catch (err) {
      setToast({
        open: true,
        message: err instanceof Error ? err.message : "Choose a storage server first",
        severity: "error",
      });
      return;
    }

    const uploadId = crypto.randomUUID();
    setUploadQueue((q) => [...q, { id: uploadId, filename: file.name }]);

    try {
      // Segmented (Drive's format): a big video can play before it's all downloaded.
      const { encryptedData, decryptionKey, decryptionNonce, x } =
        await encryptFileSegmented(file);
      const url = await uploadToBlossom(uploadServers, encryptedData, x);

      // Move cursor to end of current selection first — prevents replacing a
      // selected file node when the user uploads another while one is selected.
      const insertPos = target.state.selection.to;
      target.chain()
        .setTextSelection(insertPos)
        .insertContent({
          type: "encryptedFile",
          attrs: {
            src: url,
            decryptionKey,
            decryptionNonce,
            mimeType: file.type || "application/octet-stream",
            filename: file.name,
            x,
          },
        })
        .run();
    } catch (err) {
      console.error("File upload failed:", err);
      setToast({
        open: true,
        message: `Upload failed: ${err instanceof Error ? err.message : String(err)}`,
        severity: "error",
      });
    } finally {
      setUploadQueue((q) => q.filter((item) => item.id !== uploadId));
    }
  };

  // Keep ref current so paste/drop handlers always call the latest version
  uploadFileRef.current = handleFileUpload;

  // Desktop: pictures and other files dropped on the window arrive as files
  // from the system, not as a drop on the editor.
  useEffect(
    () =>
      onDroppedAttachment((file) => {
        if (!isViewOnlyRef.current) void uploadFileRef.current(file);
      }),
    [],
  );

  /* ── Save helpers ──────────────────────────────────────── */

  const saveSnapshotWithAddress = async (
    address: string,
    content: string,
    localOnly = false,
    kind: number = documentKind,
    /** The stored version this one replaces; its unused blobs are released. */
    replaces?: string,
  ) => {
    const dTag = address.split(":")?.[2];
    // v2: the content event's `a` tag is the capability-derived room (not the
    // root), so the owner is not named in the public footprint; it still lets a
    // client find all versions (`#a`). Legacy readers ignore the extra tag.
    const aTag = viewKey ? collabRoom(viewKey) : address;
    const eventTags = [["d", dTag], ["a", aTag]];
    // Relays drop replaceable events whose created_at is not strictly newer, and
    // created_at has 1s granularity — so two saves in the same second (or a
    // re-publish right after a save, e.g. sharing) would be silently discarded.
    // Keep the timestamp strictly above this document's newest known version.
    const prevAt = documents.get(address)?.versions.at(-1)?.event.created_at ?? 0;
    const createdAt = nextContentCreatedAt(prevAt);
    // KIND_FILE content is legacy Markdown; KIND_RICH_DOCUMENT content is the
    // versioned ProseMirror JSON envelope. Yjs is a live-only layer (not stored).
    // Layout/styles live in the document's encrypted kind-34579 metadata.
    const encryptedContent = await encryptContent(content, viewKey);
    if (!encryptedContent) throw new Error("Encryption failed");

    let stored: Event;

    if (localOnly) {
      // Device-only: encrypt and compute a valid event id but leave sig empty.
      // An empty signature is rejected by every relay, providing a hard
      // structural guarantee that this event can never be accidentally published.
      const signer = await signerManager.getSigner();
      if (!signer) throw new Error("No signer available");
      const pubkey = editKey
        ? getPublicKey(hexToBytes(editKey))
        : await signer.getPublicKey();
      const template = {
        kind,
        tags: eventTags,
        content: encryptedContent,
        created_at: createdAt,
        pubkey,
      };
      stored = { ...template, id: getEventHash(template), sig: "" };
    } else if (editKey) {
      stored = finalizeEvent(
        {
          kind,
          tags: eventTags,
          content: encryptedContent,
          created_at: createdAt,
        },
        hexToBytes(editKey),
      );
    } else {
      const signer = await signerManager.getSigner();
      if (!signer) throw new Error("No signer available");
      stored = await signer.signEvent({
        kind,
        tags: eventTags,
        content: encryptedContent,
        created_at: createdAt,
      });
    }

    ownSignedRef.current.set(address, { content, createdAt: stored.created_at });
    // Blobs only the replaced version used are deleted once a relay has this
    // one (queued now, so an offline save finishes the cleanup later).
    if (!localOnly) queueReplacedBlobs(address, replaces, content, stored.created_at);

    // 1. Update React state (in-memory, for immediate UI). v2 group versions are
    //    keyed by the root address so every author lands under one document.
    addDocument(
      stored,
      { viewKey, editKey },
      { documentId: address, owner: address.split(":")[1] },
    );

    // 2. Cache the event in the local relay — the single owner of event
    //    payloads. Covers device-only (unsigned) events too, which are never
    //    published but must survive a reload.
    cacheLocalEvents([stored]);

    // 3. Persist only keys/flags in the legacy store. `pendingBroadcast` stays
    //    set until a relay accepts the event (cleared by markBroadcast below).
    await saveLocalDocState({
      address,
      viewKey: viewKey ?? undefined,
      editKey: editKey ?? undefined,
      pendingBroadcast: !localOnly,
      savedAt: now(),
      localOnly: localOnly || undefined,
      lastEventCreatedAt: stored.created_at,
    });

    // 4. Broadcast to relays — skipped entirely for device-only documents.
    if (!localOnly) {
      try {
        await publishEvent(stored, relays);
        await markBroadcast(address);
        confirmPublished(address, stored.created_at);
        markLocalOnly(address, false);
      } catch (err) {
        console.warn("Relay broadcast failed (saved locally):", err);
      }
    }
  };

  const saveNewDocument = async (
    content: string,
    newLayout: PageLayout = layout,
  ): Promise<string> => {
    const dTag = makeTag(6);
    let pubkey: string;
    if (editKey) pubkey = getPublicKey(hexToBytes(editKey));
    else {
      const signer = await signerManager.getSigner();
      pubkey = await signer.getPublicKey();
    }
    const address = `${KIND_RICH_DOCUMENT}:${pubkey}:${dTag}`;
    await saveSnapshotWithAddress(address, content, draftLocalOnly, KIND_RICH_DOCUMENT);
    if (!layoutEquals(newLayout, DEFAULT_PAGE_LAYOUT)) {
      await setDocLayout(address, newLayout);
    }
    if (draftLocalOnly) markLocalOnly(address, true);
    setSelectedDocumentId(address);
    const naddr = nip19.naddrEncode({
      pubkey,
      kind: KIND_RICH_DOCUMENT,
      identifier: dTag,
    });

    let url = `/doc/${naddr}`;
    if (viewKey || editKey) {
      const nkeysStr = encodeNKeys({
        ...(viewKey && { viewKey }),
        ...(editKey && { editKey }),
      });
      url += `#${nkeysStr}`;
    }
    navigate(url, { replace: true });
    return dTag;
  };

  const saveExistingDocument = async (address: string, content: string, replaces?: string) => {
    await saveSnapshotWithAddress(address, content, isLocalOnly, documentKind, replaces);
  };

  /** This author's newest stored version of a page, as stored content. */
  const ownPreviousContent = (address: string): string | undefined => {
    const me = editKey ? getPublicKey(hexToBytes(editKey)) : user?.pubkey;
    if (!me) return undefined;
    const listed = documents
      .get(address)
      ?.versions.filter((version) => version.event.pubkey === me && version.decryptedContent)
      .at(-1);
    const signed = ownSignedRef.current.get(address);
    if (signed && (!listed || signed.createdAt >= listed.event.created_at)) return signed.content;
    return listed?.decryptedContent;
  };

  /**
   * Move a personal legacy Markdown page to the rich kind: publish the rich
   * body at the same pubkey + d-tag, carry its metadata over, retire the old
   * event and switch the editor to the new address. Old links to the legacy
   * address are redirected by DocPage.
   */
  const upgradeLegacyDocument = async (
    legacyAddress: string,
    richAddress: string,
    content: string,
    newLayout: PageLayout = layout,
  ) => {
    const [, pubkey, ...rest] = richAddress.split(":");
    const naddr = nip19.naddrEncode({
      kind: KIND_RICH_DOCUMENT,
      pubkey,
      identifier: rest.join(":"),
    });

    // The page may already have been upgraded elsewhere (another device or tab)
    // while this copy was open. Writing again would replace that newer rich
    // version with this stale Markdown body, so refuse and keep the edits.
    const existing =
      documents.get(richAddress)?.versions.at(-1)?.event ??
      (await fetchDocumentByNaddr(relays, naddr, () => {}));
    if (existing) {
      if (!documents.has(richAddress)) await addDocument(existing);
      throw new LegacyUpgradeConflictError();
    }

    await saveSnapshotWithAddress(
      richAddress,
      content,
      isLocalOnly,
      KIND_RICH_DOCUMENT,
    );
    await moveDocMetadata(legacyAddress, richAddress, { layout: newLayout });
    if (isLocalOnly) markLocalOnly(richAddress, true);

    setSelectedDocumentId(richAddress);
    navigate(`/doc/${naddr}`, { replace: true });

    // Retiring the old page is best effort: the rich copy is already saved, and
    // the document list hides a legacy page once its rich copy exists.
    if (!isLocalOnly) {
      try {
        await deleteEvent({
          address: legacyAddress,
          relays,
          reason: "Upgraded to a rich document",
          eventIds: history?.versions.map((v) => v.event.id) ?? [],
        });
      } catch (err) {
        console.warn("Could not retire the legacy page:", err);
      }
    }
    removeDocument(legacyAddress);
    // The upgraded page writes its own Word copy.
    if (isDesktopApp()) void removeFolderCopy(legacyAddress);
    removeLocalEvent(legacyAddress).catch(() => {});
  };

  const handleToggleLocalOnly = async () => {
    if (isDraft) {
      if (!draftLocalOnly) {
        // Turning on — show warning first
        setLocalOnlyConfirmOpen(true);
      } else {
        setDraftLocalOnly(false);
      }
      return;
    }

    if (isLocalOnly) {
      // Turning off — requires confirmation since it will publish to relays
      setSyncConfirmOpen(true);
    } else {
      // Turning on — show warning first
      setLocalOnlyConfirmOpen(true);
    }
  };

  const saveLocalFile = async (): Promise<boolean> => {
    const snapshot = localSnapshot();
    if (!localFile || !snapshot) return false;
    setSaving(true);
    try {
      if (!(await localFile.save(snapshot))) return false;
      localSavedRef.current = snapshot.markdown;
      localBaseRef.current = snapshot.markdown;
      lastSavedDocRef.current = JSON.stringify(snapshot.doc);
      lastSavedLayoutRef.current = snapshot.layout;
      // Edits made while it was being written are still unsaved.
      keepLocalEditsRef.current();
      setLastSavedAt(new Date());
      setWasAutoSaved(false);
      setToast({ open: true, message: `Saved to ${localFile.name}`, severity: "success" });
      return true;
    } catch (err) {
      console.error("Could not save the file:", err);
      setToast({
        open: true,
        message: `Could not save ${localFile.name}: ${err instanceof Error ? err.message : String(err)}`,
        severity: "error",
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (silent = false): Promise<boolean> => {
    if (saving || savingRef.current || bodyBlockedRef.current) return false;
    if (localFile) return saveLocalFile();

    // In WYSIWYG mode, read from editor (avoids stale React state).
    // In split/preview mode, mdRef is updated by the textarea onChange.
    const mdToSave =
      mode === "edit" && editor
        ? getEditorMarkdown(editor)
        : mdRef.current;

    // A personal legacy page is rewritten as a rich document on save. Shared
    // pages (keys, roster, shared copy) keep their kind so links keep working.
    const upgradeAddress =
      !isDraft &&
      documentKind === KIND_FILE &&
      isOwner &&
      !viewKey &&
      !editKey &&
      !sharedAsAddress &&
      getKeys(selectedDocumentId!).length === 0
        ? upgradedDocumentAddress(selectedDocumentId!)
        : null;
    const writesRich = isRichDocument || !!upgradeAddress;

    // Header/footer still carried by the layout (template, DOCX import, older
    // layouts) move into the document now that its content is loaded.
    let saveLayout = layout;
    if (writesRich && editor && (layout.header || layout.footer)) {
      const present = bandsFromEditorDoc(editor.state.doc)[0] ?? { header: {}, footer: {} };
      let chain = editor.chain();
      if (layout.header && !("default" in present.header)) {
        chain = chain.setBand("header", "default", bandDocFromSlots(layout.header));
      }
      if (layout.footer && !("default" in present.footer)) {
        chain = chain.setBand("footer", "default", bandDocFromSlots(layout.footer));
      }
      chain.setMeta("addToHistory", false).run();
      const { header: _header, footer: _footer, ...rest } = layout;
      saveLayout = rest as PageLayout;
      setLayout(saveLayout);
    }

    const rawDoc =
      writesRich && editor
        ? mode === "split"
          ? parseMarkdownDocument(editor, mdToSave).toJSON()
          : editor.getJSON()
        : undefined;
    const docToSave =
      rawDoc && layout.canvasType === "page" ? unwrapPages(rawDoc) : rawDoc;
    const docChanged = isDraft || upgradeAddress
      ? true
      : isRichDocument
        ? !!docToSave && JSON.stringify(docToSave) !== lastSavedDocRef.current
        : mdToSave !== lastSavedMdRef.current;
    const layoutChanged = !layoutEquals(saveLayout, lastSavedLayoutRef.current);
    if (!docChanged && !layoutChanged) return true;

    setSaving(true);
    savingRef.current = true;
    // The document as it is now; typing during the upload changes it.
    const docAtSave = editor?.state.doc;
    const prevSavedMd = lastSavedMdRef.current;
    const prevSavedContent = lastSavedContentRef.current;
    const prevSavedDoc = lastSavedDocRef.current;
    const prevSavedLayout = lastSavedLayoutRef.current;
    let contentToSave = lastSavedContentRef.current;
    // The version this save replaces on the relays: this author's own newest
    // one. Its unchanged parts are reused, and the rest are deleted once the
    // new version is published. A new page or an upgraded legacy page
    // replaces nothing.
    const replaces =
      isDraft || upgradeAddress ? undefined : ownPreviousContent(selectedDocumentId!);
    const replacedParsed = replaces ? parseDocumentContent(replaces) : undefined;

    try {
      if (writesRich && docToSave) {
        const prepared = await prepareRichDocumentForStorage(docToSave, {
          ooxml: sourcePackageRef.current,
          servers: blossomServers,
          requireServers: requireUploadServers,
          localOnly: isLocalOnly || (isDraft && draftLocalOnly),
          previous: replacedParsed?.kind === "rich" ? replacedParsed.bodyManifest : undefined,
          blossomKey: replacedParsed?.kind === "rich" ? replacedParsed.blossomKey : undefined,
        });
        contentToSave = prepared.content;
        lastSavedDocRef.current = JSON.stringify(docToSave);
      } else if (!writesRich) {
        contentToSave = mdToSave;
      }

      lastSavedMdRef.current = mdToSave; // update before navigate() fires in saveNewDocument
      if (mode === "edit" && editor) {
        // An upload can take seconds. If the user typed meanwhile, keep the
        // editor's current text as unsaved (so autosave and the leave-page
        // warning still see it) instead of resetting to what was saved.
        // Otherwise sync mdRef, which can lag behind edits made without an
        // update event (e.g. wrapping into page sheets) and would leave a
        // just-saved page looking dirty and block the navigation.
        const current =
          editor.state.doc === docAtSave ? mdToSave : getEditorMarkdown(editor);
        if (mdRef.current !== current) {
          mdRef.current = current;
          setMd(current);
        }
      }
      lastSavedContentRef.current = contentToSave;
      // The navigation below is synchronous with the save; mark both saved now so
      // the unsaved-changes blocker sees the page as saved.
      lastSavedLayoutRef.current = saveLayout;

      if (isDraft) {
        await saveNewDocument(contentToSave, saveLayout);
      } else if (upgradeAddress) {
        await upgradeLegacyDocument(
          selectedDocumentId!,
          upgradeAddress,
          contentToSave,
          saveLayout,
        );
      } else {
        if (docChanged) await saveExistingDocument(selectedDocumentId!, contentToSave, replaces);
        if (layoutChanged) await setDocLayout(selectedDocumentId!, saveLayout);
      }
      setLastSavedAt(new Date());
      setWasAutoSaved(silent);
      // A manual save is the user choosing to keep their version.
      setRemoteChange((pending) => (!silent || pending === contentToSave ? null : pending));
      if (!silent) {
        setToast({ open: true, message: "Saved", severity: "success" });
      }
      // v2: a logged-in writer on someone else's shared document keeps their own
      // fork and should be filed under their Shared list automatically once they
      // save — no manual "Save to Shared" step. Skipped without a signer: a legacy
      // edit-key editor may be anonymous, and addSharedDoc would prompt for login.
      if (!isOwner && !!viewKey && canWrite && selectedDocumentId && user?.pubkey) {
        if (getKeys(selectedDocumentId).length === 0) {
          try {
            await addSharedDoc([selectedDocumentId, viewKey]);
            unmarkVisited(selectedDocumentId);
          } catch (err) {
            console.warn("Failed to auto-add shared doc:", err);
          }
        }
      }
      return true;
    } catch (err) {
      lastSavedMdRef.current = prevSavedMd; // restore so unsaved indicator reappears
      lastSavedContentRef.current = prevSavedContent;
      lastSavedDocRef.current = prevSavedDoc;
      lastSavedLayoutRef.current = prevSavedLayout;
      console.error("Save failed:", err);
      setToast({
        open: true,
        message:
          err instanceof LegacyUpgradeConflictError
            ? err.message
            : "Failed to save!",
        severity: "error",
      });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // Keep the ref pointing at the latest handleSave so the keydown listener
  // and auto-save timer always call the current version without going stale.
  handleSaveRef.current = handleSave;

  // Desktop: closing the window saves the open page first (a draft is kept as
  // a draft, a file's edits as a recovery copy).
  const saveOnCloseRef = useRef<() => Promise<unknown>>(async () => {});
  saveOnCloseRef.current = async () => {
    if (localFile || isDraft || isViewOnly || isCollabConnecting || !hasUnsavedChanges) return;
    if (!mdRef.current.trim()) return;
    await handleSave(true);
  };
  useEffect(() => beforeAppClose(() => saveOnCloseRef.current()), []);

  const handleDelete = async (skipPrompt = false) => {
    if (isDraft) return;

    const address = selectedDocumentId!;

    if (skipPrompt) {
      await deleteDocument(address, { localOnly: false });
      forgetDeletedPage(address);
      removeLocalEvent(address).catch(() => { });
      navigate("/");
      return;
    }

    // Capture address and localOnly flag before the modal opens so the confirm
    // handler always acts on the document the user intended to delete.
    pendingDeleteAddressRef.current = address;
    pendingDeleteLocalOnlyRef.current = isLocalOnly;
    setConfirmOpen(true);
  };

  /* ── Export helpers ──────────────────────────────────────── */

  const getDocTitle = () => {
    if (localFile) return localFile.name.replace(/\.[^.]+$/, "");
    return heuristicTitle(mdRef.current, 60) || "Untitled";
  };

  const handleExportMarkdown = () => {
    exportAsMarkdown(mdRef.current);
  };

  const handleExportHtml = () => {
    if (!editor) return;
    const html = editor.getHTML();
    void exportAsHtml(html, getDocTitle(), layout, { bands: sectionBands, ...bandFieldContext });
  };

  const handleExportPlainText = () => {
    exportAsPlainText(mdRef.current);
  };

  const handleExportPdf = () => {
    if (!editor) return;
    void exportAsPdf(editor.getHTML(), getDocTitle(), layout, { bands: sectionBands, ...bandFieldContext });
  };

  /** The page as a Word file: in its original package if it came from one. */
  const docxBlob = async (): Promise<Blob> => {
    if (!editor) throw new Error("The page isn't loaded yet.");
    let packageBase64: string | undefined = localFile?.packageBase64;
    try {
      packageBase64 ??= await resolveOoxmlPackageBase64(sourcePackageRef.current);
    } catch (err) {
      console.warn("Could not load the original DOCX package:", err);
    }
    if (packageBase64) {
      try {
        return await richDocumentToDocxBlob(
          packageBase64,
          layout.canvasType === "page"
            ? unwrapPages(editor.getJSON())
            : editor.getJSON(),
          layout,
        );
      } catch (err) {
        console.warn("OOXML export failed; falling back to HTML->DOCX:", err);
      }
    }
    return htmlToDocxBlob(editor.getHTML(), layout, { bands: sectionBands, ...bandFieldContext });
  };

  const handleExportDoc = async () => {
    try {
      await saveFile(`${fileNameFor(getDocTitle())}.docx`, await docxBlob());
    } catch (err) {
      console.error("DOCX export failed:", err);
      setToast({ open: true, message: "Could not export this page.", severity: "error" });
    }
  };

  /**
   * Desktop: saves as a file on this computer. A draft or a file goes on as
   * that file (like Save As everywhere); a page stays the page.
   */
  const handleSaveToComputer = async () => {
    if (!editor) return;
    try {
      const format = localFile?.format ?? "docx";
      const extensions = localFile ? [format] : ["docx", "md"];
      const path = await pickSavePath(`${fileNameFor(getDocTitle())}.${format}`, extensions);
      if (!path) return;
      const target = formatOf(path);
      const blob =
        target === "md" || target === "txt"
          ? new Blob([localSnapshot()?.markdown ?? getEditorMarkdown(editor)], { type: "text/plain" })
          : await docxBlob();
      await writeFileAt(path, blob);
      if (!target || (!isDraft && !localFile)) {
        setToast({ open: true, message: "Saved a copy on this computer", severity: "success" });
        return;
      }
      if (localFile) {
        // The edits are in the new file now; the old one stays as it was.
        localReadyRef.current = false;
        localFile.keep(null);
      } else {
        lastSavedMdRef.current = mdRef.current;
        lastSavedLayoutRef.current = layout;
        clearDraft();
      }
      const entry = rememberLocalFile(path);
      dropRecovery(entry.id);
      navigate(`/file/${entry.id}`, { state: { opened: now() } });
    } catch (err) {
      console.error("Could not save the file:", err);
      setToast({
        open: true,
        message: `Could not save the file: ${err instanceof Error ? err.message : String(err)}`,
        severity: "error",
      });
    }
  };
  saveToComputerRef.current = handleSaveToComputer;

  /* ── The Word copy in Documents/Formstr Pages (desktop app) ── */
  const keepsFolderCopy = isDesktopApp() && isOwner && !!selectedDocumentId && !sharedAsAddress;
  const folderTitle = keepsFolderCopy
    ? (selectedDocumentId ? docTitles.get(selectedDocumentId) : undefined) || heuristicTitle(md, 60) || "Untitled"
    : "";
  const docxBlobRef = useRef(docxBlob);
  docxBlobRef.current = docxBlob;
  useEffect(() => {
    if (!keepsFolderCopy || !selectedDocumentId || !editor || hydratingBody || hasUnsavedChanges) return;
    const timer = setTimeout(() => {
      writeFolderCopy(selectedDocumentId, folderTitle, () => docxBlobRef.current()).catch((err) =>
        console.warn("Could not write the page's copy:", err),
      );
    }, 1500);
    return () => clearTimeout(timer);
  }, [keepsFolderCopy, selectedDocumentId, editor, hydratingBody, hasUnsavedChanges, folderTitle, lastSavedAt]);

  const [outsideCopy, setOutsideCopy] = useState<FolderCopy | null>(null);
  useEffect(() => {
    if (!keepsFolderCopy || !selectedDocumentId) return;
    const check = () =>
      void changedFolderCopy(selectedDocumentId).then(setOutsideCopy, () => setOutsideCopy(null));
    check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [keepsFolderCopy, selectedDocumentId]);

  const loadOutsideCopy = async () => {
    if (!outsideCopy || !selectedDocumentId || !editor) return;
    try {
      const opened = await readFileAt(outsideCopy.path);
      if (!opened) throw new Error("The copy is gone.");
      const imported = await docxToRichDocument(await opened.file.arrayBuffer());
      setMode("edit");
      modeRef.current = "edit";
      editor.commands.setContent(
        imported.layout.canvasType === "page" ? wrapInPages(imported.doc) : imported.doc,
      );
      setLayout(imported.layout);
      acceptFolderCopy(selectedDocumentId, opened.stat);
      setOutsideCopy(null);
      setToast({ open: true, message: "Changes loaded. Save to keep them in your page.", severity: "success" });
    } catch (err) {
      setToast({
        open: true,
        message: `Could not load the copy: ${err instanceof Error ? err.message : String(err)}`,
        severity: "error",
      });
    }
  };

  const handleFormCreated = (naddr: string, nkeys?: string) => {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent({ type: "nostrForm", attrs: { naddr, nkeys: nkeys ?? null } })
      .run();
  };

  const handleSelectPageLink = (address: string, title: string) => {
    if (!editor) return;
    insertPageLinkMark(editor, address, title);
  };

  const handleCreateLinkedPage = async (title: string) => {
    if (!editor) throw new Error("Editor not ready");
    await createLinkedPage(editor, title, `# ${title}\n\n`);
  };

  const handleTextColorChange = (color: string) => {
    const target = formattingEditor;
    if (!target) return;
    const { selection } = target.state;
    if (selection.empty) {
      const { $from } = selection;
      const from = $from.start();
      const to = $from.end();
      if (to > from) {
        target.chain().focus().setTextSelection({ from, to }).setColor(color).run();
        return;
      }
    }
    target.chain().focus().setColor(color).run();
  };

  /* Build a FormsSigner adapter from the app's signerManager */
  const formsSigner: FormsSigner | null = user
    ? {
      getPublicKey: () => signerManager.getSigner().then((s) => s.getPublicKey()),
      signEvent: (ev) => signerManager.getSigner().then((s) => s.signEvent(ev)),
      nip44Encrypt: (pub, pt) =>
        signerManager.getSigner().then((s) => {
          if (!s.nip44Encrypt) throw new Error("Signer does not support NIP-44");
          return s.nip44Encrypt(pub, pt);
        }),
      nip44Decrypt: (pub, ct) =>
        signerManager.getSigner().then((s) => {
          if (!s.nip44Decrypt) throw new Error("Signer does not support NIP-44");
          return s.nip44Decrypt(pub, ct);
        }),
    }
    : null;

  /* Build existing share links to pass to ShareModal */
  const viewKeys = selectedDocumentId ? getKeys(selectedDocumentId) : [];
  const existingViewLink = viewKeys[0] ? buildShareUrl(selectedDocumentId!, viewKeys[0]) : "";

  const editKeys = sharedAsAddress ? getKeys(sharedAsAddress) : [];
  const existingEditLink = editKeys[0] && editKeys[1] ? buildShareUrl(sharedAsAddress!, editKeys[0], editKeys[1]) : "";

  /* ── Render ────────────────────────────────────────────── */

  const editorJsx = (
    <Box
      sx={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        bgcolor: "background.default",
        ...(focusMode && {
          position: "fixed",
          inset: 0,
          zIndex: 1300,
          bgcolor: "background.default",
          animation:
            focusAnimation === "exit"
              ? "focusExit 0.24s cubic-bezier(0.4, 0, 0.2, 1) forwards"
              : "focusEnter 0.36s cubic-bezier(0.16, 1, 0.3, 1) forwards",
        }),
      }}
    >
      {showFocusHint && focusMode && (
        <Box
          sx={{
            position: "fixed",
            top: 24,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 1400,
            pointerEvents: "none",
            animation: "focusHintFade 2.4s ease forwards",
            display: "flex",
            alignItems: "center",
            gap: 1,
            px: 2,
            py: 0.75,
            borderRadius: 10,
            bgcolor: (t) => alpha(t.palette.background.paper, 0.94),
            backdropFilter: "blur(12px)",
            border: "1px solid",
            borderColor: "divider",
            boxShadow: (t) =>
              t.palette.mode === "dark"
                ? "0 8px 32px rgba(0, 0, 0, 0.45)"
                : "0 8px 24px rgba(0, 0, 0, 0.12)",
          }}
        >
          <CropFreeIcon sx={{ fontSize: 16, color: "secondary.main" }} />
          <Typography
            variant="caption"
            sx={{ fontWeight: 600, fontSize: "0.78rem", color: "text.primary" }}
          >
            Focus mode · Press Esc to exit
          </Typography>
        </Box>
      )}
      {sharedAsUrl && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 2,
            py: 0.75,
            bgcolor: (t) => t.palette.mode === "dark"
              ? "rgba(255,255,255,0.05)"
              : "rgba(0,0,0,0.04)",
            borderBottom: "1px solid",
            borderColor: "divider",
            flexShrink: 0,
          }}
        >
          <Typography variant="caption" color="text.secondary">
            This is a backup — the live shared copy is the editable version.
          </Typography>
          <Button
            size="small"
            variant="outlined"
            color="secondary"
            onClick={() => navigate(sharedAsUrl)}
            sx={{ ml: 2, whiteSpace: "nowrap", fontSize: "0.72rem" }}
          >
            Go to live version
          </Button>
        </Box>
      )}

      {outsideCopy && (
        <Alert
          severity="info"
          square
          action={
            <>
              <Button color="inherit" size="small" onClick={() => void loadOutsideCopy()}>
                Load changes
              </Button>
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  if (selectedDocumentId) acceptFolderCopy(selectedDocumentId, outsideCopy);
                  setOutsideCopy(null);
                }}
              >
                Ignore
              </Button>
            </>
          }
        >
          This page's Word copy on your computer was changed in another app.
        </Alert>
      )}

      {isVisitedPage && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 2,
            py: 0.75,
            bgcolor: (t) => t.palette.mode === "dark"
              ? "rgba(255,255,255,0.05)"
              : "rgba(0,0,0,0.04)",
            borderBottom: "1px solid",
            borderColor: "divider",
            flexShrink: 0,
          }}
        >
          <Typography variant="caption" color="text.secondary">
            You're viewing a shared page. Save it to keep it in your Shared list across devices.
          </Typography>
          <Button
            size="small"
            variant="outlined"
            color="secondary"
            disabled={savingToShared}
            onClick={handleSaveToShared}
            sx={{ ml: 2, whiteSpace: "nowrap", fontSize: "0.72rem" }}
          >
            {savingToShared ? "Saving…" : "Save to Shared"}
          </Button>
        </Box>
      )}

      <Paper
        elevation={0}
        sx={{
          flex: 1,
          borderRadius: 0,
          overflow: "hidden",
          bgcolor: "background.default",
          display: "flex",
          flexDirection: "column",
          border: "none",
          backgroundImage: "none",
        }}
      >
        {!isViewOnly && !proofreadReview && (
          <EditorToolbar
            saving={saving}
            mode={mode}
            onSetMode={(newMode) => {
              // The split→edit sync effect applies split-mode Markdown. Keeping
              // this handler free of setContent preserves rich JSON nodes on
              // preview→edit switches.
              if (localFile?.format === "docx" && newMode === "split") {
                setToast({
                  open: true,
                  message: "Word files are edited in the visual editor: Markdown would drop their formatting.",
                  severity: "error",
                });
                return;
              }
              if (localFile?.format === "txt" && newMode === "edit") {
                setToast({ open: true, message: "Text files are edited as plain text.", severity: "error" });
                return;
              }
              if (isLocalText && mode === "edit" && newMode !== "edit") {
                // Show the file's own text, with the edits in it.
                const text = localSnapshot()?.markdown ?? mdRef.current;
                mdRef.current = text;
                setMd(text);
              }
              setMode(newMode);
            }}
            onSave={() => handleSave(false)}
            saveDisabled={bodyBlocked}
            saveDisabledReason={
              bodyLoadError
                ? "Saving is paused because this page's content couldn't be loaded"
                : "Wait for the page to finish loading"
            }
            handleDelete={handleDelete}
            onShare={handleShareClick}
            editor={formattingEditor}
            formattingDisabled={isCollabConnecting}
            focusMode={focusMode}
            onToggleFocusMode={handleToggleFocusMode}
            isViewOnly={isViewOnly}
            relayEvent={isLocalOnly ? null : (history?.versions.at(-1)?.event ?? null)}
            relayContent={isLocalOnly ? null : (history?.versions.at(-1)?.decryptedContent ?? null)}
            onAttachFile={(files) => Array.from(files).forEach(handleFileUpload)}
            uploading={uploading}
            isLocalOnly={isLocalOnly}
            onToggleLocalOnly={handleToggleLocalOnly}
            showLocalOnlyToggle={!viewKey && !editKey && !localFile}
            localFile={localFile ? { reveal: localFile.reveal, forget: localFile.forget } : undefined}
            onSaveToComputer={isDesktopApp() ? () => void handleSaveToComputer() : undefined}
            onShowFolderCopy={
              selectedDocumentId && folderCopyOf(selectedDocumentId)
                ? () => void revealFile(folderCopyOf(selectedDocumentId)!.path)
                : undefined
            }
            onExportMarkdown={handleExportMarkdown}
            onExportHtml={handleExportHtml}
            onExportPlainText={handleExportPlainText}
            onExportPdf={handleExportPdf}
            onExportDoc={handleExportDoc}
            showComments={commentsEnabled ? showComments : undefined}
            onToggleComments={commentsEnabled ? () => setShowComments((s) => !s) : undefined}
            documentAddress={selectedDocumentId ?? undefined}
            heuristicTitle={getDocTitle()}
            hasEditKey={!!editKey}
            textSuggestState={textSuggest.state}
            textSuggestEnabled={textSuggest.prefs?.enabled ?? false}
            onToggleTextSuggest={(next) => {
              if (!textSuggest.prefs) return;
              void textSuggest.updatePrefs({ ...textSuggest.prefs, enabled: next });
            }}
            onTextSuggestSettingsSaved={() => void textSuggest.reload()}
            onOpenPageSetup={canEditLayout ? openPageSetup : undefined}
            canvasType={layout.canvasType}
            onToggleCanvas={
              canEditLayout
                ? () =>
                    handleApplyLayout({
                      ...layout,
                      canvasType: layout.canvasType === "page" ? "notes" : "page",
                    })
                : undefined
            }
            pageViewMode={pageViewMode}
            onTogglePageViewMode={togglePageViewMode}
            onInsertPageLink={!isViewOnly ? () => setPageLinkOpen(true) : undefined}
            baseFontFamily={layout.fontFamily}
            onBaseFontChange={
              canEditLayout
                ? (family) => handleApplyLayout({ ...layout, fontFamily: family })
                : undefined
            }
            baseFontSizePt={layout.styles?.paragraph?.fontSizePt ?? layout.fontSizePt}
            onBaseFontSizeChange={
              canEditLayout
                ? (fontSizePt) =>
                    handleApplyLayout({
                      ...layout,
                      fontSizePt,
                      styles: {
                        ...layout.styles,
                        paragraph: { ...layout.styles?.paragraph, fontSizePt: undefined },
                      },
                    })
                : undefined
            }
            accentColor={accentColor}
            onAccentColorChange={canEditLayout ? handleAccentColorChange : undefined}
            onTextColorChange={!isViewOnly ? handleTextColorChange : undefined}
            proofreadDocumentLength={md.length}
            proofreadStatus={textSuggest.proofreadStatus}
            onProofread={handleProofread}
            onCancelProofread={cancelProofread}
          />
        )}
        {hydratingBody && (
          <Alert
            severity="info"
            role="status"
            icon={<CircularProgress size={18} />}
            sx={{ borderRadius: 0 }}
          >
            Loading this page
            {bodyLoadProgress && bodyLoadProgress.total > 1
              ? ` (part ${Math.min(bodyLoadProgress.done + 1, bodyLoadProgress.total)} of ${bodyLoadProgress.total})`
              : ""}
            … You can edit it once it has loaded.
          </Alert>
        )}
        {remoteChange && !isViewOnly && (
          <Alert
            severity="warning"
            role="alert"
            sx={{ borderRadius: 0 }}
            action={
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                <Button color="inherit" size="small" onClick={() => setRemoteChange(null)}>
                  Keep mine
                </Button>
                <Button color="inherit" size="small" onClick={loadRemoteChange}>
                  Discard mine, load theirs
                </Button>
              </Box>
            }
          >
            This page was saved on another device while you were editing. Your
            changes are still here, but saving them will replace that version.
          </Alert>
        )}
        {bodyLoadError && (
          <Alert
            severity="error"
            role="alert"
            sx={{ borderRadius: 0 }}
            action={
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  setBodyLoadError(null);
                  setBodyLoadAttempt((attempt) => attempt + 1);
                }}
              >
                Retry
              </Button>
            }
          >
            This page's content couldn't be loaded
            {bodyLoadHost ? ` from ${bodyLoadHost}` : ""}. {bodyLoadError} Editing
            and saving are paused until it loads, so the page isn't overwritten.
          </Alert>
        )}
        {isViewOnly && commentsEnabled && (
          <Box sx={{ display: "flex", justifyContent: "flex-end", p: 1, borderBottom: "1px solid", borderColor: "divider" }}>
            <Tooltip title={showComments ? "Hide comments" : "Show comments"}>
              <IconButton
                size="small"
                onClick={() => setShowComments((s) => !s)}
                color={showComments ? "secondary" : "default"}
              >
                <ChatBubbleOutlineIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
        )}

        {!isViewOnly && selectedDocumentId && (
          <TagRow address={selectedDocumentId} />
        )}
        {proofreadReview ? (
          <ProofreadDiffView
            before={proofreadReview.before}
            after={proofreadReview.after}
            instruction={proofreadReview.instruction}
            onAccept={acceptProofread}
            onReject={rejectProofread}
          />
        ) : (
          <HeaderFooterEditingProvider value={headerFooterEditing}>
            <DocEditorSurface
              value={md}
              editor={editor}
              layout={layout}
              viewMode={pageViewMode}
              mode={mode}
              onChange={(value) => {
                // Used by the split-mode markdown textarea
                mdRef.current = value;
                setMd(value);
                if (localFile) setLocalTick((tick) => tick + 1);
              }}
              onToggleMode={() => setMode("edit")}
              isMobile={isMobile}
              canEdit={!isViewOnly}
              readOnly={isCollabConnecting}
              commentsEnabled={commentsEnabled}
              showComments={commentsEnabled && showComments}
              onCloseComments={() => setShowComments(false)}
              docEventId={activeVersion?.event.id ?? ""}
              onCommentClick={(id) => { setActiveCommentId(id); setShowComments(true); }}
              activeCommentId={activeCommentId}
              onOpenPage={handleOpenPageLink}
            />
          </HeaderFooterEditingProvider>
        )}
      </Paper>

      {/* ── Status bar ───────────────────────────────────── */}
      <Box
        sx={{
          display: "flex",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 2,
          px: 2,
          py: 0.5,
          flexShrink: 0,
          bgcolor: "background.default",
          borderTop: "1px solid",
          borderColor: "divider",
        }}
      >
        {!isDraft && !localFile && !isOwner && (!!user || signInCanEdit) && (
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.5,
              mr: "auto",
              color: "info.main",
            }}
          >
            {canWrite ? (
              <EditOutlinedIcon sx={{ fontSize: 12 }} />
            ) : (
              <VisibilityOutlinedIcon sx={{ fontSize: 12 }} />
            )}
            <Typography variant="caption" sx={{ fontWeight: 600 }}>
              Shared page · {canWrite ? "edit access" : "view only"}
            </Typography>
            {signInCanEdit && (
              <Tooltip
                describeChild
                title={
                  groupRoster?.mode === "open"
                    ? "Anyone with the link can edit once signed in."
                    : "Only invited editors can edit this page."
                }
              >
                <Button
                  size="small"
                  color="info"
                  onClick={() => void loginModal()}
                  sx={{ ml: 0.5, py: 0, minWidth: 0, fontSize: 12, fontWeight: 700, textTransform: "none" }}
                >
                  Sign in to edit
                </Button>
              </Tooltip>
            )}
          </Box>
        )}
        {(isDraft || isOwner) && isLocalOnly && (
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.5,
              mr: "auto",
              color: "text.secondary",
            }}
          >
            <SmartphoneIcon sx={{ fontSize: 12 }} />
            <Typography variant="caption" sx={{ fontWeight: 600 }}>
              Device only
            </Typography>
          </Box>
        )}
        {isCollabDoc &&
          (collaborators.size > 0 || isCollabConnecting || (collabFailed && !collabReadOnly)) && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            {isCollabConnecting && (
              <Typography variant="caption" color="text.secondary">
                Connecting…
              </Typography>
            )}
            {collabFailed && !collabReadOnly && (
              <Typography
                variant="caption"
                color="warning.main"
                title="Your edits are saved as usual, but others' changes won't appear until you reload."
              >
                Live editing unavailable
              </Typography>
            )}
            <PresenceAvatars collaborators={collaborators} />
          </Box>
        )}
        {activeVersion && (
          <Typography variant="caption" color="text.secondary">
            Last edit{lastEditName ? ` by ${lastEditName}` : ""} ·{" "}
            {new Date(activeVersion.event.created_at * 1000).toLocaleString()}
          </Typography>
        )}
        {hasUnsavedChanges ? (
          <Typography variant="caption" color="error.main" sx={{ fontWeight: 600 }}>
            ● Unsaved changes
          </Typography>
        ) : lastSavedAt ? (
          <Typography variant="caption" color="text.secondary">
            {wasAutoSaved ? "Auto-saved" : "Saved"}{" "}
            {lastSavedAt.toLocaleTimeString()}
          </Typography>
        ) : null}
        <Typography variant="caption" color="text.secondary">
          {wordCount} {wordCount === 1 ? "word" : "words"} ·{" "}
          {charCount.toLocaleString()} chars
        </Typography>
      </Box>

      {/* ── Snackbar ─────────────────────────────────────── */}
      <Snackbar
        open={toast.open}
        autoHideDuration={3000}
        onClose={() => setToast({ ...toast, open: false })}
      >
        <Alert severity={toast.severity}>{toast.message}</Alert>
      </Snackbar>

      {/* ── Modals ───────────────────────────────────────── */}
      <ConfirmModal
        open={confirmOpen}
        title="Delete Document?"
        description={
          pendingDeleteLocalOnlyRef.current
            ? "This note is only on this device and cannot be recovered once deleted. Do you wish to proceed?"
            : "This sends a deletion request to your relays. This process is irreversible. Do you wish to proceed?"
        }
        confirmText="Delete"
        cancelText="Cancel"
        onConfirm={async () => {
          const address = pendingDeleteAddressRef.current ?? selectedDocumentId!;
          const wasLocalOnly = pendingDeleteLocalOnlyRef.current;
          pendingDeleteAddressRef.current = null;
          pendingDeleteLocalOnlyRef.current = false;
          setConfirmOpen(false);
          try {
            await deleteDocument(address, { localOnly: wasLocalOnly });
          } catch (err) {
            console.error("Failed to publish deletion event:", err);
            setToast({ open: true, message: "Failed to delete from relays", severity: "error" });
          }
          forgetDeletedPage(address);
          navigate("/");
        }}
        onCancel={() => {
          pendingDeleteAddressRef.current = null;
          pendingDeleteLocalOnlyRef.current = false;
          setConfirmOpen(false);
        }}
      />
      <ConfirmModal
        open={syncConfirmOpen}
        title="Sync to relays?"
        description="This note will be published to your relays the next time you save it. This cannot be undone."
        confirmText="Turn off device only"
        cancelText="Keep device only"
        onConfirm={async () => {
          setSyncConfirmOpen(false);
          await setLocalOnlyFlag(selectedDocumentId!, false);
          markLocalOnly(selectedDocumentId!, false);
          setToast({
            open: true,
            message: "Device only off. Save to publish to your relays.",
            severity: "success",
          });
        }}
        onCancel={() => setSyncConfirmOpen(false)}
      />
      <ConfirmModal
        open={localOnlyConfirmOpen}
        title="Save to this device only?"
        description="This page won't sync to your relays or any other device. This will be the only copy — if you lose this device or clear the app, it's gone permanently."
        confirmText="Save device only"
        cancelText="Keep syncing"
        onConfirm={async () => {
          setLocalOnlyConfirmOpen(false);
          if (isDraft) {
            setDraftLocalOnly(true);
          } else {
            await setLocalOnlyFlag(selectedDocumentId!, true);
            markLocalOnly(selectedDocumentId!, true);
          }
          setToast({
            open: true,
            message: "Device only on. This note won't sync to relays or other devices.",
            severity: "success",
          });
        }}
        onCancel={() => setLocalOnlyConfirmOpen(false)}
      />
      {/* ── Unsaved navigation warning ────────────────────── */}
      <ConfirmModal
        open={blocker.state === "blocked"}
        title="Leave without saving?"
        description="You have unsaved changes that will be lost if you leave this page."
        confirmText="Leave"
        cancelText="Stay"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      />
      {/* ── Upload queue ─────────────────────────────────── */}
      {uploadQueue.length > 0 && (
        <Paper
          elevation={4}
          sx={{
            position: "fixed",
            bottom: 24,
            right: 24,
            zIndex: 1400,
            p: 1.5,
            minWidth: 220,
            maxWidth: 300,
            borderRadius: 2,
            display: "flex",
            flexDirection: "column",
            gap: 0.75,
          }}
        >
          <Typography variant="caption" fontWeight={600} color="text.secondary">
            Uploading {uploadQueue.length} file{uploadQueue.length > 1 ? "s" : ""}…
          </Typography>
          {uploadQueue.map((item) => (
            <Box key={item.id} sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <CircularProgress size={14} thickness={5} />
              <InsertDriveFileIcon sx={{ fontSize: 14, opacity: 0.5 }} />
              <Typography variant="caption" noWrap sx={{ flex: 1 }}>
                {item.filename}
              </Typography>
            </Box>
          ))}
        </Paper>
      )}

      {/* ── Slash command menu portal ─────────────────────── */}
      {slashMenuProps &&
        createPortal(
          <div
            style={{
              position: "fixed",
              top: slashMenuProps.rect.bottom + 4,
              left: slashMenuProps.rect.left,
              zIndex: 9999,
            }}
          >
            <SlashCommandMenu
              ref={(handle) => {
                slashMenuRef.current = handle;
              }}
              items={slashMenuProps.items}
              command={(item) => {
                slashMenuProps.command(item);
                setSlashMenuProps(null);
              }}
            />
          </div>,
          document.body,
        )}

      {/* ── Create form dialog ────────────────────────────── */}
      <CreateFormDialog
        open={formDialogOpen}
        onClose={() => setFormDialogOpen(false)}
        onCreated={handleFormCreated}
        signer={formsSigner}
      />

      {/* ── My forms picker ───────────────────────────────── */}
      <MyFormsPickerDialog
        open={formsPickerOpen}
        onClose={() => setFormsPickerOpen(false)}
        onPick={handleFormCreated}
      />

      <PageLinkDialog
        open={pageLinkOpen}
        onClose={() => setPageLinkOpen(false)}
        currentAddress={selectedDocumentId}
        onSelect={handleSelectPageLink}
        onCreate={handleCreateLinkedPage}
      />

      <PageSetupDialog
        open={pageSetupOpen}
        layout={pageSetupLayout(sectionLayout(layout, sectionInfo.setups, setupSection))}
        sections={{ count: sectionCount, current: setupSection }}
        onClose={() => setPageSetupOpen(false)}
        onSave={handleApplyPageSetup}
      />

      <PublishArticleDialog
        open={publishTarget !== null}
        target={publishTarget ?? "longform"}
        onClose={() => setPublishTarget(null)}
        markdown={md}
        initialTitle={getDocTitle()}
        initialTags={selectedDocumentId ? (docTags.get(selectedDocumentId) ?? []) : []}
      />

      <ShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        docTitle={getDocTitle()}
        onPublicPost={() => handleSharePublic()}
        onPublish={(target) => {
          setShareOpen(false);
          setPublishTarget(target);
        }}
        existingViewLink={existingViewLink}
        existingEditLink={existingEditLink}
        members={shareMembers}
        onAddEditor={isOwner && viewKey ? handleAddEditor : undefined}
        onRemoveEditor={isOwner && viewKey ? handleRemoveEditor : undefined}
        v2={isOwner}
        mode={shareMode}
        onPrivateLink={async (canEdit, rotate, open) => {
          // Edit-access re-share: reuse the existing keys and skip publishing.
          // Republishing would push our stale local copy over any edits the
          // collaborator has made through the live shared link.
          if (canEdit && selectedDocumentId && sharedAsAddress) {
            const existing = getKeys(sharedAsAddress);
            if (existing[0] && existing[1]) {
              return buildShareUrl(sharedAsAddress, existing[0], existing[1]);
            }
          }

          if (!canEdit && selectedDocumentId && !rotate) {
            const existing = getKeys(selectedDocumentId);
            if (existing[0]) {
              return buildShareUrl(selectedDocumentId, existing[0]);
            }
          }

          // v2 group share (owner): keep the owner's own address, re-publish the
          // content under the document viewKey and a roster. No editKey and no
          // separate backup copy; only people added as editors can write.
          if (canEdit && isOwner && selectedDocumentId && user?.pubkey) {
            const target = parseShareTarget();
            if (target) {
              const vk = viewKey ?? bytesToHex(generateSecretKey());
              const mode: DocMode = open ? "open" : "restricted";
              // Make sure the viewKey-encrypted re-publish strictly supersedes the
              // owner's last version (relays drop equal-or-older replaceables).
              const lastAt = history?.versions.at(-1)?.event.created_at ?? 0;
              const createdAt = nextContentCreatedAt(lastAt);
              const shareContent = isRichDocument
                ? lastSavedContentRef.current
                : md;
              const sharedEvent = await enableGroupSharing(
                target.owner,
                target.d,
                vk,
                shareContent,
                relays,
                open ? [] : shareMembers,
                mode,
                createdAt,
                target.kind,
                layout,
              );
              // Register the viewKey+version locally right away so this session's
              // live/hydration paths decrypt the owner's own viewKey-encrypted
              // events instead of attempting a self-decrypt.
              await addDocument(
                sharedEvent,
                { viewKey: vk },
                { documentId: selectedDocumentId, owner: target.owner },
              );
              setShareMode(mode);
              // Adopt the viewKey so this session keeps encrypting with it.
              // Mark the snapshot saved so the unsaved-changes blocker doesn't
              // intercept the navigation.
              lastSavedMdRef.current = md;
              lastSavedContentRef.current = shareContent;
              lastSavedLayoutRef.current = layout;
              setLastSavedAt(new Date());
              const naddr = nip19.naddrEncode({
                kind: target.kind,
                pubkey: target.owner,
                identifier: target.d,
              });
              navigate(`/doc/${naddr}#${encodeNKeys({ viewKey: vk })}`, {
                replace: true,
              });
              return buildShareUrl(selectedDocumentId, vk);
            }
          }

          const shareContent = isRichDocument
            ? lastSavedContentRef.current
            : md;
          const result = await handleGeneratePrivateLink(
            canEdit,
            selectedDocumentId,
            shareContent,
            relays,
            // Rotating a view link must mint a fresh viewKey — reusing the one
            // this session already adopted would leave every link handed out
            // earlier still working.
            !canEdit && rotate ? undefined : viewKey,
            editKey,
            blossomServers,
            history?.versions.at(-1)?.event.created_at ?? 0,
            layout,
          );

          const sharedDocTag = [
            result.address,
            result.viewKey,
            ...(result.editKey ? [result.editKey] : []),
          ];
          await addSharedDoc(sharedDocTag);

          // Mark the original doc as a backup pointing to the shared copy.
          // Only makes sense when the logged-in owner is sharing their own doc.
          if (result.editKey && selectedDocumentId && isOwner) {
            await setDocSharedAs(selectedDocumentId, result.address);
          }

          // View-only share keeps the same doc address but re-encrypts the doc
          // under a freshly-generated viewKey. The edit-share path hands the
          // owner off to the keyed "live version" URL, but view-only sharing
          // had no equivalent — so the editing session never adopted the
          // viewKey. Two bugs followed: the comments button stayed hidden
          // (commentsEnabled = !!viewKey) and subsequent saves self-encrypted
          // (encryptContent(content, undefined)), breaking the view link.
          // Refresh the URL with the viewKey so the session picks it up.
          if (
            !result.editKey &&
            isOwner &&
            !viewKey &&
            selectedDocumentId === result.address
          ) {
            // The snapshot just published *is* the current content, so mark
            // it saved — otherwise the unsaved-changes blocker intercepts
            // this navigation, and if the user picks "stay" the session
            // never adopts the viewKey and the next save silently breaks the
            // link that was just handed out.
            lastSavedMdRef.current = mdRef.current;
            lastSavedLayoutRef.current = layout;
            setLastSavedAt(new Date());
            const [kind, pubkey, identifier] = result.address.split(":");
            const naddr = nip19.naddrEncode({
              kind: Number(kind),
              pubkey,
              identifier,
            });
            navigate(`/doc/${naddr}#${encodeNKeys({ viewKey: result.viewKey })}`, {
              replace: true,
            });
          }

          return result.url;
        }}
      />
    </Box>
  );

  // Always wrap in CommentProvider so the root element type is stable. Swapping
  // it in/out when the owner adopts a share viewKey used to remount the whole
  // editor subtree (closing the open Share dialog, restarting the collab
  // session). `enabled` toggles the comment subscriptions instead.
  return (
    <CommentProvider
      enabled={commentsEnabled}
      viewKey={viewKey ?? ""}
      docAddress={selectedDocumentId ?? ""}
      currentDocText={docPlainText}
      editKey={editKey}
      myPubkey={user?.pubkey}
    >
      {commentsEnabled && <CommentHighlightEffect editor={editor} mode={mode} />}
      {editorJsx}
    </CommentProvider>
  );
}
