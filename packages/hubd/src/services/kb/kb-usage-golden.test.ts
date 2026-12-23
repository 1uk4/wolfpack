import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "@wolfpack/protocol";
import { createKbUsage } from "./kb-usage.js";

const ev = (id: string, ts: number, target: { kind: string; id: string }, tool?: string): ActivityEvent =>
  ({
    v: 1,
    id,
    pack: "p",
    ts,
    ttlMs: 1000,
    verb: "kb-read",
    actor: { kind: "thread", wolf: "a" },
    target,
    detail: { ...(tool ? { tool } : {}), threadKind: "home" },
  }) as ActivityEvent;

describe("kb usage file bytes", () => {
  it("flushes the exact counters file, creating the ledger dir, with no temp file left", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kbu-golden-"));
    const file = join(dir, "ledger", "kb-usage.json");
    const u = createKbUsage({ file, domains: () => ["x"] });
    u.record(ev("e1", 86_400_000 * 10, { kind: "kb-entry", id: "kb-x-1" }));
    u.record(ev("e2", 5, { kind: "domain", id: "x" }, "map"));
    await u.close();
    expect(readdirSync(join(dir, "ledger"))).toEqual(["kb-usage.json"]);
    expect(readFileSync(file, "utf8")).toBe(
      '{"v":1,"entries":{"kb-x-1":{"domain":"x","reads":1,"first":864000000,"last":864000000,"wolves":{"a":1},"kinds":{"home":1}}},"domains":{"x":{"map":1,"search":0}}}',
    );
  });

  it("loads a hand-written legacy counters file", () => {
    const dir = mkdtempSync(join(tmpdir(), "kbu-golden-"));
    mkdirSync(join(dir, "ledger"));
    const file = join(dir, "ledger", "kb-usage.json");
    writeFileSync(
      file,
      '{"v":1,"entries":{"kb-x-1":{"domain":"x","reads":2,"first":1,"last":3,"wolves":{"a":2},"kinds":{"home":2}}},"domains":{"x":{"map":1,"search":2}}}',
    );
    expect(createKbUsage({ file, domains: () => ["x"] }).getKbUsage("x")).toEqual({
      v: 1,
      entries: { "kb-x-1": { domain: "x", reads: 2, first: 1, last: 3, wolves: { a: 2 }, kinds: { home: 2 } } },
      domains: { x: { map: 1, search: 2 } },
    });
  });
});
