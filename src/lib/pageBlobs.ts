/**
 * Lifecycle of the Blossom blobs a page version owns: its body parts and its
 * Word source package. (Attachments are inserted and removed by the editor and
 * are deleted with their node.)
 *
 * Ownership: an author's version owns the blobs it references. A save reuses
 * parts only from the same author's previous version of the same page, so no
 * two authors ever share a blob and each can delete their own.
 *
 * When a version replaces another, the blobs only the old one used are queued
 * for deletion. They are deleted only after a relay has accepted the new
 * version (until then the relays still serve the old one, which needs them),
 * plus a grace period so other open devices can receive the new version
 * before the old parts disappear. The queue is kept in localStorage, so a
 * deletion that fails, or a broadcast that happens later (offline save), is
 * finished on a later run. Permanently deleting a page from the Trash deletes
 * everything its versions stored.
 */
import { hexToBytes } from "nostr-tools/utils";
import { blossomFetch } from "../blossom/request";
import { parseDocumentContent } from "./documentFormat";

export interface StoredBlob {
  x: string;
  src: string;
}

interface PendingRelease {
  id: string;
  /** The page (as kept in the local store). */
  address: string;
  blobs: StoredBlob[];
  /** The page key that signed the uploads, hex. */
  blossomKey?: string;
  /** created_at of the version that replaced these blobs; 0 = page deleted. */
  supersededAt: number;
  /** When deleting may start; unset until that version is on a relay. */
  readyAt?: number;
  tries: number;
  queuedAt: number;
}

const STORAGE_KEY = "formstr-pages:blob-releases";
/**
 * Time for other open devices to receive the new version first. The e2e
 * tests shorten it (VITE_BLOB_RELEASE_GRACE_MS) to keep runs quick.
 */
export const RELEASE_GRACE_MS = (() => {
  const configured = Number(import.meta.env?.VITE_BLOB_RELEASE_GRACE_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : 2 * 60_000;
})();
const RETRY_MS = 5 * 60_000;
/** A blob that still can't be deleted after this long is given up on. */
const GIVE_UP_MS = 14 * 24 * 60 * 60_000;

const HASH = /^[0-9a-f]{64}$/i;

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function hashOf(ref: { x?: string; src?: string }): string | undefined {
  if (ref.x && HASH.test(ref.x)) return ref.x.toLowerCase();
  const last = ref.src?.split("/").pop()?.split(".")[0];
  return last && HASH.test(last) ? last.toLowerCase() : undefined;
}

/** The blobs a stored version owns, and the page key that uploaded them. */
export function storedBlobs(content: string | undefined): {
  blobs: StoredBlob[];
  blossomKey?: string;
} {
  if (!content) return { blobs: [] };
  const parsed = parseDocumentContent(content);
  if (parsed.kind !== "rich") return { blobs: [] };
  const refs = [...(parsed.bodyManifest?.chunks ?? []), ...(parsed.packageRef ? [parsed.packageRef] : [])];
  const blobs: StoredBlob[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const x = hashOf(ref);
    if (!x || seen.has(x) || !ref.src) continue;
    seen.add(x);
    blobs.push({ x, src: ref.src });
  }
  return { blobs, blossomKey: parsed.blossomKey };
}

/* ── Persistent queue ─────────────────────────────────── */

function load(): PendingRelease[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const list = raw ? (JSON.parse(raw) as PendingRelease[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function store(list: PendingRelease[]): void {
  try {
    if (list.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or unavailable: the blobs stay until a later save.
  }
}

/**
 * Queue the blobs `previous` stored that `next` no longer uses. Called when
 * `next` has been signed, before it is broadcast.
 */
export function queueReplacedBlobs(
  address: string,
  previous: string | undefined,
  next: string,
  nextCreatedAt: number,
): void {
  const old = storedBlobs(previous);
  if (old.blobs.length === 0) return;
  const kept = new Set(storedBlobs(next).blobs.map((blob) => blob.x));
  const replaced = old.blobs.filter((blob) => !kept.has(blob.x));
  if (replaced.length === 0) return;
  store([
    ...load(),
    {
      id: newId(),
      address,
      blobs: replaced,
      blossomKey: old.blossomKey,
      supersededAt: nextCreatedAt,
      tries: 0,
      queuedAt: Date.now(),
    },
  ]);
}

/** A relay accepted the page's version created at `createdAt`. */
export function confirmPublished(address: string, createdAt: number): void {
  const now = Date.now();
  let changed = false;
  const list = load().map((entry) => {
    if (entry.address !== address || entry.readyAt || entry.supersededAt > createdAt) return entry;
    changed = true;
    return { ...entry, readyAt: now + RELEASE_GRACE_MS };
  });
  if (!changed) return;
  store(list);
  schedule();
}

/** The page was deleted for good: delete everything its versions stored. */
export function releaseDeletedPage(address: string, contents: (string | undefined)[]): void {
  const entries: PendingRelease[] = [];
  for (const content of contents) {
    const { blobs, blossomKey } = storedBlobs(content);
    if (blobs.length === 0) continue;
    entries.push({
      id: newId(),
      address,
      blobs,
      blossomKey,
      supersededAt: 0,
      readyAt: Date.now(),
      tries: 0,
      queuedAt: Date.now(),
    });
  }
  if (entries.length === 0) return;
  store([...load(), ...entries]);
  void processReleases();
}

/* ── Worker ───────────────────────────────────────────── */

let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | undefined;

function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
  const next = Math.min(...load().map((entry) => entry.readyAt ?? Infinity));
  if (!Number.isFinite(next)) return;
  timer = setTimeout(() => void processReleases(), Math.max(0, next - Date.now()));
}

/** Delete every queued blob whose time has come. Safe to call any time. */
export function processReleases(): Promise<void> {
  if (running) return running;
  running = (async () => {
    const { deleteManyFromBlossom } = await import("../blossom/client");
    const now = Date.now();
    const due = load().filter((entry) => entry.readyAt !== undefined && entry.readyAt <= now);
    const results = new Map<string, string[]>();
    for (const entry of due) {
      const remaining = await deleteManyFromBlossom(entry.blobs, {
        authSecret: entry.blossomKey ? hexToBytes(entry.blossomKey) : undefined,
      });
      results.set(entry.id, remaining);
    }
    // Re-read: saves may have queued more while deleting.
    const updated: PendingRelease[] = [];
    for (const entry of load()) {
      const remaining = results.get(entry.id);
      if (!remaining) {
        updated.push(entry);
        continue;
      }
      if (remaining.length === 0 || now - entry.queuedAt > GIVE_UP_MS) continue;
      updated.push({
        ...entry,
        blobs: entry.blobs.filter((blob) => remaining.includes(blob.x)),
        tries: entry.tries + 1,
        readyAt: now + RETRY_MS * Math.min(2 ** entry.tries, 12),
      });
    }
    store(updated);
  })().finally(() => {
    running = undefined;
    schedule();
  });
  return running;
}

/**
 * Pick up the queue left by an earlier run: entries whose replacing version
 * has since been confirmed on a relay become ready. `published` gives, for a
 * page, the created_at of its newest version a relay has accepted.
 */
export function resumeReleases(published: (address: string) => number | undefined): void {
  for (const entry of load()) {
    if (entry.readyAt) continue;
    const at = published(entry.address);
    if (at !== undefined) confirmPublished(entry.address, at);
  }
  schedule();
}

/* ── Reuse check ──────────────────────────────────────── */

/**
 * Whether a blob is still on its server. Another device of the same author may
 * have deleted a part this device still lists in its older version, so a part
 * is reused only after the server confirms it. Only a definite "not found"
 * counts as gone: an unreachable server fails the upload anyway.
 */
export async function blobIsStored(src: string): Promise<boolean> {
  try {
    const res = await blossomFetch(src, { method: "HEAD", cache: "no-store" });
    return !(res.status === 404 || res.status === 410);
  } catch {
    return true;
  }
}
