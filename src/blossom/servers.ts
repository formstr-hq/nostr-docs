/**
 * Blossom servers Pages offers, and the list of servers known to hold blobs.
 *
 * Uploads go to the one server the user chose (see BlossomContext). Reads try a
 * blob's own URL first, then the user's own servers (`knownServers`), by hash.
 */

export const COMMUNITY_SERVER = "https://nostr.download";
export const PREMIUM_SERVER = "https://blossom.formstr.app";

export interface OfferedServer {
  url: string;
  label: string;
  description: string;
  tier: "community" | "premium";
}

export const OFFERED_SERVERS: OfferedServer[] = [
  {
    url: COMMUNITY_SERVER,
    label: "Community",
    description: "Free community server, run by nostr.download.",
    tier: "community",
  },
  {
    url: PREMIUM_SERVER,
    label: "Premium",
    description: "Formstr's paid server. Needs a Formstr storage plan.",
    tier: "premium",
  },
];

/**
 * A server set at build time (VITE_DEFAULT_BLOSSOM, comma-separated). Used by
 * the e2e suite and self-hosted builds: when set, it is the upload server and
 * the login chooser is not shown.
 */
export const BUILD_SERVERS: string[] = sanitizeServers(
  ((import.meta.env?.VITE_DEFAULT_BLOSSOM as string | undefined) ?? "").split(","),
);

/** Only https servers (or http on localhost, for development) are contacted. */
export function normalizeServer(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    return url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function sanitizeServers(list: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const clean = normalizeServer(raw);
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

/**
 * The list to publish: the current one minus what was removed plus what was
 * added, so a server added in Sheets or Drive is not dropped by an edit here.
 */
export function mergeServers(
  current: readonly string[],
  added: readonly string[],
  removed: readonly string[],
): string[] {
  const dropped = new Set(sanitizeServers(removed));
  return sanitizeServers([
    ...sanitizeServers(current).filter((url) => !dropped.has(url)),
    ...added,
  ]);
}

let known: string[] = sanitizeServers([...BUILD_SERVERS]);

/**
 * The servers to ask for a blob by hash when its own URL fails: only the ones
 * the user chose or listed (kept in step by BlossomContext), never servers
 * they didn't pick.
 */
export function knownServers(): string[] {
  return known;
}

export function setKnownServers(list: readonly string[]): void {
  known = sanitizeServers([...list, ...BUILD_SERVERS]);
}
