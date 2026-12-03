/**
 * Static console hosting at `/` (F16-9, decision 0064). Off unless `staticDir` is set (hubd env HUBD_STATIC_DIR).
 * Serves a static export: files by path, `index.html` for a directory, and `index.html` for an extension-less GET that is a navigation (`Accept` has text/html; other misses are 404) (the console uses hash
 * routes; the fallback only keeps deep links and reloads working). Never lists a directory, never leaves the root (decoded `..`, backslash, NUL and
 * symlinks that point outside are all 404). The framing headers live here now that the console server is gone.
 */
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8", ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".wasm": "application/wasm",
};

/** The same framing headers the Next config set; `nosniff` added now that the host owns content types. */
export const STATIC_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
};

/** Files a browser must revalidate on every load, so a service worker or manifest update never lags the max-age. */
const NO_CACHE_NAMES = new Set(["/sw.js", "/sw-rules.js", "/manifest.webmanifest"]);

export interface StaticHost {
  /** Writes the response (file, fallback or 404) and returns true. The caller only offers it GET/HEAD paths no route owns. */
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): boolean;
}

export function createStaticHost(dir: string): StaticHost {
  if (!existsSync(path.join(dir, "index.html"))) throw new Error(`HUBD_STATIC_DIR ${dir} has no index.html`);
  const root = realpathSync(dir);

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
    res.writeHead(404, { ...STATIC_HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Length": 9 });
    res.end("not found");
  }

  return {
    handle(req, res, pathname) {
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
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        ...STATIC_HEADERS,
        "Content-Type": TYPES[ext] ?? "application/octet-stream",
        "Content-Length": statSync(file).size,
        "Cache-Control": ext === ".html" || NO_CACHE_NAMES.has(`/${path.relative(root, file).split(path.sep).join("/")}`) ? "no-cache" : "public, max-age=300",
      });
      if (req.method === "HEAD") res.end();
      else createReadStream(file).on("error", () => res.destroy()).pipe(res);
      return true;
    },
  };
}
