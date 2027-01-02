/** GET /v1/updates and /v1/updates/notes: versions from presence plus the release manifest, and release notes fetched by the hub (decision 0071). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReleaseNotes } from "./release-notes.js";
import { createHubServer, type HubServer } from "../../server.js";
import { writePack } from "../../ports/pack-file.js";
import { bearer, mintOperatorToken, mintWorkerToken, seedTokens } from "../../testing/tokens.js";

let dir = "";
let hub: HubServer;
let calls: string[] = [];
let manifestMode: "ok" | "down" | "notes-down" | "notes-403" | "notes-404" = "ok";

const manifest: Record<string, unknown> & { components: { hubd: Record<string, string> } } = {
  schema: 2,
  generatedAt: "2026-12-01T00:00:00Z",
  components: {
    hubd: {
      version: "0.2.0",
      tag: "hubd/v0.2.0",
      sha: "a",
      publishedAt: "2026-12-01T00:00:00Z",
      notesUrl: "https://github.com/1uk4/wolfpack/releases/tag/hubd/v0.2.0",
    },
  },
};
const fakeFetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  calls.push(url);
  if (manifestMode === "down") throw new TypeError("fetch failed");
  if (url.includes("manifest")) return new Response(JSON.stringify(manifest), { status: 200 });
  if (manifestMode === "notes-down") throw new TypeError("fetch failed");
  if (manifestMode === "notes-403") return new Response("{}", { status: 403 });
  if (manifestMode === "notes-404") return new Response("{}", { status: 404 });
  return new Response(JSON.stringify({ body: "Fixed things", html_url: "https://github.com/1uk4/wolfpack/releases/tag/hubd/v0.2.0" }), { status: 200 });
}) as typeof fetch;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-updates-"));
  calls = [];
  manifestMode = "ok";
  await writePack(
    dir,
    { version: 1, revision: 0, pack: { id: "demo", name: "demo", owner: "owner" }, devices: [], machines: {}, keys: {}, plugins: {}, channels: {}, wolves: {} },
    { expectRevision: 0 },
  );
  seedTokens(dir, []);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, updatesFetch: fakeFetch });
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const op = () => bearer(mintOperatorToken(dir));

describe("GET /v1/updates", () => {
  it("lists the hub with the newer stable release; a worker token may read it; no token is 401", async () => {
    const res = await fetch(hub.url + "/v1/updates", { headers: bearer(mintWorkerToken(dir, "acme")) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { channel: string; components: { name: string; machine: string | null }[] };
    expect(body.components[0]).toMatchObject({ name: "hubd", machine: null, channel: body.channel });
    expect((await fetch(hub.url + "/v1/updates")).status).toBe(401);
  });

  it("answers 200 with a manifestError when the manifest cannot be fetched", async () => {
    manifestMode = "down";
    const res = await fetch(hub.url + "/v1/updates", { headers: op() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outdated: boolean; manifestError?: string };
    expect(body.outdated).toBe(false);
    expect(body.manifestError).toBe("fetch failed");
  });
});

describe("GET /v1/updates/notes", () => {
  it("returns the notes, serves a repeat from the cache, and refuses a bad version", async () => {
    const url = hub.url + "/v1/updates/notes?component=hubd&version=0.2.0";
    const first = (await (await fetch(url, { headers: op() })).json()) as { status: string; body?: string };
    expect(first).toMatchObject({ status: "ok", body: "Fixed things" });
    await fetch(url, { headers: op() });
    expect(calls.filter((c) => c.includes("/releases/tags/"))).toHaveLength(1);
    expect((await fetch(hub.url + "/v1/updates/notes?component=hubd&version=../x", { headers: op() })).status).toBe(400);
  });

  it("answers unavailable (200) with the plain release link when GitHub fails", async () => {
    manifestMode = "notes-down";
    const res = await fetch(hub.url + "/v1/updates/notes?component=hubd&version=0.2.0", { headers: op() });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "unavailable", url: "https://github.com/1uk4/wolfpack/releases/tag/hubd/v0.2.0" });
    expect(calls.filter((c) => c.includes("/releases/tags/"))).toHaveLength(1);
  });

  it("gives no release link when GitHub fails for a testing version, which may have no release", async () => {
    manifestMode = "notes-down";
    manifest.components.hubd.version = "0.9.0-main.5";
    const res = await fetch(hub.url + "/v1/updates/notes?component=hubd&version=0.9.0-main.5", { headers: op() });
    manifest.components.hubd.version = "0.2.0";
    expect(await res.json()).toEqual({ component: "hubd", version: "0.9.0-main.5", status: "unavailable" });
  });

  it("asks GitHub about the bundle version it offers a machine", async () => {
    manifest.bundle = { version: "0.3.0", sha256: "a".repeat(64), url: "https://github.com/o/r/releases/download/x/b.tgz" };
    const res = await fetch(hub.url + "/v1/updates/notes?component=workerd&version=0.3.0", { headers: op() });
    delete manifest.bundle;
    expect(await res.json()).toMatchObject({ status: "ok" });
  });

  it("answers unavailable without calling GitHub for a version the hub does not know", async () => {
    const res = await fetch(hub.url + "/v1/updates/notes?component=hubd&version=9.9.9", { headers: op() });
    expect(await res.json()).toMatchObject({ status: "unavailable", url: "https://github.com/1uk4/wolfpack/releases/tag/hubd/v9.9.9" });
    expect(calls.filter((c) => c.includes("/releases/tags/"))).toHaveLength(0);
  });

  it("answers none, with no link, for a version with no GitHub release, also from the cache", async () => {
    manifestMode = "notes-404";
    const url = hub.url + "/v1/updates/notes?component=hubd&version=0.2.0";
    for (let i = 0; i < 2; i++) expect(await (await fetch(url, { headers: op() })).json()).toEqual({ component: "hubd", version: "0.2.0", status: "none" });
  });

  it("stops calling GitHub for every tag after a 403", async () => {
    manifestMode = "notes-403";
    await fetch(hub.url + "/v1/updates/notes?component=hubd&version=0.2.0", { headers: op() });
    await fetch(hub.url + "/v1/updates/notes?component=hubd&version=0.2.0", { headers: op() });
    expect(calls.filter((c) => c.includes("/releases/tags/"))).toHaveLength(1);
  });
});

describe("release notes cache", () => {
  it("gives up after the timeout without throwing, and remembers the miss for ten minutes", async () => {
    let now = 1_000;
    let n = 0;
    const slow = ((_u: unknown, init?: RequestInit) => {
      n++;
      return new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
    }) as typeof fetch;
    const notes = createReleaseNotes({ fetch: slow, now: () => now, timeoutMs: 20 });
    expect(await notes.get("hubd/v0.2.0")).toBeNull();
    expect(n).toBe(1);
    let missCalls = 0;
    const missing = createReleaseNotes({
      fetch: (async () => {
        missCalls++;
        return new Response("", { status: 404 });
      }) as typeof fetch,
      now: () => now,
    });
    expect(await missing.get("hubd/v0.2.1")).toBe("none");
    now += 5 * 60_000;
    expect(await missing.get("hubd/v0.2.1")).toBe("none"); // remembered: no second request
    expect(missCalls).toBe(1);
  });

  it("shares one request between concurrent asks for the same tag", async () => {
    let n = 0;
    const f = (async () => {
      n++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ body: "x", html_url: "https://github.com/a" }), { status: 200 });
    }) as typeof fetch;
    const notes = createReleaseNotes({ fetch: f });
    await Promise.all([notes.get("hubd/v0.2.0"), notes.get("hubd/v0.2.0")]);
    expect(n).toBe(1);
  });
});
