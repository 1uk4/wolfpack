import { createActivityTracker } from "./activity-tracker.js";
import { describe, expect, it } from "vitest";
import { createStallWatch } from "./health.js";

describe("createStallWatch", () => {
  it("logs one warning with the lag in ms when a tick is more than 5 s late, and nothing for a normal tick", () => {
    let t = Date.parse("2026-11-10T15:33:00.000Z");
    const lines: string[] = [];
    const w = createStallWatch({ now: () => t, warn: (l) => lines.push(l) });
    t += 1_050; // on time
    w.tick();
    expect(lines).toEqual([]);
    t += 16_000; // 15 s stall
    w.tick();
    t += 1_000; // recovered: no repeat
    w.tick();
    w.stop();
    expect(lines).toEqual(["2026-11-10T15:33:17.050Z hubd: event loop stalled for 15000 ms (threshold 5000 ms)"]);
  });
});

describe("stall line attribution", () => {
  it("appends the in-flight labels oldest first with age, and the last begun label", () => {
    let t = Date.parse("2026-11-10T15:33:00.000Z");
    const tr = createActivityTracker(() => t);
    const lines: string[] = [];
    const w = createStallWatch({ now: () => t, warn: (l) => lines.push(l), describe: () => tr.describe() });
    const endA = tr.begin("curator:overlap(wolfpack)");
    t += 100;
    tr.begin("http:GET /v1/graph");
    const endDone = tr.begin("http:GET /healthz");
    endDone();
    t += 7_000;
    w.tick();
    w.stop();
    expect(lines[0]).toMatch(/stalled for 6100 ms \(threshold 5000 ms\); in flight: curator:overlap\(wolfpack\) 7\.1s, http:GET \/v1\/graph 7\.0s; last begun: http:GET \/healthz$/);
    endA();
  });
});

describe("createActivityTracker", () => {
  it("wrap ends the label when a sync fn throws or an async fn settles", async () => {
    const tr = createActivityTracker(() => 0);
    expect(() => tr.wrap("a", () => { throw new Error("x"); })).toThrow("x");
    expect(tr.describe()).toBe("in flight: none; last begun: a");
    let release!: () => void;
    const p = tr.wrap("b", () => new Promise<void>((r) => (release = r)));
    expect(tr.describe()).toBe("in flight: b 0.0s; last begun: b");
    release();
    await p;
    expect(tr.describe()).toBe("in flight: none; last begun: b");
  });
});
