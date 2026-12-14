/**
 * Seekable playback of a segmented encrypted attachment through public/sw.js:
 * the <video> element asks the service worker for byte ranges, the worker
 * asks this page, and the page fetches and decrypts only those segments.
 * The key stays in the page. Ported from Formstr Drive's swMediaStream.ts.
 */
import { readPlaintextRange, type SegmentedMeta } from "./segmentedFile";

export interface MediaSession {
  /** Use as <video src>. */
  url: string;
  release: () => void;
}

/** Matches MAX_MEDIA_RANGE_BYTES in public/sw.js. */
const READ_AHEAD_BYTES = 4 * 1024 * 1024;

let registration: Promise<ServiceWorkerRegistration | null> | null = null;

/** Register the streaming worker once; null where service workers aren't available. */
export function registerMediaWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!registration) {
    registration =
      "serviceWorker" in navigator && window.isSecureContext
        ? navigator.serviceWorker.register("/sw.js").catch((err) => {
            console.warn("Media service worker unavailable:", err);
            return null;
          })
        : Promise.resolve(null);
  }
  return registration;
}

async function controller(): Promise<ServiceWorker> {
  const reg = await registerMediaWorker();
  if (!reg) throw new Error("Service workers are unavailable");
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error("Service worker not ready")), 3000)),
  ]);
  const existing = navigator.serviceWorker.controller;
  if (existing) return existing;
  return new Promise<ServiceWorker>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Service worker isn't controlling this page yet")), 5000);
    const onChange = () => {
      const c = navigator.serviceWorker.controller;
      if (!c) return;
      clearTimeout(timeout);
      navigator.serviceWorker.removeEventListener("controllerchange", onChange);
      resolve(c);
    };
    navigator.serviceWorker.addEventListener("controllerchange", onChange);
  });
}

export async function openMediaSession(
  src: string,
  secretHex: string,
  meta: SegmentedMeta,
  mimeType: string,
): Promise<MediaSession> {
  const worker = await controller();
  const id = crypto.randomUUID();
  const channel = new MessageChannel();
  const port = channel.port1;

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      port.postMessage({ type: "media-end" });
    } catch {
      // the worker may be gone already
    }
    port.onmessage = null;
    port.close();
  };

  // Overlap the next slice's download with playback of the current one.
  let ahead: { start: number; end: number; promise: Promise<Uint8Array> } | null = null;
  let lastServedEnd = -1;
  const read = (start: number, end: number) => readPlaintextRange(src, secretHex, meta, start, end);
  const prefetchFrom = (start: number) => {
    if (released || start >= meta.size) {
      ahead = null;
      return;
    }
    const end = Math.min(start + READ_AHEAD_BYTES - 1, meta.size - 1);
    const entry = { start, end, promise: read(start, end) };
    ahead = entry;
    entry.promise.catch(() => {
      if (ahead === entry) ahead = null;
    });
  };

  port.onmessage = (event) => {
    const msg = event.data;
    if (!msg || msg.type !== "range") return;
    void (async () => {
      try {
        let bytes: Uint8Array;
        const hit = ahead && ahead.start === msg.start && ahead.end >= msg.end ? ahead : null;
        if (hit) {
          try {
            bytes = (await hit.promise).subarray(0, msg.end - msg.start + 1);
          } catch {
            bytes = await read(msg.start, msg.end);
          }
        } else {
          bytes = await read(msg.start, msg.end);
        }
        const sequential = msg.start === lastServedEnd + 1;
        lastServedEnd = msg.end;
        if (sequential) prefetchFrom(msg.end + 1);
        else ahead = null;
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        port.postMessage({ type: "range-data", reqId: msg.reqId, buffer }, [buffer]);
      } catch (e) {
        port.postMessage({
          type: "range-error",
          reqId: msg.reqId,
          message: e instanceof Error ? e.message : "Couldn't decrypt this part of the file",
        });
      }
    })();
  };

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out starting playback")), 10000);
    const onReady = (event: MessageEvent) => {
      if (event.data?.type !== "media-ready") return;
      clearTimeout(timeout);
      port.removeEventListener("message", onReady);
      resolve();
    };
    port.addEventListener("message", onReady);
    port.start();
    worker.postMessage({ type: "media-start", id, size: meta.size, mimeType }, [channel.port2]);
  });

  return { url: `/__stream_media__/${encodeURIComponent(id)}`, release };
}
