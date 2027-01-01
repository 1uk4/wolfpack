import { createHash } from "node:crypto";
import { tokensFile } from "../../ports/layout.js";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STEPS, appendLedger, type UsageEvent } from "@wolfpack/usage";
import { USAGE_STEPS } from "@wolfpack/protocol";
import { hubRoots } from "../../ports/layout.js";
import { writePack } from "../../ports/pack-file.js";
import { workDir } from "@wolfpack/kb-store/shared";
import { createHubServer, type HubOptions, type HubServer } from "../../server.js";
import { OP, bearer, seedTokens, workerTokenFor } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-usage-"));
  tmp.push(d);
  return d;
};
async function start(extra: Partial<HubOptions> = {}) {
  const dataDir = dir();
  seedTokens(dataDir, ["alpha", "bravo"]);
  const h = await createHubServer({ dataDir, ...extra });
  servers.push(h);
  return h;
}
const M = { calls: 2, input: 100, output: 50, cacheRead: 10, cacheWrite: 5, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 };
const json = { "Content-Type": "application/json" };
const post = (h: HubServer, body: unknown, headers: Record<string, string> = OP) =>
  fetch(h.url + "/v1/usage", { method: "POST", headers: { ...headers, ...json }, body: JSON.stringify(body) });
const get = (h: HubServer, path: string, headers: Record<string, string> = OP) => fetch(h.url + path, { headers });
const day = (machine: string, rows: unknown[], d = "2026-12-01") => ({ machine, day: d, rows });

describe("usage routes", () => {
  it("prices a restated local plug-in row with the pack's usage.prices", async () => {
    const root = dir();
    const plugin = join(root, "plugins", "acme");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-plan"], ownCredentials: true } }));
    vi.stubEnv("WOLFPACK_PLUGINS_DIR", join(root, "plugins"));
    const localLedgerDir = join(root, "ledger");
    appendLedger(localLedgerDir, [
      {
        id: "p1",
        ts: "2026-12-01T10:00:00Z",
        wolf: "ranger",
        source: "engine",
        use: "main",
        provider: "acme-plan",
        billing: "acme-plan",
        model: "m1",
        input: 1_000_000,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        costSource: "unknown",
      },
    ]);
    try {
      const prices = { version: "t", models: { m1: { input: 10, output: 0, cacheRead: 0, cacheWrite: 0 } } };
      const dataDir = dir();
      seedTokens(dataDir, ["alpha"]);
      const pack = {
        version: 1 as const,
        revision: 0,
        pack: { id: "demo", name: "demo", owner: "owner" },
        devices: [],
        machines: {},
        keys: {},
        plugins: {},
        channels: {},
        workspaces: {},
        wolves: {},
      };
      await writePack(dataDir, { ...pack, usage: { prices } }, { expectRevision: 0 });
      const h = await createHubServer({ dataDir, localLedgerDir, localMachine: "alpha" });
      servers.push(h);
      const stats = await (await get(h, "/v1/usage/stats?by=wolf")).json();
      expect(stats.total.notionalUsd).toBe(10);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps one summary per machine and day: a re-post replaces it, and stats group across machines", async () => {
    const h = await start();
    const row = { wolf: "ranger", workspace: "acme", step: "chat", item: "work-acme-1", ...M };
    expect(await (await post(h, day("alpha", [row]))).json()).toEqual({ rows: 1, replaced: false });
    await post(h, day("bravo", [{ ...row, wolf: "howler", unpriced: 1 }]));
    const again = await post(
      h,
      day("alpha", [
        { ...row, calls: 7 },
        { wolf: "ranger", step: "observe", ...M },
      ]),
    );
    expect(await again.json()).toEqual({ rows: 2, replaced: true });

    const stats = await (await get(h, "/v1/usage/stats?by=item")).json();
    expect(stats.groups).toEqual([
      { key: "(none)", ...M },
      { key: "work-acme-1", ...M, calls: 9, input: 200, output: 100, cacheRead: 20, cacheWrite: 10, notionalUsd: 3, unpriced: 1 },
    ]);
    expect(stats.total.calls).toBe(11);
    expect(stats.total.unpriced).toBe(1);
    const byMachine = await (await get(h, "/v1/usage/stats?by=machine&wolf=ranger")).json();
    expect(byMachine.groups.map((g: { key: string }) => g.key)).toEqual(["alpha"]);
  });

  it("pages rows with a cursor and filters by day range and step", async () => {
    const h = await start();
    await post(
      h,
      day(
        "alpha",
        [
          { wolf: "ranger", step: "chat", ...M },
          { wolf: "ranger", step: "tidy", ...M },
        ],
        "2026-12-01",
      ),
    );
    await post(h, day("alpha", [{ wolf: "ranger", step: "chat", ...M }], "2026-12-02"));
    const p1 = await (await get(h, "/v1/usage?limit=2")).json();
    expect(p1.items.map((r: { day: string; step: string }) => `${r.day} ${r.step}`)).toEqual(["2026-12-01 chat", "2026-12-01 tidy"]);
    const p2 = await (await get(h, `/v1/usage?limit=2&cursor=${p1.next}`)).json();
    expect(p2.items.map((r: { day: string }) => r.day)).toEqual(["2026-12-02"]);
    expect(p2.next).toBeNull();
    const f = await (await get(h, "/v1/usage?since=2026-12-02&step=chat")).json();
    expect(f.items).toHaveLength(1);
    expect((await get(h, "/v1/usage?limit=501")).status).toBe(400);
  });

  it("rejects unknown fields, unknown steps and bad days with 400", async () => {
    const h = await start();
    const ok = { wolf: "ranger", step: "chat", ...M };
    expect((await post(h, day("alpha", [{ ...ok, sessionId: "s" }]))).status).toBe(400);
    expect((await post(h, day("alpha", [{ ...ok, step: "dreaming" }]))).status).toBe(400);
    expect((await post(h, day("alpha", [ok], "yesterday"))).status).toBe(400);
    expect((await get(h, "/v1/usage/stats?by=feature")).status).toBe(400);
    expect((await get(h, "/v1/usage?bogus=1")).status).toBe(400);
  });

  it("lets a machine token post only its own machine and never read; refuses no token", async () => {
    const h = await start();
    const alpha = bearer(workerTokenFor("alpha"));
    const row = { wolf: "ranger", step: "chat", ...M };
    expect((await post(h, day("alpha", [row]), alpha)).status).toBe(200);
    expect((await post(h, day("bravo", [row]), alpha)).status).toBe(403);
    expect((await get(h, "/v1/usage", alpha)).status).toBe(403);
    expect((await get(h, "/v1/usage/stats?by=wolf", alpha)).status).toBe(403);
    expect((await post(h, day("alpha", [row]), {})).status).toBe(401);
    expect((await get(h, "/v1/usage", {})).status).toBe(401);
  });

  it("pages in one code-unit order: mixed-case and non-ASCII names are neither lost nor repeated", async () => {
    const h = await start();
    const wolves = ["Zed", "alpha", "Émile", "zulu", "bravo", "Alpha", "éclair"];
    await post(
      h,
      day(
        "alpha",
        wolves.map((wolf) => ({ wolf, step: "chat", ...M })),
      ),
    );
    const seen: string[] = [];
    let cursor = "";
    for (let i = 0; i < 20; i++) {
      const page = await (await get(h, `/v1/usage?limit=1${cursor}`)).json();
      seen.push(...page.items.map((r: { wolf: string }) => r.wolf));
      if (!page.next) break;
      cursor = `&cursor=${page.next}`;
    }
    expect(seen).toEqual(["Alpha", "Zed", "alpha", "bravo", "zulu", "Émile", "éclair"]);
  });

  it("refuses a post over an unreadable day file instead of wiping other machines, and keeps reads working", async () => {
    const usageDir = dir();
    writeFileSync(join(usageDir, "2026-12-01.json"), '{"v":1,"machines":{"bravo":');
    const h = await start({ usageDir });
    const row = { wolf: "ranger", step: "chat", ...M };
    expect((await post(h, day("alpha", [row]))).status).toBe(409);
    expect((await get(h, "/v1/usage")).status).toBe(200);
    expect(readdirSync(usageDir).some((n) => n.startsWith("2026-12-01.json.corrupt-"))).toBe(true);
    expect((await post(h, day("alpha", [row]))).status).toBe(200);
  });

  it("denies a worker token with no machine id before reading the body", async () => {
    const h = await start();
    const file = tokensFile(h.dataDir);
    const store = JSON.parse(readFileSync(file, "utf8"));
    store.tokens.push({
      id: "tok-nohost",
      hash: createHash("sha256").update("nohost-secret").digest("hex"),
      label: "x",
      kind: "worker",
      owner: store.tokens[0].owner,
      createdAt: new Date().toISOString(),
    });
    writeFileSync(file, JSON.stringify(store));
    const res = await fetch(h.url + "/v1/usage", { method: "POST", headers: { ...bearer("nohost-secret"), ...json }, body: "{not json" });
    expect(res.status).toBe(403);
  });

  it("publishes a content-light usage.summary event when a summary is accepted", async () => {
    const h = await start();
    const ctl = new AbortController();
    const res = await fetch(h.url + "/v1/events", { headers: OP, signal: ctl.signal });
    const reader = res.body!.getReader();
    await post(h, day("alpha", [{ wolf: "ranger", step: "chat", ...M }]));
    const dec = new TextDecoder();
    let buf = "";
    while (!buf.includes("usage.summary")) buf += dec.decode((await reader.read()).value, { stream: true });
    ctl.abort();
    const data = JSON.parse(/^data: (.*usage\.summary.*)$/m.exec(buf)![1]!);
    expect(data).toMatchObject({ type: "usage.summary", day: "2026-12-01", machine: "alpha", rows: 1 });
    expect(JSON.stringify(data)).not.toContain("notionalUsd");
  });
});

describe("usage by project", () => {
  type Item = [id: string, kind: string, partOf?: string];
  function putWork(dataDir: string, items: Item[]) {
    const to = workDir(hubRoots(dataDir), "acme");
    mkdirSync(to, { recursive: true });
    for (const [id, kind, partOf] of items) {
      const front = ["id: " + id, "nodeType: work", "kind: " + kind, "domain: acme", `title: "Title ${id.slice(10, 11)}"`, "stage: plan", "assignee: owner"];
      if (partOf) front.push("partOf: " + partOf);
      writeFileSync(join(to, `${id}.md`), ["---", ...front, "created: 2026-01-02", "updated: 2026-01-03", "---", "", "body", ""].join("\n"));
    }
  }
  const INIT = "work-acme-IIIIIII";
  const FEAT = "work-acme-FFFFFFF";
  const TASK = "work-acme-TTTTTTT";
  const SUB = "work-acme-SSSSSSS";
  const LOOSE = "work-acme-LLLLLLL";
  const ORPHAN = "work-acme-OOOOOOO";
  const LOOP_A = "work-acme-AAAAAAA";
  const LOOP_B = "work-acme-BBBBBBB";

  async function byProject(items: (string | undefined)[], query = "") {
    const dataDir = dir();
    seedTokens(dataDir, ["alpha"]);
    putWork(dataDir, [
      [INIT, "initiative"],
      [FEAT, "feature", INIT],
      [TASK, "task", FEAT],
      [SUB, "task", TASK],
      [LOOSE, "task", INIT],
      [ORPHAN, "task", "work-acme-GGGGGGG"],
      [LOOP_A, "task", LOOP_B],
      [LOOP_B, "task", LOOP_A],
    ]);
    const h = await createHubServer({ dataDir });
    servers.push(h);
    const rows = items.map((item, i) => ({ wolf: "ranger", step: "chat", model: `m${i}`, ...(item ? { item } : {}), ...M }));
    await post(h, day("alpha", rows));
    const read = async (by: string) => (await get(h, `/v1/usage/stats?by=${by}${query}`)).json();
    return { project: await read("project"), wolf: await read("wolf") };
  }
  const summary = (s: { groups: { key: string; title: string | null; calls: number }[] }) => s.groups.map((g) => [g.key, g.title, g.calls]);

  it("counts work under its nearest feature, else under the topmost item of its chain", async () => {
    const { project } = await byProject([SUB, TASK, FEAT, LOOSE, INIT, ORPHAN]);
    expect(summary(project)).toEqual([
      [FEAT, "Title F", 6],
      [INIT, "Title I", 4],
      [ORPHAN, "Title O", 2],
    ]);
  });

  it("puts rows with no item or an unknown item under no project, so totals match the other groupings", async () => {
    const { project, wolf } = await byProject([TASK, undefined, "work-acme-ZZZZZZZ", "work-nowhere-ZZZZZZZ", "not a work id"]);
    expect(summary(project)).toEqual([
      ["(none)", null, 8],
      [FEAT, "Title F", 2],
    ]);
    expect(project.total).toEqual(wolf.total);
    expect(project.total.notionalUsd).toBe(7.5);
  });

  it("answers when parents form a cycle, with one project for the whole cycle", async () => {
    const { project } = await byProject([LOOP_B, LOOP_A]);
    expect(summary(project)).toEqual([[LOOP_A, "Title A", 4]]);
  });
});

describe("usage routes on an all-local hub", () => {
  const ev = (over: Partial<UsageEvent>): UsageEvent => ({
    ts: "2026-12-01T10:00:00.000Z",
    wolf: "ranger",
    source: "engine",
    use: "main",
    provider: "anthropic",
    billing: "subscription",
    model: "m1",
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 1,
    costSource: "notional",
    ...over,
  });

  it("reads the local ledger, and a stored summary for the same machine and day replaces its local rows", async () => {
    const ledger = dir();
    appendLedger(ledger, [
      ev({ id: "a" }),
      ev({ id: "b", use: "step:consolidate", machine: "alpha", item: "work-acme-1" }),
      ev({ id: "c", costUsd: undefined, costSource: "unknown" }),
      ev({ id: "d", ts: "2026-12-02T01:00:00.000Z" }),
    ]);
    const h = await start({ localLedgerDir: ledger, localMachine: "alpha" });
    const first = await (await get(h, "/v1/usage/stats?by=step")).json();
    expect(first.groups.map((g: { key: string; calls: number; unpriced: number }) => [g.key, g.calls, g.unpriced])).toEqual([
      ["chat", 3, 1],
      ["consolidate", 1, 0],
    ]);

    await post(h, day("alpha", [{ wolf: "ranger", step: "tidy", ...M }], "2026-12-01"));
    const after = await (await get(h, "/v1/usage/stats?by=step")).json();
    // 2026-12-01 now comes from the stored summary only; 2026-12-02 is still local.
    expect(after.groups.map((g: { key: string; calls: number }) => [g.key, g.calls])).toEqual([
      ["chat", 1],
      ["tidy", 2],
    ]);
  });
});

describe("usage steps", () => {
  it("lists the same steps as the ledger schema", () => {
    expect([...USAGE_STEPS]).toEqual([...STEPS]);
  });
});
