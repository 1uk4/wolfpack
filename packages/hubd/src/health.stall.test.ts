import { createActivityTracker } from "./services/activity/activity-tracker.js";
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
    const w = createStallWatch({ now: () => t, warn: (l) => lines.push(l), describe: (lag) => tr.describe(lag) });
    const endA = tr.begin("curator:overlap(wolfpack)");
    t += 100;
    tr.begin("http:GET /v1/graph");
    const endDone = tr.begin("http:GET /healthz");
    endDone();
    t += 7_000;
    w.tick();
    w.stop();
    expect(lines[0]).toMatch(/stalled for 6100 ms \(threshold 5000 ms\); in flight: http:GET \/v1\/graph 7\.0s, curator:overlap\(wolfpack\) 7\.1s; last begun \(hint\): http:GET \/healthz$/);
    endA();
  });
});

describe("createActivityTracker", () => {
  it("wrap ends the label when a sync fn throws or an async fn settles", async () => {
    const tr = createActivityTracker(() => 0);
    expect(() => tr.wrap("a", () => { throw new Error("x"); })).toThrow("x");
    expect(tr.describe()).toBe("in flight: none; last begun (hint): a");
    let release!: () => void;
    const p = tr.wrap("b", () => new Promise<void>((r) => (release = r)));
    expect(tr.describe()).toBe("in flight: b 0.0s; last begun (hint): b");
    release();
    await p;
    expect(tr.describe()).toBe("in flight: none; last begun (hint): b");
  });
});

describe("activity tracker limits", () => {
  it("omits a long-lived label older than the stall window and counts it as older", () => {
    let t = 0;
    const tr = createActivityTracker(() => t);
    tr.begin("http:GET /v1/events (sse)");
    t += 600_000;
    tr.begin("curator:scan");
    t += 6_000;
    expect(tr.describe(6_000)).toBe("in flight: curator:scan 6.0s (+1 older); last begun (hint): curator:scan");
  });

  it("lists a curator step begun before the stall window but omits an old http stream", () => {
    let t = 0;
    const tr = createActivityTracker(() => t);
    tr.begin("http:GET /v1/events");
    tr.begin("curator:compact");
    t += 10_000;
    expect(tr.describe(5_000)).toBe("in flight: curator:compact 10.0s (+1 older); last begun (hint): curator:compact");
  });

  it("end() twice is harmless and the 64-label cap drops the oldest", () => {
    let t = 0;
    const tr = createActivityTracker(() => t);
    const end = tr.begin("x");
    end();
    end();
    expect(tr.describe(0)).toBe("in flight: none; last begun (hint): x");
    for (let i = 0; i < 70; i++) { t += 1; tr.begin(`l${i}`); }
    // 64 kept (l6..l69), all within the 1 s window: newest 8 shown, the other 56 counted
    expect(tr.describe(0)).toBe("in flight: l69 0.0s, l68 0.0s, l67 0.0s, l66 0.0s, l65 0.0s, l64 0.0s, l63 0.0s, l62 0.0s (+56 older); last begun (hint): l69");
  });
});
