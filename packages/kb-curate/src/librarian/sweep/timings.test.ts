import { describe, expect, it } from "vitest";
import { createTimings } from "./timings.js";

describe("tick timings", () => {
  it("attributes the event-loop block to the step that caused it, not to the whole tick", async () => {
    const t = createTimings();
    t.add("quick", 1);
    await new Promise((r) => setTimeout(r, 30)); // a quiet stretch
    const end = performance.now() + 120;
    while (performance.now() < end) {
      /* block the loop */
    }
    await new Promise((r) => setTimeout(r, 20)); // lets the monitor sample the stall
    t.add("blocker", 120);
    const line = t.line(["quick", "blocker"]);
    const lag = (step: string) => Number(new RegExp(`${step} \\d+ms \\(lag (\\d+)ms\\)`).exec(line)?.[1]);
    expect(lag("blocker")).toBeGreaterThan(80);
    expect(lag("quick")).toBeLessThan(80);
  });
});
