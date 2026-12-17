import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Box, Button, CircularProgress, Link, Tooltip, Typography } from "@mui/material";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import { useNavigate, useOutletContext, useParams } from "react-router-dom";
import { pageRoute, useLocalFiles } from "../contexts/LocalFilesContext";
import { useUser } from "../contexts/UserContext";
import { useTextSuggest, type TextSuggestHook } from "../hooks/useTextSuggest";
import { DEFAULT_PAGE_LAYOUT } from "../lib/docLayout";
import {
  changedOnDisk,
  dropRecovery,
  forgetLocalFile,
  keepRecovery,
  loadLocalFile,
  localFile,
  readRecovery,
  sameStat,
  updateLocalFile,
  writeLocalFile,
  type LocalContent,
  type LocalSnapshot,
} from "../lib/localFiles";
import { revealFile } from "../lib/platform";
import { cloudSyncStatus, onCloudSyncStatus } from "../lib/storage/cloudSync";
import CloudUploadToggle from "./CloudUploadToggle";
import ConfirmModal from "./common/ConfirmModal";
import { DocumentEditorController, REOPEN_SHARE_KEY, type LocalFileSession } from "./editor/DocEditorController";

type State =
  | { step: "loading" }
  | { step: "missing" }
  | { step: "error"; message: string }
  | { step: "ready"; content: LocalContent; session: LocalFileSession; key: number };

/** Desktop: a document on this computer, edited in place. Ctrl+S writes the file itself. */
export default function LocalFilePage() {
  const { id = "" } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const outlet = useOutletContext<{ textSuggest?: TextSuggestHook } | null>();
  const fallbackTextSuggest = useTextSuggest();
  const textSuggest = outlet?.textSuggest ?? fallbackTextSuggest;
  const { files, uploadFile } = useLocalFiles();
  const { user, loginModal } = useUser();
  const entry = files.find((file) => file.id === id);
  const status = useSyncExternalStore(onCloudSyncStatus, () => cloudSyncStatus(id));

  const [state, setState] = useState<State>({ step: "loading" });
  const [recovered, setRecovered] = useState(false);
  const [changedOutside, setChangedOutside] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [askOverwrite, setAskOverwrite] = useState<((yes: boolean) => void) | null>(null);
  const contentRef = useRef<LocalContent | null>(null);
  // What the file holds now, for uploads that don't follow a save.
  const savedRef = useRef<LocalSnapshot | null>(null);
  const loads = useRef(0);

  const upload = useCallback(
    (snapshot: LocalSnapshot) => {
      const content = contentRef.current;
      if (!content || !localFile(id)?.upload) return;
      uploadFile(id, content, snapshot).catch((error) => console.warn("Could not upload the file", error));
    },
    [id, uploadFile],
  );
  const uploadRef = useRef(upload);
  uploadRef.current = upload;

  const load = useCallback(
    async (useRecovery: boolean) => {
      const load = ++loads.current;
      const current = localFile(id);
      if (!current) {
        setState({ step: "missing" });
        return;
      }
      try {
        const content = await loadLocalFile(current);
        const recovery = useRecovery ? await readRecovery(id) : null;
        if (load !== loads.current) return;
        if (!content) {
          setState({ step: "missing" });
          return;
        }
        if (!useRecovery) dropRecovery(id);
        contentRef.current = content;
        setNotes(content.notes);
        setRecovered(!!recovery);
        setChangedOutside(!!recovery && !sameStat(recovery.stat, content.stat));

        const session: LocalFileSession = {
          id,
          name: current.name,
          format: current.format,
          raw: recovery?.raw ?? content.raw,
          savedRaw: content.raw,
          layout: recovery?.layout ?? content.layout ?? DEFAULT_PAGE_LAYOUT,
          packageBase64: content.packageBase64,
          recovered: !!recovery,
          onReady: (snapshot) => {
            savedRef.current = snapshot;
            uploadRef.current(snapshot);
          },
          keep: (snapshot) => {
            if (snapshot) keepRecovery(id, content.stat, snapshot);
            else dropRecovery(id);
          },
          save: async (snapshot) => {
            if (await changedOnDisk(current, content.stat)) {
              const overwrite = await new Promise<boolean>((resolve) => setAskOverwrite(() => resolve));
              setAskOverwrite(null);
              if (!overwrite) return false;
            }
            content.stat = await writeLocalFile(current, content, snapshot);
            dropRecovery(id);
            setRecovered(false);
            setChangedOutside(false);
            savedRef.current = snapshot;
            uploadRef.current(snapshot);
            return true;
          },
          share: async (snapshot) => {
            const address = await uploadFile(id, content, snapshot);
            sessionStorage.setItem(REOPEN_SHARE_KEY, "1");
            navigate(pageRoute(address));
          },
          reveal: () => void revealFile(current.path),
          forget: () => {
            session.keep = () => {};
            forgetLocalFile(id);
            navigate("/");
          },
        };
        setState({ step: "ready", content, session, key: load });
      } catch (error) {
        if (load !== loads.current) return;
        console.error("Could not open the file", error);
        setState({ step: "error", message: error instanceof Error ? error.message : String(error) });
      }
    },
    [id, navigate, uploadFile],
  );

  useEffect(() => {
    void load(true);
    return () => {
      // An answer still awaited, or a load under way, no longer matters.
      loads.current += 1;
    };
  }, [load]);

  // Back from another app: was the file changed there?
  useEffect(() => {
    const check = async () => {
      const current = localFile(id);
      const content = contentRef.current;
      if (current && content) setChangedOutside(await changedOnDisk(current, content.stat));
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [id]);

  if (state.step === "loading") {
    return (
      <Box sx={{ height: "100%", display: "grid", placeItems: "center" }}>
        <CircularProgress size={28} color="secondary" />
      </Box>
    );
  }
  if (state.step !== "ready" || !entry) {
    return (
      <Box sx={{ p: 4, maxWidth: 560 }}>
        <Typography variant="h6" sx={{ mb: 1 }}>
          {state.step === "error" ? "This file couldn't be opened" : "This file isn't there any more"}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2, wordBreak: "break-word" }}>
          {state.step === "error" ? state.message : (entry?.path ?? "It was moved, renamed or deleted.")}
        </Typography>
        <Button variant="outlined" color="secondary" onClick={() => navigate("/")}>
          Back to all pages
        </Button>
        {entry && (
          <Button
            color="inherit"
            sx={{ ml: 1 }}
            onClick={() => {
              forgetLocalFile(id);
              navigate("/");
            }}
          >
            Remove from list
          </Button>
        )}
      </Box>
    );
  }

  const statusText =
    status?.state === "uploading"
      ? "Uploading…"
      : status?.state === "uploaded"
        ? `Uploaded ${new Date(status.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : status?.state === "failed"
          ? status.error
          : null;

  return (
    <Box sx={{ height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" }}>
      <Box
        data-testid="local-file-bar"
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1.5,
          px: 2,
          py: 0.5,
          flexShrink: 0,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: "background.paper",
        }}
      >
        <DescriptionOutlinedIcon sx={{ fontSize: 16, color: "secondary.main" }} />
        <Tooltip title="Show in folder">
          <Link
            component="button"
            variant="caption"
            color="text.secondary"
            underline="hover"
            onClick={() => state.session.reveal()}
            sx={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}
          >
            {entry.path}
          </Link>
        </Tooltip>
        <Box sx={{ flex: 1 }} />
        {entry.upload && statusText && (
          <Typography
            variant="caption"
            noWrap
            title={statusText}
            data-testid="upload-status"
            sx={{ color: status?.state === "failed" ? "error.main" : "text.secondary", fontWeight: 600 }}
          >
            {statusText}
          </Typography>
        )}
        {entry.upload && status?.state === "failed" && (
          <Button size="small" color="secondary" onClick={() => savedRef.current && upload(savedRef.current)}>
            Try again
          </Button>
        )}
        {entry.cloud && user && (
          <Button size="small" color="secondary" onClick={() => navigate(pageRoute(entry.cloud!.address))}>
            Open page
          </Button>
        )}
        <CloudUploadToggle
          checked={!!entry.upload}
          onChange={(on) => {
            updateLocalFile(id, { upload: on || undefined });
            if (!on) return;
            if (!user) void loginModal();
            else if (savedRef.current) upload(savedRef.current);
          }}
        />
      </Box>

      {changedOutside && (
        <Alert
          severity="warning"
          square
          action={
            <>
              <Button color="inherit" size="small" onClick={() => void load(false)}>
                Load the file
              </Button>
              <Button color="inherit" size="small" onClick={() => setChangedOutside(false)}>
                Keep mine
              </Button>
            </>
          }
        >
          This file was changed by another app. Loading it drops edits you haven't saved here.
        </Alert>
      )}
      {recovered && !changedOutside && (
        <Alert
          severity="info"
          square
          onClose={() => setRecovered(false)}
          action={
            <>
              <Button color="inherit" size="small" onClick={() => void load(false)}>
                Discard them
              </Button>
              <Button color="inherit" size="small" onClick={() => setRecovered(false)}>
                OK
              </Button>
            </>
          }
        >
          Edits you hadn't saved to the file are back. Press Ctrl+S to save them.
        </Alert>
      )}
      {notes.length > 0 && (
        <Alert severity="info" square onClose={() => setNotes([])}>
          {notes.join(" ")}
        </Alert>
      )}

      <Box sx={{ flex: 1, minHeight: 0 }}>
        <DocumentEditorController key={state.key} textSuggest={textSuggest} localFile={state.session} />
      </Box>

      <ConfirmModal
        open={!!askOverwrite}
        title="Replace the changed file?"
        description={`${entry.name} was changed by another app since it was opened here. Saving replaces those changes with yours.`}
        confirmText="Replace it"
        cancelText="Cancel"
        onConfirm={() => askOverwrite?.(true)}
        onCancel={() => askOverwrite?.(false)}
      />
    </Box>
  );
}
