/**
 * Attachments in Formstr Drive's NIP-FS "single blob" format, so a big file
 * (a video) can be read a slice at a time instead of downloaded and decrypted
 * whole before anything shows.
 *
 * The file is cut into 64 KB segments. Each is sealed with AES-256-GCM under
 * the NIP-44 self conversation key of a random per-file secret, with a
 * positional nonce (11-byte big-endian index, then 0x01 on the file's last
 * segment). The sealed segments (ciphertext || 16-byte tag) are joined into
 * one Blossom blob, so plaintext byte N sits at a known ciphertext offset and
 * any range can be fetched with an HTTP Range request and decrypted alone.
 * Byte-compatible with @formstr/drive-sdk and Formstr Drive.
 *
 * In the page, such a file keeps the existing attachment fields:
 *   decryptionKey   = the per-file secret (hex)
 *   decryptionNonce = "nipfs-v1:<chunkSize>:<size>"
 * so every path that copies, exports or serializes attachments keeps working,
 * and decryptFile() tells the two formats apart by the nonce.
 */
import { getPublicKey, nip44 } from "nostr-tools";
import { bytesToHex, hexToBytes } from "nostr-tools/utils";
import { blossomFetch } from "../blossom/request";

export const SEGMENT_SIZE = 64 * 1024;
const TAG_BYTES = 16;
const PREFIX = "nipfs-v1:";
/** Segments sealed or opened at once. */
const PARALLEL_SEGMENTS = 64;
/** Plaintext read from the File per step while encrypting. */
const READ_BATCH_BYTES = 4 * 1024 * 1024;

export interface SegmentedMeta {
  chunkSize: number;
  size: number;
}

export function segmentedNonce(meta: SegmentedMeta): string {
  return `${PREFIX}${meta.chunkSize}:${meta.size}`;
}

/** The segment layout a decryptionNonce describes, or null for the old one-shot format. */
export function parseSegmentedNonce(nonce: string | null | undefined): SegmentedMeta | null {
  if (!nonce || !nonce.startsWith(PREFIX)) return null;
  const [chunk, size] = nonce.slice(PREFIX.length).split(":").map(Number);
  if (!Number.isSafeInteger(chunk) || chunk <= 0 || !Number.isSafeInteger(size) || size < 0) return null;
  return { chunkSize: chunk, size };
}

export function segmentCount(meta: SegmentedMeta): number {
  return Math.max(1, Math.ceil(meta.size / meta.chunkSize));
}

function nonceFor(index: number, isLast: boolean): Uint8Array {
  const nonce = new Uint8Array(12);
  let value = BigInt(index);
  for (let offset = 10; offset >= 0; offset -= 1) {
    nonce[offset] = Number(value & 0xffn);
    value >>= 8n;
  }
  nonce[11] = isLast ? 1 : 0;
  return nonce;
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** The AES key for a file secret, imported once per secret. */
function aesKeyFor(secretHex: string): Promise<CryptoKey> {
  let key = keyCache.get(secretHex);
  if (!key) {
    const secret = hexToBytes(secretHex);
    const raw = nip44.v2.utils.getConversationKey(secret, getPublicKey(secret));
    key = crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
    keyCache.set(secretHex, key);
    if (keyCache.size > 64) keyCache.delete(keyCache.keys().next().value as string);
  }
  return key;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource)));
}

/** Encrypt a file into one segmented blob. Same result shape as encryptFile(). */
export async function encryptFileSegmented(file: Blob): Promise<{
  encryptedData: Uint8Array;
  decryptionKey: string;
  decryptionNonce: string;
  x: string;
}> {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const secretHex = bytesToHex(secret);
  const key = await aesKeyFor(secretHex);
  const meta = { chunkSize: SEGMENT_SIZE, size: file.size };
  const total = segmentCount(meta);
  const out = new Uint8Array(file.size + total * TAG_BYTES);

  const segmentsPerRead = READ_BATCH_BYTES / SEGMENT_SIZE;
  for (let first = 0; first < total; first += segmentsPerRead) {
    const last = Math.min(total, first + segmentsPerRead);
    const plain = new Uint8Array(
      await file.slice(first * SEGMENT_SIZE, Math.min(file.size, last * SEGMENT_SIZE)).arrayBuffer(),
    );
    for (let i = first; i < last; i += PARALLEL_SEGMENTS) {
      const group = [];
      for (let j = i; j < Math.min(last, i + PARALLEL_SEGMENTS); j += 1) {
        const from = (j - first) * SEGMENT_SIZE;
        const segment = plain.subarray(from, Math.min(plain.length, from + SEGMENT_SIZE));
        group.push(
          crypto.subtle
            .encrypt({ name: "AES-GCM", iv: nonceFor(j, j === total - 1) as BufferSource }, key, segment as BufferSource)
            .then((sealed) => out.set(new Uint8Array(sealed), j * (SEGMENT_SIZE + TAG_BYTES))),
        );
      }
      await Promise.all(group);
    }
  }

  return {
    encryptedData: out,
    decryptionKey: secretHex,
    decryptionNonce: segmentedNonce(meta),
    x: await sha256Hex(out),
  };
}

/**
 * Open segments `first`..`last` (inclusive) from `cipher`, which starts at
 * segment `first`. Returns their plaintext joined.
 */
async function openSegments(
  cipher: Uint8Array,
  secretHex: string,
  meta: SegmentedMeta,
  first: number,
  last: number,
): Promise<Uint8Array> {
  const key = await aesKeyFor(secretHex);
  const total = segmentCount(meta);
  const plainStart = first * meta.chunkSize;
  const plainEnd = Math.min(meta.size, (last + 1) * meta.chunkSize);
  const out = new Uint8Array(plainEnd - plainStart);
  const frame = meta.chunkSize + TAG_BYTES;
  for (let i = first; i <= last; i += PARALLEL_SEGMENTS) {
    const group = [];
    for (let j = i; j <= Math.min(last, i + PARALLEL_SEGMENTS - 1); j += 1) {
      const from = (j - first) * frame;
      const sealed = cipher.subarray(from, Math.min(cipher.length, from + frame));
      group.push(
        crypto.subtle
          .decrypt({ name: "AES-GCM", iv: nonceFor(j, j === total - 1) as BufferSource }, key, sealed as BufferSource)
          .then((plain) => out.set(new Uint8Array(plain), (j - first) * meta.chunkSize)),
      );
    }
    await Promise.all(group);
  }
  return out;
}

/** Decrypt a whole segmented blob. */
export async function decryptSegmentedAll(
  encrypted: ArrayBuffer | Uint8Array,
  secretHex: string,
  meta: SegmentedMeta,
): Promise<Uint8Array> {
  const cipher = encrypted instanceof Uint8Array ? encrypted : new Uint8Array(encrypted);
  return openSegments(cipher, secretHex, meta, 0, segmentCount(meta) - 1);
}

/** Whole ciphertext of files whose server ignored a Range request. */
const wholeBlobs = new Map<string, Promise<Uint8Array>>();

/**
 * Plaintext bytes [start, end] (inclusive) of a segmented file at `src`,
 * fetching only the segments that cover them. Falls back to one full
 * download, kept for later reads, when the server ignores Range.
 */
export async function readPlaintextRange(
  src: string,
  secretHex: string,
  meta: SegmentedMeta,
  start: number,
  end: number,
): Promise<Uint8Array> {
  end = Math.min(end, meta.size - 1);
  if (meta.size === 0 || start > end) return new Uint8Array(0);
  const frame = meta.chunkSize + TAG_BYTES;
  const first = Math.floor(start / meta.chunkSize);
  const last = Math.floor(end / meta.chunkSize);
  const total = segmentCount(meta);
  const cipherStart = first * frame;
  const cipherEnd =
    last === total - 1 ? meta.size + total * TAG_BYTES - 1 : (last + 1) * frame - 1;

  let cipher: Uint8Array;
  const whole = wholeBlobs.get(src);
  if (whole) {
    cipher = (await whole).subarray(cipherStart, cipherEnd + 1);
  } else {
    const response = await blossomFetch(src, { headers: { Range: `bytes=${cipherStart}-${cipherEnd}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (response.status === 206) {
      cipher = new Uint8Array(await response.arrayBuffer());
    } else {
      const all = response.arrayBuffer().then((b) => new Uint8Array(b));
      wholeBlobs.set(src, all);
      if (wholeBlobs.size > 4) wholeBlobs.delete(wholeBlobs.keys().next().value as string);
      cipher = (await all).subarray(cipherStart, cipherEnd + 1);
    }
  }

  const plain = await openSegments(cipher, secretHex, meta, first, last);
  const offset = start - first * meta.chunkSize;
  return plain.subarray(offset, offset + (end - start + 1));
}
