import { decryptFile } from "../utils/fileEncryption";
import { bytesToBase64 } from "./base64";
import { blossomFetch } from "../blossom/request";

/**
 * A reference to a Blossom blob. The blob itself is AES-GCM encrypted; the
 * decryption key/nonce live in the NIP-44-encrypted document envelope, never in
 * the Blossom URL.
 */
export interface EncryptedBlobRef {
  src: string;
  decryptionKey: string;
  decryptionNonce: string;
  /** SHA-256 of the encrypted bytes, when known. */
  x?: string;
  mimeType?: string;
  size?: number;
  filename?: string;
}

/**
 * Encrypt bytes with the same format as user-uploaded attachments, upload them
 * to Blossom, and return the reference that belongs in the document JSON.
 *
 * Imports are dynamic so the pure OOXML adapter can still be used from Node
 * scripts without loading the browser signer stack.
 */
export async function uploadEncryptedBytes(
  servers: string[],
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
  authSecret?: Uint8Array,
): Promise<EncryptedBlobRef> {
  if (servers.length === 0) {
    throw new Error("No Blossom server configured");
  }
  const [{ encryptFile }, { uploadToBlossom }] = await Promise.all([
    import("../utils/fileEncryption"),
    import("../blossom/client"),
  ]);
  const file = new File([bytes as unknown as BlobPart], filename, {
    type: mimeType || "application/octet-stream",
  });
  const { encryptedData, decryptionKey, decryptionNonce, x } =
    await encryptFile(file);
  const src = await uploadToBlossom(servers, encryptedData, x, authSecret);
  return {
    src,
    decryptionKey,
    decryptionNonce,
    x,
    mimeType: mimeType || "application/octet-stream",
    size: bytes.byteLength,
    filename,
  };
}

export interface EncryptedPart {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}

/**
 * Encrypt several parts and upload them together: one signed authorization
 * covers them all, so a save costs at most one signer prompt however many
 * chunks it has. Returns a reference per part, in order.
 */
export async function uploadEncryptedMany(
  servers: string[],
  parts: EncryptedPart[],
  authSecret?: Uint8Array,
): Promise<EncryptedBlobRef[]> {
  if (parts.length === 0) return [];
  if (servers.length === 0) {
    throw new Error("No Blossom server configured");
  }
  const [{ encryptFile }, { uploadManyToBlossom }] = await Promise.all([
    import("../utils/fileEncryption"),
    import("../blossom/client"),
  ]);
  const encrypted = [];
  for (const part of parts) {
    const mimeType = part.mimeType || "application/octet-stream";
    const file = new File([part.bytes as unknown as BlobPart], part.filename, { type: mimeType });
    encrypted.push({ ...(await encryptFile(file)), part, mimeType });
  }
  const urls = await uploadManyToBlossom(
    servers,
    encrypted.map((e) => ({ data: e.encryptedData, x: e.x })),
    authSecret,
  );
  return encrypted.map((e, index) => ({
    src: urls[index],
    decryptionKey: e.decryptionKey,
    decryptionNonce: e.decryptionNonce,
    x: e.x,
    mimeType: e.mimeType,
    size: e.part.bytes.byteLength,
    filename: e.part.filename,
  }));
}

/** A blob couldn't be downloaded; `status` is the server's answer, if any. */
export class BlobDownloadError extends Error {
  readonly status?: number;
  constructor(status?: number) {
    super(status === undefined ? "Couldn't reach the storage server" : `HTTP ${status}`);
    this.name = "BlobDownloadError";
    this.status = status;
  }

  /** The server answered that it doesn't have the blob. */
  get missing(): boolean {
    return this.status === 404 || this.status === 410;
  }
}

/**
 * The encrypted bytes of a blob: from its own URL, else (when its hash is
 * known) from any server the user lists, since Blossom addresses blobs by hash.
 */
async function downloadBlob(ref: EncryptedBlobRef): Promise<ArrayBuffer> {
  let firstError: BlobDownloadError;
  try {
    const response = await blossomFetch(ref.src);
    if (response.ok) return await response.arrayBuffer();
    firstError = new BlobDownloadError(response.status);
  } catch {
    firstError = new BlobDownloadError();
  }
  if (ref.x) {
    const { knownServers } = await import("../blossom/servers");
    let origin = "";
    try {
      origin = new URL(ref.src).origin;
    } catch {
      // not a URL
    }
    for (const server of knownServers()) {
      if (server === origin) continue;
      try {
        const response = await blossomFetch(`${server}/${ref.x}`);
        if (!response.ok) continue;
        const data = await response.arrayBuffer();
        const { sha256Hex } = await import("../utils/fileEncryption");
        if ((await sha256Hex(data)) === ref.x) return data;
      } catch {
        // try the next server
      }
    }
  }
  throw firstError;
}

/** Fetch and decrypt a Blossom blob into its original bytes. */
export async function fetchEncryptedBytes(
  ref: EncryptedBlobRef,
): Promise<Uint8Array> {
  if (!ref.src || !ref.decryptionKey || !ref.decryptionNonce) {
    throw new Error("Encrypted blob reference is incomplete");
  }
  const encryptedData = await downloadBlob(ref);
  const decrypted = await decryptFile(
    encryptedData,
    ref.decryptionKey,
    ref.decryptionNonce,
  );
  return new Uint8Array(decrypted);
}

/** Fetch and decrypt a Blossom blob as base64 (used for the DOCX package). */
export async function fetchEncryptedBase64(
  ref: EncryptedBlobRef,
): Promise<string> {
  return bytesToBase64(await fetchEncryptedBytes(ref));
}
