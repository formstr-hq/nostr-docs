// Desktop, first start of this version: earlier desktop versions kept everything in the web view (localStorage,
// and IndexedDB for page keys, fonts and the relay cache). Copies it into the app's files, then clears what was
// copied from the web view. The old copy is cleared only once the new one is on disk.

import { invokeNative } from "./desktop";
import { downloadCacheIndexedDB, flushStorage, kvGet, kvSet } from "./kv";
import { nativeRelayBackend } from "./relayStorage";

async function databaseNames(): Promise<string[]> {
  const list = await downloadCacheIndexedDB().databases?.().catch(() => []);
  return (list ?? []).map((db) => db.name ?? "");
}

function readAll<T>(dbName: string, store: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const request = downloadCacheIndexedDB().open(dbName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(store)) {
        db.close();
        resolve([]);
        return;
      }
      const all = db.transaction(store, "readonly").objectStore(store).getAll();
      all.onsuccess = () => {
        db.close();
        resolve(all.result as T[]);
      };
      all.onerror = () => {
        db.close();
        reject(all.error);
      };
    };
  });
}

function dropDatabase(name: string): void {
  downloadCacheIndexedDB().deleteDatabase(name);
}

const PAGE_KEYS_DB = "nostr-docs-local";
const FONTS_DB = "nostr-docs-fonts";
const RELAY_DB = "pollerama-local-relay:nostr-docs";
const BATCH = 500;

export async function moveWebViewData(): Promise<void> {
  const web = window.localStorage;
  const keys = Array.from({ length: web.length }, (_, i) => web.key(i)!).filter((key) => key.startsWith("formstr"));
  for (const key of keys) {
    const value = web.getItem(key);
    if (value != null && kvGet(key) == null) kvSet(key, value);
  }

  const databases = await databaseNames();
  if (databases.includes(PAGE_KEYS_DB)) {
    for (const row of await readAll<{ address: string }>(PAGE_KEYS_DB, "events")) {
      kvSet(`nostr-docs:local:${row.address}`, JSON.stringify(row));
    }
  }
  if (databases.includes(FONTS_DB)) {
    const { saveFontResource } = await import("../fontStore");
    for (const font of await readAll<Parameters<typeof saveFontResource>[0]>(FONTS_DB, "fonts")) {
      await saveFontResource(font);
    }
  }
  if (databases.includes(RELAY_DB)) {
    const events = await readAll<never>(RELAY_DB, "events");
    for (let i = 0; i < events.length; i += BATCH) {
      await nativeRelayBackend.batchPut(events.slice(i, i + BATCH) as never);
    }
    const outbox = await readAll<never>(RELAY_DB, "outbox");
    if (outbox.length > 0) await nativeRelayBackend.putOutbox(outbox as never);
  }

  // On disk? Only then is the web view's copy cleared.
  await flushStorage();
  const stored = await invokeNative<{ kv: Record<string, string>; secrets: Record<string, string> }>("storage_load");
  if (!keys.every((key) => key in stored.kv || key in stored.secrets)) return;
  for (const key of keys) web.removeItem(key);
  for (const name of [PAGE_KEYS_DB, FONTS_DB, RELAY_DB]) if (databases.includes(name)) dropDatabase(name);
}
