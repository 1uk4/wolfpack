/** Static console hosting at `/` (work-wolfpack-IvDfbB6): public, safe, off by default, /v1 untouched. */
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, get as httpGet, request, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedFixture } from "../testing/fixture.js";
import { createHubServer, type HubServer } from "../server.js";
import { createStaticHost } from "./static-host.js";

let dir = "";
let site = "";
let hub: HubServer;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hubd-static-"));
  seedFixture(dir);
  site = mkdtempSync(join(tmpdir(), "hubd-site-"));
  writeFileSync(join(site, "index.html"), "<html>alpha shell</html>");
  mkdirSync(join(site, "assets"));
  writeFileSync(join(site, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(site, "secret.txt"), "outside");
  mkdirSync(join(site, "root"));
  writeFileSync(join(site, "root", "index.html"), "<html>inner root</html>");
});
afterEach(async () => {
  vi.useRealTimers();
  await hub?.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(site, { recursive: true, force: true });
});

function raw(path: string, headers: Record<string, string> = {}, method = "GET", base = hub.url) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    request(`${base}${path}`, { method, headers }, (r) => {
      const chunks: Buffer[] = [];
      r.on("data", (c: Buffer) => chunks.push(c));
      r.on("error", reject);
      r.on("end", () => resolve({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(chunks) }));
    })
      .on("error", reject)
      .end();
  });
}

async function serveWhileChanging(change: () => void, at: "head" | "handled", run: (base: string) => Promise<void>) {
  const host = createStaticHost(join(site, "root"));
  const server = createServer((req, res) => {
    if (at === "head") {
      const writeHead = res.writeHead.bind(res);
      res.writeHead = ((...args: Parameters<ServerResponse["writeHead"]>) => (change(), writeHead(...args))) as ServerResponse["writeHead"];
    }
    host.handle(req, res, req.url!);
    if (at === "handled") change();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

describe("static console hosting", () => {
  it("serves index.html at / with no token, the framing headers, and the asset content type", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    const r = await fetch(`${hub.url}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(r.headers.get("content-security-policy")).toBe("frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await r.text()).toBe("<html>inner root</html>");
  });

  it("serves assets by type, falls back to index.html for unknown paths, 404s a missing asset and refuses traversal", async () => {
    mkdirSync(join(site, "root", "assets"));
    writeFileSync(join(site, "root", "assets", "app.js"), "console.log(1)");
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    const js = await fetch(`${hub.url}/assets/app.js`);
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await js.text()).toBe("console.log(1)");
    const nav = { headers: { accept: "text/html,application/xhtml+xml" } };
    expect(await (await fetch(`${hub.url}/work/ranger`, nav)).text()).toBe("<html>inner root</html>"); // SPA fallback
    expect((await fetch(`${hub.url}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${hub.url}/assets/`, nav)).status).toBe(200); // a directory never lists: it falls back to the shell
    expect(await (await fetch(`${hub.url}/assets/`, nav)).text()).toBe("<html>inner root</html>");
    for (const p of ["/%2e%2e/secret.txt", "/assets/%2e%2e/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/..%5csecret.txt"]) {
      const t = await fetch(`${hub.url}${p}`);
      expect(await t.text()).not.toContain("outside");
    }
  });

  it("falls back to the shell only for navigations; script requests for unknown paths get 404", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    expect((await fetch(`${hub.url}/direct/x`)).status).toBe(404);
    expect((await fetch(`${hub.url}/healthz2`, { headers: { accept: "application/json" } })).status).toBe(404);
    expect((await fetch(`${hub.url}/healthz2`, { headers: { accept: "text/html" } })).status).toBe(200);
    expect((await fetch(`${hub.url}/`)).status).toBe(200);
  });

  it("sends no-cache for html, the service worker files and the manifest, and max-age for other assets", async () => {
    for (const f of ["sw.js", "sw-rules.js", "manifest.webmanifest", "app.js"]) writeFileSync(join(site, "root", f), "x");
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    for (const f of ["", "sw.js", "sw-rules.js", "manifest.webmanifest"])
      expect((await fetch(`${hub.url}/${f}`)).headers.get("cache-control")).toBe("no-cache");
    expect((await fetch(`${hub.url}/app.js`)).headers.get("cache-control")).toBe("public, max-age=300");
  });

  it("sends no-cache for the service worker however its path is spelled", async () => {
    writeFileSync(join(site, "root", "sw.js"), "x");
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    const { port } = new URL(hub.url);
    for (const p of ["//sw.js", "/./sw.js", "/%73w.js"]) {
      const res = await new Promise<{ status?: number; cache?: string | string[] }>((resolve, reject) => {
        httpGet({ host: "127.0.0.1", port: Number(port), path: p }, (r) => {
          r.resume();
          resolve({ status: r.statusCode, cache: r.headers["cache-control"] });
        }).on("error", reject);
      });
      expect(res, p).toEqual({ status: 200, cache: "no-cache" });
    }
  });

  it("compresses text files as Accept-Encoding asks, with the same headers on HEAD, and leaves others alone", async () => {
    const text = "const answer = 42;\n".repeat(200);
    writeFileSync(join(site, "root", "app.js"), text);
    writeFileSync(join(site, "root", "font.woff2"), text);
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    for (const [accept, encoding] of [
      ["gzip, deflate, br", "br"],
      ["br;q=0.5, gzip", "gzip"],
      ["br;q=0, *", "gzip"],
      ["gzip;q=0, deflate", undefined],
      [undefined, undefined],
    ] as const) {
      const headers: Record<string, string> = accept === undefined ? {} : { "accept-encoding": accept };
      const got = await raw("/app.js", headers);
      expect(got.headers["content-encoding"], accept).toBe(encoding);
      expect(got.headers.vary).toBe("Accept-Encoding");
      expect(got.headers["content-length"]).toBe(String(got.body.length));
      const decoded = encoding === "br" ? brotliDecompressSync(got.body) : encoding === "gzip" ? gunzipSync(got.body) : got.body;
      expect(decoded.toString()).toBe(text);
      const head = await raw("/app.js", headers, "HEAD");
      expect({ ...head.headers, date: "" }).toEqual({ ...got.headers, date: "" });
      expect(head.body.length).toBe(0);
    }
    const font = await raw("/font.woff2", { "accept-encoding": "br" });
    expect(font.headers["content-encoding"]).toBeUndefined();
    expect(font.body.toString()).toBe(text);
    const api = await raw("/v1/pack", { "accept-encoding": "br" });
    expect(api.headers["content-encoding"]).toBeUndefined();
  });

  it("lets browsers keep only content-hashed build assets for good", async () => {
    const forever = [
      "_next/static/chunks/0jn9o18ujqp33.css",
      "_next/static/chunks/turbopack-077hmtqrhcoji.js",
      "_next/static/media/KaTeX_Main-Bold.0us_n0tnxlxu7.ttf",
    ];
    const revalidated = ["_next/static/chunks/main-application.js", "_next/static/SMC0FFatfp7zRgL0BdhNn/_buildManifest.js", "0jn9o18ujqp33.js"];
    for (const f of [...forever, ...revalidated]) {
      mkdirSync(join(site, "root", f, ".."), { recursive: true });
      writeFileSync(join(site, "root", f), "x");
    }
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    for (const f of forever) expect((await raw(`/${f}`)).headers["cache-control"], f).toBe("public, max-age=31536000, immutable");
    for (const f of revalidated) expect((await raw(`/${f}`)).headers["cache-control"], f).toBe("public, max-age=300");
  });

  it("does not send immutable for a file changed in the last minute, or dated in the future, whatever its mtime", async () => {
    const asset = "_next/static/chunks/0jn9o18ujqp33.css";
    mkdirSync(join(site, "root", asset, ".."), { recursive: true });
    const written = Date.now();
    writeFileSync(join(site, "root", asset), "x");
    utimesSync(join(site, "root", asset), 1000, 1000);
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "root") });
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const offset of [30_000, -3_600_000]) {
      vi.setSystemTime(written + offset);
      expect((await raw(`/${asset}`)).headers["cache-control"], String(offset)).toBe("public, max-age=300");
    }
  });

  it("sends no more than the promised length when a file grows while being sent", async () => {
    const file = join(site, "root", "a.bin");
    writeFileSync(file, "12345");
    await serveWhileChanging(
      () => appendFileSync(file, "678"),
      "head",
      async (base) => {
        const got = await raw("/a.bin", { connection: "close" }, "GET", base);
        expect([got.headers["content-length"], got.body.toString()]).toEqual(["5", "12345"]);
      },
    );
    writeFileSync(join(site, "root", "empty.bin"), "");
    await serveWhileChanging(
      () => {},
      "head",
      async (base) => {
        expect((await raw("/empty.bin", {}, "GET", base)).headers["content-length"]).toBe("0");
      },
    );
  });

  it("closes the connection when a file shrinks while being sent, instead of leaving the client waiting", async () => {
    const file = join(site, "root", "a.bin");
    writeFileSync(file, "12345");
    await serveWhileChanging(
      () => truncateSync(file, 2),
      "head",
      async (base) => {
        await expect(raw("/a.bin", {}, "GET", base)).rejects.toThrow("aborted");
      },
    );
  });

  it("marks a file rewritten while being compressed as not to be stored", async () => {
    const file = join(site, "root", "app.js");
    writeFileSync(file, "a".repeat(2000));
    await serveWhileChanging(
      () => writeFileSync(file, "b".repeat(3000)),
      "handled",
      async (base) => {
        const got = await raw("/app.js", { "accept-encoding": "br" }, "GET", base);
        expect([got.headers["cache-control"], got.headers.etag]).toEqual(["no-store", undefined]);
        expect(brotliDecompressSync(got.body).toString()).toBe("b".repeat(3000));
      },
    );
  });

  it("answers an uncacheable 404 for a missing file, including one removed before it could be compressed", async () => {
    const file = join(site, "root", "app.js");
    writeFileSync(file, "a".repeat(2000));
    await serveWhileChanging(
      () => unlinkSync(file),
      "handled",
      async (base) => {
        const gone = await raw("/app.js", { "accept-encoding": "br" }, "GET", base);
        expect([gone.status, gone.headers["cache-control"]]).toEqual([404, "no-store"]);
      },
    );
    await serveWhileChanging(
      () => {},
      "handled",
      async (base) => {
        const missing = await raw("/nothing.js", {}, "GET", base);
        expect([missing.status, missing.headers["cache-control"]]).toEqual([404, "no-store"]);
      },
    );
  });

  it("answers 304 to a current ETag, and serves the new release after a flip even at the same size and mtime", async () => {
    const release = (name: string, letter: string) => {
      mkdirSync(join(site, name));
      writeFileSync(join(site, name, "index.html"), letter.repeat(3000));
      utimesSync(join(site, name, "index.html"), 1000, 1000);
    };
    release("r1", "a");
    release("r2", "b");
    symlinkSync(join(site, "r1"), join(site, "current"));
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: join(site, "current") });
    const br = { "accept-encoding": "br" };
    const first = await raw("/", br);
    const conditional = { ...br, "if-none-match": `"other", W/${first.headers.etag}` };
    const again = await raw("/", conditional);
    expect([again.status, again.body.length]).toEqual([304, 0]);
    expect((await raw("/", { "if-none-match": first.headers.etag! })).status).toBe(200);
    symlinkSync(join(site, "r2"), join(site, "next"));
    renameSync(join(site, "next"), join(site, "current"));
    const flipped = await raw("/", conditional);
    expect(flipped.status).toBe(200);
    expect(brotliDecompressSync(flipped.body).toString()).toBe("b".repeat(3000));
  });

  it("leaves /v1 behind its token while hosting is on", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: site });
    expect((await fetch(`${hub.url}/v1/pack`)).status).toBe(401);
    expect((await fetch(`${hub.url}/v1/nothing`)).status).toBe(401);
    expect((await fetch(`${hub.url}/healthz`)).status).toBe(200);
  });

  it("starts with an empty static dir, answers 503 at / until index.html appears, and keeps the API up", async () => {
    const empty = join(site, "empty");
    mkdirSync(empty);
    hub = await createHubServer({ dataDir: dir, port: 0, staticDir: empty });
    expect((await fetch(`${hub.url}/healthz`)).status).toBe(200);
    expect((await fetch(`${hub.url}/v1/pack`)).status).toBe(401);
    const r = await fetch(`${hub.url}/`, { headers: { Accept: "text/html" } });
    expect(r.status).toBe(503);
    expect(await r.text()).toContain("Console not installed");
    writeFileSync(join(empty, "index.html"), "<html>now installed</html>");
    const ok = await fetch(`${hub.url}/`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("now installed");
  });

  it("hosts nothing when staticDir is unset", async () => {
    hub = await createHubServer({ dataDir: dir, port: 0 });
    expect((await fetch(`${hub.url}/`)).status).toBe(401);
  });
});
