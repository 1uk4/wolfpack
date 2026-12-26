import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityHistoryRowWire } from "@wolfpack/protocol";
import { healthTone } from "./index.ts";
import { killAgo, killReasonText, killTitle, killWarnings, pruneDismissed, readDismissed } from "./runaway-warnings.ts";

const NOW = 100 * 3600_000;
const rec = (id: string, ageH: number, data: Record<string, unknown> = {}): ActivityHistoryRowWire =>
  ({
    source: "activity",
    id,
    ts: NOW - ageH * 3600_000,
    verb: "runaway-killed",
    actor: { kind: "thread", wolf: "howler", threadId: "t1", title: "Fix build" },
    data: { command: "sleep 900", runtimeS: 900, killReason: "orphan", count: 1, ...data },
  }) as ActivityHistoryRowWire;

describe("watchdog kill warnings", () => {
  it("keeps the last 24 h, newest first, at most 5, without dismissed ones", () => {
    const rows = [rec("old", 25), rec("a", 5), rec("b", 1), rec("c", 2), rec("d", 3), rec("e", 4), rec("f", 6), rec("g", 0.5)];
    assert.deepEqual(
      killWarnings(rows, NOW, new Set()).map((w) => w.id),
      ["g", "b", "c", "d", "e"],
    );
    assert.deepEqual(
      killWarnings(rows, NOW, new Set(["g", "b"])).map((w) => w.id),
      ["c", "d", "e", "a", "f"],
    );
  });
  it("titles a batch by its count, words the reason and the age", () => {
    const [w, one] = killWarnings([rec("a", 1, { count: 30, killReason: "cpu" }), rec("b", 2, { count: 1 })], NOW, new Set());
    assert.equal(killTitle(w!), "Watchdog killed 30 processes");
    assert.equal(killTitle(one!), "Watchdog killed 1 process");
    assert.deepEqual([w!.command, w!.ranMin, w!.thread], ["sleep 900", 15, "Fix build"]);
    assert.deepEqual(["orphan", "cpu", "turn-end"].map(killReasonText), ["owner gone", "CPU runaway", "turn end"]);
    assert.deepEqual([killAgo(NOW, NOW - 240_000), killAgo(NOW, NOW - 3 * 3600_000), killAgo(NOW, NOW)], ["4 min ago", "3 h ago", "just now"]);
  });
  it("turns an ok pack warn only while a warning stands", () => {
    assert.equal(healthTone("ok", 1), "warn");
    assert.equal(healthTone("ok", 0), "ok");
    assert.equal(healthTone("down", 1), "bad");
  });
  it("reads dismissed ids only from a valid string array", () => {
    const read = (v: string | null) => [...readDismissed({ getItem: () => v })];
    assert.deepEqual(read('["a","b"]'), ["a", "b"]);
    assert.deepEqual(read("{not json"), []);
    assert.deepEqual(read('{"a":1}'), []);
    assert.deepEqual(read('["a",3,null]'), ["a"]);
    assert.deepEqual(read(null), []);
  });
  it("prunes dismissed ids to those still in the records, newest 100", () => {
    assert.deepEqual(pruneDismissed(new Set(["gone", "a"]), [{ id: "a" }, { id: "b" }]), ["a"]);
    const ids = Array.from({ length: 120 }, (_, i) => `k${i}`);
    const kept = pruneDismissed(
      new Set(ids),
      ids.map((id) => ({ id })),
    );
    assert.equal(kept.length, 100);
    assert.equal(kept[99], "k119");
  });
});
