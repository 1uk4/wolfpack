/** /v1/pack, /v1/machines, /v1/wolves: the one hub write path for the pack, one revision per write, ETag = <epoch>.<revision>. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PackFile } from "@wolfpack/protocol";
import { createHubServer as createRawHubServer, type HubServer } from "./server.js";
import { OP, seedTokens, workerHeaders } from "./testing/tokens.js";
import { writePack } from "./pack-file.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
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
  wolves: { alpha: { machine: "acme", status: "active", budget: { mode: "none" }, reads: [], plugins: [] } },
});

async function start(seed: PackFile | undefined = basePack()) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-pack-routes-"));
  tmp.push(dir);
  if (seed) await writePack(dir, seed, { expectRevision: 0 });
  seedTokens(dir, ["h-acme"]);
  const hub = await createRawHubServer({ dataDir: dir });
  servers.push(hub);
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, actor = OP) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...actor, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const etag = async () => (await call("GET", "/v1/pack")).headers.get("etag")!;
  return { hub, dir, call, etag };
}
const json = async (r: Response) => (await r.json()) as Record<string, any>;

describe("pack routes", () => {
  it("GET returns the pack with an ETag; If-None-Match answers 304", async () => {
    const { call } = await start();
    const r = await call("GET", "/v1/pack");
    expect(r.status).toBe(200);
    const tag = r.headers.get("etag")!;
    expect(tag).toMatch(/^"?[0-9a-f]{8}\.1"?$/);
    expect((await json(r)).pack.wolves.alpha.machine).toBe("acme");
    expect((await call("GET", "/v1/pack", undefined, { "If-None-Match": tag })).status).toBe(304);
  });

  it("a write without If-Match is 428; a stale one is 409 with the current etag", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const none = await call("PATCH", "/v1/pack", { patch: { pack: { name: "x" } } });
    expect(none.status).toBe(428);
    expect((await json(none)).code).toBe("precondition_required");
    expect((await call("PATCH", "/v1/pack", { patch: { pack: { name: "one" } } }, { "If-Match": tag })).status).toBe(200);
    const stale = await call("PATCH", "/v1/pack", { patch: { pack: { name: "two" } } }, { "If-Match": tag });
    expect(stale.status).toBe(409);
    expect((await json(stale)).details.etag).toMatch(/\.2$/);
  });

  it("PATCH is a merge patch: null deletes a key, one revision per call, and revision is not patchable", async () => {
    const { call, etag } = await start();
    const r = await call("PATCH", "/v1/pack", { patch: { machines: { acme: { notes: "rack 1" }, beta: { roles: [], channel: "main" } }, wolves: { alpha: { reads: ["demo"] } } } }, { "If-Match": await etag() });
    expect(r.status).toBe(200);
    const body = await json(r);
    expect(body.revision).toBe(2);
    expect(body.pack.machines.acme).toEqual({ roles: ["worker"], channel: "stable", notes: "rack 1" });
    expect(body.pack.wolves.alpha.reads).toEqual(["demo"]);
    const del = await call("PATCH", "/v1/pack", { patch: { machines: { beta: null } } }, { "If-Match": r.headers.get("etag")! });
    expect((await json(del)).revision).toBe(3);
    expect((await json(await call("GET", "/v1/pack"))).pack.machines.beta).toBeUndefined();
    const rev = await call("PATCH", "/v1/pack", { patch: { revision: 99 } }, { "If-Match": del.headers.get("etag")! });
    expect(rev.status).toBe(400);
  });

  it("PUT replaces the pack; unknown keys and secret-looking keys are 400 and change nothing", async () => {
    const { call, etag } = await start();
    const tag = await etag();
    const next = { ...basePack(), pack: { id: "demo", name: "renamed", owner: "owner" } };
    const unknown = await call("PUT", "/v1/pack", { pack: { ...next, bogus: 1 } }, { "If-Match": tag });
    expect(unknown.status).toBe(400);
    const secret = await call("PATCH", "/v1/pack", { patch: { wolves: { alpha: { runtime: { memory: { apiKey: "x" } } } } } }, { "If-Match": tag });
    expect(secret.status).toBe(400);
    expect(await etag()).toBe(tag);
    const ok = await call("PUT", "/v1/pack", { pack: next }, { "If-Match": tag });
    expect(ok.status).toBe(200);
    expect((await json(ok)).revision).toBe(2);
  });

  it("a worker token cannot write the pack", async () => {
    const { call, etag } = await start();
    const r = await call("PATCH", "/v1/pack", { patch: { pack: { name: "x" } } }, { "If-Match": await etag() }, workerHeaders("h-acme"));
    expect(r.status).toBe(403);
  });
});
