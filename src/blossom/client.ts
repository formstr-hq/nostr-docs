import { finalizeEvent } from "nostr-tools";
import { signerManager } from "../signer";
import { normalizeServer } from "./servers";
import { blossomFetch } from "./request";

/**
 * One signed BUD-11 authorization (kind 24242) may list many blob hashes, so a
 * save of many chunks costs at most one signer prompt. Header size is the only
 * limit; 50 hashes (~5 KB) is accepted by every common server.
 */
export const MAX_AUTH_HASHES = 50;

/** Statuses that mean "this key may not upload here" (not a network problem). */
const ACCOUNT_STATUSES = new Set([401, 402, 403]);

/**
 * Servers that refused an upload signed with a page's own key but may accept
 * the user's account (paid or allow-listed servers such as blossom.formstr.app).
 * Remembered for the session so later saves go straight to the account.
 */
const needsAccount = new Set<string>();

export class BlossomUploadError extends Error {
  readonly status?: number;
  readonly server: string;
  readonly reason?: string;
  constructor(server: string, status: number | undefined, reason: string | undefined) {
    super(describeRefusal(server, status, reason));
    this.name = "BlossomUploadError";
    this.server = server;
    this.status = status;
    this.reason = reason;
  }
}

export function hostOf(server: string): string {
  try {
    return new URL(server).host;
  } catch {
    return server;
  }
}

/** True when a refusal says the account has no paid plan on the server. */
export function isPlanRefusal(status: number | undefined, reason: string | undefined): boolean {
  return status === 402 || (status === 403 && /unpaid|pay|plan|subscri/i.test(reason ?? ""));
}

function describeRefusal(server: string, status: number | undefined, reason: string | undefined): string {
  const host = hostOf(server);
  if (status === undefined) {
    return `Couldn't upload to ${host}. It may be down, or it may not accept encrypted files; you can choose another server under Storage server in the account menu.`;
  }
  if (isPlanRefusal(status, reason)) return `${host} needs a storage plan for this account.`;
  if (status === 401 || status === 403) {
    return `${host} doesn't accept uploads from this account${reason ? ` (${reason})` : ""}.`;
  }
  if (status === 413) return `This is bigger than ${host} accepts.`;
  if (status === 415) return `${host} doesn't accept encrypted files.`;
  return `${host} answered HTTP ${status}${reason ? `: ${reason}` : ""}.`;
}

export async function buildAuthHeader(
  hashes: string | string[],
  action: "upload" | "delete" = "upload",
  authSecret?: Uint8Array,
  ttlSeconds = 60 * 60,
): Promise<string> {
  const list = Array.isArray(hashes) ? hashes : [hashes];
  const now = Math.floor(Date.now() / 1000);
  const template = {
    kind: 24242,
    tags: [
      ["t", action],
      ...list.map((x) => ["x", x]),
      ["expiration", String(now + ttlSeconds)],
    ],
    content: action === "upload" ? "Upload file" : "Delete file",
    // Some servers (blossom.formstr.app) require created_at strictly in the
    // past; backdate a little so clock skew can't trip it either.
    created_at: now - 5,
  };

  let signed;
  if (authSecret) {
    signed = finalizeEvent(template, authSecret);
  } else {
    const signer = await signerManager.getSigner();
    if (!signer) throw new Error("No signer available");
    signed = await signer.signEvent(template);
  }
  return `Nostr ${btoa(JSON.stringify(signed))}`;
}

async function putBlob(
  server: string,
  data: Uint8Array,
  sha256: string,
  mimeType: string,
  authorization: string,
): Promise<string> {
  let res: Response;
  try {
    res = await blossomFetch(`${server}/upload`, {
      method: "PUT",
      headers: { "Content-Type": mimeType, Authorization: authorization },
      body: new Blob([data as unknown as BlobPart]),
    });
  } catch {
    throw new BlossomUploadError(server, undefined, undefined);
  }
  if (!res.ok) {
    const reason =
      res.headers.get("x-reason") ??
      (await res.text().catch(() => "")).slice(0, 200);
    throw new BlossomUploadError(server, res.status, reason || undefined);
  }
  const json = (await res.json().catch(() => ({}))) as { url?: unknown };
  return typeof json.url === "string" && json.url ? json.url : `${server}/${sha256}`;
}

export interface UploadItem {
  data: Uint8Array;
  /** sha256 of `data` (the encrypted bytes). */
  x: string;
  mimeType?: string;
}

/**
 * Upload blobs to one server. Signed with `authSecret` (a page's own key, no
 * prompt) when given; a server that refuses that key is retried, and from then
 * on used, with the user's account. Each authorization covers up to
 * MAX_AUTH_HASHES blobs. Returns each blob's URL, in order.
 */
async function uploadToServer(
  server: string,
  items: UploadItem[],
  authSecret?: Uint8Array,
): Promise<string[]> {
  const urls: string[] = [];
  for (let from = 0; from < items.length; from += MAX_AUTH_HASHES) {
    const batch = items.slice(from, from + MAX_AUTH_HASHES);
    const hashes = batch.map((item) => item.x);
    let useAccount = !authSecret || needsAccount.has(server);
    let authorization = await buildAuthHeader(
      hashes,
      "upload",
      useAccount ? undefined : authSecret,
    );
    for (const item of batch) {
      const mime = item.mimeType ?? "application/octet-stream";
      try {
        urls.push(await putBlob(server, item.data, item.x, mime, authorization));
      } catch (error) {
        const status = error instanceof BlossomUploadError ? error.status : undefined;
        if (useAccount || status === undefined || !ACCOUNT_STATUSES.has(status)) throw error;
        // The server wants a known account: sign once with the user's signer.
        let signer = null;
        try {
          signer = await signerManager.getSigner();
        } catch {
          signer = null;
        }
        if (!signer) throw error;
        needsAccount.add(server);
        useAccount = true;
        authorization = await buildAuthHeader(hashes, "upload");
        urls.push(await putBlob(server, item.data, item.x, mime, authorization));
      }
    }
  }
  return urls;
}

/**
 * Upload blobs to the first server in `servers` that takes them all (callers
 * pass the user's chosen server). Returns each blob's URL, in order.
 */
export async function uploadManyToBlossom(
  servers: string[],
  items: UploadItem[],
  authSecret?: Uint8Array,
): Promise<string[]> {
  const targets = servers
    .map((s) => normalizeServer(s))
    .filter((s): s is string => !!s);
  if (targets.length === 0) throw new Error("No Blossom server is chosen.");
  if (items.length === 0) return [];
  let lastError: unknown;
  for (const server of targets) {
    try {
      return await uploadToServer(server, items, authSecret);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Blossom upload failed");
}

export async function uploadBinaryToBlossom(
  servers: string[],
  data: Uint8Array,
  sha256: string,
  mimeType = "application/octet-stream",
  authSecret?: Uint8Array,
): Promise<string> {
  const [url] = await uploadManyToBlossom(
    servers,
    [{ data, x: sha256, mimeType }],
    authSecret,
  );
  return url;
}

/** Upload an encrypted blob (BUD-02) to the chosen server. Returns its URL. */
export async function uploadToBlossom(
  servers: string[],
  encryptedData: Uint8Array,
  sha256: string,
  authSecret?: Uint8Array,
): Promise<string> {
  return uploadBinaryToBlossom(
    servers,
    encryptedData,
    sha256,
    "application/octet-stream",
    authSecret,
  );
}

export interface BlobToDelete {
  /** sha256 of the stored (encrypted) bytes. */
  x: string;
  /** Where it was stored; its server is always asked. */
  src?: string;
}

/** The server a blob URL (`<server>/<sha256>[.ext]`) belongs to. */
function serverOfBlob(src: string): string | null {
  try {
    const url = new URL(src);
    return normalizeServer(url.origin + url.pathname.replace(/\/[^/]*$/, ""));
  } catch {
    return null;
  }
}

/** Hash list of one signed authorization, in batches the header can carry. */
function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let from = 0; from < items.length; from += MAX_AUTH_HASHES) {
    out.push(items.slice(from, from + MAX_AUTH_HASHES));
  }
  return out;
}

/** DELETE one blob; true when it is gone (404/410 count as gone). */
async function deleteOne(server: string, x: string, authorization: string): Promise<number | undefined> {
  try {
    const res = await blossomFetch(`${server}/${x}`, {
      method: "DELETE",
      headers: { Authorization: authorization },
    });
    await res.body?.cancel().catch(() => {});
    return res.ok || res.status === 404 || res.status === 410 ? 200 : res.status;
  } catch {
    return undefined;
  }
}

/**
 * Delete blobs (BUD-02 DELETE). Each blob is deleted from the server its URL
 * points at, and from `servers` too when given. A server only lets the key
 * that uploaded a blob delete it, so deletes are signed as the upload was:
 * with `authSecret` (the page's own key) when given, and with the user's
 * account on servers that only took the upload from the account. One signed
 * authorization covers each server's batch.
 *
 * Returns the hashes that are still stored somewhere (a server refused or
 * couldn't be reached), so the caller can try again later.
 */
export async function deleteManyFromBlossom(
  blobs: BlobToDelete[],
  options: { servers?: string[]; authSecret?: Uint8Array } = {},
): Promise<string[]> {
  const byServer = new Map<string, Set<string>>();
  const extra = (options.servers ?? [])
    .map((s) => normalizeServer(s))
    .filter((s): s is string => !!s);
  for (const blob of blobs) {
    if (!/^[0-9a-f]{64}$/i.test(blob.x)) continue;
    const home = blob.src ? serverOfBlob(blob.src) : null;
    for (const server of new Set([...(home ? [home] : []), ...extra])) {
      if (!byServer.has(server)) byServer.set(server, new Set());
      byServer.get(server)!.add(blob.x);
    }
  }

  const remaining = new Set<string>();
  for (const [server, hashSet] of byServer) {
    for (const hashes of batches([...hashSet])) {
      let asAccount = !options.authSecret || needsAccount.has(server);
      let refused: string[] = [];
      try {
        const auth = await buildAuthHeader(hashes, "delete", asAccount ? undefined : options.authSecret, 300);
        const statuses = await Promise.all(hashes.map((x) => deleteOne(server, x, auth)));
        refused = hashes.filter((_, i) => statuses[i] !== 200);
        // Refused for the page key: the upload may have come from the account.
        const keyRefused = hashes.filter((_, i) => ACCOUNT_STATUSES.has(statuses[i] ?? 0));
        if (!asAccount && keyRefused.length > 0) {
          asAccount = true;
          const accountAuth = await buildAuthHeader(keyRefused, "delete", undefined, 300);
          const retried = await Promise.all(keyRefused.map((x) => deleteOne(server, x, accountAuth)));
          const stillRefused = new Set(keyRefused.filter((_, i) => retried[i] !== 200));
          refused = refused.filter((x) => !keyRefused.includes(x) || stillRefused.has(x));
        }
      } catch {
        // No signer (signed out) or signing was declined: keep them for later.
        refused = hashes;
      }
      refused.forEach((x) => remaining.add(x));
    }
  }
  return [...remaining];
}

/** Delete one blob, signed with the user's account (attachments). */
export async function deleteFromBlossom(servers: string[], sha256: string): Promise<void> {
  await deleteManyFromBlossom([{ x: sha256 }], { servers });
}
