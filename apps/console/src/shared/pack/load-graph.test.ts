import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graphSegments } from "./load-graph.tsx";

const NOW = 1_000_000;
const live = (secondsAgo: number, cpuPct: number, memPct = 1) => ({ at: NOW - secondsAgo * 1000, cpuPct, memPct, live: true as const });

describe("graphSegments", () => {
  it("places a reading by its age over three minutes and drops older ones", () => {
    assert.deepEqual(graphSegments([live(181, 9), live(90, 40, 60)], "cpu", NOW), [[{ at: NOW - 90_000, x: 50, y: 40 }]]);
    assert.deepEqual(graphSegments([live(90, 40, 60)], "mem", NOW), [[{ at: NOW - 90_000, x: 50, y: 60 }]]);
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

  it("joins memory readings 10 s apart while readings go on, and leaves a real hole open", () => {
    const run = (from: number, to: number) =>
      Array.from({ length: from - to + 1 }, (_, i) => {
        const ago = from - i;
        return { at: NOW - ago * 1000, cpuPct: 1, live: true as const, ...(ago % 10 === 0 && { memPct: ago }) };
      });
    const values = (points: ReturnType<typeof run>) => graphSegments(points, "mem", NOW).map((s) => s.map((p) => p.y));
    assert.deepEqual(values(run(60, 40)), [[60, 50, 40]]);
    assert.deepEqual(values([...run(60, 40), ...run(20, 0)]), [
      [60, 50, 40],
      [20, 10, 0],
    ]);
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
