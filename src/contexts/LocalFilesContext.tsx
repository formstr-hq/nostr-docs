/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Snackbar } from "@mui/material";
import { nip19 } from "nostr-tools";
import { layoutEquals } from "../lib/docLayout";
import { uploadEncryptedBytes } from "../lib/encryptedBlob";
import {
  localFile,
  localFileBlob,
  localFiles,
  onLocalFiles,
  rememberLocalFile,
  updateLocalFile,
  type LocalContent,
  type LocalFileEntry,
  type LocalSnapshot,
} from "../lib/localFiles";
import { replaceEmbeddedImagesWithBlossom } from "../lib/ooxml/blobRefs";
import { initDesktopApp, isDesktopApp, onOpenedDocument, pickDocumentFile } from "../lib/platform";
import { setCloudSyncStatus } from "../lib/storage/cloudSync";
import { onKeptCopy, pageOfFolderPath } from "../lib/storage/pagesFolder";
import { useBlossomServers } from "./BlossomContext";
import { useDocMetadata } from "./DocMetadataContext";
import { useDocumentContext } from "./DocumentContext";
import { useUser } from "./UserContext";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface LocalFilesContextType {
  files: LocalFileEntry[];
  /** Asks for a document with the system's Open dialog, and opens it. */
  openFile: () => Promise<void>;
  /** Opens a document by path: a page's own Word copy opens the page, anything else is edited in place. */
  openPath: (path: string) => void;
  /** Uploads the file as a page of the account (new, or the one it already has). Throws when it can't. */
  uploadFile: (id: string, content: LocalContent, snapshot: LocalSnapshot) => Promise<string>;
}

const LocalFilesContext = createContext<LocalFilesContextType | null>(null);

export function pageRoute(address: string): string {
  const [kind, pubkey, ...rest] = address.split(":");
  return `/doc/${nip19.naddrEncode({ kind: Number(kind), pubkey, identifier: rest.join(":") })}`;
}

export function LocalFilesProvider({
  navigate,
  children,
}: {
  navigate: (path: string) => void;
  children: React.ReactNode;
}) {
  const files = useSyncExternalStore(onLocalFiles, localFiles);
  const { documents, addImportedDocument } = useDocumentContext();
  const { docLayouts, setDocLayout, setDocTitle } = useDocMetadata();
  const { servers, requireUploadServers } = useBlossomServers();
  const { user } = useUser();
  const [error, setError] = useState<string | null>(null);
  const [keptCopy, setKeptCopy] = useState<string | null>(null);
  useEffect(() => onKeptCopy(setKeptCopy), []);

  const openPath = useCallback(
    (path: string) => {
      const page = pageOfFolderPath(path);
      if (page && (!user || page.split(":")[1] === user.pubkey)) {
        navigate(pageRoute(page));
        return;
      }
      try {
        const entry = rememberLocalFile(path);
        navigate(`/file/${entry.id}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [navigate, user],
  );

  const openFile = useCallback(async () => {
    try {
      const path = await pickDocumentFile();
      if (path) openPath(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [openPath]);

  // The system's open requests and Ctrl+O always reach the current handlers.
  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;
  useEffect(() => {
    if (!isDesktopApp()) return;
    const stop = onOpenedDocument((path) => openPathRef.current(path));
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        void openFileRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    startDesktopApp(navigate);
    return () => {
      stop();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [navigate]);

  const uploadNow = useCallback(
    async (id: string, content: LocalContent, snapshot: LocalSnapshot): Promise<string> => {
      const entry = localFile(id);
      if (!entry) throw new Error("This file is no longer in the list.");
      if (!user) throw new Error("Sign in to upload this file to your account.");
      // Another account's page can't be updated: this account gets its own.
      const cloud = entry.cloud?.address.split(":")[1] === user.pubkey ? entry.cloud : undefined;
      const latest = cloud ? (documents.get(cloud.address)?.versions.at(-1)?.event.created_at ?? 0) : 0;
      if (cloud && cloud.version > 0 && latest > cloud.version) {
        throw new Error("The page in your account was edited elsewhere, so it wasn't replaced.");
      }

      let doc = snapshot.doc;
      let packageRef;
      if (entry.format === "docx" && doc) {
        const targets = servers.length > 0 ? servers : await requireUploadServers();
        const blob = await localFileBlob(entry, content, snapshot);
        const bytes = new Uint8Array(await blob.arrayBuffer());
        packageRef = await uploadEncryptedBytes(targets, bytes, DOCX_MIME, entry.name);
        doc = await replaceEmbeddedImagesWithBlossom(doc, targets);
      }
      let version = 0;
      const address = await addImportedDocument(snapshot.markdown, {
        doc,
        packageRef,
        address: cloud?.address,
        requireBroadcast: true,
        onStored: (event) => {
          version = event.created_at;
          // Known from here on, so a failed upload continues with the same page.
          updateLocalFile(id, { cloud: { address: `${event.kind}:${event.pubkey}:${event.tags[0][1]}`, version, owed: true } });
        },
      });
      const name = entry.name.replace(/\.[^.]+$/, "");
      if (!cloud) await setDocTitle(address, name).catch((err) => console.warn("Could not set the title", err));
      const layoutNow = docLayouts.get(address);
      if (entry.format === "docx" && (!layoutNow || !layoutEquals(layoutNow, snapshot.layout))) {
        await setDocLayout(address, snapshot.layout).catch((err) => console.warn("Could not set the layout", err));
      }
      updateLocalFile(id, { cloud: { address, version } });
      return address;
    },
    [user, documents, servers, requireUploadServers, addImportedDocument, docLayouts, setDocLayout, setDocTitle],
  );

  // One upload at a time per file; saves made meanwhile are uploaded once, with the latest content.
  const uploadNowRef = useRef(uploadNow);
  uploadNowRef.current = uploadNow;
  const queues = useRef(new Map<string, { running: Promise<string>; next: (() => Promise<string>) | null }>());
  const uploadFile = useCallback((id: string, content: LocalContent, snapshot: LocalSnapshot): Promise<string> => {
    const run = async (): Promise<string> => {
      setCloudSyncStatus(id, { state: "uploading" });
      try {
        const address = await uploadNowRef.current(id, content, snapshot);
        setCloudSyncStatus(id, { state: "uploaded", at: Date.now() });
        return address;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setCloudSyncStatus(id, { state: "failed", error: message });
        throw err;
      }
    };
    const current = queues.current.get(id);
    if (current) {
      current.next = run;
      return current.running.then(
        () => queues.current.get(id)?.running ?? current.running,
        () => queues.current.get(id)?.running ?? current.running,
      );
    }
    const start = (task: () => Promise<string>): Promise<string> => {
      const slot: { running: Promise<string>; next: (() => Promise<string>) | null } = { running: task(), next: null };
      queues.current.set(id, slot);
      const settle = () => {
        if (slot.next) start(slot.next).catch(() => {});
        else queues.current.delete(id);
      };
      slot.running.then(settle, settle);
      return slot.running;
    };
    return start(run);
  }, []);

  const value = useMemo(() => ({ files, openFile, openPath, uploadFile }), [files, openFile, openPath, uploadFile]);
  return (
    <LocalFilesContext.Provider value={value}>
      {children}
      <Snackbar open={!!error} autoHideDuration={6000} onClose={() => setError(null)}>
        <Alert severity="error">{error}</Alert>
      </Snackbar>
      <Snackbar open={!!keptCopy} autoHideDuration={10000} onClose={() => setKeptCopy(null)}>
        <Alert severity="info" onClose={() => setKeptCopy(null)}>
          The page is deleted. Its Word copy was changed in another app, so it stays in your folder: {keptCopy}
        </Alert>
      </Snackbar>
    </LocalFilesContext.Provider>
  );
}

// Once per window: this provider is rebuilt whenever the account changes.
let started = false;
function startDesktopApp(navigate: (path: string) => void): void {
  if (started) return;
  started = true;
  void initDesktopApp(navigate);
}

export function useLocalFiles(): LocalFilesContextType {
  const context = useContext(LocalFilesContext);
  if (!context) throw new Error("useLocalFiles must be used within LocalFilesProvider");
  return context;
}
