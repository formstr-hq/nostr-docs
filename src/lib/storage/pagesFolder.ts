// Desktop: every page of yours keeps a real Word copy in Documents/Formstr Pages, like a synced folder.
//
// The copy is written after the page is saved or opened on this computer (it is a copy: the page itself lives on
// your relays and storage servers). Renaming the page renames the file; deleting the page deletes it, unless it was
// changed outside the app: that work exists nowhere else, so the file stays. Opening a
// copy from Explorer or Finder opens its page, and a copy changed outside the app (in Word, say) is noticed when
// its page is opened, so those changes can be taken in.

import {
  fileStat,
  isDesktopApp,
  pagesFolder,
  removeFromPagesFolder,
  samePath,
  writeFileAt,
  type FileStat,
} from "../platform";
import { kvGetJson, kvSetJson } from "./kv";

/** A page's copy in the folder, as last written by the app. */
export interface FolderCopy extends FileStat {
  path: string;
}

const INDEX_KEY = "formstr:folder-copies";

type Index = Record<string, FolderCopy>;

function readIndex(): Index {
  return kvGetJson<Index>(INDEX_KEY) ?? {};
}

let folderPath: Promise<string> | null = null;
function folder(): Promise<string> {
  folderPath ??= pagesFolder().catch((error) => {
    folderPath = null;
    throw error;
  });
  return folderPath;
}

/** A page title as a file name that works on Windows, macOS and Linux. */
export function fileNameFor(title: string): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80)
    .trim();
  // Names Windows keeps for devices.
  const reserved = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned);
  return cleaned && !reserved ? cleaned : "Untitled";
}

function joinPath(dir: string, name: string): string {
  const separator = dir.includes("\\") ? "\\" : "/";
  return dir.endsWith(separator) ? dir + name : dir + separator + name;
}

// One write at a time: two pages renamed to the same title must not pick the same file.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/**
 * Writes (or rewrites) a page's copy. Never overwrites a file in the folder that isn't this page's, nor this page's
 * copy while it holds changes made outside the app that haven't been loaded or set aside yet (the editor offers
 * them: changedFolderCopy). Resolves null when nothing was written.
 */
export function writeFolderCopy(
  address: string,
  title: string,
  content: () => Promise<Blob | null>,
): Promise<FolderCopy | null> {
  if (!isDesktopApp()) return Promise.resolve(null);
  return serial(async () => {
    const dir = await folder();
    const index = readIndex();
    const current = index[address];
    if (current && (await editedOutside(current))) return null;
    const taken = Object.entries(index)
      .filter(([other]) => other !== address)
      .map(([, copy]) => copy.path);
    const base = fileNameFor(title);
    let path = "";
    for (let n = 1; n < 1000; n += 1) {
      const candidate = joinPath(dir, n === 1 ? `${base}.docx` : `${base} (${n}).docx`);
      if (taken.some((other) => samePath(other, candidate))) continue;
      if (current && samePath(current.path, candidate)) {
        path = current.path;
        break;
      }
      // A file the user put there themselves stays theirs.
      if (await fileStat(candidate).catch(() => null)) continue;
      path = candidate;
      break;
    }
    if (!path) return null;
    const blob = await content();
    // Making the file takes a moment: changed in the meantime?
    if (!blob || (current && (await editedOutside(current)))) return null;
    const stat = await writeFileAt(path, blob);
    if (current && !samePath(current.path, path)) await removeFromPagesFolder(current.path).catch(() => {});
    const copy: FolderCopy = { path, ...stat };
    kvSetJson(INDEX_KEY, { ...readIndex(), [address]: copy });
    return copy;
  });
}

/** Whether a copy holds changes made outside the app. When the file can't be checked, it may. */
async function editedOutside(copy: FolderCopy): Promise<boolean> {
  try {
    const now = await fileStat(copy.path);
    return !!now && (now.size !== copy.size || now.modified !== copy.modified);
  } catch {
    return true;
  }
}

const keptListeners = new Set<(path: string) => void>();

/** Calls `listener` when a deleted page's copy was kept. Returns the unsubscribe function. */
export function onKeptCopy(listener: (path: string) => void): () => void {
  keptListeners.add(listener);
  return () => keptListeners.delete(listener);
}

/**
 * Deletes a page's copy (the page was deleted). One with changes made outside the app stays in the folder, as the
 * user's own file from then on.
 */
export function removeFolderCopy(address: string): Promise<void> {
  if (!isDesktopApp()) return Promise.resolve();
  return serial(async () => {
    const index = readIndex();
    const current = index[address];
    if (!current) return;
    await folder();
    const keep = await editedOutside(current);
    if (!keep) await removeFromPagesFolder(current.path).catch(() => {});
    const left = readIndex();
    delete left[address];
    kvSetJson(INDEX_KEY, left);
    if (keep) for (const listener of keptListeners) listener(current.path);
  });
}

/** The page whose copy is at `path`, if any (a copy opened from Explorer or Finder). */
export function pageOfFolderPath(path: string): string | null {
  for (const [address, copy] of Object.entries(readIndex())) {
    if (samePath(copy.path, path)) return address;
  }
  return null;
}

/**
 * The page's copy, when it was changed outside the app since the app last wrote it (edited in Word, say).
 * null when it is unchanged, missing, or this page has none.
 */
export async function changedFolderCopy(address: string): Promise<FolderCopy | null> {
  if (!isDesktopApp()) return null;
  const copy = readIndex()[address];
  if (!copy) return null;
  await folder();
  const stat = await fileStat(copy.path).catch(() => null);
  if (!stat || (stat.size === copy.size && stat.modified === copy.modified)) return null;
  return { path: copy.path, ...stat };
}

/** Marks the copy as seen as it is now (its outside changes were taken in, or turned down). */
export function acceptFolderCopy(address: string, stat: FileStat): void {
  const index = readIndex();
  const copy = index[address];
  if (!copy) return;
  index[address] = { ...copy, size: stat.size, modified: stat.modified };
  kvSetJson(INDEX_KEY, index);
}

/** The page's copy in the folder, as last written (for "Show in folder"). */
export function folderCopyOf(address: string): FolderCopy | null {
  return isDesktopApp() ? (readIndex()[address] ?? null) : null;
}
