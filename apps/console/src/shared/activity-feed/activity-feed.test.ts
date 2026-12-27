import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PresenceSnapshot } from "@wolfpack/protocol";
import { formatFeed, relativeTime, seedFeedFromSnapshot, type FeedEvent } from "./feed.ts";

let n = 0;
const ev = (verb: string, o: Partial<FeedEvent> = {}): FeedEvent => ({
  id: `e${++n}`,
  at: 1000,
  ts: 0,
  verb,
  actor: { kind: "thread", wolf: "howler", threadId: "t1" },
  ...o,
});
const texts = (evs: FeedEvent[], priv = false) => formatFeed(evs, { private: priv }).map((l) => l.text);
const sub = { kind: "subagent", wolf: "howler", subagent: "scout", parentThreadId: "t1" } as FeedEvent["actor"];
const kb = { kind: "kb-entry", id: "kb-wolfpack-AbC1234", domain: "wolfpack", title: "Crawl Pipeline" };

describe("activity feed formatter", () => {
  it("writes one short line per verb", () => {
    const t = { kind: "work-item", id: "work-alpha-X1", title: "Weekly fitness" };
    assert.deepEqual(texts([ev("kb-read", { actor: sub, target: kb })]), ["howler · scout read Crawl Pipeline"]);
    assert.deepEqual(texts([ev("kb-write", { target: kb })]), ["howler · wrote Crawl Pipeline"]);
    assert.deepEqual(texts([ev("contribution", { target: kb })]), ["howler · updated Crawl Pipeline"]);
    assert.deepEqual(texts([ev("shipped", { actor: { kind: "thread", wolf: "alpha" }, target: t })]), ["alpha · shipped Weekly fitness"]);
    assert.deepEqual(texts([ev("bound", { actor: { kind: "thread", wolf: "ranger" }, target: { ...t, title: "Zod-first P3" } })]), [
      "ranger · bound to Zod-first P3",
    ]);
    assert.deepEqual(texts([ev("unbound", { target: t })]), ["howler · unbound from Weekly fitness"]);
    assert.deepEqual(texts([ev("subagent-spawned", { actor: sub })]), ["howler · started scout"]);
    assert.deepEqual(texts([ev("subagent-finished", { actor: sub })]), ["howler · scout finished"]);
    assert.deepEqual(texts([ev("answered")]), ["howler · answered"]);
  });

  it("a runaway kill reads its summary, amber", () => {
    const l = formatFeed([ev("runaway-killed", { summary: "Killed 2 processes (sleep 900)" })], {})[0]!;
    assert.equal(l.text, "howler · Killed 2 processes (sleep 900)");
    assert.equal(l.tone, "amber");
  });

  it("a hub actor's kb-write reads 'curator updated <title>' in a neutral colour, and the private view drops the title", () => {
    const hub = { kind: "hub", title: "curator" } as FeedEvent["actor"];
    assert.deepEqual(texts([ev("kb-write", { actor: hub, target: kb })]), ["curator · updated Crawl Pipeline"]);
    assert.deepEqual(texts([ev("kb-write", { actor: hub, target: kb })], true), ["curator · updated"]);
    assert.equal(formatFeed([ev("kb-write", { actor: hub, target: kb })], {})[0]!.color, "hsl(0 0% 62%)");
  });

  it("needs-you is amber and carries the thread; owner-viewing reads 'you'", () => {
    const [l] = formatFeed([ev("needs-you")], {});
    assert.equal(l!.text, "howler · needs you");
    assert.equal(l!.tone, "amber");
    assert.deepEqual(l!.thread, { wolf: "howler", threadId: "t1" });
    const [v] = formatFeed(
      [ev("owner-viewing", { actor: { kind: "owner" }, target: { kind: "work-item", id: "work-wolfpack-ELz", title: "Live pack map" } })],
      {},
    );
    assert.equal(v!.text, "you · viewing Live pack map");
    assert.equal(v!.tone, "normal");
  });

  it("carries a graph node id per target kind, and names a feature thread by its title (not in the private view)", () => {
    const id = (k: string, i: string) => formatFeed([ev("kb-read", { target: { kind: k, id: i } })], {})[0]!.nodeId;
    assert.equal(id("kb-entry", "kb-wolfpack-AbC1234"), "ent:kb-wolfpack-AbC1234");
    assert.equal(id("kb-section", "s1"), "sec:s1");
    assert.equal(id("work-item", "work-wolfpack-ELz"), "work:ELz");
    assert.equal(id("thread", "x"), undefined);
    const feat = { kind: "thread", wolf: "howler", threadId: "feature-work-wolfpack-ELz", title: "Live pack map" };
    assert.deepEqual(texts([ev("work-touch", { actor: feat, target: kb })]), ["howler · Live pack map worked on Crawl Pipeline"]);
    assert.deepEqual(texts([ev("work-touch", { actor: feat, target: kb })], true), ["howler · worked on"]);
  });

  it("falls back to a short id when the target has no title", () => {
    assert.deepEqual(texts([ev("kb-read", { target: { kind: "kb-entry", id: "kb-wolfpack-AbC1234" } })]), ["howler · read AbC1234"]);
  });

  it("private view drops titles", () => {
    assert.deepEqual(texts([ev("kb-read", { actor: sub, target: kb })], true), ["howler · scout read"]);
    assert.deepEqual(texts([ev("owner-viewing", { actor: { kind: "owner" }, target: kb })], true), ["you · viewing"]);
  });

  it("shows a thread starting and going idle, but not the heartbeats of a thread already active", () => {
    const a = (title?: string) => ev("thread-active", { actor: { kind: "thread", wolf: "howler", threadId: "t1", title } });
    assert.deepEqual(texts([a("Fix the bug"), a("Fix the bug"), a("Fix the bug"), ev("thread-idle")]), [
      "howler · started working Fix the bug",
      "howler · idle",
    ]);
    assert.deepEqual(texts([a("Fix the bug"), ev("thread-idle"), a("Fix the bug")]).length, 3); // started again after idle
    assert.deepEqual(texts([a("Fix the bug")], true), ["howler · started working"]); // private view drops the title
  });

  it("seeds the feed from a presence snapshot: active threads and running subagents, newest last, at most 50", () => {
    const entry = (id: string, verb: string, ts: number, actor: Record<string, unknown>) => ({
      expiresAt: 99_999,
      event: { v: 1, id, pack: "p", ts, ttlMs: 1000, actor, verb },
    });
    const snap = {
      v: 1,
      pack: "p",
      at: 10_000,
      owner: [],
      wolves: [entry("w1", "thread-active", 9000, { kind: "thread", wolf: "alpha" })],
      threads: [entry("a", "thread-active", 9_500, { kind: "thread", wolf: "alpha", threadId: "t9", title: "Plan" })],
      subagents: [entry("b", "subagent-spawned", 9_000, { kind: "subagent", wolf: "alpha", subagent: "scout", parentThreadId: "t9" })],
    } as unknown as PresenceSnapshot;
    const seeded = seedFeedFromSnapshot(snap, 50_000);
    assert.deepEqual(
      seeded.map((e) => e.id),
      ["b", "a"],
    );
    assert.deepEqual(texts(seeded), ["alpha · started scout", "alpha · started working Plan"]);
    const many = {
      ...snap,
      threads: Array.from({ length: 80 }, (_, i) => entry(`m${i}`, "thread-active", 1000 + i, { kind: "thread", wolf: "alpha", threadId: `x${i}` })),
      subagents: [],
    } as unknown as PresenceSnapshot;
    assert.deepEqual(
      seedFeedFromSnapshot(many, 0)
        .map((e) => e.id)
        .slice(-1),
      ["m79"],
    );
    assert.equal(seedFeedFromSnapshot(many, 0).length, 50);
  });

  it("merges a consecutive duplicate within 30 s, keeps it apart after", () => {
    const a = ev("kb-read", { at: 1000, target: kb });
    const b = ev("kb-read", { at: 20_000, target: kb });
    const c = ev("kb-read", { at: 60_000, target: kb });
    const lines = formatFeed([a, b, c], {});
    assert.equal(lines.length, 2);
    assert.equal(lines[0]!.time, 20_000);
    assert.equal(lines[0]!.key, a.id);
    const other = formatFeed([a, ev("kb-write", { at: 2000, target: kb }), ev("kb-read", { at: 3000, target: kb })], {});
    assert.equal(other.length, 3);
  });
});

describe("relative time", () => {
  it("now, seconds, minutes, hours", () => {
    assert.equal(relativeTime(1000, 1000), "now");
    assert.equal(relativeTime(13_000, 1000), "12s");
    assert.equal(relativeTime(181_000, 1000), "3m");
    assert.equal(relativeTime(3_700_000, 0), "1h");
  });
});
