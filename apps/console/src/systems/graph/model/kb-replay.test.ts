/** Seam: graph/model/kb-replay: batching of KB changes, opacity by age, path to graph node ids. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  sequentialEnabled,
  replayDomains,
  domainOfEntryId,
  enrichChanges,
  groupBatches,
  lastBatches,
  batchesHeader,
  type Change,
  nodeIdsOf,
  fireOrder,
  replayWolfNames,
  batchTimeLabel,
} from "./kb-replay.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const ch = (at: string, entryId: string, extra: object = {}) => ({ at, entryId, action: "create" as const, ...extra });

describe("kb-replay", () => {
  it("reads every map domain only when the hub reports activityAsync, else wolfpack only", () => {
    const doms = [{ domain: "wolfpack" }, { domain: "alpha" }, { domain: "beta" }];
    assert.deepEqual(replayDomains({ source: { activityAsync: true }, domains: doms }), ["wolfpack", "alpha", "beta"]);
    assert.deepEqual(replayDomains({ source: {}, domains: doms }), ["wolfpack"]);
    assert.deepEqual(replayDomains(undefined), ["wolfpack"]);
  });
  it("chains changes under 10 minutes apart across domains with no span cap; a 10 minute gap splits; keeps any age; newest first", () => {
    const stream = Array.from({ length: 12 }, (_, i) =>
      ch(new Date(Date.parse("2026-12-20T10:00:00Z") + i * 9 * 60_000).toISOString(), `kb-${i % 2 ? "alpha" : "wolfpack"}-${i}`),
    );
    const b = groupBatches([...stream, ch("2026-12-20T11:50:00Z", "late"), ch("2026-12-19T11:00:00Z", "old")], NOW);
    assert.deepEqual(
      b.map((x) => x.changes.length),
      [1, 12, 1],
    );
    assert.equal(b[1]!.changes[0]!.entryId, "kb-alpha-11");
  });
  it("lists the newest 10 batches whatever their age, with header copy for 10, 3, 1 and 0", () => {
    const day = 86_400_000;
    const all = Array.from({ length: 12 }, (_, i) => ch(new Date(NOW - (i + 1) * 3 * day).toISOString(), `e${i}`));
    const ten = lastBatches(all, NOW);
    assert.equal(ten.length, 10);
    assert.equal(ten[0]!.changes[0]!.entryId, "e0");
    assert.equal(ten[9]!.changes[0]!.entryId, "e9");
    assert.equal(batchesHeader(ten), "Last 10 batches · 10 changes");
    const three = lastBatches([...all.slice(0, 2), ch(all[1]!.at, "x")].slice(0, 3), NOW);
    assert.equal(batchesHeader(lastBatches(all.slice(0, 3), NOW)), "Last 3 batches · 3 changes");
    assert.equal(batchesHeader(three), "Last 2 batches · 3 changes");
    assert.equal(batchesHeader(lastBatches(all.slice(0, 1), NOW)), "Last batch · 1 change");
    assert.equal(batchesHeader([]), undefined);
  });
  it("drops the oldest batch of a full (truncated) read unless 10 newer batches exist", () => {
    const day = 86_400_000;
    const all = Array.from({ length: 12 }, (_, i) => ch(new Date(NOW - (i + 1) * day).toISOString(), `e${i}`));
    const three = lastBatches(all.slice(0, 3), NOW, true);
    assert.deepEqual(
      three.map((b) => b.changes[0]!.entryId),
      ["e0", "e1"],
    );
    const ten = lastBatches(all, NOW, true);
    assert.equal(ten.length, 10);
    assert.equal(ten[9]!.changes[0]!.entryId, "e9");
  });
  it("never splits a runId across batches (batches sharing one merge) and takes the runId as id only when exactly one", () => {
    const b = groupBatches(
      [
        ch("2026-12-20T08:00:00Z", "a", { runId: "r1" }),
        ch("2026-12-20T10:00:00Z", "b", { runId: "r1" }),
        ch("2026-12-20T10:05:00Z", "c", { runId: "r2" }),
        ch("2026-12-20T11:00:00Z", "d", { runId: "r3" }),
      ],
      NOW,
    );
    assert.deepEqual(
      b.map((x) => [x.id, x.changes.map((c) => c.entryId)]),
      [
        ["r3", ["d"]],
        ["solo::a@2026-12-20T08:00:00Z", ["c", "b", "a"]],
      ],
    );
  });
  it("maps a path to dom:, sec: and ent: node ids", () => {
    assert.deepEqual(
      nodeIdsOf({
        entryId: "e1",
        domain: "wolfpack",
        path: [
          { id: "wolfpack", title: "wolfpack" },
          { id: "s1", title: "A" },
          { id: "s2", title: "B" },
        ],
      }),
      ["dom:wolfpack", "sec:s1", "sec:s2", "ent:e1"],
    );
  });
  it("plays a batch's entries oldest first, all of them", () => {
    const b = groupBatches(
      Array.from({ length: 25 }, (_, i) => ch(new Date(Date.parse("2026-12-20T06:00:00Z") + i * 1000).toISOString(), `e${i}`)),
      NOW,
    );
    const order = fireOrder(b[0]!).map((c) => c.entryId);
    assert.equal(order.length, 25);
    assert.deepEqual([order[0], order[24]], ["e0", "e24"]);
  });
  it("takes the domain from the entry id and the path from the map's hierarchy edges", () => {
    assert.equal(domainOfEntryId("kb-wolfpack-ab12"), "wolfpack");
    const nodes = [
      { id: "dom:wolfpack", kind: "domain", label: "Wolfpack", depth: 0 },
      { id: "sec:s1", kind: "section", label: "Top", depth: 1 },
      { id: "sec:s2", kind: "section", label: "Sub", depth: 2 },
      { id: "ent:kb-wolfpack-a", kind: "entry", label: "A", depth: 2, domain: "wolfpack" },
    ];
    const edges = [
      { source: "dom:wolfpack", target: "sec:s1", kind: "hierarchy" },
      { source: "sec:s1", target: "sec:s2", kind: "hierarchy" },
      { source: "sec:s2", target: "ent:kb-wolfpack-a", kind: "hierarchy" },
    ];
    const [c, d] = enrichChanges<Change>(
      [ch("2026-12-20T10:00:00Z", "kb-wolfpack-a"), ch("2026-12-20T10:00:00Z", "kb-wolfpack-z", { path: [{ id: "wolfpack", title: "w" }] })],
      nodes,
      edges,
    );
    assert.equal(c!.domain, "wolfpack");
    assert.deepEqual(c!.path, [
      { id: "wolfpack", title: "Wolfpack" },
      { id: "s1", title: "Top" },
      { id: "s2", title: "Sub" },
    ]);
    assert.deepEqual(nodeIdsOf(c!), ["dom:wolfpack", "sec:s1", "sec:s2", "ent:kb-wolfpack-a"]);
    assert.deepEqual(d!.path, [{ id: "wolfpack", title: "w" }]);
  });
});

describe("sequentialEnabled", () => {
  const pending = { status: "pending", fetchStatus: "fetching" };
  const idle = { status: "pending", fetchStatus: "idle" };
  const ok = { status: "success", fetchStatus: "idle" };
  const err = { status: "error", fetchStatus: "idle" };
  const busy = { status: "success", fetchStatus: "fetching" };
  it("enables only the next read once the previous settled, so one read is in flight", () => {
    assert.deepEqual(sequentialEnabled([pending, undefined, undefined, undefined]), [true, false, false, false]);
    assert.deepEqual(sequentialEnabled([ok, pending, undefined, undefined]), [true, true, false, false]);
    assert.deepEqual(sequentialEnabled([ok, err, idle, undefined]), [true, true, true, false]);
    assert.deepEqual(sequentialEnabled([ok, busy, undefined]), [true, true, false]);
  });
});

describe("replayWolfNames", () => {
  it("lists each known wolf named in a batch once, in order, and drops sources that are not wolves", () => {
    const cs = [{ from: "alpha" }, { from: "promote" }, { from: "beta" }, { from: "alpha" }, {}];
    assert.deepEqual(replayWolfNames(cs, new Set(["alpha", "beta"])), ["alpha", "beta"]);
  });

  describe("batchTimeLabel", () => {
    // Local time; Wed 23 Dec 2026 is "today".
    const now = new Date(2026, 11, 23, 12, 0).getTime();
    const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m, d, h, min).getTime();

    it("shows only the time for a batch from today", () => {
      assert.equal(batchTimeLabel(at(2026, 11, 23, 20, 11), now, "en-US"), "08:11 PM");
    });

    it("shows the weekday and time for a batch from the last 7 days, not today", () => {
      assert.equal(batchTimeLabel(at(2026, 11, 20, 20, 11), now, "en-US"), "Sun 08:11 PM");
    });

    it("shows the day, month and time for an older batch", () => {
      assert.equal(batchTimeLabel(at(2026, 11, 10, 20, 11), now, "en-US"), "10 Dec, 08:11 PM");
    });

    it("shows a weekday for yesterday at 23:59, the last minute before the day changes", () => {
      assert.equal(batchTimeLabel(at(2026, 11, 22, 23, 59), now, "en-US"), "Tue 11:59 PM");
    });

    it("shows the date for exactly 7 days ago", () => {
      assert.equal(batchTimeLabel(at(2026, 11, 16, 12, 0), now, "en-US"), "16 Dec, 12:00 PM");
    });
  });
});
