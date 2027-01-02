/**
 * Front for a static-shell slot: one port that serves the console UI from `next dev static-shell` (internal port, HMR websocket included)
 * and sends the hub's API paths (/v1, /healthz) to the hub, adding the slot's token only when the browser sent no Authorization of its own.
 * Node builtins only. The token is read from the argument and goes nowhere but the upstream header. An https hub is asked under its own Host: TLS takes the certificate name from it.
 * The port is bound on loopback: a request (upgrades too) under another Host name, or from another page, gets 403 first.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream";

const API = /^\/(v1|healthz)(\/|\?|$)/;
export const isApiPath = (url) => API.test(url);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * The rule of localRequestRefusal (packages/client/src/runtime/local-request.ts) for a loopback bind. Repeated here because the
 * preview also runs this file as a bare copy, where no package can be imported. Added here: a link on any page may open the console.
 */
const LOCAL = "(localhost|127\\.0\\.0\\.1|\\[::1\\])(:\\d+)?";
const LOCAL_HOST = new RegExp(`^${LOCAL}$`, "i");
const opensPage = ({ method, url, headers }) =>
  method === "GET" && headers["sec-fetch-mode"] === "navigate" && headers["sec-fetch-dest"] === "document" && !isApiPath(url ?? "/");
const isLocal = (req) => {
  const { host = "", origin, "sec-fetch-site": site } = req.headers;
  if (!LOCAL_HOST.test(host)) return false;
  if (site !== undefined) return site === "same-origin" || site === "none" || opensPage(req);
  return origin === undefined || origin.toLowerCase().replace(/^https?:\/\//, "") === host.toLowerCase();
};
const REFUSAL = JSON.stringify({ error: { code: "forbidden", message: "this server only answers its own names and pages" } });

/** Serve a file of the static export (index.html for a directory or an unknown navigation path). False when it cannot answer. */
function serveStatic(dir, req, res) {
  const rel = decodeURIComponent((req.url ?? "/").split(/[?#]/)[0]);
  const root = path.resolve(dir);
  let file = path.resolve(root, `.${rel}`);
  if (file !== root && !file.startsWith(root + path.sep)) return false;
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  } catch {
    if (path.extname(rel)) return false;
    file = path.join(root, "index.html");
  }
  if (!fs.existsSync(file)) return false;
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
  return true;
}

/** → http.Server (not listening). `ui` = {host, port} of next dev, or `staticDir` = a built export served from disk; `hub` = {url, token?}. */
export function createSlotProxy({ ui, staticDir, hub, onRequest, debug }) {
  const hubUrl = new URL(hub.url);
  const secure = hubUrl.protocol === "https:";
  const target = (url) => (isApiPath(url) ? { host: hubUrl.hostname, port: Number(hubUrl.port) || (secure ? 443 : 80) } : ui);
  const client = (url) => (secure && isApiPath(url) ? https : http);
  const server = http.createServer((req, res) => {
    if (!isLocal(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(REFUSAL);
      return;
    }
    if (debug && req.url?.startsWith("/__debug/")) {
      debug.handle(req, res);
      return;
    }
    onRequest?.();
    const api = isApiPath(req.url ?? "/");
    if (!api && staticDir) {
      if (!serveStatic(staticDir, req, res)) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      }
      return;
    }
    const headers = { ...req.headers };
    if (api) {
      headers.host = hubUrl.host;
      if (hub.token && !headers.authorization) headers.authorization = `Bearer ${hub.token}`;
    }
    // No upstream keep-alive reuse: wolfd answered reused sockets with a bare 400 (connection: close).
    const up = client(req.url ?? "/").request({ ...target(req.url ?? "/"), path: req.url, method: req.method, headers, agent: false }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      pipeline(r, res, () => {});
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("slot upstream unavailable");
    });
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  server.on("upgrade", (req, socket, head) => {
    if (!isLocal(req)) {
      socket.on("error", () => {});
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${REFUSAL.length}\r\n\r\n${REFUSAL}`);
      return;
    }
    onRequest?.();
    const url = req.url ?? "/";
    const headers = secure && isApiPath(url) ? { ...req.headers, host: hubUrl.host } : req.headers;
    const up = client(url).request({ ...target(url), path: url, method: req.method, headers });
    up.on("upgrade", (r, s, h) => {
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\r\n")}\r\n\r\n`,
      );
      if (h.length) socket.write(h);
      s.pipe(socket).pipe(s);
      s.on("error", () => socket.destroy());
      socket.on("error", () => s.destroy());
    });
    up.on("error", () => socket.destroy());
    up.end(head);
  });
  return server;
}
