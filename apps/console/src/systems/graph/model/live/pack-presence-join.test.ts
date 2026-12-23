import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent, PresenceSnapshot } from "@wolfpack/protocol";
import { emptyLiveState, reduceLive } from "./live-state.ts";

const snap = (): PresenceSnapshot => {
  const event = {
    v: 1,
    id: "e1",
    pack: "p",
    ts: 0,
    ttlMs: 60_000,
    actor: { kind: "thread", wolf: "howler", threadId: "howler/chat-1" },
    verb: "thread-active",
  } as unknown as ActivityEvent;
  return { v: 1, pack: "p", at: 1000, wolves: [], threads: [{ event, expiresAt: 61_000 }], subagents: [], owner: [] };
};
const reports = [{ wolf: "howler", id: "howler/chat-1", waiting: 2, step: "tool", task: "work-wolfpack-Abc1234" }];

describe("thread reports join the live overlay", () => {
  it("a snapshot with a report puts waiting, step and the bound task on that thread", () => {
    const s = reduceLive(emptyLiveState(), { type: "snapshot", snapshot: snap(), reports, now: 5000 });
    const t = s.threads["howler/chat-1"]!;
    assert.equal(t.waiting, 2);
    assert.equal(t.step, "tool");
    assert.deepEqual(t.bound, { kind: "work-item", id: "work-wolfpack-Abc1234" });
  });

  it("a snapshot with no report, or a report for another thread, leaves the thread as before", () => {
    for (const r of [undefined, [{ wolf: "howler", id: "howler/other", waiting: 1 }]]) {
      const t = reduceLive(emptyLiveState(), { type: "snapshot", snapshot: snap(), ...(r ? { reports: r } : {}), now: 5000 }).threads["howler/chat-1"]!;
      assert.equal(t.waiting, undefined);
      assert.equal(t.step, undefined);
      assert.equal(t.bound, undefined);
    }
  });
});
