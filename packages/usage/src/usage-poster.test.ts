import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendLedger } from "./ledger.js";
import type { UsageEvent } from "./message.js";
import { createUsagePoster, type UsagePostApi, usagePosterConfig } from "./usage-poster.js";

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const ev = (o: Partial<UsageEvent>): UsageEvent =>
  ({
    id: "x",
    ts: "2026-12-01T10:00:00Z",
    wolf: "ranger",
    source: "engine",
    use: "main",
    provider: "anthropic",
    billing: "api",
    model: "m1",
    input: 100,
    output: 50,
    cacheRead: 10,
    cacheWrite: 5,
    costUsd: 0.5,
    costSource: "reported",
    ...o,
  }) as UsageEvent;

function rig(opts: { pack?: unknown; packFails?: boolean; failFirst?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "usage-poster-"));
  temps.push(dir);
  const ledgerDir = join(dir, "usage");
  const posts: { machine: string; day: string; rows: { wolf: string; calls: number }[] }[] = [];
  let fails = opts.failFirst ?? 0;
  const client = {
    usage: {
      record: async (a: { body: (typeof posts)[number] }) => {
        if (fails-- > 0) throw new Error("hub down");
        posts.push(a.body);
        return { rows: a.body.rows.length, replaced: false };
      },
    },
  } as unknown as UsagePostApi;
  const logs: string[] = [];
  let at = new Date("2026-12-03T08:00:00Z");
  const poster = createUsagePoster({
    ledgerDir,
    machine: "alpha",
    client,
    stateFile: join(dir, "workerd", "usage-posted.json"),
    log: (l) => logs.push(l),
    readPack: async () => {
      if (opts.packFails) throw new Error("hub unreachable");
      return opts.pack;
    },
    now: () => at,
  });
  return {
    ledgerDir,
    posts,
    logs,
    poster,
    setNow: (d: string) => {
      at = new Date(d);
    },
  };
}

describe("usage poster", () => {
  it("posts each machine day once for all wolves, re-posts today every tick, and re-posts a past day only when it changed", async () => {
    const r = rig();
    appendLedger(r.ledgerDir, [
      ev({ id: "1", ts: "2026-12-01T10:00:00Z" }),
      ev({ id: "2", ts: "2026-12-01T11:00:00Z", wolf: "howler" }),
      ev({ id: "3", ts: "2026-12-02T10:00:00Z" }),
      ev({ id: "4", ts: "2026-12-03T07:00:00Z" }),
      ev({ id: "5", ts: "2026-12-01T12:00:00Z", machine: "bravo" }), // another machine's row: not ours
    ]);
    expect(await r.poster.tick()).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(r.posts[0]).toMatchObject({ machine: "alpha", day: "2026-12-01" });
    expect(r.posts[0]!.rows.map((x) => `${x.wolf}:${x.calls}`).sort()).toEqual(["howler:1", "ranger:1"]);

    expect(await r.poster.tick()).toEqual(["2026-12-03"]); // past days unchanged: not re-sent; today is
    appendLedger(r.ledgerDir, [ev({ id: "6", ts: "2026-12-02T12:00:00Z" })]); // a late row for a past day
    expect(await r.poster.tick()).toEqual(["2026-12-02", "2026-12-03"]);
    expect(r.posts.filter((p) => p.day === "2026-12-02").at(-1)!.rows[0]!.calls).toBe(2);
  });

  it("sends nothing when this machine's pack entry has hubSummaries false, and sends when another machine is off or the key is absent", async () => {
    const r = rig({ pack: { machines: { alpha: { usage: { hubSummaries: false } } } } });
    appendLedger(r.ledgerDir, [ev({ id: "1" })]);
    expect(await r.poster.tick()).toEqual([]);
    expect(r.posts).toEqual([]);
    for (const pack of [{ machines: { alpha: {}, bravo: { usage: { hubSummaries: false } } } }, { machines: {} }]) {
      const on = rig({ pack });
      appendLedger(on.ledgerDir, [ev({ id: "1" })]);
      expect(await on.poster.tick()).toEqual(["2026-12-01"]);
    }
  });

  it("keeps the default (on) when the pack cannot be read, and says so once", async () => {
    const r = rig({ packFails: true });
    appendLedger(r.ledgerDir, [ev({ id: "1" })]);
    expect(await r.poster.tick()).toEqual(["2026-12-01"]);
    await r.poster.tick();
    expect(r.logs.filter((l) => l.includes("hub unreachable"))).toHaveLength(1);
  });

  it("survives a failing hub: logs it, never throws, and retries the day at the next tick", async () => {
    const r = rig({ failFirst: 1 });
    appendLedger(r.ledgerDir, [ev({ id: "1" })]);
    expect(await r.poster.tick()).toEqual([]);
    expect(r.logs.join("\n")).toContain("hub down");
    expect(await r.poster.tick()).toEqual(["2026-12-01"]);
    expect(r.posts).toHaveLength(1);
  });
});

describe("usagePosterConfig", () => {
  it("is on for the production entry only; a test's configDir or hub never reaches the real ledger unless it names one", () => {
    expect(usagePosterConfig({})).toEqual({});
    expect(usagePosterConfig({ configDir: "/tmp/x" })).toBeUndefined();
    expect(usagePosterConfig({ hub: { hubUrl: "http://h" } })).toBeUndefined();
    expect(usagePosterConfig({ usage: false })).toBeUndefined();
    expect(usagePosterConfig({ configDir: "/tmp/x", usage: { ledgerDir: "/tmp/l" } })).toEqual({ ledgerDir: "/tmp/l" });
  });
});

describe("usage poster against a hub that never answers", () => {
  it("gives up on a post after the timeout and stop() returns promptly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-poster-"));
    temps.push(dir);
    const ledgerDir = join(dir, "usage");
    appendLedger(ledgerDir, [ev({ id: "1" })]);
    const client = { usage: { record: () => new Promise(() => {}) } } as unknown as UsagePostApi;
    const logs: string[] = [];
    const poster = createUsagePoster({
      ledgerDir,
      machine: "alpha",
      client,
      stateFile: join(dir, "s.json"),
      log: (l) => logs.push(l),
      timeoutMs: 30,
      intervalMs: 3_600_000,
    });
    poster.start();
    const t0 = Date.now();
    await poster.stop();
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(await poster.tick()).toEqual([]);
    expect(logs.join("\n")).toContain("timed out");
  });
});
