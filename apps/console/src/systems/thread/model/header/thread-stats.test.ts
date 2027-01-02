import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costFigure, ringOf, todayFigure } from "./thread-stats.ts";

const sums = (o: object) => ({
  calls: 3,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  apiUsd: 0,
  notionalUsd: 0,
  otherUsd: 0,
  unpriced: 0,
  ...o,
});
const split = (total: object, byDay: object[] = []) => ({ total: sums(total), today: "2027-01-01", byDay }) as never;
const old = (o: object) => ({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, calls: 3, usd: 0, partial: false, ...o });

describe("costFigure", () => {
  it("totals one billing kind, marks an estimate, and never sums two kinds", () => {
    assert.deepEqual(costFigure(split({ apiUsd: 4.1 }), null), { text: "$4.10", est: false });
    assert.deepEqual(costFigure(split({ notionalUsd: 12.3 }), null), { text: "$12.30", est: true });
    assert.deepEqual(costFigure(split({ apiUsd: 4.1, notionalUsd: 12.3 }), null), { text: "$4.10 API", est: false, more: 1 });
  });
  it("says not counted, not $0, when no call has a price", () => {
    assert.equal(costFigure(split({ unpriced: 3 }), null).text, "not counted");
    assert.equal(costFigure(null, old({ usd: null })).text, "not counted");
    assert.equal(costFigure(null, old({})).text, "not counted");
  });
  it("shows the plain figure of a wolf without the split, and a dash while nothing is known", () => {
    assert.deepEqual(costFigure(null, old({ usd: 0.43 })), { text: "$0.43", est: false });
    assert.deepEqual(costFigure(null, old({ usd: 2, notionalUsd: 2, apiUsd: 0 })), { text: "$2.00", est: true });
    assert.equal(costFigure(null, null).text, "—");
  });
  it("reads today's row only", () => {
    assert.equal(todayFigure(split({}, [{ day: "2027-01-01", sums: sums({ apiUsd: 16 }) }])).text, "$16.00");
    assert.equal(todayFigure(split({ apiUsd: 5 }, [{ day: "2026-12-31", sums: sums({ apiUsd: 5 }) }])).text, "—");
  });
});

describe("ringOf", () => {
  const ctx = (o: object) => ({ tokens: 173_000, window: 1_000_000, compactions: { count: 0 }, compacting: false, ...o }) as never;
  it("gives percent, used of window and the mark at the compaction size, amber only past it", () => {
    assert.deepEqual(ringOf(ctx({ startAt: 200_000 })), { percent: 17, mark: 20, amber: false, label: "173k / 1M" });
    assert.equal(ringOf(ctx({ tokens: 205_200, startAt: 200_000 }))!.amber, true);
  });
  it("draws no ring without a window and nothing without a context", () => {
    assert.deepEqual(ringOf(ctx({ window: undefined })), { percent: null, mark: null, amber: false, label: "173k tokens" });
    assert.equal(ringOf(null), null);
  });
});
