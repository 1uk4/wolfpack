import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent } from "@wolfpack/protocol";
import { rememberSeen, runawayNotice } from "./runaway-notice.ts";

const ev = (o: Partial<ActivityEvent>): ActivityEvent =>
  ({
    v: 1,
    id: "e1",
    pack: "p",
    ts: 1_000_000,
    ttlMs: 1000,
    actor: { kind: "thread", wolf: "ranger", threadId: "t 1" },
    verb: "runaway-killed",
    detail: { count: 30, summary: "Killed 30 runaway processes · t1 · node -e x · ran 80 min (orphan, killed)" },
    ...o,
  }) as ActivityEvent;

describe("runawayNotice", () => {
  it("a runaway-killed event not yet seen gives one notice with the summary and the thread route", () => {
    assert.deepEqual(runawayNotice(ev({}), 1_030_000, []), {
      key: "runaway:e1",
      title: "ranger · runaway processes killed",
      body: "Killed 30 runaway processes · t1 · node -e x · ran 80 min (orphan, killed)",
      route: "/threads?id=t%201",
    });
  });
  it("an event replayed hours late still notifies once, a seen id or one over 24 h old does not", () => {
    assert.notEqual(runawayNotice(ev({}), 1_000_000 + 3 * 3_600_000, []), null);
    assert.equal(runawayNotice(ev({}), 1_000_000, ["e1"]), null);
    assert.equal(runawayNotice(ev({}), 1_000_000 + 24 * 3_600_000 + 1, []), null);
    assert.equal(runawayNotice(ev({ verb: "bound" }), 1_000_000, []), null);
  });
  it("the seen list keeps the newest 200 ids", () => {
    const full = Array.from({ length: 200 }, (_, i) => `i${i}`);
    const next = rememberSeen(full, "new");
    assert.equal(next.length, 200);
    assert.equal(next[0], "i1");
    assert.equal(next[199], "new");
  });
});
