import type { JSONContent } from "@tiptap/core";
import { generateSecretKey } from "nostr-tools";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import { sha256Hex } from "../utils/fileEncryption";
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
const CHUNK_MASK = 0x3ffff; // a content-defined boundary ~256 KiB past CHUNK_MIN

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
 * Content-defined chunking. Fixed-size chunks shift every boundary after an
 * edit; a rolling hash keeps unchanged chunks stable so edits only replace the
 * chunks that actually changed.
 */
export function chunkBytes(bytes: Uint8Array): Uint8Array[] {
  if (bytes.byteLength <= SINGLE_BLOB_MAX) return [bytes];
  const chunks: Uint8Array[] = [];
  let start = 0;
  let hash = 0;

  for (let index = 0; index < bytes.length; index += 1) {
    hash = (((hash << 1) + hash + bytes[index]) >>> 0) >>> 0;
    const size = index - start + 1;
    const boundary =
      size >= CHUNK_MIN && (hash & CHUNK_MASK) === 0;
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

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const plainHash = await sha256Hex(chunk);
    const plainSize = chunk.byteLength;
    const reusable = previous.get(`${plainHash}:${plainSize}`);
    if (reusable) {
      refs.push({ ...reusable, plainHash, plainSize });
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
): Promise<ParsedDocumentContent> {
  const parsed = parseWithKnownBody(raw);
  if (parsed.kind !== "rich" || !parsed.bodyManifest || parsed.doc) return parsed;

  const parts = await Promise.all(
    parsed.bodyManifest.chunks.map((chunk) => fetchEncryptedBytes(chunk)),
  );
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const body = new Uint8Array(total);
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
