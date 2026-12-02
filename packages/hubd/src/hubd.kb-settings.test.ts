/** KB settings, the curation plan and knowledge.enabled (work-wolfpack-s6JUi4E; design 09 §6, §11). */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTokenStore } from "./auth.js";
import { createHubServer, type HubServer } from "./server.js";
import { contributionsDir } from "./layout.js";
import { OP, seedTokens } from "./testing/tokens.js";

const dirs: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

async function start(dir = mkdtempSync(join(tmpdir(), "hubd-kbset-"))) {
  if (!dirs.includes(dir)) dirs.push(dir);
  seedTokens(dir);
  const hub = await createHubServer({ dataDir: dir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  hubs.push(hub);
  return { hub, dir };
}
const call = (hub: HubServer, headers: Record<string, string>, method: string, path: string, body?: unknown) =>
  fetch(hub.url + path, { method, headers: { ...headers, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
function consoleHeaders(dir: string, owner: boolean) {
  const s = createTokenStore(dir);
  const r = s.redeem(s.mintPairingCode({ kind: "console" }).code, owner ? "boss" : "guest", "console");
  if (owner) s.setOwner(r.tokenId, true);
  return { Authorization: `Bearer ${r.token}` };
}

describe("KB settings", () => {
  it("serves today's tuning values as the defaults, with the split rules", async () => {
    const { hub } = await start();
    const body = (await (await call(hub, OP, "GET", "/v1/kb/settings")).json()) as any;
    const want = { curator: { enabled: true }, merge: { low: 0.69, high: 0.9, margin: 0.03, nearMiss: 0.8, candidates: 3, sizeLimit: 12000 }, rebuild: { auto: false }, knowledge: { enabled: true } };
    expect(body.settings).toEqual(want);
    expect(body.defaults).toEqual(want);
    expect(body.rules.splitAt).toEqual({ oversizedChars: 6000, shardDivisor: 7500, maxShards: 8 });
  });

  it("PATCH is owner-only, validates low < nearMiss < high, and persists across a restart", async () => {
    const { hub, dir } = await start();
    expect((await call(hub, consoleHeaders(dir, false), "PATCH", "/v1/kb/settings", { merge: { high: 0.95 } })).status).toBe(403);
    const bad = await call(hub, consoleHeaders(dir, true), "PATCH", "/v1/kb/settings", { merge: { low: 0.85 } }); // low above nearMiss .80
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toContain("merge.low must be below merge.nearMiss");
    const ok = await call(hub, consoleHeaders(dir, true), "PATCH", "/v1/kb/settings", { merge: { high: 0.95, candidates: 5 } });
    expect(ok.status).toBe(200);
    await hub.close();
    hubs.pop();
    const again = await start(dir);
    const body = (await (await call(again.hub, OP, "GET", "/v1/kb/settings")).json()) as any;
    expect(body.settings.merge).toMatchObject({ low: 0.69, high: 0.95, candidates: 5 });
  });
});

describe("GET /v1/kb/curation/plan", () => {
  it("with two queued items shows both queued and only the oldest taken next (one per tick)", async () => {
    const { hub, dir } = await start();
    const lane = contributionsDir(dir, "alpha");
    mkdirSync(lane, { recursive: true });
    writeFileSync(join(lane, "old-aaaaaaaaaa.md"), "# a\n");
    writeFileSync(join(lane, "new-bbbbbbbbbb.md"), "# b\n");
    utimesSync(join(lane, "old-aaaaaaaaaa.md"), new Date(1000), new Date(1000));
    const plan = (await (await call(hub, OP, "GET", "/v1/kb/curation/plan")).json()) as any;
    expect(plan.queued).toBe(2);
    expect(plan.next).toEqual([{ wolf: "alpha", file: "old-aaaaaaaaaa.md", bytes: 4 }]);
    expect(plan.estimate).toEqual({ embeddings: 1, modelCallsMin: 1, modelCallsMax: 3 });
    expect(plan.curatorRuns).toBe(true);
  });
});

describe("knowledge.enabled", () => {
  it("off: contributions are refused with knowledge_disabled, the curator idles, reads keep working", async () => {
    const { hub, dir } = await start();
    const owner = consoleHeaders(dir, true);
    expect((await call(hub, owner, "PATCH", "/v1/kb/settings", { knowledge: { enabled: false } })).status).toBe(200);
    const r = await call(hub, OP, "POST", "/v1/contributions", { from: "alpha", denTopicId: "t", change: "create", contentHash: "c", prevHash: null, summary: "s", submitted: "2026-10-01 12:00", body: "# T\n\nb", origin: "crawl", sourcePath: "/s" });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { code: string }).code).toBe("knowledge_disabled");
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "skipped", error: "knowledge.enabled is off" });
    expect((await call(hub, OP, "GET", "/v1/kb/graph")).status).toBe(200);
  });
});
