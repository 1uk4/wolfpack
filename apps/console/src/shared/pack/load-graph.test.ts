import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graphSegments } from "./load-graph.tsx";

const NOW = 1_000_000;
const live = (secondsAgo: number, cpuPct: number, memPct = 1) => ({ at: NOW - secondsAgo * 1000, cpuPct, memPct, live: true as const });

describe("graphSegments", () => {
  it("places a reading by its age over three minutes and drops older ones", () => {
    assert.deepEqual(graphSegments([live(181, 9), live(90, 40, 60)], "cpu", NOW), [[{ x: 50, y: 40 }]]);
    assert.deepEqual(graphSegments([live(90, 40, 60)], "mem", NOW), [[{ x: 50, y: 60 }]]);
  });

  it("starts a new segment after a hole in the readings", () => {
    const segments = graphSegments([live(20, 1), live(19, 2), live(9, 3), live(8, 4)], "cpu", NOW);
    assert.deepEqual(
      segments.map((s) => s.map((p) => p.y)),
      [
        [1, 2],
        [3, 4],
      ],
    );
  });

  it("draws nothing from 30 s polls alone", () => {
    assert.deepEqual(
      graphSegments(
        [
          { at: NOW - 30_000, cpuPct: 20 },
          { at: NOW, cpuPct: 30 },
        ],
        "cpu",
        NOW,
      ),
      [],
    );
  });
});
