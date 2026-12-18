/**
 * Minimal in-memory Blossom server for e2e tests.
 *
 * Stores encrypted blobs by opaque id, supports BUD-02 upload, BUD-01 GET and
 * best-effort DELETE, and exposes /stats so specs can assert that binaries
 * actually left the Nostr event. No auth verification — the app signs real
 * BUD-02 events, but this server only needs to store the bytes.
 */
const http = require("http");
const { randomUUID } = require("crypto");

const PORT = Number(process.env.BLOSSOM_PORT || 7450);
const BASE = `http://localhost:${PORT}`;
const blobs = new Map();
// Fault injection for stress tests (POST /control, reset by /clear) and a
// request log (GET /log) so specs can see what the app asked for.
const defaultControl = () => ({ getDelayMs: 0, getStatus: 0, uploadDelayMs: 0 });
let control = defaultControl();
let log = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
}

function sendJson(res, status, value) {
  cors(res);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", BASE);
  const internal = ["/health", "/stats", "/clear", "/control", "/log"].includes(url.pathname);
  if (!internal && req.method !== "OPTIONS") {
    log.push({ method: req.method, path: url.pathname, at: Date.now() });
  }

  if (req.method === "POST" && url.pathname === "/control") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    control = { ...control, ...JSON.parse(Buffer.concat(chunks).toString() || "{}") };
    sendJson(res, 200, control);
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
      bytes: Array.from(blobs.values()).reduce((sum, value) => sum + value.length, 0),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/clear") {
    blobs.clear();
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
      const id = randomUUID();
      blobs.set(id, body);
      sendJson(res, 200, { url: `${BASE}/${id}`, size: body.length });
    });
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
    blobs.delete(url.pathname.slice(1));
    cors(res);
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
