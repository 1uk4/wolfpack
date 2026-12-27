/** AC-01 through the feed state: two wolves working keep their own stable colours, repeats merge, a resync drops the ring until the snapshot reseeds it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent, PresenceSnapshot } from "@wolfpack/protocol";
import { formatFeed } from "./feed.ts";
import { initialFeed, reduceFeed } from "../../systems/activity/model/feed-state.ts";

const ev = (id: string, wolf: string, verb: string, ts: number, extra: Partial<ActivityEvent> = {}): ActivityEvent =>
  ({ v: 1, id, pack: "p", ts, ttlMs: 60_000, actor: { kind: "wolf", wolf, threadId: `${wolf}/t1` }, verb, ...extra }) as ActivityEvent;
const read = (id: string, wolf: string, ts: number) => ev(id, wolf, "kb-read", ts, { target: { kind: "kb-entry", id: "kb-d-abc1234", title: "Crawl" } });

describe("feed state", () => {
  it("two wolves keep their own colour, and a repeat within 30 s merges into one line", () => {
    let s = initialFeed;
    s = reduceFeed(s, { type: "event", event: read("1", "howler", 1000), now: 1000 });
    s = reduceFeed(s, { type: "event", event: read("2", "ranger", 2000), now: 2000 });
    s = reduceFeed(s, { type: "event", event: read("3", "howler", 3000), now: 3000 });
    s = reduceFeed(s, { type: "event", event: read("4", "ranger", 4000), now: 4000 });
    const lines = formatFeed(s.events, {});
    assert.deepEqual(
      lines.map((l) => l.text),
      ["howler · read Crawl", "ranger · read Crawl", "howler · read Crawl", "ranger · read Crawl"],
    ); // alternating wolves do not merge
    assert.equal(lines[0]!.color, lines[2]!.color);
    assert.equal(lines[1]!.color, lines[3]!.color);
    assert.notEqual(lines[0]!.color, lines[1]!.color);
    let t = initialFeed;
    t = reduceFeed(t, { type: "event", event: read("1", "howler", 1000), now: 1000 });
    t = reduceFeed(t, { type: "event", event: read("2", "howler", 20_000), now: 20_000 });
    const merged = formatFeed(t.events, {});
    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.time, 20_000);
  });
  it("keeps the memory pipeline events and the presence pool reading for the Memory tab, and a resync clears the events but not the last known pool", () => {
    const observe = (count: number) => ev(`o${count}`, "howler", "memory-observe", 5000, { detail: { count, capacity: 40_000 } });
    const snap = { v: 1, pack: "p", at: 100, wolves: [{ expiresAt: 9, event: observe(500) }], subagents: [], owner: [], threads: [] } as PresenceSnapshot;
    let s = reduceFeed(initialFeed, { type: "seed", snapshot: snap, now: 100 });
    s = reduceFeed(s, { type: "event", event: ev("c1", "howler", "memory-consolidate", 6000, { detail: { count: 5 } }), now: 6000 });
    s = reduceFeed(s, { type: "event", event: read("r1", "howler", 6500), now: 6500 });
    assert.deepEqual(
      s.memory.map((m) => [m.event.id, m.at]),
      [["c1", 6000]],
    );
    assert.deepEqual(s.pool, { howler: { count: 500, capacity: 40_000 } });
    s = reduceFeed(s, { type: "event", event: observe(900), now: 7000 });
    assert.deepEqual(s.pool, { howler: { count: 900, capacity: 40_000 } });
    s = reduceFeed(s, { type: "resync" });
    assert.deepEqual(s.memory, []);
    assert.deepEqual(s.pool, { howler: { count: 900, capacity: 40_000 } });
  });
  it("a resync empties the ring and the next snapshot reseeds it, back-dated by age; live events that arrived first stay", () => {
    const snap = {
      v: 1,
      pack: "p",
      at: 100_000,
      wolves: [],
      subagents: [],
      owner: [],
      threads: [
        {
          expiresAt: 200_000,
          event: ev("s1", "howler", "thread-active", 70_000, { actor: { kind: "wolf", wolf: "howler", threadId: "howler/t1", title: "Fix it" } }),
        },
      ],
    } as PresenceSnapshot;
    let s = reduceFeed(initialFeed, { type: "event", event: read("1", "ranger", 1000), now: 1000 });
    s = reduceFeed(s, { type: "resync" });
    assert.deepEqual(s.events, []);
    s = reduceFeed(s, { type: "event", event: read("2", "ranger", 99_000), now: 99_000 });
    s = reduceFeed(s, { type: "seed", snapshot: snap, now: 100_000 });
    assert.deepEqual(
      formatFeed(s.events, {}).map((l) => [l.text, l.time]),
      [
        ["howler · started working Fix it", 70_000],
        ["ranger · read Crawl", 99_000],
      ],
    );
  });

  it("a runaway-killed event carries its detail summary into the feed line", () => {
    const e = ev("k1", "howler", "runaway-killed", 1000, { detail: { summary: "Killed 2 processes (sleep 900)" } });
    const s = reduceFeed(initialFeed, { type: "event", event: e, now: 1000 });
    assert.deepEqual(
      formatFeed(s.events, {}).map((l) => l.text),
      ["howler · Killed 2 processes (sleep 900)"],
    );
  });
});
