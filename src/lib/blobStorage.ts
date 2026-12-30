/**
 * What a page keeps on Blossom servers, read from its decrypted event alone
 * (no download): the content itself when the page is too big for a relay
 * event, and any files attached in it. Checked on demand.
 */
import { parseDocumentContent } from "./documentFormat";
import { hostOf } from "../blossom/client";
import { blossomFetch } from "../blossom/request";

export interface StoredOnServer {
  server: string;
  host: string;
  /** Parts of the page's own content. */
  parts: number;
  /** Bytes of those parts. */
  bytes: number;
  /** Attached files (videos, images, documents...). */
  files: number;
  srcs: string[];
}

export interface BlobStorage {
  servers: StoredOnServer[];
  parts: number;
  files: number;
}

/** "Content", "Files" or "Content and files": what the servers hold. */
export function storageNoun(storage: BlobStorage): string {
  if (storage.parts && storage.files) return "Content and files";
  return storage.parts ? "Content" : "Files";
}

/** Encrypted files anywhere in the page JSON (body, headers, footers...). */
function collectFiles(node: unknown, out: string[], depth = 0): void {
  if (!node || typeof node !== "object" || depth > 200) return;
  if (Array.isArray(node)) {
    for (const child of node) collectFiles(child, out, depth + 1);
    return;
  }
  const record = node as Record<string, unknown>;
  const attrs = record.attrs as Record<string, unknown> | undefined;
  if (attrs && typeof attrs.src === "string" && attrs.decryptionKey && /^https?:\/\//.test(attrs.src)) {
    out.push(attrs.src);
  }
  for (const [key, value] of Object.entries(record)) {
    if (key !== "attrs" && value && typeof value === "object") collectFiles(value, out, depth + 1);
  }
}

function originOf(src: string): string | null {
  try {
    return new URL(src).origin;
  } catch {
    return null;
  }
}

const cache = new Map<string, BlobStorage | null>();

/** Null when nothing of the page lives on a Blossom server. */
export function blobStorageOf(decryptedContent: string | undefined | null): BlobStorage | null {
  if (!decryptedContent) return null;
  const hit = cache.get(decryptedContent);
  if (hit !== undefined) return hit;
  const result = computeStorage(decryptedContent);
  if (cache.size > 300) cache.delete(cache.keys().next().value as string);
  cache.set(decryptedContent, result);
  return result;
}

function computeStorage(decryptedContent: string): BlobStorage | null {
  const parsed = parseDocumentContent(decryptedContent);
  if (parsed.kind !== "rich") return null;

  const byServer = new Map<string, StoredOnServer>();
  const entry = (server: string) => {
    let found = byServer.get(server);
    if (!found) {
      found = { server, host: hostOf(server), parts: 0, bytes: 0, files: 0, srcs: [] };
      byServer.set(server, found);
    }
    return found;
  };

  let parts = 0;
  for (const chunk of parsed.bodyManifest?.chunks ?? []) {
    const server = originOf(chunk.src);
    if (!server) continue;
    const e = entry(server);
    e.parts += 1;
    e.bytes += chunk.size ?? chunk.plainSize ?? 0;
    e.srcs.push(chunk.src);
    parts += 1;
  }

  // A chunked page's attachments are inside its parts, which aren't
  // downloaded here; an inline page's are in the event.
  const fileSrcs: string[] = [];
  if (parsed.doc) collectFiles(parsed.doc, fileSrcs);
  try {
    const raw = JSON.parse(decryptedContent) as Record<string, unknown>;
    for (const [key, value] of Object.entries(raw)) {
      if (key !== "doc" && key !== "bodyManifest" && value && typeof value === "object") {
        collectFiles(value, fileSrcs);
      }
    }
  } catch {
    // not JSON: nothing more to find
  }
  let files = 0;
  for (const src of new Set(fileSrcs)) {
    const server = originOf(src);
    if (!server) continue;
    const e = entry(server);
    e.files += 1;
    e.srcs.push(src);
    files += 1;
  }

  if (!byServer.size) return null;
  return { servers: [...byServer.values()], parts, files };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** "4 parts · 1.6 MB · 1 file" */
export function describeHeld(s: StoredOnServer): string {
  const bits: string[] = [];
  if (s.parts) bits.push(`${s.parts === 1 ? "1 part" : `${s.parts} parts`} · ${formatBytes(s.bytes)}`);
  if (s.files) bits.push(s.files === 1 ? "1 file" : `${s.files} files`);
  return bits.join(" · ");
}

const reachable = new Map<string, Promise<boolean>>();

/** HEAD everything on a server; true when all of it answers. Cached per URL. */
export async function checkServerHolds(entry: StoredOnServer, force = false): Promise<boolean> {
  const results = await Promise.all(
    entry.srcs.map((src) => {
      let pending = force ? undefined : reachable.get(src);
      if (!pending) {
        pending = blossomFetch(src, { method: "HEAD", cache: "no-store" })
          .then((r) => r.ok)
          .catch(() => false);
        reachable.set(src, pending);
        // A failure may be temporary: don't remember it.
        void pending.then((ok) => {
          if (!ok) reachable.delete(src);
        });
      }
      return pending;
    }),
  );
  return results.every(Boolean);
}
