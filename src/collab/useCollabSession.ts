import { useEffect, useState } from "react";
import type * as YType from "yjs";
import { isDesktopApp } from "../lib/storage/desktop";
import type { Awareness } from "y-protocols/awareness";
import type { NostrYjsProvider as NostrYjsProviderType } from "./NostrYjsProvider";
import type { Collaboration as CollaborationType } from "@tiptap/extension-collaboration";
import type { CollaborationCaret as CollaborationCaretType } from "@tiptap/extension-collaboration-caret";
import { createReadOnlySession, getOrCreateSession } from "./sessionKeys";
import type { WritePolicy } from "./NostrYjsProvider";
import { authorSet, fetchRoster, parseRootAddress } from "../nostr/sharedDoc";

/**
 * Who may edit the live document: anyone with the link in `open` mode,
 * otherwise the owner plus roster editors. Legacy edit-key shares have no
 * roster and live at the editKey's address, so their only author is the editKey.
 */
async function loadWritePolicy(
  docAddress: string,
  viewKey: string,
  relays: string[],
): Promise<WritePolicy> {
  const target = parseRootAddress(docAddress);
  if (!target) return { open: false, authors: new Set() };
  const roster = await fetchRoster(target.owner, target.d, viewKey, relays, target.kind);
  if (roster?.mode === "open") return { open: true, authors: new Set() };
  return { open: false, authors: new Set(authorSet(target.owner, roster)) };
}

// Grace period for the initial sync-step round-trip, so a client doesn't seed the
// empty Y.Doc from the Markdown snapshot before a peer's live state arrives.
// (Two clients seeding the same Markdown would make Yjs merge it into a
// duplicated document. The Markdown snapshot is the durable baseline; Yjs is an
// ephemeral, live-session layer.)
const READY_GRACE_MS = 1_500;

// The editor is read-only until the session is ready, so a session that can't
// start (failed import, stuck IndexedDB, …) gives up and lets the page be
// edited without live collaboration rather than staying locked.
const SETUP_TIMEOUT_MS = 15_000;

export interface CollabSession {
  ydoc: YType.Doc;
  provider: NostrYjsProviderType;
  awareness: Awareness;
  ready: boolean;
  CollaborationExt: typeof CollaborationType;
  CollaborationCaretExt: typeof CollaborationCaretType;
}

interface InternalSession {
  ydoc: YType.Doc;
  provider: NostrYjsProviderType;
  CollaborationExt: typeof CollaborationType;
  CollaborationCaretExt: typeof CollaborationCaretType;
}

export interface CollabSessionState {
  /** The session, once started (null while starting, failed or disabled). */
  session: CollabSession | null;
  /** The session could not start; the page is edited without live collab. */
  failed: boolean;
}

/**
 * Sets up (and tears down) a Yjs + Nostr live-collaboration session for a shared
 * document. Returns null with zero overhead when there's no viewKey.
 *
 * A `readOnly` session (a view-only recipient) follows writers' live edits and
 * cursors without contributing anything. It never persists or seeds the Yjs
 * doc — its content must come from a writer, or a seed made here would merge
 * with theirs into a duplicated document — so it is `ready` only once a
 * writer's state has arrived; until then the page shows the saved snapshot. The
 * document's durable state is the Markdown snapshots (kind 33457); Yjs carries
 * only in-session merges and is not persisted to relays.
 *
 * Yjs, y-indexeddb, the provider, and the TipTap collaboration extensions are
 * dynamically imported so only collab docs pay the bundle weight.
 */
export function useCollabSession(
  docAddress: string | null,
  viewKey: string | undefined,
  relays: string[],
  editKey?: string,
  readOnly = false,
): CollabSessionState {
  const [session, setSession] = useState<InternalSession | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const enabled = !!docAddress && !!viewKey;

  useEffect(() => {
    if (!enabled || !docAddress || !viewKey) return;

    let cancelled = false;
    setSession(null);
    setReady(false);
    setFailed(false);

    let ydoc: YType.Doc | null = null;
    let idb: { whenSynced: Promise<unknown>; destroy: () => unknown } | null = null;
    let provider: NostrYjsProviderType | null = null;
    let readyTimer: ReturnType<typeof setTimeout> | null = null;
    const teardown = () => {
      cancelled = true;
      if (readyTimer) clearTimeout(readyTimer);
      provider?.destroy();
      idb?.destroy();
      ydoc?.destroy();
      provider = null;
      idb = null;
      ydoc = null;
    };
    const fail = () => {
      if (cancelled) return;
      teardown();
      setSession(null);
      setFailed(true);
    };
    const setupTimer = setTimeout(() => {
      console.error("Collaboration session did not start in time; editing without live collaboration.");
      fail();
    }, SETUP_TIMEOUT_MS);

    (async () => {
      const [
        YjsModule,
        LocalPersistence,
        { NostrYjsProvider },
        { Collaboration },
        { CollaborationCaret },
      ] = await Promise.all([
        import("yjs"),
        isDesktopApp()
          ? import("./DesktopPersistence").then((m) => m.DesktopPersistence)
          : import("y-indexeddb").then((m) => m.IndexeddbPersistence),
        import("./NostrYjsProvider"),
        import("@tiptap/extension-collaboration"),
        import("@tiptap/extension-collaboration-caret"),
      ]);
      if (cancelled) return;

      ydoc = new YjsModule.Doc();
      const doc = ydoc;
      if (!readOnly) {
        idb = new LocalPersistence(docAddress, ydoc);
        // Local hydration first (this device's in-progress session), then connect.
        await idb.whenSynced;
        if (cancelled) return;
      }

      const collabSession = readOnly
        ? createReadOnlySession(docAddress, viewKey)
        : await getOrCreateSession(docAddress, viewKey, editKey);
      if (cancelled) return;

      provider = new NostrYjsProvider({
        docAddress,
        ydoc,
        viewKey,
        relays,
        session: collabSession,
        loadWritePolicy: () => loadWritePolicy(docAddress, viewKey, relays),
        readOnly,
      });
      provider.connect();
      setSession({
        ydoc: ydoc!,
        provider,
        CollaborationExt: Collaboration,
        CollaborationCaretExt: CollaborationCaret,
      });

      if (readOnly) {
        // Nothing to wait on locally; show the live doc once a writer fills it.
        clearTimeout(setupTimer);
        const onUpdate = () => {
          if (cancelled || doc.getXmlFragment("default").length === 0) return;
          doc.off("update", onUpdate);
          setReady(true);
        };
        doc.on("update", onUpdate);
        return;
      }

      // Ready immediately if this device already has content (a reload of an
      // in-progress session). A truly empty doc waits the grace so a peer's live
      // state can arrive before we seed from the Markdown snapshot.
      const hasLocalHistory = ydoc!.getXmlFragment("default").length > 0;
      if (hasLocalHistory) {
        clearTimeout(setupTimer);
        setReady(true);
      } else {
        readyTimer = setTimeout(() => {
          if (cancelled) return;
          clearTimeout(setupTimer);
          setReady(true);
        }, READY_GRACE_MS);
      }
    })().catch((err) => {
      console.error("Failed to start collaboration session:", err);
      clearTimeout(setupTimer);
      fail();
    });

    return () => {
      clearTimeout(setupTimer);
      teardown();
    };
  }, [enabled, docAddress, viewKey, relays, editKey, readOnly]);

  if (!enabled) return { session: null, failed: false };
  if (failed || !session) return { session: null, failed };
  return {
    session: {
      ydoc: session.ydoc,
      provider: session.provider,
      awareness: session.provider.awareness,
      ready,
      CollaborationExt: session.CollaborationExt,
      CollaborationCaretExt: session.CollaborationCaretExt,
    },
    failed: false,
  };
}
