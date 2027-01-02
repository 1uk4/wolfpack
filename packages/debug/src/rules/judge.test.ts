import { describe, expect, it } from "vitest";
import type { DebugRecord, RunHeader } from "../record.js";
import { compareRuns, judgeRuns, parseRun } from "./judge.js";
import type { Run } from "./rule.js";

const header: RunHeader = {
  v: 1,
  run: "r",
  commit: "abc",
  dirty: false,
  build: "static-export",
  load: 0.5,
  cpus: 2,
  dataSize: { threadEntries: 100 },
  conditions: ["scripted-model"],
  repeat: 1,
};
const rec = (t: number, src: DebugRecord["src"], name: string, more: Partial<DebugRecord> = {}): DebugRecord => ({ v: 1, t, src, kind: "span", name, ...more });
const cost = rec(1, "console", "recorder.cost", { ms: 1.5 });
const runs = (records: DebugRecord[], more: Partial<RunHeader> = {}, n = 3): Run[] =>
  Array.from({ length: n }, () => ({ header: { ...header, ...more }, records: [cost, ...records] }));
const verdictOf = (set: Run[], rule: string) =>
  judgeRuns(set)
    .flatMap((s) => s.verdicts)
    .find((v) => v.rule.startsWith(rule))!;

const blocks = [rec(10, "console", "long-task", { ms: 450 }), rec(11, "wolf", "loop.delay.max", { ms: 5 }), rec(12, "hub", "loop.delay.max", { ms: 5 })];

describe("judging runs", () => {
  it("states what was measured, the runs, load, conditions and recorder cost", () => {
    const found = verdictOf(runs(blocks), "no long block");
    expect(found).toMatchObject({
      result: "fail",
      runs: 3,
      load: [0.5, 0.5, 0.5],
      conditions: ["scripted-model"],
      recorderMs: { console: "median 1.5, 1.5 to 1.5" },
    });
    expect(found.measured).toContain("longest console long task ms: median 450, 450 to 450 (limit 200)");
  });

  it.each([
    ["two runs", runs(blocks, {}, 2)],
    ["a loaded host", runs(blocks, { loadEnd: 2.4 })],
    ["dropped records", runs([...blocks, rec(13, "console", "recorder.dropped")])],
  ])("says not proven with %s", (_label, set) => {
    expect(verdictOf(set, "no long block").result).toBe("not proven");
  });

  it.each([
    ["build type", { build: "next-dev" }],
    ["conditions", { conditions: ["live-hub"] }],
    ["data size", { dataSize: { threadEntries: 900 } }],
  ])("refuses a before and after that differ in %s", (field, change) => {
    expect(() => compareRuns(runs(blocks), runs(blocks, { commit: "def", ...change }))).toThrow(`refused: runs differ in ${field}`);
  });

  it("compares a before and after of different commits", () => {
    expect(compareRuns(runs(blocks), runs(blocks, { commit: "def" })).after.verdicts).toHaveLength(7);
  });

  it("refuses a run file with an unlisted field", () => {
    const text = [header, { ...cost, text: "hello" }].map((line) => JSON.stringify(line)).join("\n");
    expect(() => parseRun(text)).toThrow("line 2");
  });
});

describe("the eight rules", () => {
  const apply = (ms: number) => [rec(10, "console", "event.text-delta", { ms })];
  const larger = { dataSize: { threadEntries: 900 } };

  it("fails growth when the same event costs more with more history", () => {
    expect(verdictOf([...runs(apply(3)), ...runs(apply(30), larger)], "work per event")).toMatchObject({ result: "fail", runs: 6 });
    expect(verdictOf([...runs(apply(3)), ...runs(apply(3.5), larger)], "work per event").result).toBe("pass");
    expect(verdictOf([...runs(apply(10)), ...runs(apply(13), larger)], "work per event").result).toBe("pass");
    expect(verdictOf([...runs(apply(1)), ...runs(apply(2.5), larger)], "work per event").result).toBe("pass");
    expect(() => judgeRuns([...runs(apply(3)), ...runs(apply(3), { ...larger, build: "next-dev" })])).toThrow("build type");
    const stream = (ms: number) => [
      ...apply(3),
      rec(20, "console", "request", { trace: "s" }),
      rec(20, "hub", "request", { ms, trace: "s", tags: { route: "/v1/threads/:id/stream", stage: "GET" } }),
    ];
    expect(verdictOf([...runs(stream(100)), ...runs(stream(9000), larger)], "work per event").result).toBe("pass");
  });

  const request = (t: number, trace: string, route: string, method: string) => [
    rec(t, "console", "request", { trace, tags: { route }, ids: { thread: "w1/home" } }),
    rec(t, "hub", "request", { trace, tags: { route, stage: method } }),
  ];
  const send = [...request(100, "a", "/v1/threads/:id/submit", "POST"), ...request(200, "b", "/v1/threads/:id", "GET")];
  const turnEnd = rec(900, "wolf", "sent.turn-end.done", { ids: { thread: "w1/home" } });

  it("fails one read when a send is followed by the same read twice", () => {
    expect(verdictOf(runs([...send, ...request(300, "c", "/v1/threads/:id", "GET"), turnEnd]), "one action").result).toBe("fail");
    expect(verdictOf(runs([...send, ...request(300, "c", "/v1/threads/:id", "PUT"), turnEnd]), "one action").result).toBe("pass");
  });

  it("does not count reads of routes whose target is not recorded", () => {
    const item = (t: number, trace: string) => request(t, trace, "/v1/work/:id/record", "GET");
    expect(verdictOf(runs([...send, ...item(300, "c"), ...item(400, "d"), turnEnd]), "one action").result).toBe("pass");
  });

  it("fails changed-only on an identical answer and never passes without one", () => {
    const same = rec(300, "hub", "response.unchanged", { bytes: 5000, tags: { route: "/v1/threads" } });
    expect(verdictOf(runs([...send, same]), "send only").result).toBe("fail");
    expect(verdictOf(runs(send), "send only").result).toBe("not proven");
  });

  const marks = ["before", "idle", "unseen"].map((w, i) => rec(1000 + i * 20_000, "hub", `window.${w}`, { ms: 10_000 }));
  const samples = (name: string, src: DebugRecord["src"], values: number[], field: "ms" | "bytes") =>
    values.map((v, i) => rec(3000 + i * 20_000, src, name, { [field]: v }));
  const quiet = samples("cpu", "wolf", [2, 2, 2], "ms");
  const MB = 1024 * 1024;

  it("judges the idle and unseen windows, and not without them", () => {
    expect(verdictOf(runs([...marks, ...quiet]), "idle and unseen").result).toBe("pass");
    const polling = [2000, 3000, 4000].map((t) => rec(20_000 + t, "console", "request"));
    expect(verdictOf(runs([...marks, ...quiet, ...polling]), "idle and unseen").result).toBe("fail");
    expect(verdictOf(runs(quiet), "idle and unseen").result).toBe("not proven");
  });

  it("names what was read while idle", () => {
    const polled = rec(22_000, "console", "request", { tags: { route: "/v1/threads" } });
    expect(verdictOf(runs([...marks, ...quiet, polled]), "idle and unseen").measured).toContain("requests in the idle and unseen windows went to: /v1/threads");
  });

  it("passes memory only when both heaps were sampled and came back", () => {
    const heaps = (after: number) => [
      ...marks,
      ...samples("memory.heap", "wolf", [50 * MB, after * MB], "bytes"),
      ...samples("memory.heap", "console", [20 * MB, 20 * MB], "bytes"),
    ];
    expect(verdictOf(runs(heaps(52)), "memory").result).toBe("pass");
    expect(verdictOf(runs(heaps(90)), "memory").result).toBe("not proven");
    expect(verdictOf(runs(heaps(52).filter((r) => r.src !== "console")), "memory").result).toBe("not proven");
  });

  it("fails waits on time no wait names, and otherwise cannot pass", () => {
    const ids = { thread: "w1/home", msg: "m1" };
    const message = (waited: number) => [
      rec(100, "wolf", "submit", { ms: 5, ids }),
      rec(100, "wolf", "wait", { ms: waited, ids, tags: { stage: "engine-submit" } }),
      rec(600, "wolf", "input.model", { ids: { ...ids, seq: 1 } }),
      rec(600, "wolf", "model.request", { ms: 50, ids: { thread: "w1/home", seq: 1 } }),
    ];
    expect(verdictOf(runs(message(20)), "waits").result).toBe("fail");
    expect(verdictOf(runs(message(480)), "waits").result).toBe("not proven");
  });

  it("judges the view only after a fault", () => {
    const compared = (stage: string) => [rec(10, "console", "view.compare", { tags: { stage } })];
    expect(verdictOf(runs(compared("same")), "after any fault").result).toBe("not proven");
    expect(verdictOf(runs(compared("differs"), { conditions: ["fault-hub-restart"] }), "after any fault").result).toBe("fail");
  });

  it("judges only the parts of the view the record holds, and says what stays not proven", () => {
    const part = (item: string, stage: string) => rec(10, "console", "view.compare", { ids: { item }, tags: { stage } });
    const faulted = (...records: DebugRecord[]) => verdictOf(runs(records, { conditions: ["fault-events-drop-every-5"] }), "after any fault");
    const found = faulted(part("reply-words", "same"), part("sent-messages", "nothing-recorded"));
    expect(found.result).toBe("pass");
    expect(found.measured).toEqual([
      "reply-words: differed in 0 of 3 runs",
      "sent-messages: not proven, the record held nothing to compare",
      "tool rows, cards, attachments and reasoning: not proven, not compared",
    ]);
    expect(faulted(part("reply-words", "nothing-recorded")).result).toBe("not proven");
  });
});
