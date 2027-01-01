import type { JSONContent } from "@tiptap/core";
import { generateSecretKey } from "nostr-tools";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import { sha256Hex } from "../utils/fileEncryption";
import { blobIsStored } from "./pageBlobs";
import {
  fetchEncryptedBytes,
  uploadEncryptedMany,
} from "./encryptedBlob";
import {
  parseDocumentContent,
  richDocumentToPlainText,
  serializeRichDocument,
  serializeRichDocumentManifest,
  type BodyChunkRef,
  type BodyManifest,
  type OoxmlSource,
  type ParsedDocumentContent,
} from "./documentFormat";

/** Keep inline while the serialized envelope is comfortably below relay caps. */
export const INLINE_ENVELOPE_LIMIT = 72_000;

/**
 * A body up to this size is stored as ONE blob; only bigger bodies are split
 * into chunks (each at most this size), as Formstr Sheets does.
 */
export const SINGLE_BLOB_MAX = 1024 * 1024;
const CHUNK_MIN = 256 * 1024;
const CHUNK_MAX = SINGLE_BLOB_MAX;
// A cut when the hash's top 18 bits are zero: one chance in 2^18 per byte,
// so a cut comes about 256 KiB after CHUNK_MIN.
const CHUNK_MASK = 0xffffc000;

/**
 * Gear table for the rolling hash: one fixed random 32-bit value per byte
 * value (xorshift32 from a fixed seed). It must never change, or every
 * page's cut points move and all parts are uploaded again once.
 */
const GEAR = (() => {
  const table = new Uint32Array(256);
  let x = 0x9e3779b9;
  for (let i = 0; i < 256; i += 1) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    table[i] = x;
  }
  return table;
})();

/**
 * Bodies this tab already holds, keyed by the stored (manifest) content. A page
 * just saved, or opened once, reopens from here instead of downloading its
 * Blossom parts again, so the editor never starts empty while they arrive.
 */
const knownBodies = new Map<string, JSONContent>();
const KNOWN_BODIES_MAX = 4;

function rememberBody(raw: string, doc: JSONContent): void {
  knownBodies.delete(raw);
  knownBodies.set(raw, doc);
  while (knownBodies.size > KNOWN_BODIES_MAX) {
    knownBodies.delete(knownBodies.keys().next().value as string);
  }
}

/**
 * Parse stored content, filling a chunked body from the bodies this tab
 * already holds. Synchronous: no download.
 */
export function parseWithKnownBody(raw: string): ParsedDocumentContent {
  const parsed = parseDocumentContent(raw);
  if (parsed.kind !== "rich" || !parsed.bodyManifest || parsed.doc) return parsed;
  const doc = knownBodies.get(raw);
  return doc ? { ...parsed, doc } : parsed;
}

/**
 * Decrypted parts this tab has downloaded or uploaded, by their blob. A remote
 * update that changed one part then downloads only that part, not the page.
 */
const knownParts = new Map<string, Uint8Array>();
let knownPartsBytes = 0;
const KNOWN_PARTS_MAX_BYTES = 48 * 1024 * 1024;

function partKey(chunk: BodyChunkRef): string {
  return chunk.x ?? chunk.src;
}

function knownPart(chunk: BodyChunkRef): Uint8Array | undefined {
  const key = partKey(chunk);
  const bytes = knownParts.get(key);
  if (bytes) {
    knownParts.delete(key);
    knownParts.set(key, bytes);
  }
  return bytes;
}

function rememberPart(chunk: BodyChunkRef, bytes: Uint8Array): void {
  const key = partKey(chunk);
  if (!key || bytes.byteLength > KNOWN_PARTS_MAX_BYTES) return;
  const old = knownParts.get(key);
  if (old) knownPartsBytes -= old.byteLength;
  knownParts.delete(key);
  knownParts.set(key, bytes);
  knownPartsBytes += bytes.byteLength;
  while (knownPartsBytes > KNOWN_PARTS_MAX_BYTES) {
    const [oldest, value] = knownParts.entries().next().value as [string, Uint8Array];
    knownParts.delete(oldest);
    knownPartsBytes -= value.byteLength;
  }
}

export interface PreparedRichDocument {
  content: string;
  bodyManifest?: BodyManifest;
  blossomKey?: string;
}

function titleAndPreview(doc: JSONContent): { title: string; preview: string } {
  const text = richDocumentToPlainText(doc);
  const firstLine = text.split("\n").find((line) => line.trim()) ?? "";
  return {
    title: firstLine.trim().slice(0, 120),
    preview: text.replace(/\s+/g, " ").trim().slice(0, 500),
  };
}

/**
 * Content-defined chunking with a gear rolling hash (as in FastCDC). Each step
 * shifts the hash left by one bit, so a byte stops affecting it 32 bytes
 * later: a cut point depends only on the 32 bytes before it. After an edit,
 * cut points line up again right behind it, so the parts after it keep their
 * hashes and are reused instead of uploaded again.
 */
export function chunkBytes(bytes: Uint8Array): Uint8Array[] {
  if (bytes.byteLength <= SINGLE_BLOB_MAX) return [bytes];
  const chunks: Uint8Array[] = [];
  let start = 0;
  let hash = 0;

  for (let index = 0; index < bytes.length; index += 1) {
    hash = ((hash << 1) + GEAR[bytes[index]]) >>> 0;
    const size = index - start + 1;
    const boundary = size >= CHUNK_MIN && (hash & CHUNK_MASK) === 0;
    const atEnd = index === bytes.length - 1;
    if (boundary || size >= CHUNK_MAX || atEnd) {
      chunks.push(bytes.slice(start, index + 1));
      start = index + 1;
      hash = 0;
    }
  }

  return chunks;
}

function bodyBytes(doc: JSONContent): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({ format: "prosemirror-json-body", version: 1, doc }),
  );
}

function previousChunkMap(previous?: BodyManifest): Map<string, BodyChunkRef> {
  const map = new Map<string, BodyChunkRef>();
  for (const chunk of previous?.chunks ?? []) {
    if (chunk.plainHash && chunk.plainSize != null) {
      map.set(`${chunk.plainHash}:${chunk.plainSize}`, chunk);
    }
  }
  return map;
}

/**
 * Store a rich document inline when small, or as encrypted content-defined
 * Blossom chunks when large. Chunk refs are reused when their plaintext hash is
 * unchanged, so autosave only uploads changed chunks.
 */
export async function prepareRichDocumentForStorage(
  doc: JSONContent,
  options: {
    ooxml?: OoxmlSource;
    servers: string[];
    /**
     * Called when the body must go to Blossom but `servers` is empty (no
     * server chosen yet): asks the user to choose one.
     */
    requireServers?: () => Promise<string[]>;
    localOnly?: boolean;
    /**
     * The same author's previous version of this page. Only its parts are
     * reused, and only its page key: parts of another author's version are
     * theirs to delete.
     */
    previous?: BodyManifest;
    blossomKey?: string;
  },
): Promise<PreparedRichDocument> {
  const inline = serializeRichDocument(doc, options.ooxml);
  const inlineBytes = new TextEncoder().encode(inline).byteLength;

  // Local-only pages never leave the device. Once a published page has been
  // promoted to chunked storage, keep it there even if it later shrinks; this
  // avoids oscillating around the threshold and invalidating readers/caches.
  if (options.localOnly) {
    return { content: inline };
  }
  if (!options.previous && inlineBytes <= INLINE_ENVELOPE_LIMIT) {
    return { content: inline };
  }
  let servers = options.servers;
  if (servers.length === 0 && options.requireServers) {
    servers = await options.requireServers();
  }
  if (servers.length === 0) {
    return { content: inline };
  }

  const blossomKey =
    options.blossomKey ?? bytesToHex(generateSecretKey());
  const authSecret = hexToBytes(blossomKey);
  const previous = previousChunkMap(options.previous);
  const chunks = chunkBytes(bodyBytes(doc));
  const refs: (BodyChunkRef | null)[] = [];
  const toUpload: { index: number; chunk: Uint8Array; plainHash: string }[] = [];

  const plainHashes = await Promise.all(chunks.map((chunk) => sha256Hex(chunk)));
  // A part unchanged since the previous version is reused, if its server
  // still has it: another device of this author may have deleted it.
  const reusable = await Promise.all(
    chunks.map(async (chunk, index) => {
      const ref = previous.get(`${plainHashes[index]}:${chunk.byteLength}`);
      return ref && (await blobIsStored(ref.src)) ? ref : undefined;
    }),
  );
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const plainHash = plainHashes[index];
    const reused = reusable[index];
    if (reused) {
      refs.push({ ...reused, plainHash, plainSize: chunk.byteLength });
    } else {
      refs.push(null);
      toUpload.push({ index, chunk, plainHash });
    }
  }

  // Every new chunk under one authorization (one prompt at most).
  const uploaded = await uploadEncryptedMany(
    servers,
    toUpload.map(({ index, chunk }) => ({
      bytes: chunk,
      mimeType: "application/json",
      filename: `page-body-${index}.json`,
    })),
    authSecret,
  );
  toUpload.forEach(({ index, chunk, plainHash }, i) => {
    refs[index] = { ...uploaded[i], plainHash, plainSize: chunk.byteLength };
    rememberPart(refs[index]!, chunk);
  });

  const { title, preview } = titleAndPreview(doc);
  const bodyManifest: BodyManifest = {
    version: 1,
    chunks: refs as BodyChunkRef[],
    plaintextBytes: chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0),
  };

  const content = serializeRichDocumentManifest({
    title,
    preview,
    bodyManifest,
    ooxml: options.ooxml,
    blossomKey,
  });
  rememberBody(content, doc);
  return { content, bodyManifest, blossomKey };
}

/** Resolve a chunked body into the canonical rich document. */
export async function resolveRichDocument(
  raw: string,
  onProgress?: (done: number, total: number) => void,
): Promise<ParsedDocumentContent> {
  const parsed = parseWithKnownBody(raw);
  if (parsed.kind !== "rich" || !parsed.bodyManifest || parsed.doc) return parsed;

  const total = parsed.bodyManifest.chunks.length;
  let done = 0;
  onProgress?.(0, total);
  const parts = await Promise.all(
    parsed.bodyManifest.chunks.map(async (chunk) => {
      let bytes = knownPart(chunk);
      if (!bytes) {
        bytes = await fetchEncryptedBytes(chunk);
        rememberPart(chunk, bytes);
      }
      onProgress?.(++done, total);
      return bytes;
    }),
  );
  const size = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const body = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }

  const decoded = JSON.parse(new TextDecoder().decode(body)) as {
    doc?: JSONContent;
  };
  if (!decoded.doc) throw new Error("Stored page body is missing its document");
  rememberBody(raw, decoded.doc);
  return { ...parsed, doc: decoded.doc };
}
