/** Hub KB rebuild: preview writes a plan file, apply commits exactly it under the KB lock while hubd keeps answering, restore undoes it. Operator only. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Engine } from "@wolfpack/engine";
import { readLedger, membershipOf } from "@wolfpack/kb-curate/librarian";
import { createHubServer, type HubServer } from "../../server.js";
import { OP, seedTokens, workerHeaders } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

let n = 0;
const engine = {
  call: async (step: string, schema: { parse: (v: unknown) => unknown }) => {
    if (step === "sectionSummary") return schema.parse({ summary: "about a topic" });
    if (step === "labelSection") return schema.parse({ title: `Topic ${++n} ${["alpha", "beta", "gamma", "delta"][n % 4]}${n}` });
    throw new Error("the split proposal is not available in this test"); // the k-means fallback groups the clusters
  },
  usage: { summarize: () => ({}) },
} as unknown as Engine;
/** Unit vectors: three clusters along axis 1, 2 or 3, read from the entry text. */
let embedderDown = false;
let embedderHang: Promise<void> | undefined;
const embedder = {
  embed: async (text: string) => {
    if (embedderHang) await embedderHang;
    if (embedderDown) throw new Error("embedder unreachable");
    const axis = Number(/axis(\d)/.exec(text)?.[1] ?? 0);
    const jitter = [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7) / 997;
    const v = Array.from({ length: 24 }, (_, d) => (d === 0 ? 3 : 0) + (d === axis ? 1.2 : 0) + (d === 5 + (axis % 3) ? jitter * 0.1 : 0));
    const norm = Math.hypot(...v);
    return v.map((x) => x / norm);
  },
  shouldCompact: () => false,
  compact: () => 0,
} as any;

const ids = Array.from({ length: 27 }, (_, i) => `kb-wp-e${String(i).padStart(2, "0")}`);
const axisOf = (i: number) => 1 + Math.floor(i / 9);

/** A hub with a curator ticking every 20ms and one domain `wp`: 27 entries in 3 clusters, all filed in one old root section. */
async function start(extra: { rebuildWaitMs?: number } = {}) {
  embedderDown = false;
  embedderHang = undefined;
  const dir = mkdtempSync(join(tmpdir(), "hubd-rebuild-"));
  tmp.push(dir);
  seedTokens(dir, ["box"]);
  const eDir = join(dir, "kb", "base", "domains", "wp", "entries");
  mkdirSync(eDir, { recursive: true });
  ids.forEach((id, i) =>
    writeFileSync(
      join(eDir, `${id}.md`),
      `---\nid: ${id}\ntitle: ${id}\ndomain: wp\nsummary: axis${axisOf(i)} entry ${i}\nsection: sec-wp-root00\n---\n\n# ${id}\n\naxis${axisOf(i)} entry ${i}\n\nbody ${i}\n`,
    ),
  );
  mkdirSync(join(dir, "sections"), { recursive: true });
  writeFileSync(
    join(dir, "sections", "_sections.json"),
    JSON.stringify([
      {
        id: "sec-wp-root00",
        domain: "wp",
        parent: null,
        depth: 0,
        label: "root",
        title: "Root",
        centroid: [],
        memberCount: 27,
        childIds: [],
        summary: "r",
        summaryHash: "",
        dirty: false,
        memberCountAtLastLabel: 0,
        created: "x",
        updated: "x",
      },
    ]),
  );
  const hub = await createHubServer({
    dataDir: dir,
    port: 0,
    ...extra,
    curator: { enabled: true, pollMs: 20, splitAbove: 1000, createEngine: () => engine, getEmbedder: () => embedder },
  }); // splitAbove: idle ticks would otherwise split the 27-entry root under the rebuild
  servers.push(hub);
  const post = (path: string, body: unknown, headers: Record<string, string> = OP) =>
    fetch(hub.url + path, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const seed = packSeeder(hub.url, OP);
  await seed.workspace("wp");
  const get = (path: string, headers: Record<string, string> = OP) => fetch(hub.url + path, { headers });
  const revision = async () => ((await (await get("/v1/kb/domains/wp/manifest")).json()) as { revision: number }).revision;
  const sectionOf = (id: string) => membershipOf(hub.roots, "wp").map.get(id)!; // _sections.json is the membership (a legacy line is the fallback)
  return { hub, dir, post, get, revision, sectionOf };
}

const FLAGS = { from: "current", applyCrossMoves: false, approvedCrossMoves: [], allowCollapse: false, allowKmeansFallback: true };

async function previewed(s: Awaited<ReturnType<typeof start>>) {
  const r = await s.post("/v1/admin/kb/rebuild/preview", { domain: "wp", flags: FLAGS });
  expect(r.status).toBe(202);
  const { jobId } = (await r.json()) as { jobId: string };
  for (let i = 0; i < 500; i++) {
    const list = (await (await s.get("/v1/admin/kb/rebuild/plans")).json()) as {
      jobs: Array<{ jobId: string; state: string; planId?: string; error?: string }>;
    };
    const job = list.jobs.find((j) => j.jobId === jobId)!;
    if (job.state === "failed") throw new Error(`preview failed: ${job.error}`);
    if (job.state === "done") return job.planId!;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("preview did not finish");
}

describe("hub KB rebuild", () => {
  it("apply under a live curator keeps the API answering, applies exactly the plan and bumps the revision", async () => {
    const s = await start();
    const planId = await previewed(s);
    const plan = JSON.parse(readFileSync(join(s.dir, "rebuild-plans", `${planId}.json`), "utf-8")) as { assignment: Array<[string, string]>; tree: unknown[] };
    expect(plan.tree.length).toBeGreaterThan(1);
    const before = await s.revision();
    const statuses: number[] = [];
    let stop = false;
    const poller = (async () => {
      while (!stop) {
        statuses.push((await s.get("/v1/kb/domains/wp/manifest")).status);
        await new Promise((r) => setTimeout(r, 2));
      }
    })();
    const r = await s.post("/v1/admin/kb/rebuild/apply", { planId, expectFlags: FLAGS });
    stop = true;
    await poller;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ centroids: "set", centroidsMissing: 0 }); // the preview warmed the embedding cache
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((c) => c === 200)).toBe(true);
    for (const [id, sec] of plan.assignment) expect(s.sectionOf(id)).toBe(sec);
    expect(await s.revision()).toBeGreaterThan(before);
    expect(readLedger(s.hub.roots).filter((e) => e.t === "sections_replaced")).toHaveLength(1);
    // the same plan again is refused only if the entries changed; a stale one after an edit is a 409
    writeFileSync(
      join(s.dir, "kb", "base", "domains", "wp", "entries", `${ids[0]}.md`),
      "---\nid: x\ntitle: x\ndomain: wp\nsummary: s\nsection: sec-wp-root00\n---\n\n# x\n\nEDITED\n",
    );
    expect((await s.post("/v1/admin/kb/rebuild/apply", { planId })).status).toBe(409);
  }, 60_000);

  it("a malformed plan file, or one whose domain is not the plan id's, is refused (409/400) before any lock is taken", async () => {
    const s = await start();
    const planId = await previewed(s);
    const good = readFileSync(join(s.dir, "rebuild-plans", `${planId}.json`), "utf-8");
    writeFileSync(join(s.dir, "rebuild-plans", "wp-evil.json"), JSON.stringify({ ...JSON.parse(good), domain: "../x" }));
    writeFileSync(join(s.dir, "rebuild-plans", "other-1.json"), good); // a valid plan of wp under another domain's id
    const before = await s.revision();
    expect((await s.post("/v1/admin/kb/rebuild/apply", { planId: "wp-evil" })).status).toBe(409);
    expect((await s.post("/v1/admin/kb/rebuild/apply", { planId: "other-1" })).status).toBe(400);
    expect(s.sectionOf(ids[0])).toBe("sec-wp-root00");
    expect(await s.revision()).toBe(before);
    expect(existsSync(join(s.dir, "rebuild-backups"))).toBe(false);
  }, 60_000);

  it("apply still succeeds when the embedder is down at apply time, reports centroids missing, and applies exactly the plan", async () => {
    const s = await start();
    const planId = await previewed(s);
    const plan = JSON.parse(readFileSync(join(s.dir, "rebuild-plans", `${planId}.json`), "utf-8")) as { assignment: Array<[string, string]> };
    embedderDown = true;
    const r = await s.post("/v1/admin/kb/rebuild/apply", { planId });
    embedderDown = false;
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ centroids: "missing", centroidsMissing: 27 });
    for (const [id, sec] of plan.assignment) expect(s.sectionOf(id)).toBe(sec);
  }, 60_000);

  it("a worker token is forbidden on every rebuild route", async () => {
    const s = await start();
    const w = workerHeaders("box");
    const codes = [
      (await s.post("/v1/admin/kb/rebuild/preview", { domain: "wp" }, w)).status,
      (await s.post("/v1/admin/kb/rebuild/apply", { planId: "wp-x" }, w)).status,
      (await s.post("/v1/admin/kb/rebuild/restore", { domain: "wp", stamp: "x" }, w)).status,
      (await s.get("/v1/admin/kb/rebuild/plans", w)).status,
    ];
    expect(codes).toEqual([403, 403, 403, 403]);
    expect(readdirSync(s.dir)).not.toContain("rebuild-plans");
  }, 30_000);

  it("restore via the route puts every entry back in its old section", async () => {
    const s = await start();
    const planId = await previewed(s);
    const applied = (await (await s.post("/v1/admin/kb/rebuild/apply", { planId })).json()) as { stamp: string };
    expect(s.sectionOf(ids[0])).not.toBe("sec-wp-root00");
    const r = await s.post("/v1/admin/kb/rebuild/restore", { domain: "wp", stamp: applied.stamp });
    expect(r.status).toBe(200);
    for (const id of ids) expect(s.sectionOf(id)).toBe("sec-wp-root00");
    expect((await s.post("/v1/admin/kb/rebuild/restore", { domain: "wp", stamp: "2020-01-01T00-00-00Z" })).status).toBe(404);
  }, 60_000);

  it("after 7 applies the 5 newest extra backups remain, the oldest are gone, the newest is kept and restore from it still works", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-01T10:00:00Z") }); // distinct whole-minute stamps; timers stay real
    const s = await start();
    const stamps: string[] = [];
    for (let i = 0; i < 7; i++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 10, 1, 10, i)));
      const r = await s.post("/v1/admin/kb/rebuild/apply", { planId: await previewed(s) });
      expect(r.status).toBe(200);
      stamps.push(((await r.json()) as { stamp: string }).stamp);
    }
    expect(stamps).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => `2026-11-01T10-0${i}-00Z`));
    expect(readdirSync(join(s.dir, "rebuild-backups")).sort()).toEqual(stamps.slice(2)); // the 5 newest, incl. the one just made
    expect(readdirSync(join(s.dir, "rebuild-backups", stamps[6]))).toContain("entries");
    expect((await s.post("/v1/admin/kb/rebuild/restore", { domain: "wp", stamp: stamps[6] })).status).toBe(200);
  }, 120_000);
});

describe("hub maintenance rebuild route (decision 0003)", () => {
  it("preview --wait answers the finished job, apply by plan and ls follow; a non-owner is 403 and a bad body 400", async () => {
    const s = await start();
    const path = "/v1/hub/maintenance/rebuild";
    const guest = workerHeaders("box");
    expect((await s.post(path, { sub: "ls" }, guest)).status).toBe(403);
    expect((await s.post(path, { sub: "apply" })).status).toBe(400); // apply needs plan
    expect((await s.post(path, { sub: "ls", nonsense: true })).status).toBe(400);
    const waited = await s.post(path, { sub: "preview", domain: "wp", flags: FLAGS, wait: true });
    expect(waited.status).toBe(200);
    const job = (await waited.json()) as { state: string; planId: string };
    expect(job.state).toBe("done");
    const applied = await s.post(path, { sub: "apply", plan: job.planId });
    expect(applied.status).toBe(200);
    expect(await applied.json()).toMatchObject({ planId: job.planId, domain: "wp" });
    const listed = (await (await s.post(path, { sub: "ls" })).json()) as { plans: unknown[]; jobs: { jobId: string }[] };
    expect(listed.jobs.length).toBeGreaterThan(0);
  }, 60_000);

  it("preview --wait answers 202 running when the job outlives the wait deadline", async () => {
    const s = await start({ rebuildWaitMs: 300 });
    let release!: () => void;
    embedderHang = new Promise<void>((r) => (release = r));
    const r = await s.post("/v1/hub/maintenance/rebuild", { sub: "preview", domain: "wp", flags: FLAGS, wait: true });
    release();
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ state: "running", status: "running" });
  }, 30_000);
});
