import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEvent } from "@wolfpack/protocol";
import { createKbUsage } from "./kb-usage.js";

let n = 0;
const domains = () => ["x"];
const ev = (o: {
  id?: string;
  ts: number;
  wolf: string;
  kind: "kb-entry" | "domain";
  tid: string;
  domain?: string;
  tool?: "read" | "map" | "search";
  tk?: "home" | "feature" | "subagent";
}): ActivityEvent =>
  ({
    v: 1,
    id: o.id ?? `e${++n}`,
    pack: "p",
    ts: o.ts,
    ttlMs: 1000,
    verb: "kb-read",
    actor: { kind: "thread", wolf: o.wolf },
    target: { kind: o.kind, id: o.tid, ...(o.domain ? { domain: o.domain } : {}) },
    detail: { ...(o.tool ? { tool: o.tool } : {}), ...(o.tk ? { threadKind: o.tk } : {}) },
  }) as ActivityEvent;

describe("kb usage counters", () => {
  let dir: string, file: string;
  beforeEach(() => {
    vi.useFakeTimers();
    dir = mkdtempSync(join(tmpdir(), "kbu-"));
    file = join(dir, "ledger", "kb-usage.json");
  });
  afterEach(() => vi.useRealTimers());

  it("folds reads per entry: totals, first/last, per wolf and thread kind; map/search per domain", () => {
    const u = createKbUsage({ file, domains });
    u.record(ev({ ts: 100, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x", tk: "home" }));
    u.record(ev({ ts: 300, wolf: "b", kind: "kb-entry", tid: "kb-x-1", domain: "x", tk: "subagent" }));
    u.record(ev({ ts: 200, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x", tk: "home" }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "x", domain: "x", tool: "map" }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "x", domain: "x", tool: "search" }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "x", domain: "x", tool: "search" }));
    expect(u.getKbUsage("x")).toEqual({
      v: 1,
      entries: { "kb-x-1": { domain: "x", reads: 3, first: 100, last: 300, wolves: { a: 2, b: 1 }, kinds: { home: 2, subagent: 1 } } },
      domains: { x: { map: 1, search: 2 } },
    });
  });

  it("keeps reads per UTC day for 30 days and prunes older days on write and flush", async () => {
    const day = 86_400_000;
    vi.setSystemTime(40 * day + 1000);
    const u = createKbUsage({ file, domains });
    u.record(ev({ ts: 40 * day, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    u.record(ev({ ts: 40 * day + 5, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    u.record(ev({ ts: 12 * day, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" })); // older than 30 days: not kept
    u.record(ev({ ts: 40 * day, wolf: "a", kind: "kb-entry", tid: "kb-x-2", domain: "x" }));
    expect(u.getKbUsage("x").entries["kb-x-1"]).toMatchObject({ reads: 3, days: { "40": 2 } });
    vi.setSystemTime(69 * day); // day 40 is still inside the 30 days ending on day 69
    u.record(ev({ ts: 69 * day, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    expect(u.getKbUsage("x").entries["kb-x-1"]!.days).toEqual({ "40": 2, "69": 1 });
    vi.setSystemTime(70 * day); // day 40 falls out; flush prunes untouched entries too
    await u.flush();
    expect(u.getKbUsage("x").entries["kb-x-1"]!.days).toEqual({ "69": 1 });
    expect(u.getKbUsage("x").entries["kb-x-2"]!.days).toBeUndefined();
    expect(JSON.parse(readFileSync(file, "utf8")).entries["kb-x-1"].days).toEqual({ "69": 1 });
  });

  it("a search-hits event adds per-entry hits and lastHit only: no reads, no domain search count", () => {
    const u = createKbUsage({ file, domains });
    const hitsEv = (ts: number, hits: string[]): ActivityEvent =>
      ({
        v: 1,
        id: `h${ts}`,
        pack: "p",
        ts,
        ttlMs: 1000,
        verb: "kb-read",
        actor: { kind: "thread", wolf: "a" },
        detail: { tool: "search", threadKind: "home", hits },
      }) as ActivityEvent;
    u.record(ev({ ts: 5, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    u.record(hitsEv(10, ["kb-x-1", "kb-x-2"]));
    u.record(hitsEv(20, ["kb-x-1"]));
    const got = u.getKbUsage("x");
    expect(got.entries["kb-x-1"]).toMatchObject({ reads: 1, hits: 2, lastHit: 20 });
    expect(got.entries["kb-x-2"]).toMatchObject({ domain: "x", reads: 0, hits: 1, lastHit: 10 });
    expect(got.domains).toEqual({});
  });

  it("does not double count a replayed event id", () => {
    const u = createKbUsage({ file, domains });
    const e = ev({ id: "same", ts: 1, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" });
    u.record(e);
    u.record(e);
    expect(u.getKbUsage("x").entries["kb-x-1"]!.reads).toBe(1);
  });

  it("flushes once per window, not per event, and reloads from the file", async () => {
    const u = createKbUsage({ file, flushMs: 30_000, domains });
    u.record(ev({ ts: 1, wolf: "a", kind: "kb-entry", tid: "kb-x-1", domain: "x" }));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(() => readFileSync(file)).toThrow();
    await vi.advanceTimersByTimeAsync(2_000);
    await u.flush();
    expect(JSON.parse(readFileSync(file, "utf8")).entries["kb-x-1"].reads).toBe(1);
    expect(createKbUsage({ file, domains }).getKbUsage("x").entries["kb-x-1"]!.reads).toBe(1);
  });

  it("starts empty when the file is missing or corrupt", () => {
    expect(createKbUsage({ file, domains }).getKbUsage("x")).toEqual({ v: 1, entries: {}, domains: {} });
    writeFileSync((file = join(dir, "bad.json")), "{nope");
    expect(createKbUsage({ file, domains }).getKbUsage("x")).toEqual({ v: 1, entries: {}, domains: {} });
  });

  const hitsEv = (id: string, hits: string[]): ActivityEvent =>
    ({ v: 1, id, pack: "p", ts: 9, ttlMs: 1000, verb: "kb-read", actor: { kind: "thread", wolf: "a" }, detail: { tool: "search", hits } }) as ActivityEvent;

  it("ignores unsafe, oversized and unknown-domain ids (target and hits) and unknown domains", () => {
    const u = createKbUsage({ file, domains });
    for (const tid of ["kb-x-../a", "kb-x-" + "a".repeat(100), "kb-y-1", "x-1", "kb-x-"]) u.record(ev({ ts: 1, wolf: "a", kind: "kb-entry", tid }));
    u.record(ev({ ts: 1, wolf: "a", kind: "domain", tid: "nope", tool: "map" }));
    u.record(hitsEv("h1", ["kb-x-a/b", "kb-z-1", "kb-x-ok"]));
    expect(u.getKbUsage("x")).toEqual({
      v: 1,
      entries: { "kb-x-ok": { domain: "x", reads: 0, hits: 1, lastHit: 9, first: 9, last: 9, wolves: {}, kinds: {} } },
      domains: {},
    });
  });

  it("resolves hyphenated domains by longest prefix", () => {
    const u = createKbUsage({ file, domains: () => ["a", "a-b"] });
    u.record(hitsEv("h", ["kb-a-b-12", "kb-a-9"]));
    expect([u.getKbUsage("a-b").entries["kb-a-b-12"]!.domain, u.getKbUsage("a").entries["kb-a-9"]!.domain]).toEqual(["a-b", "a"]);
  });

  it("caps wolf name length, wolves per entry (overflow to ?) and unknown thread kinds", () => {
    const u = createKbUsage({ file, domains });
    for (let i = 0; i < 40; i++) u.record(ev({ ts: 1, wolf: i === 0 ? "w".repeat(200) : `w${i}`, kind: "kb-entry", tid: "kb-x-1", tk: "weird" as never }));
    const e = u.getKbUsage("x").entries["kb-x-1"]!;
    expect(Object.keys(e.wolves).length).toBe(33);
    expect("w".repeat(64) in e.wolves).toBe(true);
    expect(e.wolves["?"]).toBe(8);
    expect(e.kinds).toEqual({ unknown: 40 });
  });

  it("drops malformed entries from a loaded file and keeps counting", () => {
    mkdirSync(join(dir, "ledger"), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        domains: {},
        entries: { "kb-x-1": { domain: "x", reads: 1 }, "kb-x-2": { domain: "x", reads: 2, first: 1, last: 2, wolves: { a: 2 }, kinds: { home: 2 } } },
      }),
    );
    const u = createKbUsage({ file, domains });
    u.record(ev({ ts: 3, wolf: "a", kind: "kb-entry", tid: "kb-x-1", tk: "home" }));
    u.record(ev({ ts: 3, wolf: "a", kind: "kb-entry", tid: "kb-x-2", tk: "home" }));
    const got = u.getKbUsage("x").entries;
    expect([got["kb-x-1"]!.reads, got["kb-x-2"]!.reads]).toEqual([1, 3]);
  });

  it("retries a failed write in the next window and flushes on close", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "ledger"), "a file where the directory should be"); // mkdir fails
    const u = createKbUsage({ file, flushMs: 1000, domains });
    u.record(ev({ ts: 1, wolf: "a", kind: "kb-entry", tid: "kb-x-1" }));
    await vi.advanceTimersByTimeAsync(1100);
    await u.flush(); // waits for the failed write, which schedules the retry
    const { rmSync } = await import("node:fs");
    rmSync(join(dir, "ledger"));
    await vi.advanceTimersByTimeAsync(1100); // the retry fires on its own, no new record
    await u.flush();
    expect(JSON.parse(readFileSync(file, "utf8")).entries["kb-x-1"].reads).toBe(1);
    u.record(ev({ ts: 2, wolf: "a", kind: "kb-entry", tid: "kb-x-1" }));
    await u.close();
    expect(JSON.parse(readFileSync(file, "utf8")).entries["kb-x-1"].reads).toBe(2);
  });
});
