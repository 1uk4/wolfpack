import { describe, expect, it } from "vitest";
import type { DebugRecord, RunHeader } from "../record.js";
import { rules } from "./index.js";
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

const everySecond = (src: DebugRecord["src"], name: string, from: number, to: number) =>
  Array.from({ length: (to - from) / 1000 + 1 }, (_, i) => rec(from + i * 1000, src, name, { kind: "sample", ms: 2 }));

const whole = (records: DebugRecord[]) => {
  const to = Math.max(1, ...records.map((r) => r.t + (r.name.startsWith("window.") ? r.ms! : 0)));
  const alive = (src: DebugRecord["src"], name: string) =>
    Array.from({ length: Math.floor(to / 1000) + 1 }, (_, i) => rec(1 + i * 1000, src, name, { kind: "sample", ms: 0 }));
  return [...records, ...alive("console", "recorder.cost"), ...alive("wolf", "loop.delay.max"), ...alive("hub", "loop.delay.max")].sort((a, b) => a.t - b.t);
};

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

  it("never pools runs whose code may differ", () => {
    const dirty = (tree?: string) => runs(blocks, { dirty: true, ...(tree ? { tree } : {}) });
    expect(judgeRuns(dirty("t1"))[0]!.verdicts).toHaveLength(7);
    expect(() => judgeRuns([...dirty("t1"), ...dirty("t2")])).toThrow("commit");
    expect(() => judgeRuns(dirty())).toThrow("commit");
  });

  it("refuses a run file with an unlisted field", () => {
    const text = [header, { ...cost, text: "hello" }].map((line) => JSON.stringify(line)).join("\n");
    expect(() => parseRun(text)).toThrow("line 2");
  });
});

describe("the eight rules", () => {
  const consoleUntil = (to: number, from = 0) => everySecond("console", "recorder.cost", from, to);
  const wolfUntil = (to: number) => everySecond("wolf", "loop.delay.max", 0, to);
  const hubUntil = (to: number) => everySecond("hub", "loop.delay.max", 0, to);
  const longBlocks = (...records: DebugRecord[][]) =>
    verdictOf(
      runs(records.flat().sort((a, b) => a.t - b.t)).map((r) => ({ ...r, records: r.records.slice(1) })),
      "no long block",
    ).result;

  it("does not pass no-long-block when a source stopped recording partway, or started late", () => {
    expect(longBlocks(consoleUntil(10_000), wolfUntil(10_000), hubUntil(10_000))).toBe("pass");
    expect(longBlocks(consoleUntil(10_000), wolfUntil(4000), hubUntil(10_000))).toBe("not proven");
    expect(longBlocks(consoleUntil(4000), wolfUntil(10_000), hubUntil(10_000))).toBe("not proven");
    expect(longBlocks(consoleUntil(10_000), wolfUntil(10_000), hubUntil(4000))).toBe("not proven");
    const sent = [rec(1000, "wolf", "submit")];
    expect(longBlocks(sent, consoleUntil(10_000, 6000), wolfUntil(10_000), hubUntil(10_000))).toBe("not proven");
  });

  it("keeps a fail, and explains a gap between samples by the blocks recorded in it", () => {
    const task = (t: number, ms: number) => rec(t, "console", "long-task", { ms });
    expect(longBlocks(consoleUntil(10_000), wolfUntil(4000), hubUntil(10_000), [task(500, 450)])).toBe("fail");
    const late = [...consoleUntil(3000), ...consoleUntil(10_000, 5400)];
    expect(longBlocks(late, wolfUntil(10_000), hubUntil(10_000))).toBe("not proven");
    expect(longBlocks(late, [task(3100, 150), task(3300, 150), task(3500, 150)], wolfUntil(10_000), hubUntil(10_000))).toBe("pass");
  });

  const apply = (ms: number) => [rec(10, "console", "event.text-delta", { ms })];
  const larger = { dataSize: { threadEntries: 900 } };

  it("fails growth when the same event costs more with more history", () => {
    expect(verdictOf([...runs(apply(3)), ...runs(apply(30), larger)], "work per event")).toMatchObject({ result: "fail", runs: 6 });
    expect(verdictOf([...runs(whole(apply(3))), ...runs(whole(apply(3.5)), larger)], "work per event").result).toBe("pass");
    expect(verdictOf([...runs(whole(apply(10))), ...runs(whole(apply(13)), larger)], "work per event").result).toBe("pass");
    expect(verdictOf([...runs(whole(apply(1))), ...runs(whole(apply(2.5)), larger)], "work per event").result).toBe("pass");
    expect(() => judgeRuns([...runs(apply(3)), ...runs(apply(3), { ...larger, build: "next-dev" })])).toThrow("build type");
    const stream = (ms: number) => [
      ...apply(3),
      rec(20, "console", "request", { trace: "s" }),
      rec(20, "hub", "request", { ms, trace: "s", tags: { route: "/v1/threads/:id/stream", stage: "GET" } }),
    ];
    expect(verdictOf([...runs(whole(stream(100))), ...runs(whole(stream(9000)), larger)], "work per event").result).toBe("pass");
  });

  const calls = (route: string, n: number) =>
    Array.from({ length: n }, (_, i) => [
      rec(20 + i, "console", "request", { trace: `${route}${i}` }),
      rec(20 + i, "hub", "request", { ms: 1, trace: `${route}${i}`, tags: { route, stage: "GET" } }),
    ]).flat();
  const grownTo = (small: DebugRecord[], big: DebugRecord[]) =>
    verdictOf([...runs(small), ...runs(big, { dataSize: { threadEntries: 900 } })], "work per event").result;

  it("does not pass growth over work seen only at the larger size", () => {
    expect(grownTo(apply(3), [...apply(3), ...calls("/v1/threads", 1)])).toBe("not proven");
  });

  it("fails growth on many more calls of the same cost", () => {
    expect(grownTo([...apply(3), ...calls("/v1/threads", 2)], [...apply(3), ...calls("/v1/threads", 20)])).toBe("fail");
  });

  const cutAt = (to: number, records: DebugRecord[]) => whole(records).filter((r) => r.src !== "console" || r.name !== "recorder.cost" || r.t <= to);

  it("does not pass growth when the console stopped before the larger size's events", () => {
    const events = (n: number) => Array.from({ length: n }, (_, i) => rec(100 + i * 100, "console", "event.text-delta", { ms: 1 }));
    const later = rec(20_000, "wolf", "submit", { ms: 1 });
    const small = runs(whole([...events(100), later]));
    const big = runs(cutAt(300, [...events(2), later]), larger);
    expect(verdictOf([...small, ...big], "work per event").result).toBe("not proven");
  });

  const request = (t: number, trace: string, route: string, method: string) => [
    rec(t, "console", "request", { trace, tags: { route }, ids: { thread: "w1/home" } }),
    rec(t, "hub", "request", { trace, tags: { route, stage: method } }),
  ];
  const send = [...request(100, "a", "/v1/threads/:id/submit", "POST"), ...request(200, "b", "/v1/threads/:id", "GET")];
  const turnEnd = rec(900, "wolf", "sent.turn-end.done", { ids: { thread: "w1/home" } });

  it("fails one read when a send is followed by the same read twice", () => {
    expect(verdictOf(runs([...send, ...request(300, "c", "/v1/threads/:id", "GET"), turnEnd]), "one action").result).toBe("fail");
    expect(verdictOf(runs(whole([...send, ...request(300, "c", "/v1/threads/:id", "PUT"), turnEnd])), "one action").result).toBe("pass");
  });

  it("does not pass one read when a send or a read has no hub record", () => {
    const alone = (trace: string, route: string) => rec(300, "console", "request", { trace, tags: { route }, ids: { thread: "w1/home" } });
    expect(verdictOf(runs([...send, alone("z", "/v1/threads/:id"), turnEnd]), "one action").result).toBe("not proven");
    expect(verdictOf(runs([alone("a", "/v1/threads/:id/submit"), ...request(200, "b", "/v1/threads/:id", "GET"), turnEnd]), "one action").result).toBe(
      "not proven",
    );
  });

  it("does not pass one read when the console recorded nothing after the send", () => {
    const later = rec(20_000, "wolf", "submit", { ms: 1 });
    expect(verdictOf(runs(cutAt(1001, [...send, turnEnd, later])), "one action").result).toBe("not proven");
  });

  it("applies the same to a rule it has never heard of, and leaves its fail alone", () => {
    let result: "pass" | "fail" = "pass";
    rules.push({ name: "made up", judge: () => ({ result, measured: [] }) });
    try {
      expect(verdictOf(runs(whole(send)), "made up").result).toBe("pass");
      expect(verdictOf(runs(send), "made up").result).toBe("not proven");
      result = "fail";
      expect(verdictOf(runs(send), "made up").result).toBe("fail");
    } finally {
      rules.pop();
    }
  });

  it("does not count reads of routes whose target is not recorded", () => {
    const item = (t: number, trace: string) => request(t, trace, "/v1/work/:id/record", "GET");
    expect(verdictOf(runs(whole([...send, ...item(300, "c"), ...item(400, "d"), turnEnd])), "one action").result).toBe("pass");
  });

  it("fails changed-only on an identical answer and never passes without one", () => {
    const same = rec(300, "hub", "response.unchanged", { bytes: 5000, tags: { route: "/v1/threads" } });
    expect(verdictOf(runs([...send, same]), "send only").result).toBe("fail");
    expect(verdictOf(runs(send), "send only").result).toBe("not proven");
  });

  const marks = ["before", "idle", "unseen"].map((w, i) => rec(1000 + i * 20_000, "hub", `window.${w}`, { ms: 10_000 }));
  const samples = (name: string, src: DebugRecord["src"], values: number[], field: "ms" | "bytes") =>
    values.map((v, i) => rec(3000 + i * 20_000, src, name, { [field]: v }));
  const inWindows = (src: DebugRecord["src"], name: string, seconds = 10) =>
    [1000, 21_000, 41_000].flatMap((from) => everySecond(src, name, from, from + seconds * 1000));
  const quiet = inWindows("wolf", "cpu");
  const MB = 1024 * 1024;

  it("judges the idle and unseen windows, and not without them", () => {
    const alive = inWindows("console", "recorder.cost");
    expect(verdictOf(runs(whole([...marks, ...quiet, ...alive])), "idle and unseen").result).toBe("pass");
    expect(verdictOf(runs([...marks, ...quiet, ...inWindows("console", "recorder.cost", 3)]), "idle and unseen").result).toBe("not proven");
    expect(verdictOf(runs([...marks, ...inWindows("wolf", "cpu", 3), ...alive]), "idle and unseen").result).toBe("not proven");
    const polling = [2000, 3000, 4000].map((t) => rec(20_000 + t, "console", "request"));
    expect(verdictOf(runs([...marks, ...quiet, ...alive, ...polling]), "idle and unseen").result).toBe("fail");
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
    expect(verdictOf(runs(whole(heaps(52))), "memory").result).toBe("pass");
    expect(verdictOf(runs(heaps(52)), "memory").result).toBe("not proven");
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
    expect(found.result).toBe("not proven");
    expect(faulted(...whole([part("reply-words", "same")])).result).toBe("pass");
    expect(found.measured).toEqual([
      "reply-words: differed in 0 of 3 runs",
      "sent-messages: not proven, the record held nothing to compare",
      "tool rows, cards, attachments and reasoning: not proven, not compared",
    ]);
    expect(faulted(part("reply-words", "nothing-recorded")).result).toBe("not proven");
  });
});
