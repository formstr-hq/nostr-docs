/**
 * Every request to a Blossom server goes through `blossomFetch`, so a server
 * that is rate limiting (429) or briefly unavailable (503) is given the time it
 * asks for instead of the request failing.
 *
 * - `Retry-After` (seconds or an HTTP date) is honoured; without it the wait
 *   grows exponentially, with jitter so parallel requests don't retry in step.
 * - The wait applies to the whole server: while one request is told to wait,
 *   the others to that server (the parts of a page download in parallel) hold
 *   back too, instead of each running into the limit on its own.
 * - Network errors are not retried: they mean offline or unreachable, which
 *   callers already handle and which waiting rarely fixes.
 */

const RETRY_STATUSES = new Set([429, 503]);
const DEFAULT_ATTEMPTS = 4;
const BASE_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;

/** When each server (by origin) may be asked again. */
const coolingUntil = new Map<string, number>();

export interface BlossomRequestOptions {
  /** Tries in all, the first included. */
  attempts?: number;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** How long to wait before attempt `attempt + 1` (0-based) after `response`. */
export function retryDelayMs(
  response: Pick<Response, "headers"> | undefined,
  attempt: number,
  now = Date.now(),
): number {
  const retryAfter = response?.headers.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1_000, MAX_DELAY_MS);
    }
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return Math.min(Math.max(at - now, 0), MAX_DELAY_MS);
  }
  const ceiling = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function waitForServer(origin: string, signal?: AbortSignal | null): Promise<void> {
  for (;;) {
    const wait = (coolingUntil.get(origin) ?? 0) - Date.now();
    if (wait <= 0) return;
    await sleep(wait, signal);
  }
}

/**
 * `fetch` for Blossom servers, retrying 429 and 503 as described above. The
 * last response is returned as is when the server still refuses, so callers
 * keep their own error handling.
 */
export async function blossomFetch(
  url: string,
  init: RequestInit = {},
  options: BlossomRequestOptions = {},
): Promise<Response> {
  const origin = originOf(url);
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS);
  for (let attempt = 0; ; attempt += 1) {
    await waitForServer(origin, init.signal);
    const response = await fetch(url, init);
    if (!RETRY_STATUSES.has(response.status) || attempt === attempts - 1) {
      return response;
    }
    const until = Date.now() + retryDelayMs(response, attempt);
    coolingUntil.set(origin, Math.max(coolingUntil.get(origin) ?? 0, until));
    await response.body?.cancel().catch(() => {});
  }
}
