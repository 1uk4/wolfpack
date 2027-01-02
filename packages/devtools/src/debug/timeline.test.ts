import { describe, expect, it } from "vitest";
import type { DebugRecord } from "@wolfpack/debug";
import { timelines } from "./timeline.js";

const record = (src: DebugRecord["src"], name: string, t: number, rest: Partial<DebugRecord> = {}): DebugRecord => ({
  v: 1,
  src,
  t,
  kind: "span",
  name,
  ...rest,
});
const wait = (stage: string, t: number, ms: number, rest: Partial<DebugRecord> = {}) =>
  record("wolf", "wait", t, { ms, ids: { thread: "w1/home", msg: "m1" }, tags: { stage }, ...rest });
const turn = { tags: { stage: "turn-8" } };

describe("message timeline", () => {
  it("follows one message to the console, naming what each wait was on and which waits overlap", () => {
    const [read] = timelines([
      record("console", "request", 1000, { ms: 40, trace: "a".repeat(16) }),
      record("hub", "request", 1002, { ms: 35, trace: "a".repeat(16), ids: { msg: "m1" }, tags: { route: "/v1/threads/:id/submit" } }),
      record("hub", "request", 1012, { ms: 5, trace: "b".repeat(16), tags: { route: "/v1/work/:id" } }),
      record("wolf", "submit", 1004, { ms: 30, ids: { msg: "m1" } }),
      wait("task-notice", 1010, 12),
      wait("hub-read", 1011, 8, { trace: "b".repeat(16) }),
      wait("engine-submit", 1030, 4),
      record("wolf", "wait", 1100, { ms: 7, ids: { thread: "w1/home", seq: 8 }, tags: { stage: "tool.bash" } }),
      record("wolf", "input.model", 1040, { ids: { thread: "w1/home", msg: "m1", seq: 1 }, ...turn }),
      record("wolf", "input.placed", 1032, { ids: { thread: "w1/home", msg: "m1" } }),
      record("wolf", "model.request", 1040, { ms: 900, ids: { thread: "w1/home", seq: 1 }, ...turn }),
      record("wolf", "model.first-text", 1040, { ms: 200, ids: { thread: "w1/home", seq: 1 }, ...turn }),
      record("wolf", "sent.first-text", 1241, { ids: { thread: "w1/home", seq: 3 }, ...turn }),
      record("console", "event.text-delta", 1250, { ms: 1, ids: { thread: "w1/home", seq: 3 } }),
      record("wolf", "reply", 1950, { ids: { msg: "m1" }, ...turn }),
      record("wolf", "reply", 1950, { ids: { msg: "m2" }, ...turn }),
      record("wolf", "sent.turn-end.complete", 1951, turn),
    ]);
    expect(read).toEqual({
      msg: "m1",
      reply: "turn-8",
      ended: "complete",
      sharedWith: ["m2"],
      unsure: [],
      stages: [
        { stage: "console.submit", at: 0, ms: 40 },
        { stage: "hub.submit", at: 2, ms: 35 },
        { stage: "wolf.receive", at: 4, ms: 30 },
        { stage: "wait.task-notice", at: 10, ms: 12, overlaps: ["hub-read"] },
        { stage: "wait.hub-read", at: 11, ms: 8, route: "/v1/work/:id", overlaps: ["task-notice"] },
        { stage: "wait.engine-submit", at: 30, ms: 4, overlaps: [] },
        { stage: "wolf.input-placed", at: 32 },
        { stage: "wolf.model-request", at: 40, ms: 900, match: "id" },
        { stage: "wolf.model-first-text", at: 240, match: "id" },
        { stage: "wolf.first-text-sent", at: 241, match: "order" },
        { stage: "console.first-text", at: 250, ms: 1, match: "order" },
      ],
    });
  });
});
