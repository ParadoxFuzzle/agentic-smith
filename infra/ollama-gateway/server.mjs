/**
 * Authenticated, queued gateway for a loopback Ollama server.
 *
 * Ollama has no authentication and exposes model management (pull, create,
 * delete, push) alongside inference. This gateway:
 *   - only proxies the OpenAI-compatible /v1 API, so model management stays local
 *   - requires a per-user bearer token, stored only as a SHA-256 hash
 *   - queues requests behind a small concurrency limit instead of refusing them
 *   - starts an SSE response with keepalives before an upstream reply, so a
 *     queued or slow generation does not hit Cloudflare's 100-second 524 limit
 *
 * Token management (writes only hashes, prints the token once):
 *   node server.mjs tokens add <name>
 *   node server.mjs tokens list
 *   node server.mjs tokens remove <name>
 *
 * Environment:
 *   OLLAMA_GATEWAY_TOKENS_FILE      default ~/.config/agentic-smith/ollama-tokens.json
 *   OLLAMA_GATEWAY_TOKEN            optional legacy shared token, still accepted
 *   OLLAMA_GATEWAY_PORT             default 11435
 *   OLLAMA_GATEWAY_HOST             default 127.0.0.1
 *   OLLAMA_GATEWAY_UPSTREAM         default http://127.0.0.1:11434
 *   OLLAMA_GATEWAY_MAX_CONCURRENT   default 2
 *   OLLAMA_GATEWAY_QUEUE_MAX        default 32
 *   OLLAMA_GATEWAY_QUEUE_TIMEOUT_MS default 75000
 *   OLLAMA_GATEWAY_RATE_PER_MINUTE  default 240 (per token)
 *   OLLAMA_GATEWAY_MAX_BODY_BYTES   default 32 MiB
 */
import http from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const PORT = Number(process.env.OLLAMA_GATEWAY_PORT ?? 11435);
const HOST = process.env.OLLAMA_GATEWAY_HOST ?? "127.0.0.1";
const UPSTREAM = new URL(process.env.OLLAMA_GATEWAY_UPSTREAM ?? "http://127.0.0.1:11434");
const LEGACY_TOKEN = (process.env.OLLAMA_GATEWAY_TOKEN ?? "").trim();
const TOKENS_FILE =
  process.env.OLLAMA_GATEWAY_TOKENS_FILE ??
  join(homedir(), ".config", "agentic-smith", "ollama-tokens.json");
const MAX_CONCURRENT = Number(process.env.OLLAMA_GATEWAY_MAX_CONCURRENT ?? 2);
const QUEUE_MAX = Number(process.env.OLLAMA_GATEWAY_QUEUE_MAX ?? 32);
const QUEUE_TIMEOUT_MS = Number(process.env.OLLAMA_GATEWAY_QUEUE_TIMEOUT_MS ?? 75_000);
const RATE_PER_MINUTE = Number(process.env.OLLAMA_GATEWAY_RATE_PER_MINUTE ?? 240);
const MAX_BODY_BYTES = Number(process.env.OLLAMA_GATEWAY_MAX_BODY_BYTES ?? 32 * 1024 * 1024);
const HEARTBEAT_MS = 10_000;

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function readStore() {
  let raw;
  try {
    raw = readFileSync(TOKENS_FILE, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.tokens)) throw new Error(`${TOKENS_FILE} has no tokens array`);
  return parsed.tokens;
}

function writeStore(tokens) {
  mkdirSync(dirname(TOKENS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${TOKENS_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ tokens }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, TOKENS_FILE);
  chmodSync(TOKENS_FILE, 0o600);
}

function tokenCommand(argv) {
  const [action, name] = argv;
  const tokens = readStore();
  if (action === "add") {
    if (!name) {
      console.error("usage: server.mjs tokens add <name>");
      return 2;
    }
    if (tokens.some((entry) => entry.name === name)) {
      console.error(`a token named "${name}" already exists`);
      return 1;
    }
    const token = randomBytes(32).toString("hex");
    tokens.push({
      name,
      sha256: sha256(token),
      createdAt: new Date().toISOString(),
      disabled: false,
    });
    writeStore(tokens);
    console.log(`created token for ${name} (stored as a hash in ${TOKENS_FILE})`);
    console.log(token);
    return 0;
  }
  if (action === "list") {
    if (tokens.length === 0) {
      console.log("no tokens");
      return 0;
    }
    for (const entry of tokens) {
      console.log(
        `${entry.name}\tcreated ${entry.createdAt}\t${entry.disabled ? "disabled" : "active"}`,
      );
    }
    return 0;
  }
  if (action === "remove") {
    if (!name) {
      console.error("usage: server.mjs tokens remove <name>");
      return 2;
    }
    const kept = tokens.filter((entry) => entry.name !== name);
    if (kept.length === tokens.length) {
      console.error(`no token named "${name}"`);
      return 1;
    }
    writeStore(kept);
    console.log(`removed ${name}`);
    return 0;
  }
  console.error("usage: server.mjs tokens <add|list|remove> [name]");
  return 2;
}

if (process.argv[2] === "tokens") {
  let status = 1;
  try {
    status = tokenCommand(process.argv.slice(3));
  } catch (error) {
    console.error(error.message);
  }
  process.exit(status);
}

if (!LEGACY_TOKEN && readStore().length === 0) {
  console.error(
    `No credentials configured. Create one with "node server.mjs tokens add <name>" or set OLLAMA_GATEWAY_TOKEN.`,
  );
  process.exit(1);
}

function authenticate(header) {
  const match = /^Bearer[ \t]+(.+)$/i.exec(header ?? "");
  if (!match) return undefined;
  const presented = match[1].trim();
  if (
    LEGACY_TOKEN &&
    presented.length === LEGACY_TOKEN.length &&
    timingSafeEqual(Buffer.from(presented), Buffer.from(LEGACY_TOKEN))
  ) {
    return "legacy";
  }
  const digest = Buffer.from(sha256(presented));
  let tokens;
  try {
    tokens = readStore();
  } catch (error) {
    console.error(`cannot read token store: ${error.message}`);
    return undefined;
  }
  for (const entry of tokens) {
    if (entry.disabled) continue;
    const stored = Buffer.from(String(entry.sha256 ?? ""));
    if (stored.length === digest.length && timingSafeEqual(stored, digest)) {
      return entry.name;
    }
  }
  return undefined;
}

const windows = new Map();

function rateLimited(name) {
  const now = Date.now();
  const window = windows.get(name);
  if (!window || now >= window.reset) {
    windows.set(name, { count: 1, reset: now + 60_000 });
    if (windows.size > 10_000) {
      for (const [key, entry] of windows) if (now >= entry.reset) windows.delete(key);
    }
    return false;
  }
  window.count += 1;
  return window.count > RATE_PER_MINUTE;
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error("Request body is too large.");
        error.status = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function requestsStream(contentType, body) {
  if (!/json/i.test(contentType ?? "")) return false;
  try {
    return JSON.parse(body.toString("utf8")).stream === true;
  } catch {
    return false;
  }
}

/** FIFO admission with a bounded wait. One slot is one concurrent generation. */
const pending = [];
let running = 0;

function admit(job) {
  if (running < MAX_CONCURRENT) {
    running += 1;
    job.start();
    return true;
  }
  if (pending.length >= QUEUE_MAX) return false;
  pending.push(job);
  job.timer = setTimeout(() => {
    const index = pending.indexOf(job);
    if (index !== -1) pending.splice(index, 1);
    job.expire();
  }, QUEUE_TIMEOUT_MS);
  return true;
}

function releaseSlot() {
  running = Math.max(0, running - 1);
  const next = pending.shift();
  if (!next) return;
  clearTimeout(next.timer);
  running += 1;
  next.start();
}

const RESPONSE_HEADERS = ["content-type", "content-length", "content-encoding"];

const server = http.createServer(async (req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  if (path !== "/v1" && !path.startsWith("/v1/")) {
    return sendJson(res, 404, {
      error: "not_found",
      message: "Only the OpenAI-compatible /v1 API is exposed.",
    });
  }
  if (req.method !== "GET" && req.method !== "POST") {
    return sendJson(res, 405, { error: "method_not_allowed" });
  }

  const user = authenticate(req.headers.authorization);
  if (!user) {
    res.setHeader("www-authenticate", 'Bearer realm="ollama"');
    return sendJson(res, 401, { error: "unauthorized" });
  }
  if (rateLimited(user)) {
    return sendJson(res, 429, { error: "rate_limited" }, { "retry-after": "60" });
  }

  // The tunnel is the only client, so CF-Connecting-IP is the real caller.
  const client = String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "unknown");

  let body;
  try {
    body = await readBody(req);
  } catch (error) {
    return sendJson(res, error.status ?? 400, { error: "bad_request", message: error.message });
  }

  const streaming = requestsStream(req.headers["content-type"], body);
  const queuedAt = Date.now();
  let headersSent = false;
  let heartbeat;
  let acquired = false;
  let finished = false;
  let waitMs = 0;

  const beginStream = () => {
    if (!streaming || headersSent) return;
    headersSent = true;
    waitMs = Date.now() - queuedAt;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(": queued\n\n");
    heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(": ping\n\n");
    }, HEARTBEAT_MS);
  };

  const done = (status) => {
    if (finished) return;
    finished = true;
    clearInterval(heartbeat);
    if (acquired) releaseSlot();
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        user,
        client,
        method: req.method,
        path,
        stream: streaming,
        status,
        waitMs,
        ms: Date.now() - queuedAt,
      }),
    );
  };

  const job = {
    start() {
      acquired = true;
      waitMs = Date.now() - queuedAt;
      clearInterval(heartbeat);
      const headers = { host: UPSTREAM.host };
      if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
      if (req.headers.accept) headers.accept = req.headers.accept;

      const proxyReq = http.request({
        protocol: UPSTREAM.protocol,
        hostname: UPSTREAM.hostname,
        port: UPSTREAM.port || (UPSTREAM.protocol === "https:" ? 443 : 80),
        path: req.url,
        method: req.method,
        headers,
      });
      proxyReq.setTimeout(0);

      proxyReq.on("response", (proxyRes) => {
        clearInterval(heartbeat);
        const status = proxyRes.statusCode ?? 502;
        if (streaming) {
          if (!headersSent) beginStream();
          if (status >= 400 || !res.headersSent) {
            res.write(
              `data: ${JSON.stringify({ error: "upstream_error", status })}\n\n`,
            );
            res.write("data: [DONE]\n\n");
            res.end();
            proxyRes.resume();
            done(status);
            return;
          }
          proxyRes.pipe(res);
          proxyRes.on("end", () => done(status));
          proxyRes.on("error", (error) => {
            res.destroy(error);
            done(502);
          });
          return;
        }
        const out = {};
        for (const name of RESPONSE_HEADERS) {
          if (proxyRes.headers[name] !== undefined) out[name] = proxyRes.headers[name];
        }
        out["cache-control"] = "no-store";
        out["x-content-type-options"] = "nosniff";
        res.writeHead(status, out);
        proxyRes.pipe(res);
        proxyRes.on("end", () => done(status));
        proxyRes.on("error", (error) => {
          res.destroy(error);
          done(502);
        });
      });

      proxyReq.on("error", (error) => {
        if (streaming) {
          if (!headersSent) beginStream();
          if (!res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({ error: "upstream_unavailable", message: error.message })}\n\n`,
            );
            res.write("data: [DONE]\n\n");
            res.end();
          }
        } else {
          sendJson(res, 502, { error: "upstream_unavailable", message: error.message });
        }
        done(502);
      });

      res.on("close", () => {
        if (!res.writableEnded) proxyReq.destroy();
        done(res.statusCode ?? 0);
      });

      proxyReq.end(body);
    },
    expire() {
      if (streaming) {
        if (!headersSent) beginStream();
        if (!res.writableEnded) {
          res.write(
            `data: ${JSON.stringify({ error: "queue_timeout", message: "The model queue is busy. Retry shortly." })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
        }
      } else {
        sendJson(
          res,
          503,
          { error: "queue_timeout", message: "The model queue is busy. Retry shortly." },
          { "retry-after": "15" },
        );
      }
      done(503);
    },
  };

  if (!admit(job)) {
    return sendJson(
      res,
      503,
      { error: "queue_full", message: "The model queue is full. Retry shortly." },
      { "retry-after": "30" },
    );
  }
  // A streaming client gets headers immediately, so waiting never looks like a
  // stalled origin to Cloudflare even when the request sits in the queue.
  beginStream();
});

server.requestTimeout = 0;
server.headersTimeout = 60_000;
server.keepAliveTimeout = 65_000;
server.timeout = 0;

server.listen(PORT, HOST, () => {
  console.log(
    `ollama gateway listening on http://${HOST}:${PORT} -> ${UPSTREAM.origin}/v1 ` +
      `(concurrency ${MAX_CONCURRENT}, queue ${QUEUE_MAX}, timeout ${QUEUE_TIMEOUT_MS}ms)`,
  );
});
