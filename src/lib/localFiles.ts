// Desktop: documents on this computer that are edited in place (.docx, .md, .txt).
//
// The file stays where it is: opening reads it, Ctrl+S writes it back. This module keeps the list of opened files,
// turns a file into what the editor shows and back, and keeps a recovery copy of edits not saved to it yet.

import type { JSONContent } from "@tiptap/core";
import type { PageLayout } from "./docLayout";
import { serializeRichDocument } from "./documentFormat";
import { docxToRichDocument, richDocumentToDocxBlob } from "./docxToDocument";
import { fileStat, readFileAt, writeFileAt, type FileStat, type OpenedFile } from "./platform";
import { kvGet, kvGetJson, kvSet, kvSetJson } from "./storage/kv";
import { readDocCopy, removeDocCopy, writeDocCopy } from "./storage/docs";

export type LocalFormat = "docx" | "md" | "txt";

export interface LocalFileEntry {
  id: string;
  path: string;
  name: string;
  format: LocalFormat;
  openedAt: number;
  /** Last saved from this app. */
  savedAt?: number;
  /** Also kept as a page in the user's account: uploaded after it opens and after every save. */
  upload?: boolean;
  cloud?: {
    /** The page's address. */
    address: string;
    /** created_at of the version this computer uploaded last; a newer one was edited elsewhere. */
    version: number;
    /** An upload hasn't landed yet (offline, closed halfway): done the next time the file opens. */
    owed?: boolean;
  };
}

const LIST_KEY = "formstr:files";
const MAX_LISTED = 50;

const listeners = new Set<() => void>();
let cached: LocalFileEntry[] | null = null;

export function localFiles(): LocalFileEntry[] {
  cached ??= kvGetJson<LocalFileEntry[]>(LIST_KEY) ?? [];
  return cached;
}

/** Calls `listener` when the list of files changes. Returns the unsubscribe function. */
export function onLocalFiles(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function store(entries: LocalFileEntry[]): void {
  cached = entries;
  kvSetJson(LIST_KEY, entries);
  for (const listener of listeners) listener();
}

export function localFile(id: string): LocalFileEntry | undefined {
  return localFiles().find((entry) => entry.id === id);
}

export function updateLocalFile(id: string, change: Partial<LocalFileEntry>): void {
  store(localFiles().map((entry) => (entry.id === id ? { ...entry, ...change } : entry)));
}

const SYNC_ALL_KEY = "formstr:files-sync-all";

/** The app-wide choice: every file on the list, and every file opened later, is also kept in the account. */
export function syncAllFiles(): boolean {
  return kvGet(SYNC_ALL_KEY) === "1";
}

/** Turns the app-wide choice on or off, for every file on the list too (a file can still be changed on its own). */
export function setSyncAllFiles(on: boolean): void {
  kvSet(SYNC_ALL_KEY, on ? "1" : "0");
  store(localFiles().map((entry) => ({ ...entry, upload: on || undefined })));
}

/** Takes a file off the list (the file itself stays). */
export function forgetLocalFile(id: string): void {
  store(localFiles().filter((entry) => entry.id !== id));
  removeDocCopy(recoveryKey(id));
}

/** A page was deleted from the account: files kept in sync with it stop uploading to it. */
export function pageDeleted(address: string): void {
  for (const entry of localFiles()) {
    if (entry.cloud?.address === address) updateLocalFile(entry.id, { cloud: undefined, upload: undefined });
  }
}

export function formatOf(path: string): LocalFormat | null {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  if (extension === "docx" || extension === "txt") return extension;
  return extension === "md" || extension === "markdown" ? "md" : null;
}

function samePath(a: string, b: string): boolean {
  // Windows and macOS treat names case-insensitively, the usual setup on both.
  return a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

/** Puts a file at the top of the list (once per path) and returns its entry. */
export function rememberLocalFile(path: string, upload?: boolean): LocalFileEntry {
  const format = formatOf(path);
  if (!format) throw new Error("Only Word (.docx), Markdown (.md) and text (.txt) files open here.");
  const known = localFiles().find((entry) => samePath(entry.path, path));
  const entry: LocalFileEntry = {
    id: known?.id ?? crypto.randomUUID().slice(0, 8),
    path,
    name: path.split(/[\\/]/).pop() ?? path,
    format,
    openedAt: Date.now(),
    ...(known?.cloud ? { cloud: known.cloud } : {}),
    // A file seen before keeps its own choice; a new one follows the app-wide one.
    ...((upload ?? (known ? known.upload : syncAllFiles())) ? { upload: true } : {}),
  };
  store([entry, ...localFiles().filter((other) => other.id !== entry.id)].slice(0, MAX_LISTED));
  return entry;
}

// ---- Reading and writing -----------------------------------------------------------------------

/** What a text file has around its Markdown, written back as it was. */
interface TextShell {
  bom: boolean;
  eol: "\r\n" | "\n";
  /** The YAML block at the top, kept as it is. */
  frontMatter: string;
}

/** A file's content as the editor takes it. */
export interface LocalContent {
  /** Raw content in one of the two stored formats (rich JSON for Word files, Markdown for text files). */
  raw: string;
  layout?: PageLayout;
  stat: FileStat;
  /** The Word package as it was opened: every save starts from it, so untouched parts stay exactly the same. */
  packageBase64?: string;
  shell?: TextShell;
  /** Things worth telling the user once (what is read-only, a different encoding). */
  notes: string[];
}

/** What the editor hands over to save. */
export interface LocalSnapshot {
  doc?: JSONContent;
  markdown: string;
  layout: PageLayout;
}

function decodeText(bytes: Uint8Array): { text: string; notes: string[] } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes), notes: ["This file will be saved as UTF-8."] };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes), notes: ["This file will be saved as UTF-8."] };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), notes: [] };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), notes: ["This file will be saved as UTF-8."] };
  }
}

export function splitText(text: string, format: LocalFormat): { body: string; shell: TextShell } {
  const bom = text.startsWith("﻿");
  const unix = text.slice(bom ? 1 : 0);
  const eol = unix.includes("\r\n") ? "\r\n" : "\n";
  const plain = unix.replace(/\r\n?/g, "\n");
  const frontMatter = format === "md" ? (/^---\n[\s\S]*?\n---\n+/.exec(plain)?.[0] ?? "") : "";
  return { body: plain.slice(frontMatter.length), shell: { bom, eol, frontMatter } };
}

export function joinText(body: string, shell: TextShell): string {
  const text = shell.frontMatter + body;
  return (shell.bom ? "﻿" : "") + (shell.eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text);
}

async function parseOpened(opened: OpenedFile, format: LocalFormat): Promise<LocalContent> {
  const bytes = await opened.file.arrayBuffer();
  if (format === "docx") {
    const imported = await docxToRichDocument(bytes);
    return {
      raw: serializeRichDocument(imported.doc),
      layout: imported.layout,
      stat: opened.stat,
      packageBase64: imported.packageBase64,
      notes: imported.messages,
    };
  }
  const { text, notes } = decodeText(new Uint8Array(bytes));
  const { body, shell } = splitText(text, format);
  return { raw: body, stat: opened.stat, shell, notes };
}

/** Reads the file again from disk. null when it isn't there any more. */
export async function loadLocalFile(entry: LocalFileEntry): Promise<LocalContent | null> {
  const opened = await readFileAt(entry.path);
  return opened ? parseOpened(opened, entry.format) : null;
}

/** The file's new bytes: the opened one with the edits in it. */
export async function localFileBlob(
  entry: LocalFileEntry,
  content: LocalContent,
  snapshot: LocalSnapshot,
): Promise<Blob> {
  if (entry.format === "docx") {
    if (!content.packageBase64 || !snapshot.doc) throw new Error("The Word file isn't loaded.");
    return richDocumentToDocxBlob(content.packageBase64, snapshot.doc, snapshot.layout);
  }
  return new Blob([joinText(snapshot.markdown, content.shell!)], { type: "text/plain" });
}

export async function writeLocalFile(
  entry: LocalFileEntry,
  content: LocalContent,
  snapshot: LocalSnapshot,
): Promise<FileStat> {
  return writeFileAt(entry.path, await localFileBlob(entry, content, snapshot));
}

export function sameStat(a: FileStat | null | undefined, b: FileStat | null | undefined): boolean {
  return !!a && !!b && a.size === b.size && a.modified === b.modified;
}

/** Whether the file on disk is no longer the one that was read (edited in Word, say). Missing files don't count. */
export async function changedOnDisk(entry: LocalFileEntry, known: FileStat): Promise<boolean> {
  const now = await fileStat(entry.path).catch(() => null);
  return !!now && !sameStat(now, known);
}

// ---- Recovery copies ---------------------------------------------------------------------------

/** Edits not saved to the file yet, with the state of the file they were made on. */
export interface RecoveryCopy {
  raw: string;
  layout: PageLayout;
  stat: FileStat;
}

const recoveryKey = (id: string) => `file:${id}`;

export function keepRecovery(id: string, stat: FileStat, snapshot: LocalSnapshot): void {
  const raw = snapshot.doc ? serializeRichDocument(snapshot.doc) : snapshot.markdown;
  writeDocCopy(recoveryKey(id), { raw, layout: snapshot.layout, stat } satisfies RecoveryCopy);
}

export function readRecovery(id: string): Promise<RecoveryCopy | null> {
  return readDocCopy<RecoveryCopy>(recoveryKey(id));
}

export function dropRecovery(id: string): void {
  removeDocCopy(recoveryKey(id));
}
