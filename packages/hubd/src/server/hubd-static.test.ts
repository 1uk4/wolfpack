/** Static console hosting at `/` (work-wolfpack-IvDfbB6): public, safe, off by default, /v1 untouched. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedFixture } from "../testing/fixture.js";
import { createHubServer, type HubServer } from "../server.js";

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
  await hub?.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(site, { recursive: true, force: true });
});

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
