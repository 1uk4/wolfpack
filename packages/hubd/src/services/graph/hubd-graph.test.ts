/** GET /v1/graph: the pack structure snapshot, scoped per token, cached 5 s on KB, work and inventory revisions. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contentHash } from "@wolfpack/kb-store/shared";
import { appendWorkLedger, createWork, linkWork } from "@wolfpack/kb-store/client";
import { hubRoots } from "../../ports/layout.js";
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
  const dir = mkdtempSync(join(tmpdir(), "hubd-graph-"));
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
  // work: alpha feature F with tasks T1 and T2 (T2 depends on T1), a graduated alpha task, and a beta feature
  const roots = hubRoots(dir);
  const mk = (domain: string, kind: string, title: string, partOf?: string) =>
    createWork(roots, { kind, domain, title, assignee: "a", ...(partOf ? { partOf } : {}), ...(kind === "task" ? { successCriteria: "ok" } : {}) } as never)
      .id as string;
  const feat = mk("alpha", "feature", "Alpha feature");
  const t1 = mk("alpha", "task", "Alpha one", feat);
  const t2 = mk("alpha", "task", "Alpha two", feat);
  linkWork(roots, t2, "depends_on", t1);
  const grad = mk("alpha", "task", "Alpha old", feat);
  appendWorkLedger(roots, [{ type: "work.graduated", id: grad, at: "2026-09-30T10:00:00.000Z" }]);
  const betaFeat = mk("beta", "feature", "Beta feature");
  const work = { feat, t1, t2, grad, betaFeat };
  const clock = { t: 1_000_000 };
  const hub = await createHubServer({ dataDir: dir, kbPollMs: 0, kbSettleMs: -1, now: () => clock.t });
  servers.push(hub);
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const d of ["alpha", "beta"]) expect((await packSeeder(hub.url, OP_HEADERS).workspace(d)).status).toBe(201);
  for (const h of ["h1", "h2"]) expect((await packSeeder(hub.url, OP_HEADERS).machine(h)).status).toBe(201);
  expect((await packSeeder(hub.url, OP_HEADERS).wolf("w1", { host: "h1", domains: ["alpha"] })).status).toBe(201);
  expect((await packSeeder(hub.url, OP_HEADERS).wolf("w2", { host: "h2", domains: ["beta"] })).status).toBe(201);
  const r = await call(
    "POST",
    "/v1/pair",
    {},
    { code: createTokenStore(dir).mintPairingCode({ kind: "worker", hostId: "h1" }).code, label: "t", kind: "worker", hostId: "h1" },
  );
  const w1 = { Authorization: `Bearer ${((await r.json()) as { token: string }).token}` };
  return { dir, hub, clock, call, w1, work };
}

type G = { v: number; nodes: { id: string; kind: string }[]; edges: { from: string; to: string; kind: string }[] };
const ids = (g: G) => g.nodes.map((n) => n.id);

describe("GET /v1/graph", () => {
  it("draws open work items with child-of and depends-on edges; a worker sees only its workspace's items; a work change shows inside the cache window", async () => {
    const { call, w1, work } = await setup();
    const owner = (await (await call("GET", "/v1/graph", OP_HEADERS)).json()) as G & {
      nodes: { id: string; kind: string; label: string; workspace?: string }[];
    };
    const w = (id: string) => `work:${id}`;
    expect(
      owner.nodes
        .filter((n) => n.kind === "work-item")
        .map((n) => [n.id, n.label, n.workspace])
        .sort(),
    ).toEqual(
      [
        [w(work.feat), "Alpha feature", "alpha"],
        [w(work.t1), "Alpha one", "alpha"],
        [w(work.t2), "Alpha two", "alpha"],
        [w(work.betaFeat), "Beta feature", "beta"],
      ].sort(),
    );
    expect(
      owner.edges
        .filter((e) => e.kind === "child-of" || e.kind === "depends-on")
        .map((e) => `${e.from} ${e.kind} ${e.to}`)
        .sort(),
    ).toEqual([`${w(work.t1)} child-of ${w(work.feat)}`, `${w(work.t2)} child-of ${w(work.feat)}`, `${w(work.t2)} depends-on ${w(work.t1)}`].sort());
    const worker = (await (await call("GET", "/v1/graph", w1)).json()) as G;
    expect(
      ids(worker)
        .filter((i) => i.startsWith("work:"))
        .sort(),
    ).toEqual([w(work.feat), w(work.t1), w(work.t2)].sort());
    expect(JSON.stringify(worker)).not.toContain(work.betaFeat);
    // a work write inside the 5 s cache window invalidates the snapshot
    expect((await call("PATCH", `/v1/work/${work.t1}`, OP_HEADERS, { title: "Renamed one" })).status).toBe(200);
    const again = (await (await call("GET", "/v1/graph", OP_HEADERS)).json()) as { nodes: { id: string; label: string }[] };
    expect(again.nodes.find((n) => n.id === w(work.t1))?.label).toBe("Renamed one");
  });

  it("401 without a token; the owner sees every workspace, wolf and entry; a worker only its subscribed workspace and host", async () => {
    const { call, w1 } = await setup();
    expect((await call("GET", "/v1/graph", {})).status).toBe(401);
    const owner = (await (await call("GET", "/v1/graph", OP_HEADERS)).json()) as G;
    expect(owner.v).toBe(1);
    expect(ids(owner)).toEqual(
      expect.arrayContaining([
        "hub",
        "mach:h1",
        "mach:h2",
        "ws:alpha",
        "ws:beta",
        "wolf:w1",
        "wolf:w2",
        "ent:kb-alpha-aaaaaaa",
        "ent:kb-beta-bbbbbbb",
        "dom:alpha",
        "dom:beta",
      ]),
    );
    const worker = (await (await call("GET", "/v1/graph", w1)).json()) as G;
    expect(
      ids(worker)
        .filter((i) => !i.startsWith("work:"))
        .sort(),
    ).toEqual(["dom:alpha", "ent:kb-alpha-aaaaaaa", "hub", "mach:h1", "wolf:w1", "ws:alpha"]);
    // whole tokens only (dom:beta, wolf:w2, mach:h2, work-beta-…): a random work id such as work-alpha-4Vh2Kdr must not match
    expect(JSON.stringify(worker)).not.toMatch(/(?<![A-Za-z0-9])(beta|w2|h2)(?![A-Za-z0-9])/);
  });

  it("a worker asking for a foreign workspace gets exactly the answer for one that does not exist", async () => {
    const { call, w1 } = await setup();
    expect((await call("GET", "/v1/graph?workspace=alpha", w1)).status).toBe(200);
    const foreign = await call("GET", "/v1/graph?workspace=beta", w1);
    const missing = await call("GET", "/v1/graph?workspace=zzz", w1);
    expect([foreign.status, missing.status]).toEqual([404, 404]);
    const noId = (t: string) => t.replace(/"requestId":"[^"]*"/g, "");
    expect(noId((await foreign.text()).replace("beta", "zzz"))).toBe(noId(await missing.text())); // requestId differs per answer
    expect((await call("GET", "/v1/graph?workspace=beta", OP_HEADERS)).status).toBe(200);
    expect((await call("GET", "/v1/graph?workspace=zzz", OP_HEADERS)).status).toBe(404);
  });

  it("serves the cached body for 5 s; a KB commit or a new wolf shows at once; the owner's snapshot never reaches a worker", async () => {
    const { dir, clock, call, w1, hub } = await setup();
    const get = async (h: Record<string, string>) => (await (await call("GET", "/v1/graph", h)).json()) as G;
    const first = await get(OP_HEADERS);
    // a file dropped in without a revision bump: still the cached body inside the window
    writeFileSync(join(dir, "kb", "base", "domains", "alpha", "entries", "kb-alpha-ccccccc.md"), entry("alpha", "kb-alpha-ccccccc"));
    expect(ids(await get(OP_HEADERS))).toEqual(ids(first));
    // a worker asking in the same window must not be handed the owner's cached body
    expect(ids(await get(w1))).not.toContain("ent:kb-beta-bbbbbbb");
    // KB revision change
    const content = entry("alpha", "kb-alpha-ddddddd");
    const commit = await call("POST", "/v1/kb/commits", OP_HEADERS, {
      changes: [{ op: "create", domain: "alpha", path: "entries/kb-alpha-ddddddd.md", content, contentHash: contentHash(content), prevHash: null }],
    });
    expect(commit.status).toBe(200);
    expect(ids(await get(OP_HEADERS))).toContain("ent:kb-alpha-ddddddd");
    // the inventory revision
    expect((await packSeeder(hub.url, OP_HEADERS).wolf("w3", { host: "h1", domains: ["alpha"] })).status).toBe(201);
    expect(ids(await get(OP_HEADERS))).toContain("wolf:w3");
    clock.t += 5_001;
    expect(ids(await get(OP_HEADERS))).toContain("ent:kb-alpha-ccccccc");
  });
});
