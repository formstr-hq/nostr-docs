/**
 * Where a page's content lives when it is too big for a relay event: read
 * from the decrypted event alone (no download), and checked on demand.
 */
import { parseDocumentContent } from "./documentFormat";
import { hostOf } from "../blossom/client";

export interface StoredOnServer {
  server: string;
  host: string;
  parts: number;
  bytes: number;
  srcs: string[];
}

export interface BlobStorage {
  servers: StoredOnServer[];
  parts: number;
  bytes: number;
}

/** Null when the page's content is inline in its relay event. */
export function blobStorageOf(decryptedContent: string | undefined | null): BlobStorage | null {
  if (!decryptedContent) return null;
  const parsed = parseDocumentContent(decryptedContent);
  if (parsed.kind !== "rich" || !parsed.bodyManifest?.chunks.length) return null;

  const byServer = new Map<string, StoredOnServer>();
  let bytes = 0;
  for (const chunk of parsed.bodyManifest.chunks) {
    let server: string;
    try {
      server = new URL(chunk.src).origin;
    } catch {
      continue;
    }
    const size = chunk.size ?? chunk.plainSize ?? 0;
    bytes += size;
    const entry =
      byServer.get(server) ??
      { server, host: hostOf(server), parts: 0, bytes: 0, srcs: [] };
    entry.parts += 1;
    entry.bytes += size;
    entry.srcs.push(chunk.src);
    byServer.set(server, entry);
  }
  if (!byServer.size) return null;
  return { servers: [...byServer.values()], parts: parsed.bodyManifest.chunks.length, bytes };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

const reachable = new Map<string, Promise<boolean>>();

/** HEAD every part on its server; true when all of them answer. Cached per URL. */
export async function checkServerHolds(entry: StoredOnServer, force = false): Promise<boolean> {
  const results = await Promise.all(
    entry.srcs.map((src) => {
      let pending = force ? undefined : reachable.get(src);
      if (!pending) {
        pending = fetch(src, { method: "HEAD", cache: "no-store" })
          .then((r) => r.ok)
          .catch(() => false);
        reachable.set(src, pending);
        // A failure may be temporary: don't remember it.
        pending.then((ok) => {
          if (!ok) reachable.delete(src);
        });
      }
      return pending;
    }),
  );
  return results.every(Boolean);
}
