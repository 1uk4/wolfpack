import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent } from "@wolfpack/protocol";
import { createKbUsage } from "./kb-usage.js";

let n = 0;
const ev = (o: { id?: string; ts: number; wolf: string; kind: "kb-entry" | "domain"; tid: string; domain?: string; tool?: "read" | "map" | "search"; tk?: "home" | "feature" | "subagent" }): ActivityEvent => ({
  v: 1, id: o.id ?? `e${++n}`, pack: "p", ts: o.ts, ttlMs: 1000, verb: "kb-read", actor: { kind: "thread", wolf: o.wolf },
  target: { kind: o.kind, id: o.tid, ...(o.domain ? { domain: o.domain } : {}) },
  detail: { ...(o.tool ? { tool: o.tool } : {}), ...(o.tk ? { threadKind: o.tk } : {}) },
}) as ActivityEvent;

describe("kb usage counters", () => {
  let dir: string, file: string;
  beforeEach(() => { vi.useFakeTimers(); dir = mkdtempSync(join(tmpdir(), "kbu-")); file = join(dir, "ledger", "kb-usage.json"); });
  afterEach(() => vi.useRealTimers());

  it("folds reads per entry: totals, first/last, per wolf and thread kind; map/search per domain", () => {
    const u = createKbUsage({ file });
    u.record(ev({ ts: 100, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x", tk: "home" }));
    u.record(ev({ ts: 300, wolf: "b", kind: "kb-entry", tid: "kb-x-1", domain: "x", tk: "subagent" }));
    u.record(ev({ ts: 200, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x", tk: "home" }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "x", domain: "x", tool: "map" }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "x", domain: "x", tool: "search" }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "x", domain: "x", tool: "search" }));
    expect(u.getKbUsage("x")).toEqual({ v: 1, entries: { "kb-x-1": { domain: "x", reads: 3, first: 100, last: 300, wolves: { a: 2, b: 1 }, kinds: { home: 2, subagent: 1 } } }, domains: { x: { map: 1, search: 2 } } });
  });

  it("a search-hits event adds per-entry hits and lastHit only: no reads, no domain search count", () => {
    const u = createKbUsage({ file });
    const hitsEv = (ts: number, hits: string[]): ActivityEvent => ({ v: 1, id: `h${ts}`, pack: "p", ts, ttlMs: 1000, verb: "kb-read", actor: { kind: "thread", wolf: "a" }, detail: { tool: "search", threadKind: "home", hits } }) as ActivityEvent;
    u.record(ev({ ts: 5, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    u.record(hitsEv(10, ["kb-x-1", "kb-x-2"]));
    u.record(hitsEv(20, ["kb-x-1"]));
    const got = u.getKbUsage("x");
    expect(got.entries["kb-x-1"]).toMatchObject({ reads: 1, hits: 2, lastHit: 20 });
    expect(got.entries["kb-x-2"]).toMatchObject({ domain: "x", reads: 0, hits: 1, lastHit: 10 });
    expect(got.domains).toEqual({});
  });

  it("does not double count a replayed event id", () => {
    const u = createKbUsage({ file });
    const e = ev({ id: "same", ts: 1, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" });
    u.record(e); u.record(e);
    expect(u.getKbUsage().entries["kb-x-1"]!.reads).toBe(1);
  });

  it("flushes once per window, not per event, and reloads from the file", async () => {
    const u = createKbUsage({ file, flushMs: 30_000 });
    u.record(ev({ ts: 1, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(() => readFileSync(file)).toThrow();
    await vi.advanceTimersByTimeAsync(2_000);
    await u.flush();
    expect(JSON.parse(readFileSync(file, "utf8")).entries["kb-x-1"].reads).toBe(1);
    expect(createKbUsage({ file }).getKbUsage("x").entries["kb-x-1"]!.reads).toBe(1);
  });

  it("starts empty when the file is missing or corrupt", () => {
    expect(createKbUsage({ file }).getKbUsage()).toEqual({ v: 1, entries: {}, domains: {} });
    writeFileSync(file = join(dir, "bad.json"), "{nope");
    expect(createKbUsage({ file }).getKbUsage()).toEqual({ v: 1, entries: {}, domains: {} });
  });
});
