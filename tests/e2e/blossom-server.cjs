/**
 * Minimal in-memory Blossom server for e2e tests.
 *
 * Behaves like a real server where the app depends on it: blobs are stored
 * by their sha256 (BUD-01 GET/HEAD, BUD-02 PUT /upload), and a DELETE is
 * allowed only for a key that uploaded the blob, as named by the request's
 * kind 24242 authorization (its signature isn't checked; the app signs real
 * events). /stats lets specs assert that binaries left the Nostr event.
 */
const http = require("http");
const { createHash } = require("crypto");

const PORT = Number(process.env.BLOSSOM_PORT || 7450);
const BASE = `http://localhost:${PORT}`;
const blobs = new Map();
// sha256 -> pubkeys that uploaded it (BUD-02: each owner deletes its own claim).
const owners = new Map();
// Fault injection for stress tests (POST /control, reset by /clear) and a
// request log (GET /log) so specs can see what the app asked for.
// rateLimit: the next N requests to blobs answer 429 with Retry-After.
const defaultControl = () => ({
  getDelayMs: 0,
  getStatus: 0,
  uploadDelayMs: 0,
  rateLimit: 0,
  retryAfterSeconds: 1,
});
let control = defaultControl();
let log = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Range");
  res.setHeader("Access-Control-Expose-Headers", "Retry-After, X-Reason");
}

/** The kind 24242 event of an `Authorization: Nostr <base64>` header. */
function authEvent(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Nostr ")) return null;
  try {
    return JSON.parse(Buffer.from(header.slice(6), "base64").toString());
  } catch {
    return null;
  }
}

function sendJson(res, status, value) {
  cors(res);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", BASE);
  const internal =
    ["/health", "/stats", "/clear", "/control", "/log"].includes(url.pathname) ||
    url.pathname.startsWith("/drop/");
  if (!internal && req.method !== "OPTIONS") {
    const entry = { method: req.method, path: url.pathname, at: Date.now(), status: 0 };
    log.push(entry);
    res.on("finish", () => {
      entry.status = res.statusCode;
    });
    if (control.rateLimit > 0) {
      control.rateLimit -= 1;
      cors(res);
      res.writeHead(429, { "Retry-After": String(control.retryAfterSeconds) });
      res.end("rate limited");
      return;
    }
  }

  if (req.method === "POST" && url.pathname === "/control") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    control = { ...control, ...JSON.parse(Buffer.concat(chunks).toString() || "{}") };
    sendJson(res, 200, control);
    return;
  }

  // Remove a blob as if another client had deleted it (test only).
  if (req.method === "POST" && url.pathname.startsWith("/drop/")) {
    const sha256 = url.pathname.slice("/drop/".length);
    blobs.delete(sha256);
    owners.delete(sha256);
    sendJson(res, 200, { dropped: sha256 });
    return;
  }

  if (req.method === "GET" && url.pathname === "/log") {
    sendJson(res, 200, log);
    return;
  }

  if (req.method === "OPTIONS") {
    cors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }

  if (req.method === "GET" && url.pathname === "/stats") {
    sendJson(res, 200, {
      count: blobs.size,
      hashes: Array.from(blobs.keys()),
      bytes: Array.from(blobs.values()).reduce((sum, value) => sum + value.length, 0),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/clear") {
    blobs.clear();
    owners.clear();
    control = defaultControl();
    log = [];
    sendJson(res, 200, { cleared: true });
    return;
  }

  if (req.method === "PUT" && url.pathname === "/upload") {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      if (control.uploadDelayMs) await delay(control.uploadDelayMs);
      const body = Buffer.concat(chunks);
      const sha256 = createHash("sha256").update(body).digest("hex");
      blobs.set(sha256, body);
      const pubkey = authEvent(req)?.pubkey;
      if (!owners.has(sha256)) owners.set(sha256, new Set());
      if (pubkey) owners.get(sha256).add(pubkey);
      sendJson(res, 200, { url: `${BASE}/${sha256}`, sha256, size: body.length });
    });
    return;
  }

  if (req.method === "HEAD" && url.pathname !== "/" && url.pathname !== "/upload") {
    cors(res);
    const body = blobs.get(url.pathname.slice(1));
    res.writeHead(body ? 200 : 404, body ? { "content-length": String(body.length) } : {});
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname !== "/") {
    if (control.getDelayMs) await delay(control.getDelayMs);
    if (control.getStatus) {
      cors(res);
      res.writeHead(control.getStatus);
      res.end();
      return;
    }
    const id = url.pathname.slice(1);
    const body = blobs.get(id);
    if (!body) {
      cors(res);
      res.writeHead(404);
      res.end();
      return;
    }
    cors(res);
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
    });
    res.end(body);
    return;
  }

  if (req.method === "DELETE" && url.pathname !== "/") {
    const sha256 = url.pathname.slice(1);
    const auth = authEvent(req);
    const tags = auth?.tags ?? [];
    const allowed =
      auth?.kind === 24242 &&
      tags.some((t) => t[0] === "t" && t[1] === "delete") &&
      tags.some((t) => t[0] === "x" && t[1] === sha256);
    cors(res);
    if (!blobs.has(sha256)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const claim = owners.get(sha256);
    if (!allowed || !claim?.has(auth.pubkey)) {
      res.writeHead(401, { "X-Reason": "not the uploader" });
      res.end();
      return;
    }
    claim.delete(auth.pubkey);
    if (claim.size === 0) {
      blobs.delete(sha256);
      owners.delete(sha256);
    }
    res.writeHead(200);
    res.end("deleted");
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`[e2e-blossom] listening on ${BASE}`);
});
