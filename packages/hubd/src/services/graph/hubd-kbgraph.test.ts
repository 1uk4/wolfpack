/** GET /v1/kb/graph: built from the hub's own KB copy, scoped to the domains the token may read. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { createTokenStore } from "../auth/auth.js";
import { OP as OP_HEADERS, seedTokens } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const entry = (domain: string, id: string) => `---\nid: ${id}\ntitle: "T ${id}"\ndomain: ${domain}\n---\n\n# T\n\nBody.\n`;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kbgraph-"));
  tmp.push(dir);
  const base = join(dir, "kb", "base");
  mkdirSync(base, { recursive: true });
  for (const [d, id] of [
    ["alpha", "kb-alpha-aaaaaaa"],
    ["beta", "kb-beta-bbbbbbb"],
  ] as const) {
    mkdirSync(join(base, "domains", d, "entries"), { recursive: true });
    writeFileSync(join(base, "domains", d, "entries", `${id}.md`), entry(d, id));
  }
  seedTokens(dir);
  const hub = await createHubServer({ dataDir: dir, kbPollMs: 0, kbSettleMs: -1 });
  servers.push(hub);
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { dir, hub, call };
}

type G = { nodes: { id: string; kind: string }[]; domains: { name: string }[]; domain: string | null };

describe("hub KB graph", () => {
  it("401 without a token; owner sees all domains; a worker only its subscribed ones; explicit forbidden domain is 403", async () => {
    const { dir, hub, call } = await setup();
    expect((await call("GET", "/v1/kb/graph", {})).status).toBe(401);

    const owner = await call("GET", "/v1/kb/graph", OP_HEADERS);
    expect(owner.status).toBe(200);
    const og = (await owner.json()) as G;
    expect(og.domains.map((d) => d.name)).toEqual(["alpha", "beta"]);
    expect(
      og.nodes
        .filter((n) => n.kind === "domain")
        .map((n) => n.id)
        .sort(),
    ).toEqual(["dom:alpha", "dom:beta"]);
    expect(og.nodes.some((n) => n.id === "ent:kb-beta-bbbbbbb")).toBe(true);

    for (const d of ["alpha", "beta"]) expect((await packSeeder(hub.url, OP_HEADERS).workspace(d)).status).toBe(201);
    expect((await packSeeder(hub.url, OP_HEADERS).machine("h1")).status).toBe(201);
    expect((await packSeeder(hub.url, OP_HEADERS).wolf("w1", { host: "h1", domains: ["alpha"] })).status).toBe(201);
    const store = createTokenStore(dir);
    const r = await call(
      "POST",
      "/v1/pair",
      {},
      { code: store.mintPairingCode({ kind: "worker", hostId: "h1" }).code, label: "t", kind: "worker", hostId: "h1" },
    );
    const w1 = { Authorization: `Bearer ${((await r.json()) as { token: string }).token}` };

    const wg = (await (await call("GET", "/v1/kb/graph", w1)).json()) as G;
    expect(wg.domains.map((d) => d.name)).toEqual(["alpha"]);
    expect(wg.nodes.some((n) => n.id === "dom:beta" || n.id === "ent:kb-beta-bbbbbbb")).toBe(false);
    expect((await call("GET", "/v1/kb/graph?domain=alpha", w1)).status).toBe(200);
    for (const d of ["beta", "zzz"]) expect((await call("GET", `/v1/kb/graph?domain=${d}`, w1)).status, d).toBe(403);
    expect((await call("GET", "/v1/kb/graph?domain=zzz", OP_HEADERS)).status).toBe(404);
    expect(((await (await call("GET", "/v1/kb/graph?domain=beta", OP_HEADERS)).json()) as G).domain).toBe("beta");
    void hub;
  });

  it("archived and graduated work items, and their children, are hidden unless archivedWork is on (the Work API decides, not the KB copy's files)", async () => {
    const { dir, hub, call } = await setup();
    await packSeeder(hub.url, OP_HEADERS).workspace("alpha");
    const mk = async (title: string, partOf?: string) =>
      (
        (await (
          await call("POST", "/v1/work", OP_HEADERS, {
            kind: partOf ? "task" : "feature",
            domain: "alpha",
            title,
            assignee: "wa",
            body: "x",
            ...(partOf ? { partOf } : {}),
          })
        ).json()) as { id: string }
      ).id;
    const live = await mk("Live");
    const arch = await mk("Archived");
    const archKid = await mk("ArchKid", arch);
    const grad = await mk("Graduated");
    const gradKid = await mk("GradKid", grad);
    const pr = await call("PATCH", `/v1/work/${arch}`, OP_HEADERS, { stage: "archived" });
    expect(pr.status, await pr.clone().text()).toBe(200);
    const c = [{ id: "t9", title: "T", summary: "s", body: "b", initiative: false, history: [] }];
    expect((await call("POST", `/v1/work/${grad}/graduate-direct`, OP_HEADERS, { contributions: c, via: "work" })).status).toBe(200);
    // The KB copy's work files are a stale export: every item reads as live there. Only the hub's ledger knows what is archived.
    const wdir = join(dir, "kb", "base", "domains", "alpha", "work");
    mkdirSync(wdir, { recursive: true });
    for (const [id, partOf] of [[live], [arch], [archKid, arch], [grad], [gradKid, grad]] as [string, string?][]) {
      writeFileSync(
        join(wdir, `${id}.md`),
        `---\nid: ${id}\nnodeType: work\ndomain: alpha\nkind: ${partOf ? "task" : "feature"}\ntitle: T ${id}\nstage: plan\nassignee: wa\ncreated: 2026-01-01\nupdated: 2026-01-01\n${partOf ? `partOf: ${partOf}\n` : ""}---\n\nBody.\n`,
      );
    }
    const work = async (q: string) =>
      ((await (await call("GET", `/v1/kb/graph?domain=alpha${q}`, OP_HEADERS)).json()) as G).nodes
        .filter((n) => n.kind === "work")
        .map((n) => n.id)
        .sort();
    expect(await work("")).toEqual([`work:${live}`]);
    expect(await work("&archivedWork=true")).toEqual([live, arch, archKid, grad, gradKid].map((i) => `work:${i}`).sort());
  });

  it("GET /v1/kb/entries/:id: owner reads either domain; a worker gets 404 outside its grant; 401 without a token; traversal rejected", async () => {
    const { dir, hub, call } = await setup();
    expect((await call("GET", "/v1/kb/entries/kb-alpha-aaaaaaa", {})).status).toBe(401);
    for (const [id, dom] of [
      ["kb-alpha-aaaaaaa", "alpha"],
      ["kb-beta-bbbbbbb", "beta"],
    ]) {
      const r = await call("GET", `/v1/kb/entries/${id}`, OP_HEADERS);
      expect(r.status).toBe(200);
      const e = (await r.json()) as { id: string; domain: string; body: string };
      expect([e.id, e.domain]).toEqual([id, dom]);
    }
    for (const d of ["alpha", "beta"]) expect((await packSeeder(hub.url, OP_HEADERS).workspace(d)).status).toBe(201);
    expect((await packSeeder(hub.url, OP_HEADERS).machine("h1")).status).toBe(201);
    expect((await packSeeder(hub.url, OP_HEADERS).wolf("w1", { host: "h1", domains: ["alpha"] })).status).toBe(201);
    const store = createTokenStore(dir);
    const r = await call(
      "POST",
      "/v1/pair",
      {},
      { code: store.mintPairingCode({ kind: "worker", hostId: "h1" }).code, label: "t", kind: "worker", hostId: "h1" },
    );
    const w1 = { Authorization: `Bearer ${((await r.json()) as { token: string }).token}` };
    expect((await call("GET", "/v1/kb/entries/kb-alpha-aaaaaaa", w1)).status).toBe(200);
    const forbidden = await call("GET", "/v1/kb/entries/kb-beta-bbbbbbb", w1);
    const missing = await call("GET", "/v1/kb/entries/kb-nope-zzzzzzz", w1);
    expect([forbidden.status, missing.status]).toEqual([404, 404]);
    const noId = (t: string) => t.replace(/"requestId":"[^"]*"/g, "");
    expect(noId(await forbidden.text())).toBe(noId((await missing.text()).replace("kb-nope-zzzzzzz", "kb-beta-bbbbbbb"))); // same body: nothing to probe
    for (const bad of ["..%2F..%2Fdomains.yaml", "%2e%2e", ".hidden", "a%2Fb"])
      expect([400, 404], bad).toContain((await call("GET", `/v1/kb/entries/${bad}`, OP_HEADERS)).status);
    expect((await call("GET", "/v1/kb/entries/..%2F..%2Fdomains.yaml", OP_HEADERS)).status).not.toBe(200);
  });

  it("a work change shows in the next graph (every variant); an unchanged hub serves the cached body", async () => {
    const { call } = await setup();
    type W = { nodes: { id: string }[] };
    const get = async (q: string) => (await call("GET", `/v1/kb/graph${q}`, OP_HEADERS)).text();
    const variants = ["?archivedWork=0", "?archivedWork=1"];
    const before = await Promise.all(variants.map(get));
    expect(await Promise.all(variants.map(get))).toEqual(before); // no change: same cached body
    const f = await call("POST", "/v1/work", OP_HEADERS, { kind: "feature", domain: "alpha", title: "Fresh feature", assignee: "howler" });
    expect(f.status).toBe(201);
    const { id } = (await f.json()) as { id: string };
    for (const q of variants)
      expect(
        (JSON.parse(await get(q)) as W).nodes.map((n) => n.id),
        q,
      ).toContain(`work:${id}`);
    const after = await Promise.all(variants.map(get));
    expect(await Promise.all(variants.map(get))).toEqual(after); // cached again once the change is in
  });

  it("when the work state cannot be read it still answers from the KB copy and logs the fallback once", async () => {
    const { dir, hub, call } = await setup();
    // A domain dir that is not a valid domain id makes the merged work read throw.
    const bad = join(dir, "kb", "base", "domains", "Bad_Domain", "entries");
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, "kb-bad-ccccccc.md"), entry("Bad_Domain", "kb-bad-ccccccc"));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const q of ["?archivedWork=0", "?archivedWork=1"]) {
        const r = await call("GET", `/v1/kb/graph${q}`, OP_HEADERS);
        expect(r.status).toBe(200);
        expect(((await r.json()) as G).nodes.some((n) => n.id === "ent:kb-alpha-aaaaaaa")).toBe(true);
      }
      expect(err.mock.calls.filter((c) => String(c[0]).includes("kb graph"))).toHaveLength(1);
    } finally {
      err.mockRestore();
    }
  });
});
