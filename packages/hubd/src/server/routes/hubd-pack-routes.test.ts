/** /v1/pack, /v1/machines, /v1/wolves: the one hub write path for the pack, one revision per write, ETag = <epoch>.<revision>. */
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, type PackFile } from "@wolfpack/protocol";
import { createHubServer as createRawHubServer, type HubServer } from "../../server.js";
import { OP, seedTokens, workerHeaders } from "../../testing/tokens.js";
import { appendWorkLedger, createWork, loadWorkState } from "@wolfpack/kb-store/client";
import { hubRoots, tokensFile } from "../../ports/layout.js";
import { writePack } from "../../ports/pack-file.js";
import { loadOrCreateSigningKey } from "../../adapters/signing-key.js";
import { exportHub, importHub } from "../../services/export/export.js";
import { installScript } from "../pages/install-script.js";

/** The disk itself fails for a read of a file with this text in it. */
const unreadableText = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const readFile = async (...args: Parameters<typeof real.readFile>) => {
    const out = await real.readFile(...args);
    if (unreadableText.value && String(out).includes(unreadableText.value)) throw Object.assign(new Error("EIO"), { code: "EIO" });
    return out;
  };
  return { ...real, default: { ...real, readFile }, readFile };
});

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  unreadableText.value = undefined;
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const basePack = (): PackFile => ({
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { acme: { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  workspaces: { demo: {} },
  wolves: { alpha: { machine: "acme", status: "active", budget: { mode: "none" }, plugins: [] } },
});

const BROWSER = { Authorization: "Bearer test-browser-token" };
/** The seeded tokens plus one browser-kind token (seedTokens has none). */
function seedAllTokens(dir: string): void {
  seedTokens(dir, ["h-acme", "acme"]);
  const file = tokensFile(dir);
  const store = JSON.parse(readFileSync(file, "utf8")) as { tokens: unknown[] };
  store.tokens.push({
    id: "tok-test-browser",
    hash: createHash("sha256").update("test-browser-token").digest("hex"),
    label: "test-browser",
    kind: "browser",
    owner: "owner",
    createdAt: new Date().toISOString(),
  });
  writeFileSync(file, JSON.stringify(store));
}

async function start(seed: PackFile | null = basePack(), existingDir?: string) {
  const dir = existingDir ?? mkdtempSync(join(tmpdir(), "hubd-pack-routes-"));
  if (!existingDir) tmp.push(dir);
  // test-change: hubd publishes its signing key into pack.yaml at startup (one revision); seed it already published so these revision-counting tests stay about the routes.
  if (seed) {
    const k = loadOrCreateSigningKey(dir);
    await writePack(dir, { ...seed, signing: { alg: "ed25519", publicKey: k.publicKeyPem, kid: k.kid } }, { expectRevision: 0 });
  }
  seedAllTokens(dir);
  const hub = await createRawHubServer({ dataDir: dir });
  servers.push(hub);
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, actor = OP) =>
    fetch(hub.url + path, {
      method,
      headers: { "Content-Type": "application/json", ...actor, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const etag = async () => (await call("GET", "/v1/pack")).headers.get("etag")!;
  return { hub, dir, call, etag };
}
const json = async (r: Response) => (await r.json()) as Record<string, any>;

describe("install script route", () => {
  it("serves the installer with the hub's own release channel as the default", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-channel-"));
    tmp.push(dir);
    writeFileSync(join(dir, "channel.json"), '{"channel":"main"}');
    const saved = process.env.WOLFPACK_SUBSCRIPTION_FILE;
    process.env.WOLFPACK_SUBSCRIPTION_FILE = join(dir, "channel.json");
    try {
      const { call } = await start();
      expect(await (await call("GET", "/v1/install")).text()).toBe(installScript("main"));
    } finally {
      if (saved === undefined) delete process.env.WOLFPACK_SUBSCRIPTION_FILE;
      else process.env.WOLFPACK_SUBSCRIPTION_FILE = saved;
    }
  });
});

describe("pack key uses", () => {
  it("stores one provider's ticks pack-wide, merges later changes, reads them back and refuses a use the provider lacks", async () => {
    const { call } = await start();
    expect(await json(await call("GET", "/v1/pack/key-uses", undefined, {}, BROWSER))).toEqual({ uses: {} });
    const put = (b: unknown) => call("PUT", "/v1/pack/key-uses", b);
    const first = await put({ provider: "anthropic", uses: { chat: false } });
    expect((await json(first)).uses).toEqual({ anthropic: { chat: false } });
    await put({ provider: "anthropic", uses: { memory: false } });
    expect(await json(await call("GET", "/v1/pack/key-uses", undefined, {}, BROWSER))).toEqual({ uses: { anthropic: { chat: false, memory: false } } });
    expect((await put({ provider: "anthropic", uses: { dictation: false } })).status).toBe(400);
    expect((await call("PUT", "/v1/pack/key-uses", { provider: "anthropic", uses: { chat: true } }, {}, workerHeaders("h-acme"))).status).toBe(403);
  });
});

describe("pack routes", () => {
  it("never answers 304 to a read that carries live link state: a link that came up reaches a client holding the old ETag", async () => {
    const { call, hub } = await start();
    const first = await call("GET", "/v1/machines");
    expect((await json(first)).machines[0].link).toBe("offline");
    const tag = first.headers.get("etag")!;
    const ws = new WebSocket(`${hub.url.replace("http", "ws")}/v1/link`, { headers: workerHeaders("acme") });
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId: "acme", laptop: false, wolves: [], kbRevisions: {} }));
    try {
      await expect
        .poll(async () => {
          const again = await call("GET", "/v1/machines", undefined, { "If-None-Match": tag });
          return again.status === 200 ? (await json(again)).machines[0].link : again.status;
        })
        .toBe("online");
      for (const path of ["/v1/machines", "/v1/machines/acme", "/v1/wolves/alpha"]) {
        const r = await call("GET", path, undefined, { "If-None-Match": tag });
        expect([path, r.status, r.headers.get("cache-control"), r.headers.get("etag")]).toEqual([path, 200, "no-store", expect.any(String)]);
      }
    } finally {
      ws.close();
    }
  });

  it("GET returns the pack with an ETag; If-None-Match answers 304", async () => {
    const { call } = await start();
    const r = await call("GET", "/v1/pack");
    expect(r.status).toBe(200);
    const tag = r.headers.get("etag")!;
    expect(tag).toMatch(/^"?[0-9a-f]{8}\.1"?$/);
    expect((await json(r)).pack.wolves.alpha.machine).toBe("acme");
    expect((await call("GET", "/v1/pack", undefined, { "If-None-Match": tag })).status).toBe(304);
  });

  it("PATCH /v1/wolves/:name refuses a model that is not in the catalog for its provider, and a non-Anthropic memory model; clears and valid picks go through", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const patch = (body: unknown, t = tag) => call("PATCH", "/v1/wolves/alpha", body, { "If-Match": t });
    const wrongTier = await patch({ tiers: { fast: { provider: "anthropic", model: "gpt-9" } } });
    expect(wrongTier.status).toBe(400);
    expect((await json(wrongTier)).error.message).toContain("gpt-9");
    expect((await patch({ runtime: { memory: { model: "gpt-9" } } })).status).toBe(400);
    expect(await etag()).toBe(tag);
    const ok = await patch({ tiers: { main: { provider: "anthropic", model: "claude-haiku-5-5" } }, runtime: { memory: { model: "claude-sonnet-5-5" } } });
    expect(ok.status).toBe(200);
    const cleared = await patch({ tiers: { main: { model: null } }, runtime: { memory: { model: null } } }, ok.headers.get("etag")!);
    expect(cleared.status).toBe(200);
  });

  it("model check: a provider the catalog does not list passes, and an anthropic tier with a model-only patch is checked as Anthropic", async () => {
    const { call, etag } = await start();
    const patch = async (body: unknown) => call("PATCH", "/v1/wolves/alpha", body, { "If-Match": await etag() });
    expect((await patch({ tiers: { fast: { provider: "my-local-llm", model: "anything-goes" } } })).status).toBe(200);
    expect((await patch({ tiers: { main: { provider: "anthropic", model: "claude-haiku-5-5" } } })).status).toBe(200);
    const bad = await patch({ tiers: { main: { model: "gpt-9" } } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error.message).toContain("gpt-9");
    expect((await patch({ tiers: { main: { model: "claude-sonnet-5-5" } } })).status).toBe(200);
  });

  it("PATCH /v1/pack runs the wolf model check on wolves.<name>.tiers: a bad tier model is refused with the wolf named and nothing written; a valid one passes", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const patch = (body: unknown) => call("PATCH", "/v1/pack", { patch: body }, { "If-Match": tag });
    const bad = await patch({ wolves: { alpha: { tiers: { fast: { provider: "anthropic", model: "gpt-9" } } } } });
    expect(bad.status).toBe(400);
    const body = await json(bad);
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.details).toEqual({ wolf: "alpha", field: "tiers.fast.model" });
    expect(body.error.message).toContain("gpt-9");
    expect(await etag()).toBe(tag);
    const ok = await patch({ wolves: { alpha: { tiers: { main: { provider: "anthropic", model: "claude-haiku-5-5" } } } } });
    expect(ok.status).toBe(200);
  });

  it("PATCH /v1/pack runs the wolf model check on a wolf's runtime.memory.model: a non-Anthropic model is refused with the wolf named and nothing written; an Anthropic one passes", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const patch = (body: unknown) => call("PATCH", "/v1/pack", { patch: body }, { "If-Match": tag });
    const bad = await patch({ wolves: { alpha: { runtime: { memory: { model: "gpt-9" } } } } });
    expect(bad.status).toBe(400);
    const body = await json(bad);
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.details).toEqual({ wolf: "alpha", field: "runtime.memory.model" });
    expect(body.error.message).toContain("gpt-9");
    expect(await etag()).toBe(tag);
    const ok = await patch({ wolves: { alpha: { runtime: { memory: { model: "claude-sonnet-5-5" } } } } });
    expect(ok.status).toBe(200);
  });

  it("GET /v1/wolves answers pack-backed items and the legacy wolves array for the same active wolves", async () => {
    const { call } = await start();
    const body = await json(await call("GET", "/v1/wolves"));
    expect(body.next).toBeNull();
    expect(body.items).toEqual([
      {
        id: "alpha",
        name: "alpha",
        machine: "acme",
        host: "acme",
        state: "offline",
        status: "offline",
        budget: { mode: "none" },
        plugins: [],
        librarian: false,
        kbReadable: false,
      },
    ]);
    expect(body.wolves.map((w: any) => [w.name, w.host, w.status])).toEqual(body.items.map((w: any) => [w.name, w.host, w.status]));
  });

  it("a write without If-Match is 428; a stale one is 412 with the current etag", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const none = await call("PATCH", "/v1/pack", { patch: { pack: { name: "x" } } });
    expect(none.status).toBe(428);
    expect((await json(none)).error.code).toBe("precondition_required");
    expect((await call("PATCH", "/v1/pack", { patch: { pack: { name: "one" } } }, { "If-Match": tag })).status).toBe(200);
    const stale = await call("PATCH", "/v1/pack", { patch: { pack: { name: "two" } } }, { "If-Match": tag });
    expect(stale.status).toBe(412);
    expect((await json(stale)).error.details.etag).toMatch(/\.2$/);
  });

  it("PATCH is a merge patch: null deletes a key, one revision per call, and revision is not patchable", async () => {
    const { call, etag } = await start();
    const r = await call(
      "PATCH",
      "/v1/pack",
      { patch: { machines: { acme: { notes: "rack 1" }, beta: { roles: [], channel: "main" } }, wolves: { alpha: { roles: { demo: "reader" } } } } },
      { "If-Match": await etag() },
    );
    expect(r.status).toBe(200);
    const body = await json(r);
    expect(body.revision).toBe(2);
    expect(body.pack.machines.acme).toEqual({ roles: ["worker"], channel: "stable", notes: "rack 1" });
    expect(body.pack.wolves.alpha.roles).toEqual({ demo: "reader" });
    const del = await call("PATCH", "/v1/pack", { patch: { machines: { beta: null } } }, { "If-Match": r.headers.get("etag")! });
    expect((await json(del)).revision).toBe(3);
    expect((await json(await call("GET", "/v1/pack"))).pack.machines.beta).toBeUndefined();
    const rev = await call("PATCH", "/v1/pack", { patch: { revision: 99 } }, { "If-Match": del.headers.get("etag")! });
    expect(rev.status).toBe(400);
  });

  it("PATCH keeps the usage keys: pack-level prices and a machine's hubSummaries survive a GET, and a bad price is 400", async () => {
    const { call, etag } = await start();
    const prices = { version: "mine", models: { "anthropic/claude-sonnet-4-5": { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 } } };
    const r = await call(
      "PATCH",
      "/v1/pack",
      { patch: { usage: { prices }, machines: { acme: { usage: { hubSummaries: false } } } } },
      { "If-Match": await etag() },
    );
    expect(r.status).toBe(200);
    const got = (await json(await call("GET", "/v1/pack"))).pack;
    expect(got.usage).toEqual({ prices });
    expect(got.machines.acme.usage).toEqual({ hubSummaries: false });
    const bad = await call("PATCH", "/v1/pack", { patch: { usage: { prices: { models: { m: { input: -1 } } } } } }, { "If-Match": r.headers.get("etag")! });
    expect(bad.status).toBe(400);
  });

  it("PUT replaces the pack; unknown keys and secret-looking keys are 400 and change nothing", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const next = { ...basePack(), revision: 1, pack: { id: "demo", name: "renamed", owner: "owner" } };
    const unknown = await call("PUT", "/v1/pack", { pack: { ...next, bogus: 1 } }, { "If-Match": tag });
    expect(unknown.status).toBe(400);
    const secret = await call("PATCH", "/v1/pack", { patch: { wolves: { alpha: { runtime: { memory: { apiKey: "x" } } } } } }, { "If-Match": tag });
    expect(secret.status).toBe(400);
    expect(await etag()).toBe(tag);
    const ok = await call("PUT", "/v1/pack", { pack: next }, { "If-Match": tag });
    expect(ok.status).toBe(200);
    expect((await json(ok)).revision).toBe(2);
  });

  it("worker and browser tokens cannot write the pack (a console token is always an operator, so that is the only writer)", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    for (const who of [workerHeaders("h-acme"), BROWSER]) {
      expect((await call("PATCH", "/v1/pack", { patch: { pack: { name: "x" } } }, { "If-Match": tag }, who)).status).toBe(403);
      expect((await call("POST", "/v1/wolves/alpha/retire", undefined, { "If-Match": tag }, who)).status).toBe(403);
    }
    expect((await call("GET", "/v1/pack", undefined, {}, BROWSER)).status).toBe(200);
  });

  it("refuses the retired `reads` key and an unknown role name", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    expect((await call("PATCH", "/v1/pack", { patch: { wolves: { alpha: { reads: ["demo"] } } } }, { "If-Match": tag })).status).toBe(400);
    expect((await call("PATCH", "/v1/pack", { patch: { wolves: { alpha: { roles: { demo: "admin" } } } } }, { "If-Match": tag })).status).toBe(400);
  });

  it("a patch with __proto__, constructor or prototype at any depth is 400, and nested null deletes while an array replaces", async () => {
    const { hub, call, etag } = await start();
    const tag = await etag();
    for (const bad of [
      { pack: { constructor: 1 } },
      { wolves: { alpha: { prototype: {} } } },
      { wolves: { alpha: { roles: { demo: { constructor: 1 } } } } },
    ]) {
      expect((await call("PATCH", "/v1/pack", { patch: bad }, { "If-Match": tag })).status).toBe(400);
    }
    const raw = await fetch(hub.url + "/v1/pack", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...OP, "If-Match": tag },
      body: '{"patch":{"__proto__":{"polluted":1}}}',
    });
    expect(raw.status).toBe(400);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const first = await call(
      "PATCH",
      "/v1/pack",
      { patch: { wolves: { alpha: { roles: { a: "reader", b: "reader" }, budget: { mode: "none" } } } } },
      { "If-Match": tag },
    );
    const second = await call(
      "PATCH",
      "/v1/pack",
      { patch: { wolves: { alpha: { roles: { b: null, c: "contributor" } } }, machines: { acme: { notes: "n" } } } },
      { "If-Match": first.headers.get("etag")! },
    );
    const third = await call("PATCH", "/v1/pack", { patch: { machines: { acme: { notes: null } } } }, { "If-Match": second.headers.get("etag")! });
    const pack = (await json(third)).pack;
    expect(pack.wolves.alpha.roles).toEqual({ a: "reader", c: "contributor" });
    expect(pack.machines.acme).toEqual({ roles: ["worker"], channel: "stable" });
  });

  it("PUT with a body revision that differs from the current one is 400", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    expect((await call("PUT", "/v1/pack", { pack: { ...basePack(), revision: 7 } }, { "If-Match": tag })).status).toBe(400);
    expect(await etag()).toBe(tag);
  });

  it("a pack ETag from before an export and import never matches the imported pack (new epoch)", async () => {
    const first = await start();
    const old = await first.etag();
    await first.hub.close();
    servers.pop();
    const outDir = mkdtempSync(join(tmpdir(), "hubd-pack-epoch-out-"));
    tmp.push(outDir);
    const out = join(outDir, "hub.tar");
    exportHub({ dataDir: first.dir, out });
    rmSync(first.dir, { recursive: true, force: true });
    mkdirSync(first.dir);
    importHub({ dataDir: first.dir, in: out });
    const again = await start(null, first.dir);
    const stale = await again.call("PATCH", "/v1/pack", { patch: { pack: { name: "x" } } }, { "If-Match": old });
    expect(stale.status).toBe(412);
    expect(await again.etag()).not.toBe(old);
  });
});

describe("machine and wolf routes", () => {
  it("GET /v1/machines lists the declared machines with a link state; PATCH changes them in one revision", async () => {
    const { call, etag } = await start();
    const list = await json(await call("GET", "/v1/machines"));
    expect(list.machines).toEqual([{ name: "acme", roles: ["worker"], channel: "stable", link: "offline" }]);
    const r = await call("PATCH", "/v1/machines/acme", { channel: "main", notes: "rack 1" }, { "If-Match": await etag() });
    expect(r.status).toBe(200);
    expect((await json(r)).revision).toBe(2);
    expect((await json(await call("GET", "/v1/pack"))).pack.machines.acme).toEqual({ roles: ["worker"], channel: "main", notes: "rack 1" });
    expect((await call("PATCH", "/v1/machines/acme", { bogus: 1 }, { "If-Match": r.headers.get("etag")! })).status).toBe(400);
    expect((await call("PATCH", "/v1/machines/nope", { channel: "main" }, { "If-Match": r.headers.get("etag")! })).status).toBe(404);
    expect((await call("PATCH", "/v1/machines/acme", { roles: null }, { "If-Match": r.headers.get("etag")! })).status).toBe(400);
    expect((await call("PATCH", "/v1/machines/acme", { channel: null }, { "If-Match": r.headers.get("etag")! })).status).toBe(400);
  });

  it("POST /v1/machines adds a machine (201, one revision, worker role by default); a duplicate is 409, an unknown field 400; DELETE refuses a machine with wolves (409) and removes an empty one", async () => {
    const { call, etag } = await start();
    expect((await call("POST", "/v1/machines", { name: "beta" })).status).toBe(428);
    const made = await call("POST", "/v1/machines", { name: "beta", address: "10.0.0.2" }, { "If-Match": await etag() });
    expect(made.status).toBe(201);
    expect(made.headers.get("etag")).toMatch(/\.2"?$/);
    expect((await json(made)).machine).toMatchObject({ name: "beta", roles: ["worker"], channel: "stable", address: "10.0.0.2" });
    expect((await call("POST", "/v1/machines", { name: "beta" }, { "If-Match": await etag() })).status).toBe(409);
    expect((await call("POST", "/v1/machines", { name: "gamma", cwd: "/x" }, { "If-Match": await etag() })).status).toBe(400);
    expect((await call("POST", "/v1/machines", { name: "bad name" }, { "If-Match": await etag() })).status).toBe(400);
    expect((await call("DELETE", "/v1/machines/acme", undefined, { "If-Match": await etag() })).status).toBe(409);
    const gone = await call("DELETE", "/v1/machines/beta", undefined, { "If-Match": await etag() });
    expect(gone.status).toBe(200);
    expect((await json(gone)).deleted).toBe("beta");
    expect((await call("GET", "/v1/machines/beta")).status).toBe(404);
    expect((await call("DELETE", "/v1/machines/beta", undefined, { "If-Match": await etag() })).status).toBe(404);
  });

  it("on a hub with no pack yet, POST /v1/machines and POST /v1/wolves create the pack without If-Match (there is no ETag to send); a wolf may be created without a machine", async () => {
    const { call, etag } = await start(null);
    expect((await call("GET", "/v1/pack")).status).toBe(404);
    const made = await call("POST", "/v1/machines", { name: "acme" });
    expect(made.status).toBe(201);
    expect((await json(made)).revision).toBeGreaterThanOrEqual(1);
    expect((await call("POST", "/v1/machines", { name: "beta" })).status).toBe(428);
    const hostless = await call("POST", "/v1/wolves", { name: "ranger" }, { "If-Match": await etag() });
    expect(hostless.status).toBe(201);
    const wolf = (await json(hostless)).wolf;
    expect(wolf).toMatchObject({ name: "ranger", status: "active" });
    expect(wolf.machine).toBeUndefined();
  });

  it("two concurrent first creates on a pack-less hub never lose a machine: each 201 is in the pack, a loser gets 428 or 412", async () => {
    const { call } = await start(null);
    const [a, b] = await Promise.all([call("POST", "/v1/machines", { name: "m-a" }), call("POST", "/v1/machines", { name: "m-b" })]);
    const won = [
      ["m-a", a.status],
      ["m-b", b.status],
    ]
      .filter(([, st]) => st === 201)
      .map(([n]) => n as string);
    expect(won.length).toBeGreaterThanOrEqual(1);
    for (const st of [a.status, b.status]) expect([201, 412, 428]).toContain(st);
    const machines = Object.keys((await json(await call("GET", "/v1/pack"))).pack.machines).sort();
    expect(machines).toEqual(won.sort());
  });

  it("GET /v1/machines/keys is the keys route, not a machine named keys; GET /v1/machines/acme is the pack machine", async () => {
    const { call } = await start();
    expect(await json(await call("GET", "/v1/machines/keys"))).toHaveProperty("keys");
    expect((await json(await call("GET", "/v1/machines/acme"))).machine).toMatchObject({ name: "acme", roles: ["worker"], link: "offline" });
    expect((await call("GET", "/v1/machines/keys2")).status).toBe(404);
  });

  it("names that exist on Object.prototype are not wolves: GET and PATCH are 404, POST creating one is refused with 400, not 409", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    expect((await call("GET", "/v1/wolves/constructor")).status).toBe(404);
    expect((await call("PATCH", "/v1/wolves/__proto__", { roles: {} }, { "If-Match": tag })).status).toBe(404);
    expect((await call("PATCH", "/v1/machines/constructor", { notes: "x" }, { "If-Match": tag })).status).toBe(404);
    expect((await call("DELETE", "/v1/wolves/toString", undefined, { "If-Match": tag })).status).toBe(404);
    expect((await call("POST", "/v1/wolves", { name: "constructor", machine: "acme" }, { "If-Match": tag })).status).toBe(400);
    expect(await etag()).toBe(tag);
  });

  it("POST creates a wolf and PATCH edits it, each one revision; a wolf and a pack patch share one revision sequence", async () => {
    const { call, etag } = await start();
    const noMatch = await call("POST", "/v1/wolves", { name: "ranger", machine: "acme" });
    expect(noMatch.status).toBe(428);
    expect((await json(noMatch)).error.code).toBe("precondition_required");
    const created = await call("POST", "/v1/wolves", { name: "ranger", machine: "acme", roles: { demo: "reader" } }, { "If-Match": await etag() });
    expect(created.status).toBe(201);
    expect(created.headers.get("etag")).toMatch(/\.2"?$/);
    const patched = await call("PATCH", "/v1/wolves/ranger", { tools: ["coding"] }, { "If-Match": created.headers.get("etag")! });
    expect(patched.status).toBe(200);
    expect(patched.headers.get("etag")).toMatch(/\.3"?$/);
    const viaPack = await call("PATCH", "/v1/pack", { patch: { pack: { name: "n" } } }, { "If-Match": patched.headers.get("etag")! });
    expect((await json(viaPack)).revision).toBe(4);
    expect((await json(await call("GET", "/v1/wolves/ranger"))).wolf).toMatchObject({ name: "ranger", machine: "acme", tools: ["coding"], status: "active" });
    expect(await etag()).toBe(viaPack.headers.get("etag"));
  });

  it("POST /v1/wolves with domain and model creates a wolf with that domain role and an API-key main tier; an unknown model is a 400", async () => {
    const { call, etag } = await start();
    const bad = await call("POST", "/v1/wolves", { name: "howler", machine: "acme", domain: "demo", model: "no-such-model" }, { "If-Match": await etag() });
    expect(bad.status).toBe(400);
    const ok = await call("POST", "/v1/wolves", { name: "howler", machine: "acme", domain: "demo", model: "claude-sonnet-5-5" }, { "If-Match": await etag() });
    expect(ok.status).toBe(201);
    expect((await json(await call("GET", "/v1/wolves/howler"))).wolf).toMatchObject({
      roles: { demo: "contributor" },
      tiers: { main: { provider: "anthropic", model: "claude-sonnet-5-5" } },
    });
  });

  it("POST /v1/wolves refuses a bad or unknown domain, an unknown model and a path-like name, each naming its field", async () => {
    const { call, etag } = await start();
    const post = async (b: Record<string, unknown>) => {
      const r = await call("POST", "/v1/wolves", { machine: "acme", ...b }, { "If-Match": await etag() });
      return { status: r.status, field: (await json(r)).error?.details?.field };
    };
    expect(await post({ name: "howler", domain: "Bad Domain" })).toEqual({ status: 400, field: "domain" });
    expect(await post({ name: "howler", domain: "nowhere" })).toEqual({ status: 400, field: "domain" });
    expect(await post({ name: "howler", model: "no-such-model" })).toEqual({ status: 400, field: "model" });
    expect(await post({ name: "../evil" })).toEqual({ status: 400, field: "name" });
    expect((await call("GET", "/v1/wolves/howler")).status).toBe(404);
  });

  it("shows each wolf's budget: {mode:none} when none was set, the set budget otherwise", async () => {
    const { call, etag } = await start();
    const made = await call("POST", "/v1/wolves", { name: "ranger", machine: "acme" }, { "If-Match": await etag() });
    expect((await json(await call("GET", "/v1/wolves/ranger"))).wolf.budget).toEqual({ mode: "none" });
    await call("PATCH", "/v1/wolves/alpha", { budget: { mode: "soft", perDay: 5 } }, { "If-Match": made.headers.get("etag")! });
    expect((await json(await call("GET", "/v1/wolves/alpha"))).wolf.budget).toEqual({ mode: "soft", perDay: 5 });
  });

  it("rejects a wolf named owner, an unknown machine, a status patch, and a cwd or workspace field (it belongs in the machine's local.yaml)", async () => {
    const { call, etag } = await start();
    expect((await call("POST", "/v1/wolves", { name: "owner", machine: "acme" }, { "If-Match": await etag() })).status).toBe(400);
    expect((await call("POST", "/v1/wolves", { name: "howler", machine: "nowhere" }, { "If-Match": await etag() })).status).toBe(400);
    expect((await call("POST", "/v1/wolves", { name: "howler", machine: "acme", cwd: "/tmp/x" }, { "If-Match": await etag() })).status).toBe(400);
    const tag = await etag();
    const cwd = await call("PATCH", "/v1/wolves/alpha", { workspace: "/tmp/x" }, { "If-Match": tag });
    expect(cwd.status).toBe(400);
    expect((await json(cwd)).error.message).toContain("local.yaml");
    expect((await call("PATCH", "/v1/wolves/alpha", { status: "retired" }, { "If-Match": tag })).status).toBe(400);
    expect(await etag()).toBe(tag);
  });

  it("DELETE refuses an active wolf (409) and removes a retired one", async () => {
    const { call, etag } = await start();
    expect((await call("DELETE", "/v1/wolves/alpha", undefined, { "If-Match": await etag() })).status).toBe(409);
    const retired = await call("POST", "/v1/wolves/alpha/retire", undefined, { "If-Match": await etag() });
    expect(retired.status).toBe(200);
    const del = await call("DELETE", "/v1/wolves/alpha", undefined, { "If-Match": retired.headers.get("etag")! });
    expect(del.status).toBe(200);
    expect((await call("GET", "/v1/wolves/alpha")).status).toBe(404);
  });

  it("GET /v1/wolves lists the pack's wolves with their machine as host", async () => {
    const { call } = await start();
    const hub = await json(await call("GET", "/v1/wolves"));
    expect(hub.wolves.map((w: { name: string }) => w.name)).toEqual(["alpha"]);
    expect(hub.wolves[0]).toMatchObject({ id: "alpha", host: "acme", status: "offline" });
  });
});

describe("retire", () => {
  const withItems = async (writeGate?: () => void) => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-pack-routes-"));
    tmp.push(dir);
    {
      const k = loadOrCreateSigningKey(dir);
      await writePack(dir, { ...basePack(), signing: { alg: "ed25519", publicKey: k.publicKeyPem, kid: k.kid } }, { expectRevision: 0 });
    } // published already: see start()
    const roots = hubRoots(dir);
    const a = createWork(roots, { kind: "feature", domain: "demo", title: "First", assignee: "alpha" });
    const b = createWork(roots, { kind: "feature", domain: "demo", title: "Second", assignee: "alpha" });
    seedAllTokens(dir);
    const hub = await createRawHubServer({ dataDir: dir, writeGate });
    servers.push(hub);
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      fetch(hub.url + path, {
        method,
        headers: { "Content-Type": "application/json", ...OP, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const etag = async () => (await call("GET", "/v1/pack")).headers.get("etag")!;
    return { dir, hub, roots, ids: [a.id, b.id], call, etag };
  };

  it("hands the wolf's open items to the owner and marks it retired in one revision; retiring again changes nothing", async () => {
    const { roots, ids, call, etag } = await withItems();
    const r = await call("POST", "/v1/wolves/alpha/retire", undefined, { "If-Match": await etag() });
    expect(r.status).toBe(200);
    const body = await json(r);
    expect([...body.reassigned].sort()).toEqual([...ids].sort());
    expect(body.wolf.status).toBe("retired");
    expect(r.headers.get("etag")).toMatch(/\.2"?$/);
    for (const id of ids) expect(loadWorkState(roots).get(id as never)?.assignee).toBe("owner");
    const again = await call("POST", "/v1/wolves/alpha/retire", undefined, { "If-Match": r.headers.get("etag")! });
    expect(again.status).toBe(200);
    expect((await json(again)).reassigned).toEqual([]);
    expect(again.headers.get("etag")).toBe(r.headers.get("etag"));
  });

  it("a work-store failure leaves the pack unchanged, the wolf active and its items untouched; a retry finishes", async () => {
    let writes = 0;
    let fail = true;
    const { ids, roots, call, etag } = await withItems(() => {
      if (fail && ++writes === 1) throw new Error("disk gone");
    });
    const tag = await etag();
    const r = await call("POST", "/v1/wolves/alpha/retire", undefined, { "If-Match": tag });
    expect(r.status).toBe(502); // engine_error
    expect(await json(r)).toMatchObject({ error: { code: "engine_error" } });
    expect(await etag()).toBe(tag);
    expect((await json(await call("GET", "/v1/wolves/alpha"))).wolf.status).toBe("active");
    fail = false;
    const retry = await call("POST", "/v1/wolves/alpha/retire", undefined, { "If-Match": tag });
    expect(retry.status).toBe(200);
    for (const id of ids) expect(loadWorkState(roots).get(id as never)?.assignee).toBe("owner");
  });

  it("reassignTo hands the items to that active wolf; an unknown target is 400 and changes nothing", async () => {
    const { roots, ids, call, etag } = await withItems();
    const made = await call("POST", "/v1/wolves", { name: "ranger", machine: "acme" }, { "If-Match": await etag() });
    const tag = made.headers.get("etag")!;
    expect((await call("POST", "/v1/wolves/alpha/retire", { reassignTo: "ghost" }, { "If-Match": tag })).status).toBe(400);
    expect(await etag()).toBe(tag);
    const ok = await call("POST", "/v1/wolves/alpha/retire", { reassignTo: "ranger" }, { "If-Match": tag });
    expect(ok.status).toBe(200);
    for (const id of ids) expect(loadWorkState(roots).get(id as never)?.assignee).toBe("ranger");
  });

  it("an empty chunked body reads as {} (default reassignee owner)", async () => {
    const { hub, ids, roots, etag } = await withItems();
    const tag = await etag();
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        hub.url + "/v1/wolves/alpha/retire",
        { method: "POST", headers: { ...OP, "If-Match": tag, "Transfer-Encoding": "chunked", "Content-Type": "application/json" } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(200);
    for (const id of ids) expect(loadWorkState(roots).get(id as never)?.assignee).toBe("owner");
  });
});

it("a save of the service blocks stays a success without a helper, though the pack could not be read again", async () => {
  const { call } = await start();
  const etag = (await call("GET", "/v1/pack")).headers.get("etag")!;
  unreadableText.value = "blocked.example.com";
  const res = await call("PATCH", "/v1/pack", { patch: { serviceBlocks: [{ service: "https://blocked.example.com" }] } }, { "If-Match": etag });
  expect(res.status).toBe(200);
});
