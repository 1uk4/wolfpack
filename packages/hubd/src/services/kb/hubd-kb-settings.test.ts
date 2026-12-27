/** KB settings, the curation plan and knowledge.enabled (work-wolfpack-s6JUi4E; design 09 §6, §11). */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { createKbSettingsStore } from "./kb-settings.js";
import { contributionsDir } from "../../ports/layout.js";
import { contentHash } from "@wolfpack/kb-store/shared";
import { OP, seedTokens, wolfCast } from "../../testing/tokens.js";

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
    const want = {
      curator: { enabled: true },
      merge: { low: 0.69, high: 0.9, margin: 0.03, nearMiss: 0.8, candidates: 3, sizeLimit: 12000 },
      rebuild: { auto: false },
      knowledge: { enabled: true },
      graduation: { tier: "smart", maxCostUsd: 2 },
    };
    expect(body.settings).toEqual(want);
    expect(body.defaults).toEqual(want);
    expect(body.rules.splitAt).toEqual({ oversizedChars: 6000, shardDivisor: 7500, maxShards: 8 });
    // the graduation tier shows next to the curator's tiers, and defaults to the smart model
    expect(body.rules.models.graduation).toBe(body.rules.models.smart);
  });

  it("the graduation tier and per-graduation cap are settable; a cap of zero or a tier outside main|smart|fast is refused", async () => {
    const { hub, dir } = await start();
    const owner = consoleHeaders(dir, true);
    expect((await call(hub, owner, "PATCH", "/v1/kb/settings", { graduation: { maxCostUsd: 0 } })).status).toBe(400);
    expect((await call(hub, owner, "PATCH", "/v1/kb/settings", { graduation: { tier: "huge" } })).status).toBe(400);
    const ok = await call(hub, owner, "PATCH", "/v1/kb/settings", { graduation: { tier: "fast", maxCostUsd: 0.5 } });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as any).settings.graduation).toEqual({ tier: "fast", maxCostUsd: 0.5 });
    const view = (await (await call(hub, OP, "GET", "/v1/kb/settings")).json()) as any;
    expect(view.rules.models.graduation).toBe(view.rules.models.fast);
  });

  it("PATCH is owner-only, validates low < nearMiss < high, and persists across a restart", async () => {
    const { hub, dir } = await start();
    expect((await call(hub, consoleHeaders(dir, false), "PATCH", "/v1/kb/settings", { merge: { high: 0.95 } })).status).toBe(403);
    const bad = await call(hub, consoleHeaders(dir, true), "PATCH", "/v1/kb/settings", { merge: { low: 0.85 } }); // low above nearMiss .80
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { message: string } }).error.message).toContain("merge.low must be below merge.nearMiss");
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
    const r = await call(hub, OP, "POST", "/v1/contributions", {
      from: "alpha",
      denTopicId: "t",
      change: "create",
      contentHash: "c",
      prevHash: null,
      summary: "s",
      submitted: "2026-10-01 12:00",
      body: "# T\n\nb",
      origin: "crawl",
      sourcePath: "/s",
    });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("knowledge_disabled");
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "skipped", error: "knowledge.enabled is off" });
    const plan = (await (await call(hub, OP, "GET", "/v1/kb/curation/plan")).json()) as any;
    expect(plan).toMatchObject({ curatorRuns: false, knowledgeEnabled: false });
    expect((await call(hub, OP, "GET", "/v1/kb/settings")).status).toBe(200); // reads keep working
  });

  it("off: both graduation routes are refused with knowledge_disabled", async () => {
    const { hub, dir } = await start();
    const owner = consoleHeaders(dir, true);
    await call(hub, owner, "PATCH", "/v1/kb/settings", { knowledge: { enabled: false } });
    for (const [path, body] of [
      ["/v1/work/work-wolfpack-aaaaaaa/graduate", undefined],
      ["/v1/work/work-wolfpack-aaaaaaa/graduate-direct", {}],
    ] as const) {
      const r = await call(hub, owner, "POST", path, body);
      expect(r.status).toBe(409);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe("knowledge_disabled");
    }
  });

  it("turning it back on resumes contributions", async () => {
    const { hub, dir } = await start();
    const owner = consoleHeaders(dir, true);
    const cast = await wolfCast(hub, ["alpha"]);
    const body = "# T\n\nb";
    const contribute = () =>
      call(hub, cast.wolves.alpha!, "POST", "/v1/contributions", {
        from: "alpha",
        denTopicId: "t",
        change: "create",
        contentHash: contentHash(body),
        prevHash: null,
        domainHint: "wolfpack",
        summary: "Summary line.",
        submitted: "2026-10-01 12:00",
        body,
        origin: "crawl",
        sourcePath: "/src",
      });
    await call(hub, owner, "PATCH", "/v1/kb/settings", { knowledge: { enabled: false } });
    expect((await contribute()).status).toBe(409);
    await call(hub, owner, "PATCH", "/v1/kb/settings", { knowledge: { enabled: true } });
    const back = await contribute();
    expect(back.status).toBe(201);
  });

  it("curator.enabled false skips the tick with its own reason", async () => {
    const { hub, dir } = await start();
    await call(hub, consoleHeaders(dir, true), "PATCH", "/v1/kb/settings", { curator: { enabled: false } });
    expect(await hub.runCuratorOnce()).toMatchObject({ outcome: "skipped", error: "curator.enabled is off in the KB settings" });
  });
});

describe("KB settings validation and atomicity", () => {
  it("rejects nearMiss at or above high, margin at or above high, and unknown keys; a rejected PATCH changes nothing", async () => {
    const { hub, dir } = await start();
    const owner = consoleHeaders(dir, true);
    const patch = (b: unknown) => call(hub, owner, "PATCH", "/v1/kb/settings", b);
    expect((await patch({ merge: { nearMiss: 0.95 } })).status).toBe(400); // nearMiss above high .90
    expect((await patch({ merge: { margin: 0.9 } })).status).toBe(400); // margin not below high
    expect((await patch({ merge: { bogus: 1 } })).status).toBe(400);
    expect((await patch({ bogus: {} })).status).toBe(400);
    const body = (await (await call(hub, OP, "GET", "/v1/kb/settings")).json()) as any;
    expect(body.settings).toEqual(body.defaults);
  });

  it("concurrent PATCHes both land", async () => {
    const { hub, dir } = await start();
    const owner = consoleHeaders(dir, true);
    const rs = await Promise.all([
      call(hub, owner, "PATCH", "/v1/kb/settings", { merge: { high: 0.95 } }),
      call(hub, owner, "PATCH", "/v1/kb/settings", { merge: { candidates: 5 } }),
      call(hub, owner, "PATCH", "/v1/kb/settings", { rebuild: { auto: true } }),
    ]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    await hub.close();
    hubs.pop();
    const again = await start(dir);
    const body = (await (await call(again.hub, OP, "GET", "/v1/kb/settings")).json()) as any;
    expect(body.settings.merge).toMatchObject({ high: 0.95, candidates: 5 });
    expect(body.settings.rebuild.auto).toBe(true);
  });

  it("a stored file with an unknown key is ignored (defaults) instead of half-applied", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kbset-"));
    writeFileSync(join(dir, "kb-settings.json"), JSON.stringify({ merge: { high: 0.95, bogus: 1 } }));
    const { hub } = await start(dir);
    const body = (await (await call(hub, OP, "GET", "/v1/kb/settings")).json()) as any;
    expect(body.settings).toEqual(body.defaults);
  });
});

describe("KB settings file", () => {
  it("writes only the owner's partial as bare JSON, and loads a hand-written file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kbset-"));
    dirs.push(dir);
    const a = createKbSettingsStore(dir);
    await a.load();
    await a.patch({ merge: { high: 0.95 } });
    await a.patch({ curator: { enabled: false } });
    expect(readFileSync(join(dir, "kb-settings.json"), "utf8")).toBe('{"merge":{"high":0.95},"curator":{"enabled":false}}');
    writeFileSync(join(dir, "kb-settings.json"), '{ "knowledge": { "enabled": false } }\n');
    const b = createKbSettingsStore(dir);
    await b.load();
    expect(b.effective().knowledge.enabled).toBe(false);
    expect(b.effective().curator.enabled).toBe(true);
  });
});
