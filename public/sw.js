// Streams large encrypted attachments (videos) into <video> elements a slice
// at a time, ported from Formstr Drive's public/sw.js (media part only).
//
// It never sees a key and never talks to a server. The page opens a session
// and answers "plaintext bytes [start, end]" requests itself:
//   page -> sw:  { type: "media-start", id, size, mimeType }  + MessagePort
//   sw -> page:  { type: "media-ready" }
//   <video src="/__stream_media__/<id>"> issues Range GETs, and for each:
//   sw -> page:  { type: "range", reqId, start, end }
//   page -> sw:  { type: "range-data", reqId, buffer } | { type: "range-error", reqId, message }
//   page -> sw:  { type: "media-end" }
// Every other request passes through untouched.

const mediaSessions = new Map();

// An open-ended first request (bytes=0-) would otherwise mean decrypting the
// whole file at once; answering with less is legal and the element asks again.
const MAX_MEDIA_RANGE_BYTES = 4 * 1024 * 1024;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "media-start") return;
  const port = event.ports && event.ports[0];
  if (!port) return;

  const { id, size, mimeType } = data;
  const pendingRequests = new Map();
  let reqCounter = 0;

  port.onmessage = (portEvent) => {
    const msg = portEvent.data;
    if (msg && msg.type === "media-end") {
      for (const waiter of pendingRequests.values()) waiter.reject(new Error("Preview closed"));
      mediaSessions.delete(id);
      return;
    }
    const waiter = msg && pendingRequests.get(msg.reqId);
    if (!waiter) return;
    pendingRequests.delete(msg.reqId);
    if (msg.type === "range-data") waiter.resolve(new Uint8Array(msg.buffer));
    else if (msg.type === "range-error") waiter.reject(new Error(msg.message || "Range read failed"));
  };
  port.start();

  mediaSessions.set(id, { port, size, mimeType, pendingRequests, nextReqId: () => ++reqCounter });
  port.postMessage({ type: "media-ready" });
});

function requestMediaRange(session, start, end) {
  return new Promise((resolve, reject) => {
    const reqId = session.nextReqId();
    session.pendingRequests.set(reqId, { resolve, reject });
    session.port.postMessage({ type: "range", reqId, start, end });
    setTimeout(() => {
      if (session.pendingRequests.delete(reqId)) reject(new Error("Timed out decrypting this range"));
    }, 30000);
  });
}

function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (startStr === "" && endStr === "") return null;
  let start;
  let end;
  if (startStr === "") {
    start = Math.max(0, size - parseInt(endStr, 10));
    end = size - 1;
  } else {
    start = parseInt(startStr, 10);
    end = endStr === "" ? size - 1 : Math.min(parseInt(endStr, 10), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end) return null;
  return { start, end };
}

async function handleMediaFetch(session, request) {
  const { size, mimeType } = session;
  const range = request.headers.get("Range");
  const requested = parseRange(range, size) || { start: 0, end: size - 1 };
  const cappedEnd = Math.min(requested.end, requested.start + MAX_MEDIA_RANGE_BYTES - 1);

  let bytes;
  try {
    bytes = await requestMediaRange(session, requested.start, cappedEnd);
  } catch (e) {
    return new Response((e && e.message) || "Range read failed", { status: 500 });
  }

  const headers = { "Content-Type": mimeType || "application/octet-stream", "Accept-Ranges": "bytes" };
  if (range || cappedEnd < size - 1) {
    headers["Content-Range"] = `bytes ${requested.start}-${cappedEnd}/${size}`;
    headers["Content-Length"] = String(cappedEnd - requested.start + 1);
    return new Response(bytes, { status: 206, headers });
  }
  headers["Content-Length"] = String(size);
  return new Response(bytes, { status: 200, headers });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  const match = url.pathname.match(/^\/__stream_media__\/(.+)$/);
  if (!match) return;
  const session = mediaSessions.get(decodeURIComponent(match[1]));
  if (!session) {
    event.respondWith(new Response("Not found", { status: 404 }));
    return;
  }
  event.respondWith(handleMediaFetch(session, event.request));
});
