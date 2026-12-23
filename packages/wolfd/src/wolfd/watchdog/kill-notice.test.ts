import { describe, expect, it } from "vitest";
import type { ActivityDraft } from "../activity/activity-publisher.js";
import { makeKillNotifier } from "./kill-notice.js";
import type { KillRecord } from "./runaway-watchdog.js";

const kill = (o: Partial<KillRecord> = {}): KillRecord => ({
  at: 0,
  thread: "t1",
  agent: "",
  command: "node -e loop",
  runtimeS: 4800,
  cpu: 99,
  reason: "orphan",
  action: "killed",
  ...o,
});
function setup(minTurnEnd?: number) {
  const out: ActivityDraft[] = [];
  let t = 1_000_000;
  const n = makeKillNotifier({ emit: (d) => out.push(d), now: () => t, load: () => [3.456], ...(minTurnEnd ? { minTurnEnd } : {}) });
  return { out, n, advance: (ms: number) => (t += ms) };
}

describe("makeKillNotifier", () => {
  it("30 kills in one batch give exactly one summarising event", () => {
    const { out, n } = setup();
    n(Array.from({ length: 30 }, (_, i) => kill({ thread: i < 20 ? "t1" : "t2", runtimeS: 60 + i })));
    expect(out).toHaveLength(1);
    expect(out[0]!.detail).toMatchObject({ count: 30, command: "node -e loop", runtimeS: 89, killReason: "orphan", load: 3.46 });
    expect(out[0]!.detail!.summary).toBe("Killed 30 runaway processes · t1 and 1 more · node -e loop · ran 1 min (orphan, killed)");
  });
  it("turn-end only batches notify from 10 kills up", () => {
    const { out, n } = setup();
    n(Array.from({ length: 9 }, () => kill({ reason: "turn-end" })));
    expect(out).toHaveLength(0);
    n(Array.from({ length: 10 }, () => kill({ reason: "turn-end", thread: "t9" })));
    expect(out).toHaveLength(1);
  });
  it("cuts the command to 60 chars", () => {
    const { out, n } = setup();
    n([kill({ command: `node ${"x".repeat(200)} SECRET=abc` })]);
    expect(out[0]!.detail!.command!.length).toBeLessThanOrEqual(61);
    expect(out[0]!.detail!.command).toBe("node … SECRET=…");
    expect(out[0]!.detail!.summary).not.toContain("abc");
  });
  it.each([
    ["executable basename only", "/usr/bin/node -e loop", "node -e loop"],
    ["KEY=value", "env API_URL=https://x.io node a.js", "env API_URL=… node a.js"],
    ["value after a secret-looking flag", "curl --password hunter2 --user bob", "curl --password … --user bob"],
    ["flag=value with secret flag", "cli --api-key=abc", "cli --api-key=…"],
    ["Bearer token", "curl -H Authorization: Bearer abc123", "curl -H Authorization: Bearer …"],
    ["long opaque token", "run sk_live_ABCDEFGHIJKLMNOPQRSTUV x", "run … x"],
  ])("redacts %s", (_n, command, expected) => {
    const { out, n } = setup();
    n([kill({ command })]);
    expect(out[0]!.detail!.command).toBe(expected);
    expect(out[0]!.detail!.summary).toContain(expected);
  });
  it("says 'Killed 1 runaway process' for a single kill", () => {
    const { out, n } = setup();
    n([kill()]);
    expect(out[0]!.detail!.summary).toMatch(/^Killed 1 runaway process \u00b7/);
  });
  it("does not repeat the same thread and reason inside the dedupe window", () => {
    const { out, n, advance } = setup();
    n([kill()]);
    n([kill()]);
    n([kill({ reason: "cpu" })]);
    expect(out).toHaveLength(2);
    advance(600_001);
    n([kill()]);
    expect(out).toHaveLength(3);
  });
});
