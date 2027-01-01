/**
 * Static console hosting at `/` (decision 0064), on only with `staticDir`: files by path, `index.html` for a directory or a navigation; no listing, no leaving the root.
 */
import { createReadStream, existsSync, realpathSync, statSync, type Stats } from "node:fs";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createCompressor, negotiate, type Encoding } from "./static-compress.js";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const STATIC_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};

/** Files a browser must revalidate on every load, so a service worker or manifest update never lags the max-age. */
const NO_CACHE_NAMES = new Set(["/sw.js", "/sw-rules.js", "/manifest.webmanifest"]);

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".txt", ".map", ".svg", ".wasm"]);
const COMPRESS_MIN = 1024;
const COMPRESS_MAX = 8 * 1024 * 1024;
const CACHE_BYTES = 24 * 1024 * 1024;
/** An export written in place can be read half-copied; ctime, because copies and cache restores can keep mtime. */
const SETTLE_MS = 60_000;

const HASHED_ASSET = /^_next\/static\/(?:chunks|media)\/(?:[^/]*[.-])?(?=[a-z_~-]*\d)[0-9a-z_~-]{13}\.(?:js|css|woff2?|ttf)$/;

/** Real path, inode and ctime: releases can share size and mtime. */
const versionFrom = (file: string, s: Stats): string => `${file}\0${s.size}\0${s.mtimeMs}\0${s.ctimeMs}\0${s.ino}`;
const versionOf = async (file: string): Promise<string> => versionFrom(file, await stat(file));

function matches(ifNoneMatch: string | undefined, etag: string): boolean {
  return (ifNoneMatch ?? "").split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}

export interface StaticHost {
  /** Writes the response (file, fallback or 404) and returns true. The caller only offers it GET/HEAD paths no route owns. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean;
}

export function createStaticHost(dir: string): StaticHost {
  // No index.html must not take the hub down: 503 until it appears (checked per request; `current` may flip).
  const compressor = createCompressor(CACHE_BYTES);
  let warned = false;
  let root = dir;
  function ready(): boolean {
    try {
      if (!existsSync(path.join(dir, "index.html"))) throw new Error("no index.html");
      root = realpathSync(dir);
      warned = false;
      return true;
    } catch {
      if (!warned) {
        warned = true;
        console.warn(`hubd: HUBD_STATIC_DIR ${dir} has no index.html; the console is not installed, serving 503 at / until it is (the API is unaffected)`);
      }
      return false;
    }
  }
  function notInstalled(res: ServerResponse): void {
    const body =
      '<!doctype html><html><head><meta charset="utf-8"><title>Console not installed</title></head><body><h1>Console not installed</h1><p>The hub is running, but no console release is installed in its static directory yet.</p></body></html>';
    res.writeHead(503, {
      ...STATIC_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "Retry-After": "30",
    });
    res.end(body);
  }

  /** The file a pathname names inside root, or undefined (missing, a directory with no index, outside root). */
  function resolveFile(rel: string): string | undefined {
    let full = path.join(root, ...rel.split("/").filter(Boolean));
    try {
      if (statSync(full).isDirectory()) full = path.join(full, "index.html");
      const real = realpathSync(full);
      if (real !== root && !real.startsWith(root + path.sep)) return undefined;
      return statSync(real).isFile() ? real : undefined;
    } catch {
      return undefined;
    }
  }

  function notFound(res: ServerResponse): void {
    res.writeHead(404, { ...STATIC_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Length": 9, "Cache-Control": "no-store" });
    res.end("not found");
  }

  async function sendCompressed(
    req: IncomingMessage,
    res: ServerResponse,
    file: string,
    version: string,
    encoding: Encoding,
    headers: OutgoingHttpHeaders,
  ): Promise<void> {
    const { body, stable } = await compressor.get(file, version, versionOf, encoding);
    if (res.destroyed) return;
    if (!stable) {
      delete headers.ETag;
      headers["Cache-Control"] = "no-store";
    }
    res.writeHead(200, { ...headers, "Content-Encoding": encoding, "Content-Length": body.length });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  /** Exactly the promised bytes; a file that shrank closes the connection, or the client would wait for the rest. */
  async function sendBytes(res: ServerResponse, file: string, size: number): Promise<void> {
    const source = createReadStream(file, { end: size - 1 });
    await pipeline(source, res, { end: false });
    if (source.bytesRead === size) res.end();
    else res.destroy();
  }

  function sendFile(req: IncomingMessage, res: ServerResponse, file: string): void {
    const ext = path.extname(file).toLowerCase();
    const info = statSync(file);
    const rel = path.relative(root, file).split(path.sep).join("/");
    const version = versionFrom(file, info);
    const compressible = COMPRESSIBLE.has(ext);
    const encoding = compressible && info.size >= COMPRESS_MIN && info.size <= COMPRESS_MAX ? negotiate(req.headers["accept-encoding"]?.toString()) : undefined;
    const etag = `"${createHash("sha1").update(version).digest("base64url")}${encoding ? `-${encoding}` : ""}"`;
    const headers: OutgoingHttpHeaders = {
      ...STATIC_HEADERS,
      "Content-Type": TYPES[ext] ?? "application/octet-stream",
      "Cache-Control":
        ext === ".html" || NO_CACHE_NAMES.has(`/${rel}`)
          ? "no-cache"
          : HASHED_ASSET.test(rel) && Date.now() - info.ctimeMs >= SETTLE_MS
            ? "public, max-age=31536000, immutable"
            : "public, max-age=300",
      ETag: etag,
      ...(compressible ? { Vary: "Accept-Encoding" } : {}),
    };
    if (matches(req.headers["if-none-match"], etag)) {
      res.writeHead(304, headers);
      res.end();
    } else if (encoding) {
      sendCompressed(req, res, file, version, encoding, headers).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && !res.headersSent) notFound(res);
        else res.destroy();
      });
    } else {
      res.writeHead(200, { ...headers, "Content-Length": info.size });
      if (req.method === "HEAD" || info.size === 0) res.end();
      else sendBytes(res, file, info.size).catch(() => res.destroy());
    }
  }

  return {
    handle(req, res, pathname) {
      if (!ready()) {
        notInstalled(res);
        return true;
      }
      let rel: string | undefined;
      try {
        rel = decodeURIComponent(pathname);
      } catch {
        rel = undefined;
      }
      if (rel === undefined || rel.includes("\0") || rel.includes("\\") || rel.split("/").some((s) => s === "..")) {
        notFound(res);
        return true;
      }
      let file = resolveFile(rel);
      const navigation = String(req.headers.accept ?? "").includes("text/html");
      if (file === undefined && navigation && !(rel.split("/").pop() ?? "").includes(".")) file = path.join(root, "index.html"); // SPA fallback
      if (file === undefined) {
        notFound(res);
        return true;
      }
      sendFile(req, res, file);
      return true;
    },
  };
}
