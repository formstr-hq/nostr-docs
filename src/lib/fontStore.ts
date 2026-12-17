import { base64ToBytes, bytesToBase64 } from "./base64";
import { isDesktopApp } from "./storage/desktop";
import { readDocCopy, writeDocCopy } from "./storage/docs";

const DB_NAME = "nostr-docs-fonts";
const STORE_NAME = "fonts";
const DB_VERSION = 1;

export interface StoredFontResource {
  family: string;
  blob: Blob;
  format: "woff2" | "woff" | "truetype" | "opentype";
  mimeType: string;
  addedAt: number;
  blossomUrl?: string;
}

/** Desktop app: the list of families, and one file per font, in the app's data folder. */
const DESKTOP_INDEX = "fonts";
const desktopKey = (family: string) => `font:${family}`;
type DesktopFont = Omit<StoredFontResource, "blob"> & { base64: string };

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "family" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveFontResource(entry: StoredFontResource): Promise<void> {
  if (isDesktopApp()) {
    const { blob, ...rest } = entry;
    const base64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    writeDocCopy(desktopKey(entry.family), { ...rest, base64 } satisfies DesktopFont);
    const families = (await readDocCopy<string[]>(DESKTOP_INDEX)) ?? [];
    if (!families.includes(entry.family)) writeDocCopy(DESKTOP_INDEX, [...families, entry.family]);
    return;
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(entry);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function loadFontResources(): Promise<StoredFontResource[]> {
  if (isDesktopApp()) {
    const fonts: StoredFontResource[] = [];
    for (const family of (await readDocCopy<string[]>(DESKTOP_INDEX)) ?? []) {
      const stored = await readDocCopy<DesktopFont>(desktopKey(family));
      if (!stored) continue;
      const { base64, ...rest } = stored;
      fonts.push({ ...rest, blob: new Blob([base64ToBytes(base64) as BlobPart], { type: rest.mimeType }) });
    }
    return fonts;
  }
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as StoredFontResource[]);
    req.onerror = () => reject(req.error);
  });
}
