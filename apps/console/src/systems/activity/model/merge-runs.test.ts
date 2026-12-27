/** Consecutive history rows of one wolf, verb and domain fold into one row with a count and the newest time. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hideHeartbeats } from "./hide-heartbeats.ts";
import { mergeRuns } from "./merge-runs.ts";
import { ICON_FOR_VERB } from "./type-icons.ts";
import { ACTIVITY_VERBS } from "@wolfpack/protocol";

const r = (id: string, ts: number, verb: string, wolf = "alpha", domain = "d1") =>
  ({ id, source: "activity", ts, verb, actor: { kind: "wolf", wolf }, domain }) as never;

describe("mergeRuns", () => {
  it("merges a consecutive run into one row with ×N and the newest time; other rows break the run", () => {
    const out = mergeRuns([
      r("1", 30, "memory-observe"),
      r("2", 20, "memory-observe"),
      r("3", 10, "shipped"),
      r("4", 5, "memory-observe"),
      r("5", 4, "memory-observe", "beta"),
      r("6", 3, "memory-observe", "beta", "d2"),
    ]);
    assert.deepEqual(
      out.map((x) => [x.id, x.ts, x.count]),
      [
        ["1", 30, 2],
        ["3", 10, 1],
        ["4", 5, 1],
        ["5", 4, 1],
        ["6", 3, 1],
      ],
    );
  });
  it("takes the newest time even when the run is oldest-first", () => {
    const out = mergeRuns([r("1", 10, "shipped"), r("2", 20, "shipped")]);
    assert.deepEqual(
      out.map((x) => [x.ts, x.count]),
      [[20, 2]],
    );
  });
});

describe("mergeRuns: KB rows", () => {
  it("never folds the KB pipeline verbs into a run; each stays its own row", () => {
    for (const v of ["memory-promote", "memory-consolidate", "curate-start", "curate-done", "kb-write", "kb-read"]) {
      const out = mergeRuns([r("1", 30, v), r("2", 20, v)]);
      assert.deepEqual(
        out.map((x) => [x.id, x.count]),
        [
          ["1", 1],
          ["2", 1],
        ],
        v,
      );
    }
  });
});

describe("type icons", () => {
  it("every protocol verb has its own icon", () => {
    for (const v of ACTIVITY_VERBS) assert.ok(ICON_FOR_VERB[v], v);
  });
});

describe("hideHeartbeats", () => {
  it("drops the domainless memory-observe beat and repeated wolf-online beats, keeps transitions", () => {
    const nodom = { ...(r("b", 50, "memory-observe") as object), domain: undefined } as never;
    const rows = [
      r("1", 60, "wolf-online"),
      nodom,
      r("2", 40, "wolf-online"),
      r("3", 30, "wolf-offline"),
      r("4", 20, "wolf-online"),
      r("5", 10, "memory-observe"),
      r("6", 5, "wolf-online", "beta"),
      r("7", 4, "wolf-online", "beta"),
    ];
    assert.deepEqual(
      hideHeartbeats(rows).map((x: { id: string }) => x.id),
      ["2", "3", "4", "5", "7"],
    );
  });
});

describe("hideHeartbeats: owner actions", () => {
  it("hides the owner's own actions (needs-you, answered, owner-viewing) from the feed", () => {
    const rows = [r("1", 30, "needs-you"), r("2", 20, "answered"), r("3", 15, "owner-viewing"), r("4", 10, "shipped")];
    assert.deepEqual(
      hideHeartbeats(rows).map((x: { id: string }) => x.id),
      ["4"],
    );
  });
});
