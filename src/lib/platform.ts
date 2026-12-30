// What the desktop app (Tauri) does differently from the website.
//
// A download link goes to a native Save dialog there, links open in the browser, and the app opens documents
// from the system (Open with, double-click, drop on the window) and formstr-pages:// links.

import { invokeNative, isDesktopApp, listenNative } from "./storage/desktop";
import { flushStorage } from "./storage/kv";
import { flushDocs } from "./storage/docs";
import { flushRelayStorage } from "./storage/relayStorage";

export { isDesktopApp };

const APP_URL = "https://pages.formstr.app";
const APP_SCHEME = "formstr-pages:";

/**
 * Whether two paths name the same file. Windows and macOS treat names that
 * differ only in capitals as one; on Linux they are two files.
 */
export function samePath(a: string, b: string, exact = /linux/i.test(navigator.userAgent)): boolean {
  return exact ? a === b : a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

/** Bytes per IPC call when the desktop app reads or writes a file. */
const FILE_CHUNK_BYTES = 8 * 1024 * 1024;

/** A file's size and last-modified time (ms), as the desktop app reports them. */
export interface FileStat {
  size: number;
  modified: number;
}

/**
 * Desktop: writes `blob` to a path the user chose (or one in the pages folder), in chunks. Everything goes to a
 * temporary file next to it, which replaces the file only once it is complete: a failure or crash halfway leaves
 * the file as it was. Returns its new size and time.
 */
export async function writeFileAt(path: string, blob: Blob): Promise<FileStat> {
  const handle = await invokeNative<number>("file_write_begin", { path });
  try {
    for (let offset = 0; offset < blob.size; offset += FILE_CHUNK_BYTES) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + FILE_CHUNK_BYTES).arrayBuffer());
      await invokeNative("file_write_chunk", bytes, { "x-handle": String(handle) });
    }
  } catch (error) {
    await invokeNative("file_write_end", { handle, commit: false }).catch(() => {});
    throw error;
  }
  return invokeNative<FileStat>("file_write_end", { handle, commit: true });
}

/** Desktop: a native Save dialog. Resolves the chosen path, or null if it was closed. */
export function pickSavePath(filename: string, extensions?: string[]): Promise<string | null> {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  return invokeNative<string | null>("pick_save_path", {
    name: filename,
    extensions: extensions ?? (extension ? [extension] : []),
  });
}

/** Desktop: size and modified time of a file the app may use, or null when it no longer exists. */
export function fileStat(path: string): Promise<FileStat | null> {
  return invokeNative<FileStat | null>("file_stat", { path });
}

/** Desktop: Documents/Formstr Pages (created if missing), where every page of yours keeps a Word copy. */
export function pagesFolder(): Promise<string> {
  return invokeNative<string>("pages_folder");
}

/** Desktop: deletes a document in the pages folder (never anywhere else). */
export function removeFromPagesFolder(path: string): Promise<void> {
  return invokeNative("pages_folder_remove", { path });
}

/** Desktop: shows the file in Explorer / Finder. */
export function revealFile(path: string): Promise<void> {
  return invokeNative("reveal_file", { path });
}

/** Saves a file the user asked for: a browser download, or a native Save dialog on desktop. */
export async function saveFile(filename: string, blob: Blob): Promise<void> {
  if (isDesktopApp()) {
    const path = await pickSavePath(filename);
    if (path) await writeFileAt(path, blob);
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 100);
}

// ---- Desktop: files and links from the system --------------------------------------------------

/** A file the user chose (dialog, drop, Open with), as the desktop app describes it. */
interface NativeFile extends FileStat {
  path: string;
  name: string;
}

type OpenRequest = ({ type: "file" } & NativeFile) | { type: "url"; url: string };

/** A file read from disk, with where it is and how it was at that moment. */
export interface OpenedFile {
  name: string;
  path: string;
  stat: FileStat;
  file: File;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
};

const DOCUMENT_EXTENSIONS = /\.(docx|md|markdown|txt)$/i;

async function readNativeFile(native: NativeFile): Promise<OpenedFile> {
  const parts: ArrayBuffer[] = [];
  for (let offset = 0; offset < native.size; offset += FILE_CHUNK_BYTES) {
    const chunk = await invokeNative<ArrayBuffer>("file_read_chunk", {
      path: native.path,
      offset,
      length: FILE_CHUNK_BYTES,
    });
    parts.push(chunk);
    if (chunk.byteLength < FILE_CHUNK_BYTES) break;
  }
  const extension = native.name.split(".").pop()?.toLowerCase() ?? "";
  return {
    name: native.name,
    path: native.path,
    stat: { size: native.size, modified: native.modified },
    file: new File(parts, native.name, { type: MIME_BY_EXTENSION[extension] ?? "" }),
  };
}

/** Desktop: a native Open dialog. Resolves the chosen document, or null if it was closed. */
export async function pickDocumentFile(): Promise<string | null> {
  return (await invokeNative<NativeFile | null>("pick_open_file"))?.path ?? null;
}

/** Desktop: reads a file the user opened. null when it is gone. */
export async function readFileAt(path: string): Promise<OpenedFile | null> {
  const stat = await fileStat(path);
  if (!stat) return null;
  return readNativeFile({ path, name: path.split(/[\\/]/).pop() ?? path, ...stat });
}

/** Documents opened from outside the app, waiting for a screen that can open them. */
const waitingPaths: string[] = [];
let pathListener: ((path: string) => void) | null = null;

/**
 * Calls `handler` with the path of each document opened from the system (double-click, Open with, drop on the
 * window), including any that arrived before it subscribed. Returns the unsubscribe function.
 */
export function onOpenedDocument(handler: (path: string) => void): () => void {
  pathListener = handler;
  for (const path of waitingPaths.splice(0)) handler(path);
  return () => {
    if (pathListener === handler) pathListener = null;
  };
}

/** Other files dropped on the window (pictures, PDFs): they go into the page that is open. */
const dropListeners = new Set<(file: File) => void>();

export function onDroppedAttachment(handler: (file: File) => void): () => void {
  dropListeners.add(handler);
  return () => dropListeners.delete(handler);
}

/** The route inside the app for a link to a page: formstr-pages://doc/<naddr>#… or https://pages.formstr.app/doc/… */
export function routeOfAppLink(link: string): string | null {
  try {
    const url = new URL(link);
    if (url.protocol === APP_SCHEME) {
      return `/${url.host}${url.pathname === "/" ? "" : url.pathname}${url.search}${url.hash}`;
    }
    if (url.origin === APP_URL) return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    // Not a link we handle.
  }
  return null;
}

function openOutside(url: string): void {
  void invokeNative("open_external", { url }).catch((error) => console.error("Could not open link", error));
}

/** Closing the window waits at most this long for open pages to be saved... */
const CLOSE_HANDLERS_MS = 20_000;
/** ...and then this long for everything to reach the disk. */
const CLOSE_FLUSH_MS = 5_000;

/** Work that must finish before the desktop window closes (edits held in memory). */
const closeHandlers = new Set<() => Promise<unknown>>();

/** Desktop: runs `handler` (and waits for it) before the window closes. Returns the unsubscribe function. */
export function beforeAppClose(handler: () => Promise<unknown>): () => void {
  closeHandlers.add(handler);
  return () => closeHandlers.delete(handler);
}

/**
 * Desktop start-up: what is still in memory is written before the window closes, links leave for the browser, and
 * files and links from the system open here. Does nothing on the website.
 */
export async function initDesktopApp(navigate: (path: string) => void): Promise<void> {
  if (!isDesktopApp()) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  void getCurrentWindow().onCloseRequested(async () => {
    // Each step has a time limit: something stuck must never leave a window that won't close.
    const step = (label: string, work: Promise<unknown>, ms: number) =>
      Promise.race([
        work.catch((error) => console.error(`Closing: ${label} failed`, error)),
        new Promise((resolve) => setTimeout(resolve, ms)),
      ]);
    await step("saving", Promise.allSettled([...closeHandlers].map((handler) => handler())), CLOSE_HANDLERS_MS);
    // The relay worker hands over what it is still holding back, then everything is written to disk.
    await step("writing to disk", Promise.all([flushRelayStorage(), flushStorage(), flushDocs()]), CLOSE_FLUSH_MS);
  });

  document.addEventListener(
    "click",
    (event) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || event.defaultPrevented || anchor.hasAttribute("download")) return;
      // While writing, a click puts the caret in the link's text; Ctrl/Cmd+click follows it.
      if (anchor.isContentEditable && !event.ctrlKey && !event.metaKey) return;
      if (anchor.protocol === "page:") return; // The editor's own links to other pages.
      const route = routeOfAppLink(anchor.href);
      if (route) {
        event.preventDefault();
        navigate(route);
      } else if (anchor.origin !== window.location.origin || anchor.target === "_blank") {
        event.preventDefault();
        openOutside(anchor.href);
      }
    },
    true,
  );
  window.open = ((url?: string | URL) => {
    if (url) {
      const route = routeOfAppLink(String(url));
      if (route) navigate(route);
      else openOutside(String(url));
    }
    return null;
  }) as typeof window.open;

  const collect = async () => {
    const requests = await invokeNative<OpenRequest[]>("take_open_requests").catch(() => []);
    for (const request of requests) {
      if (request.type === "url") {
        const route = routeOfAppLink(request.url);
        if (route) navigate(route);
      } else if (DOCUMENT_EXTENSIONS.test(request.name)) {
        if (pathListener) pathListener(request.path);
        else waitingPaths.push(request.path);
      } else {
        try {
          const { file } = await readNativeFile(request);
          for (const listener of dropListeners) listener(file);
        } catch (error) {
          console.error(`Could not read ${request.name}`, error);
        }
      }
    }
  };
  await listenNative("native-open", () => void collect());
  await collect();
}
