// Desktop: bigger pieces of data, one file each in the app's data folder (docs/): the unsaved draft, recovery
// copies of files being edited, live-editing state and fonts.
//
// Saving returns at once (the copy is held in memory and written right after, in order per key); loading waits for
// any write still under way, and flushDocs() waits for all of them (run before the window closes). On the website
// small copies go to localStorage, under their key.

import { invokeNative, isDesktopApp } from "./desktop";
import { kvGet, kvRemove, kvSet } from "./kv";

const KEY_PREFIX = "formstr:doc:";
/** Desktop: the latest copies written or read, as JSON text (so later changes to the objects don't leak in). */
const recent = new Map<string, string | null>();
const RECENT_LIMIT = 4;
/** Desktop: the last disk operation per key, so writes and removals land in the order they were made. */
const chains = new Map<string, Promise<void>>();
/** Desktop: how many times each copy was changed, so a retry never writes over a newer change. */
const versions = new Map<string, number>();
const RETRY_DELAYS_MS = [1000, 5000, 15000];

function remember(coordinate: string, json: string | null): void {
  recent.delete(coordinate);
  recent.set(coordinate, json);
  while (recent.size > RECENT_LIMIT) recent.delete(recent.keys().next().value as string);
}

function enqueue(coordinate: string, operation: () => Promise<void>): void {
  const next = (chains.get(coordinate) ?? Promise.resolve())
    .then(operation)
    .catch((error) => console.error("Could not update this copy on disk.", error));
  chains.set(coordinate, next);
  void next.then(() => {
    if (chains.get(coordinate) === next) chains.delete(coordinate);
  });
}

function bump(coordinate: string): number {
  const version = (versions.get(coordinate) ?? 0) + 1;
  versions.set(coordinate, version);
  return version;
}

/**
 * Runs a disk operation, retrying a few times while it is still the latest change to that copy (a file
 * briefly locked by an antivirus or indexer on Windows). Later operations on it wait for it.
 */
async function withRetry(coordinate: string, version: number, operation: () => Promise<unknown>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return;
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length || versions.get(coordinate) !== version) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

export function writeDocCopy(coordinate: string, value: unknown): boolean {
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    return false;
  }
  if (!isDesktopApp()) return kvSet(KEY_PREFIX + coordinate, json);
  remember(coordinate, json);
  const version = bump(coordinate);
  enqueue(coordinate, () => withRetry(coordinate, version, () => invokeNative("doc_write", { coordinate, json })));
  return true;
}

export function removeDocCopy(coordinate: string): void {
  if (!isDesktopApp()) {
    kvRemove(KEY_PREFIX + coordinate);
    return;
  }
  remember(coordinate, null);
  const version = bump(coordinate);
  enqueue(coordinate, () => withRetry(coordinate, version, () => invokeNative("doc_remove", { coordinate })));
}

const READ_RETRY_DELAYS_MS = [200, 1000, 3000];

async function readWithRetry(coordinate: string): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await invokeNative<string | null>("doc_read", { coordinate });
    } catch (error) {
      if (attempt >= READ_RETRY_DELAYS_MS.length) {
        throw new Error(
          `A copy kept on this device couldn't be read (${error instanceof Error ? error.message : String(error)}). Try again in a moment.`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, READ_RETRY_DELAYS_MS[attempt]));
    }
  }
}

export async function readDocCopy<T>(coordinate: string): Promise<T | null> {
  let json: string | null;
  if (!isDesktopApp()) {
    json = kvGet(KEY_PREFIX + coordinate);
  } else if (recent.has(coordinate)) {
    json = recent.get(coordinate) ?? null;
  } else {
    await chains.get(coordinate);
    // A copy that is missing comes back as null. A read that fails (the file briefly locked by an antivirus or
    // indexer, say) is retried, then thrown: treated as "no copy", it would let unsaved edits be replaced.
    // Only a successful read is remembered, and only if nothing newer was stored while it ran (a retry can
    // take seconds): then the newer copy is the answer.
    const before = versions.get(coordinate);
    const read = await readWithRetry(coordinate);
    if (versions.get(coordinate) !== before && recent.has(coordinate)) {
      json = recent.get(coordinate) ?? null;
    } else {
      json = read;
      remember(coordinate, json);
    }
  }
  if (json == null) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** Desktop: resolves once every copy is on disk. */
export async function flushDocs(): Promise<void> {
  await Promise.all([...chains.values()]);
}

