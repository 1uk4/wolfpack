/** GET /v1/kb/commits: the commit list built from the revision log and the ledger (work-wolfpack-oaAwox1; ADR 0009). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentHash } from "@wolfpack/kb/shared";
import { createTokenStore } from "./auth.js";
import { createHubServer, type HubServer } from "./server.js";
import { seedTokens } from "./testing/tokens.js";

const dirs: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const A = "kb-alpha-aaaaaaa";
const B = "kb-alpha-bbbbbbb";
const Z = "kb-beta-zzzzzzz";
const entry = (domain: string, id: string) => `---\nid: ${id}\ntitle: "T ${id}"\ndomain: ${domain}\n---\n\n# T ${id}\n\nBody of ${id}.\n`;
const create = (domain: string, id: string) => {
  const content = entry(domain, id);
  return { op: "create", domain, path: `entries/${id}.md`, content, contentHash: contentHash(content), prevHash: null };
};

async function start() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbcommitlist-"));
  dirs.push(dir);
  mkdirSync(join(dir, "kb", "base", "domains", "alpha", "entries"), { recursive: true });
  mkdirSync(join(dir, "kb", "base", "domains", "beta", "entries"), { recursive: true });
  writeFileSync(join(dir, "kb", "base", "domains.yaml"), "domains:\n  alpha:\n    label: Alpha\n  beta:\n    label: Beta\n");
  seedTokens(dir);
  const hub = await createHubServer({ dataDir: dir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  hubs.push(hub);
  const s = createTokenStore(dir);
  const mk = (kind: "console" | "worker", owner: boolean, hostId?: string) => {
    const r = s.redeem(s.mintPairingCode({ kind, hostId }).code, "t", kind, hostId);
    if (owner) s.setOwner(r.tokenId, true);
    return { Authorization: `Bearer ${r.token}`, "Content-Type": "application/json" };
  };
  const owner = mk("console", true);
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    fetch(hub.url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const commit = async (...changes: unknown[]) => expect((await call("POST", "/v1/kb/commits", owner, { changes })).status).toBe(200);
  return { hub, dir, owner, call, commit, mk };
}
type Ref = { commit: string; domain: string; at: string; message: string; revisions: { from: number; to: number }; files: { path: string; op: string }[]; action?: string; actor?: string; reason?: string };
const list = async (t: Awaited<ReturnType<typeof start>>, q = "", headers = t.owner) => {
  const r = await t.call("GET", `/v1/kb/commits${q}`, headers);
  return { status: r.status, body: (await r.json()) as { items: Ref[]; next: string | null } };
};

describe("GET /v1/kb/commits", () => {
  it("lists one commit per batch, newest first, with its files and revision range", async () => {
    const t = await start();
    await t.commit(create("alpha", A), create("alpha", B)); // one batch, two files
    await t.commit(create("beta", Z));
    const { status, body } = await list(t);
    expect(status).toBe(200);
    expect(body.next).toBeNull();
    expect(body.items.map((c) => [c.domain, c.files.length, c.revisions])).toEqual([["beta", 1, { from: 1, to: 1 }], ["alpha", 2, { from: 1, to: 2 }]]);
    expect(body.items[1]!.files.map((f) => f.path).sort()).toEqual([`entries/${A}.md`, `entries/${B}.md`]);
  });

  it("pages with limit and cursor and filters by domain", async () => {
    const t = await start();
    await t.commit(create("alpha", A));
    await t.commit(create("alpha", B));
    await t.commit(create("beta", Z));
    const p1 = await list(t, "?limit=2");
    expect(p1.body.items.map((c) => c.domain)).toEqual(["beta", "alpha"]);
    expect(p1.body.next).not.toBeNull();
    const p2 = await list(t, `?limit=2&cursor=${encodeURIComponent(p1.body.next!)}`);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.items[0]!.files[0]!.path).toBe(`entries/${A}.md`);
    expect(p2.body.next).toBeNull();
    const only = await list(t, "?domain=alpha");
    expect(only.body.items.map((c) => c.domain)).toEqual(["alpha", "alpha"]);
  });

  it("joins the actor and reason of an owner management batch", async () => {
    const t = await start();
    await t.commit(create("alpha", A));
    const body = { ids: [A], reason: "stale" };
    const pv = (await (await t.call("POST", "/v1/kb/entries/retire", t.owner, body)).json()) as { entries: { id: string; hash: string }[] };
    expect((await t.call("POST", "/v1/kb/entries/retire", t.owner, { ...body, confirm: true, expect: Object.fromEntries(pv.entries.map((e) => [e.id, e.hash])) })).status).toBe(200);
    const [newest, oldest] = (await list(t)).body.items;
    expect(newest!.action).toBe("retire");
    expect(newest!.reason).toBe("stale");
    expect(newest!.actor).toMatch(/^operator:/);
    expect(newest!.message).toBe(`retire ${A}: stale`);
    expect(oldest!.actor).toBeUndefined();
  });

  it("hides the reason (and the message that embeds it) from a non-owner, keeps action and actor, and shows all to an owner", async () => {
    const t = await start();
    await t.commit(create("alpha", A));
    const body = { ids: [A], reason: "private note" };
    const pv = (await (await t.call("POST", "/v1/kb/entries/retire", t.owner, body)).json()) as { entries: { id: string; hash: string }[] };
    expect((await t.call("POST", "/v1/kb/entries/retire", t.owner, { ...body, confirm: true, expect: Object.fromEntries(pv.entries.map((e) => [e.id, e.hash])) })).status).toBe(200);
    for (const d of ["alpha"]) expect((await t.call("POST", "/v1/registry/domains", t.owner, { name: d })).status).toBe(201);
    expect((await t.call("POST", "/v1/registry/hosts", t.owner, { name: "h1" })).status).toBe(201);
    expect((await t.call("POST", "/v1/registry/wolves", t.owner, { name: "w1", host: "h1", domains: ["alpha"] })).status).toBe(201);
    const seen = (await list(t, "", t.mk("worker", false, "h1"))).body.items[0]!;
    expect(seen.action).toBe("retire");
    expect(seen.actor).toMatch(/^operator:/);
    expect(seen.reason).toBeUndefined();
    expect(seen.message).toBe(`retire ${A}`);
    const mine = (await list(t)).body.items[0]!;
    expect(mine.reason).toBe("private note");
    expect(mine.message).toBe(`retire ${A}: private note`);
  });

  it("a worker sees only the domains its host subscribes to, and a bad limit is a 400", async () => {
    const t = await start();
    await t.commit(create("alpha", A));
    await t.commit(create("beta", Z));
    for (const d of ["alpha", "beta"]) expect((await t.call("POST", "/v1/registry/domains", t.owner, { name: d })).status).toBe(201);
    expect((await t.call("POST", "/v1/registry/hosts", t.owner, { name: "h1" })).status).toBe(201);
    expect((await t.call("POST", "/v1/registry/wolves", t.owner, { name: "w1", host: "h1", domains: ["alpha"] })).status).toBe(201);
    const w = t.mk("worker", false, "h1");
    expect((await list(t, "", w)).body.items.map((c) => c.domain)).toEqual(["alpha"]);
    const denied = await t.call("GET", "/v1/kb/commits?domain=beta", w);
    expect(denied.status).toBe(403);
    expect((await list(t, "?limit=0")).status).toBe(400);
    expect((await t.call("GET", "/v1/kb/commits", {})).status).toBe(401);
  });
});
