import { describe, expect, it } from "vitest";
import type { TaggedProc } from "@wolfpack/engine/tools/proc-tag.js";
import { RunawayWatchdog, type KillRecord } from "./runaway-watchdog.js";

const OWN = "aaaa1111:100:Mon_Dec_21_10:00:00_2026";
const proc = (pid: number, o: Partial<TaggedProc> = {}): TaggedProc => ({
  pid,
  ppid: 1,
  pgid: pid,
  owner: "t1/main",
  cmdId: `c${pid}`,
  keep: false,
  keepMark: "",
  treeMark: "",
  wolfd: OWN,
  cpu: 0,
  cpuTimeS: 0,
  elapsedS: 5,
  command: "node -e loop",
  ...o,
});

function rig(procs: TaggedProc[], cfg: Partial<{ orphanGraceS: number; cpuMinutes: number }> = {}) {
  let now = 0;
  const killed: number[] = [];
  const batches: KillRecord[][] = [];
  const alive = new Set<string>();
  const live = new Set<string>();
  const wolfds = new Set<number>(); // pids of foreign wolfds that are still running
  const wd = new RunawayWatchdog(
    {
      list: () => procs,
      kill: (p) => killed.push(...p.map((x) => x.pid)),
      now: () => now,
      threadAlive: (t) => alive.has(t),
      liveCmds: () => live,
      loadavg: () => [1, 2, 3],
      protectedPids: () => [],
      ownWolfd: "aaaa1111",
      wolfdAlive: (w) => wolfds.has(w.pid),
      onKills: (b) => batches.push(b),
    },
    { intervalS: 60, orphanGraceS: 60, cpuPct: 90, cpuMinutes: 2, ...cfg },
  );
  return {
    wd,
    killed,
    batches,
    alive,
    live,
    wolfds,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("RunawayWatchdog", () => {
  it("kills an orphan only after the grace and reports one batch", () => {
    const r = rig([proc(10), proc(11)]);
    r.wd.tick();
    expect(r.killed).toEqual([]);
    r.advance(60_000);
    r.wd.tick();
    expect(r.killed).toEqual([10, 11]);
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0]![0]).toMatchObject({ thread: "t1", agent: "main", reason: "orphan", action: "killed" });
    expect(r.wd.state().load).toEqual([1, 2, 3]);
  });

  it("spares processes of a live thread", () => {
    const r = rig([proc(10)], { orphanGraceS: 0 });
    r.alive.add("t1");
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("spares processes of a command still running", () => {
    const r = rig([proc(10)], { orphanGraceS: 0 });
    r.live.add("c10");
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("spares keep-marked processes from the orphan rule", () => {
    const r = rig([proc(12, { keep: true })], { orphanGraceS: 0 });
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("restarts the orphan grace when the thread comes back", () => {
    const r = rig([proc(10)]);
    r.wd.tick(); // orphan since 0
    r.advance(40_000);
    r.alive.add("t1");
    r.wd.tick(); // revived: clock cleared
    r.alive.clear();
    r.advance(40_000);
    r.wd.tick(); // orphan again since 80 s; only 0 s old
    expect(r.killed).toEqual([]);
    r.advance(60_000);
    r.wd.tick();
    expect(r.killed).toEqual([10]);
  });

  it("exempts a thread-less (?) owner from the orphan rule", () => {
    const r = rig([proc(10, { owner: "?/main" })], { orphanGraceS: 0 });
    r.advance(1000);
    r.wd.tick();
    r.advance(1000);
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("checks a subagent's own thread id (<wolf>/sub-x), not its wolf name", () => {
    const sub = proc(10, { owner: "wolfa/sub-ab12cd34/conv9" });
    const r = rig([sub], { orphanGraceS: 0 });
    r.alive.add("wolfa"); // the wolf's name is not a thread; only the subagent's id counts
    r.wd.tick();
    expect(r.killed).toEqual([10]);
    const r2 = rig([sub], { orphanGraceS: 0 });
    r2.alive.add("wolfa/sub-ab12cd34");
    r2.wd.tick();
    expect(r2.killed).toEqual([]);
  });

  it("ignores another live wolfd's processes entirely, even a busy orphan", () => {
    const foreign = proc(20, { wolfd: "bbbb2222:200:Mon_Dec_21_09:00:00_2026" });
    const r = rig([foreign], { orphanGraceS: 0 });
    r.wolfds.add(200);
    for (let i = 0; i < 5; i++) {
      foreign.cpuTimeS += 60;
      r.advance(60_000);
      r.wd.tick();
    }
    expect(r.killed).toEqual([]);
  });

  it("treats a dead (or pid-reused) wolfd's processes as orphans, and ignores untagged ones", () => {
    const dead = proc(21, { wolfd: "bbbb2222:200:Mon_Dec_21_09:00:00_2026", owner: "?/main" });
    const untagged = proc(22, { wolfd: "" });
    const r = rig([dead, untagged], { orphanGraceS: 0 });
    r.wd.tick();
    expect(r.killed).toEqual([21]);
  });

  it("kills a cpu runaway after the window by cputime delta, even when keep-marked", () => {
    const hot = proc(20, { keep: true });
    const r = rig([hot], { orphanGraceS: 9999 });
    r.alive.add("t1");
    const step = () => {
      hot.cpuTimeS += 57;
      r.advance(60_000);
      r.wd.tick();
    }; // 95 %
    step(); // first sight: baseline only
    step();
    expect(r.killed).toEqual([]);
    step();
    expect(r.killed).toEqual([20]);
    expect(r.batches[0]![0]!.reason).toBe("cpu");
  });

  it("resets the cpu count on a cool sample", () => {
    const p = proc(20);
    const r = rig([p], { orphanGraceS: 9999 });
    r.alive.add("t1");
    const step = (cpu: number) => {
      p.cpuTimeS += cpu;
      r.advance(60_000);
      r.wd.tick();
    };
    step(0);
    step(57); // one hot sample (the window needs 2)
    step(6); // cool: the count restarts
    step(57);
    expect(r.killed).toEqual([]);
    step(57);
    expect(r.killed).toEqual([20]);
  });

  it("never kills wolfd's own process or its ancestors", () => {
    const self = proc(process.pid, { ppid: 500 });
    const parent = proc(500, { ppid: 1 });
    const r = rig([self, parent], { orphanGraceS: 0 });
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("turn end reaps the thread's finished commands but not running ones, other threads' or other wolfds'", () => {
    const r = rig([proc(30), proc(31), proc(32, { owner: "t2/main" }), proc(33, { wolfd: "bbbb2222:200:x" })]);
    r.live.add("c31");
    r.alive.add("t1");
    r.wd.turnEnd("t1");
    expect(r.killed).toEqual([30]);
    expect(r.batches[0]![0]!.reason).toBe("turn-end");
  });
});
