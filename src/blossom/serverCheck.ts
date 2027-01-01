/**
 * Does a Blossom server accept the encrypted (application/octet-stream) blobs
 * Pages stores? Checked when the user adds a server, before it can be chosen.
 *
 * 1. BUD-06 preflight (HEAD /upload) signed with a throwaway key: no prompt,
 *    nothing stored. It can only rule a server out (415), because some servers
 *    (blossom.primal.net) answer it with 200 and still refuse the real upload.
 * 2. Refused the throwaway key (401/402/403): the server only takes known
 *    accounts (e.g. blossom.formstr.app, which says "unpaid" without a plan),
 *    so ask again signed by the user (one prompt, no upload).
 * 3. Otherwise a real test: upload 1 KB of random bytes as
 *    application/octet-stream with the throwaway key, then delete it.
 */
import { finalizeEvent, generateSecretKey } from "nostr-tools";
import { bytesToHex } from "nostr-tools/utils";
import { signerManager } from "../signer";
import { hostOf, isPlanRefusal } from "./client";
import { normalizeServer } from "./servers";
import { blossomFetch } from "./request";

export type ServerCheckStatus =
  | "accepts"
  | "refuses"
  | "needs-plan"
  | "needs-account"
  | "unreachable"
  | "unknown";

export interface ServerCheckResult {
  status: ServerCheckStatus;
  /** One line for the UI. */
  message: string;
  checkedAt: number;
}

// v2: results from before the check made a real test upload are not trusted.
const CACHE_KEY = "formstr-pages:server-checks:v2";
const PROBE_BYTES = 1024;

type Signer = { getPublicKey(): Promise<string>; signEvent(e: object): Promise<object> };

function readCache(): Record<string, ServerCheckResult> {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}") as Record<string, ServerCheckResult>;
  } catch {
    return {};
  }
}

function cacheKey(server: string, pubkey?: string) {
  return `${pubkey ?? "-"}|${server}`;
}

export function cachedCheck(server: string, pubkey?: string): ServerCheckResult | undefined {
  return readCache()[cacheKey(server, pubkey)];
}

function remember(server: string, pubkey: string | undefined, result: ServerCheckResult) {
  // "unreachable" is worth re-checking next time, so it is not kept.
  if (result.status === "unreachable") return;
  try {
    const all = readCache();
    all[cacheKey(server, pubkey)] = result;
    localStorage.setItem(CACHE_KEY, JSON.stringify(all));
  } catch {
    // storage unavailable: the result still applies to this session
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

async function authFor(
  signer: Signer | Uint8Array,
  action: "upload" | "delete",
  x: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const template = {
    kind: 24242,
    // Some servers (blossom.formstr.app) require created_at strictly in the
    // past; backdate a little so clock skew can't trip it either.
    created_at: now - 5,
    content: "Check that this server accepts encrypted files",
    tags: [["t", action], ["x", x], ["expiration", String(now + 300)]],
  };
  const signed =
    signer instanceof Uint8Array
      ? finalizeEvent(template, signer)
      : await signer.signEvent(template);
  return `Nostr ${btoa(JSON.stringify(signed))}`;
}

interface Answer {
  status?: number;
  reason?: string;
}

async function preflight(server: string, x: string, auth: string): Promise<Answer> {
  try {
    const res = await blossomFetch(`${server}/upload`, {
      method: "HEAD",
      headers: {
        Authorization: auth,
        "X-Content-Type": "application/octet-stream",
        "X-Content-Length": String(PROBE_BYTES),
        "X-SHA-256": x,
      },
    });
    return { status: res.status, reason: res.headers.get("x-reason") ?? undefined };
  } catch {
    return {};
  }
}

async function testUpload(
  server: string,
  bytes: Uint8Array,
  x: string,
  signer: Signer | Uint8Array,
): Promise<Answer> {
  try {
    const res = await blossomFetch(`${server}/upload`, {
      method: "PUT",
      headers: {
        Authorization: await authFor(signer, "upload", x),
        "Content-Type": "application/octet-stream",
      },
      body: new Blob([bytes as unknown as BlobPart]),
    });
    const answer = { status: res.status, reason: res.headers.get("x-reason") ?? undefined };
    if (res.ok) {
      // Clean up; failing to delete 1 KB of noise is harmless.
      void authFor(signer, "delete", x)
        .then((auth) => blossomFetch(`${server}/${x}`, { method: "DELETE", headers: { Authorization: auth } }))
        .catch(() => {});
    }
    return answer;
  } catch {
    return {};
  }
}

function verdict(server: string, answer: Answer, asAccount: boolean): ServerCheckResult | null {
  const host = hostOf(server);
  const at = Date.now();
  const { status, reason } = answer;
  if (status === undefined) {
    return { status: "unreachable", message: `Couldn't reach ${host}, or it isn't a Blossom server.`, checkedAt: at };
  }
  if ((status >= 200 && status < 300) || status === 413) {
    return { status: "accepts", message: "Accepts encrypted files.", checkedAt: at };
  }
  if (status === 415) {
    return {
      status: "refuses",
      message: `${host} doesn't accept encrypted files${reason ? ` (${reason})` : ""}.`,
      checkedAt: at,
    };
  }
  if (status === 401 || status === 402 || status === 403) {
    if (!asAccount) return null; // try again as the user
    if (isPlanRefusal(status, reason)) {
      return { status: "needs-plan", message: `${host} needs a storage plan for this account.`, checkedAt: at };
    }
    return {
      status: "needs-account",
      message: `${host} doesn't accept uploads from this account${reason ? ` (${reason})` : ""}.`,
      checkedAt: at,
    };
  }
  return null; // no preflight support or an odd answer: fall through
}

/**
 * Check a server. `asUser` allows one signer prompt when the server only takes
 * known accounts; without it such a server is reported "needs-account".
 */
export async function checkEncryptedUploads(
  raw: string,
  options: { asUser?: boolean; pubkey?: string; force?: boolean } = {},
): Promise<ServerCheckResult> {
  const server = normalizeServer(raw);
  if (!server) {
    return { status: "unknown", message: "Enter a server address that starts with https://", checkedAt: Date.now() };
  }
  if (!options.force) {
    const cached = cachedCheck(server, options.pubkey);
    // A "needs-account" answer without asking the user says nothing about this user.
    if (cached && !(options.asUser && cached.status === "needs-account")) return cached;
  }

  const bytes = crypto.getRandomValues(new Uint8Array(PROBE_BYTES));
  const x = await sha256Hex(bytes);
  const throwaway = generateSecretKey();

  let user: Signer | null = null;
  const getUser = async (): Promise<Signer | null> => {
    if (!options.asUser) return null;
    if (user) return user;
    try {
      user = (await signerManager.getSigner()) as unknown as Signer;
    } catch {
      user = null;
    }
    return user;
  };

  const isKeyRefusal = (a: Answer) => a.status === 401 || a.status === 402 || a.status === 403;

  // The server only takes known accounts: ask as the user (one prompt). A
  // preflight is enough here; a second prompt for a test upload is not worth it.
  const asAccount = async (fallback: Answer): Promise<ServerCheckResult> => {
    const signer = await getUser();
    const answer = signer ? await preflight(server, x, await authFor(signer, "upload", x)) : fallback;
    return (
      verdict(server, answer, true) ?? {
        status: "unknown",
        message: `${hostOf(server)} answered HTTP ${answer.status}; it may not be a Blossom server.`,
        checkedAt: Date.now(),
      }
    );
  };

  const finish = (result: ServerCheckResult) => {
    remember(server, options.pubkey, result);
    return result;
  };

  // 1. Throwaway-signed preflight: cheap, but some servers (blossom.primal.net)
  //    say yes here and still refuse the real upload, so it only rules out.
  const pre = await preflight(server, x, await authFor(throwaway, "upload", x));
  if (pre.status === 415) return finish(verdict(server, pre, false)!);
  if (isKeyRefusal(pre)) return finish(await asAccount(pre));

  // 2. The real test: upload 1 KB of random bytes, then delete it.
  const up = await testUpload(server, bytes, x, throwaway);
  if (up.status !== undefined && up.status >= 200 && up.status < 300) {
    return finish({ status: "accepts", message: "Accepts encrypted files.", checkedAt: Date.now() });
  }
  if (up.status === 415) return finish(verdict(server, up, false)!);
  if (isKeyRefusal(up)) return finish(await asAccount(up));
  if (up.status === undefined) {
    // The browser hides refusals that carry no CORS headers. If the server did
    // answer the preflight, it is up and turned the encrypted upload down.
    return finish(
      pre.status !== undefined
        ? {
            status: "refuses",
            message: `${hostOf(server)} refused a test upload of an encrypted file.`,
            checkedAt: Date.now(),
          }
        : {
            status: "unreachable",
            message: `Couldn't reach ${hostOf(server)}, or it isn't a Blossom server.`,
            checkedAt: Date.now(),
          },
    );
  }
  return finish({
    status: "unknown",
    message: `${hostOf(server)} answered HTTP ${up.status}; it may not be a Blossom server.`,
    checkedAt: Date.now(),
  });
}

/** True when a picked server may be saved as the upload server. */
export function canUseServer(state: ServerCheckResult | "checking" | undefined): boolean {
  if (state === "checking") return false;
  if (!state) return true; // Formstr's suggested servers are not pre-checked
  return state.status === "accepts" || state.status === "unknown";
}
