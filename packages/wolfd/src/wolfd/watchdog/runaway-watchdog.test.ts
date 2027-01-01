import { describe, expect, it } from "vitest";
import type { TaggedProc } from "@wolfpack/engine/tools/proc-tag.js";
import { RunawayWatchdog, realKill, type KillRecord } from "./runaway-watchdog.js";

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
      kill: (p) => {
        killed.push(...p.map((x) => x.pid));
        return p.map((x) => x.pid);
      },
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
  it("kills an orphan only after the grace and reports one batch", async () => {
    const r = rig([proc(10), proc(11)]);
    await r.wd.tick();
    expect(r.killed).toEqual([]);
    r.advance(60_000);
    await r.wd.tick();
    expect(r.killed).toEqual([10, 11]);
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0]![0]).toMatchObject({ thread: "t1", agent: "main", reason: "orphan", action: "killed" });
    expect(r.wd.state().load).toEqual([1, 2, 3]);
  });

  it("spares processes of a live thread", async () => {
    const r = rig([proc(10)], { orphanGraceS: 0 });
    r.alive.add("t1");
    await r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("spares processes of a command still running", async () => {
    const r = rig([proc(10)], { orphanGraceS: 0 });
    r.live.add("c10");
    await r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("spares keep-marked processes from the orphan rule", async () => {
    const r = rig([proc(12, { keep: true })], { orphanGraceS: 0 });
    await r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("restarts the orphan grace when the thread comes back", async () => {
    const r = rig([proc(10)]);
    await r.wd.tick(); // orphan since 0
    r.advance(40_000);
    r.alive.add("t1");
    await r.wd.tick(); // revived: clock cleared
    r.alive.clear();
    r.advance(40_000);
    await r.wd.tick(); // orphan again since 80 s; only 0 s old
    expect(r.killed).toEqual([]);
    r.advance(60_000);
    await r.wd.tick();
    expect(r.killed).toEqual([10]);
  });

  it("exempts a thread-less (?) owner from the orphan rule", async () => {
    const r = rig([proc(10, { owner: "?/main" })], { orphanGraceS: 0 });
    r.advance(1000);
    await r.wd.tick();
    r.advance(1000);
    await r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("checks a subagent's own thread id (<wolf>/sub-x), not its wolf name", async () => {
    const sub = proc(10, { owner: "wolfa/sub-ab12cd34/conv9" });
    const r = rig([sub], { orphanGraceS: 0 });
    r.alive.add("wolfa"); // the wolf's name is not a thread; only the subagent's id counts
    await r.wd.tick();
    expect(r.killed).toEqual([10]);
    const r2 = rig([sub], { orphanGraceS: 0 });
    r2.alive.add("wolfa/sub-ab12cd34");
    await r2.wd.tick();
    expect(r2.killed).toEqual([]);
  });

  it("ignores another live wolfd's processes entirely, even a busy orphan", async () => {
    const foreign = proc(20, { wolfd: "bbbb2222:200:Mon_Dec_21_09:00:00_2026" });
    const r = rig([foreign], { orphanGraceS: 0 });
    r.wolfds.add(200);
    for (let i = 0; i < 5; i++) {
      foreign.cpuTimeS += 60;
      r.advance(60_000);
      await r.wd.tick();
    }
    expect(r.killed).toEqual([]);
  });

  it("treats a dead (or pid-reused) wolfd's processes as orphans, and ignores untagged ones", async () => {
    const dead = proc(21, { wolfd: "bbbb2222:200:Mon_Dec_21_09:00:00_2026", owner: "?/main" });
    const untagged = proc(22, { wolfd: "" });
    const r = rig([dead, untagged], { orphanGraceS: 0 });
    await r.wd.tick();
    expect(r.killed).toEqual([21]);
  });

  it("kills a cpu runaway after the window by cputime delta, even when keep-marked", async () => {
    const hot = proc(20, { keep: true });
    const r = rig([hot], { orphanGraceS: 9999 });
    r.alive.add("t1");
    const step = async () => {
      hot.cpuTimeS += 57;
      r.advance(60_000);
      await r.wd.tick();
    }; // 95 %
    await step(); // first sight: baseline only
    await step();
    expect(r.killed).toEqual([]);
    await step();
    expect(r.killed).toEqual([20]);
    expect(r.batches[0]![0]!.reason).toBe("cpu");
  });

  it("resets the cpu count on a cool sample", async () => {
    const p = proc(20);
    const r = rig([p], { orphanGraceS: 9999 });
    r.alive.add("t1");
    const step = async (cpu: number) => {
      p.cpuTimeS += cpu;
      r.advance(60_000);
      await r.wd.tick();
    };
    await step(0);
    await step(57); // one hot sample (the window needs 2)
    await step(6); // cool: the count restarts
    await step(57);
    expect(r.killed).toEqual([]);
    await step(57);
    expect(r.killed).toEqual([20]);
  });

  it("never kills wolfd's own process or its ancestors", async () => {
    const self = proc(process.pid, { ppid: 500 });
    const parent = proc(500, { ppid: 1 });
    const r = rig([self, parent], { orphanGraceS: 0 });
    await r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("turn end reaps the thread's finished commands but not running ones, other threads' or other wolfds'", async () => {
    const r = rig([proc(30), proc(31), proc(32, { owner: "t2/main" }), proc(33, { wolfd: "bbbb2222:200:x" })]);
    r.live.add("c31");
    r.alive.add("t1");
    await r.wd.turnEnd("t1");
    expect(r.killed).toEqual([30]);
    expect(r.batches[0]![0]!.reason).toBe("turn-end");
  });
});

describe("RunawayWatchdog with an asynchronous listing", () => {
  const deps = (o: Partial<ConstructorParameters<typeof RunawayWatchdog>[0]>) =>
    new RunawayWatchdog(
      {
        list: () => [],
        kill: (p) => p.map((x) => x.pid),
        now: () => 0,
        threadAlive: () => true,
        liveCmds: () => new Set(),
        loadavg: () => [0],
        protectedPids: () => [],
        ownWolfd: "aaaa1111",
        wolfdAlive: () => false,
        ...o,
      },
      { intervalS: 60, orphanGraceS: 0, cpuPct: 90, cpuMinutes: 2 },
    );

  it("spares a command that started while the listing ran", async () => {
    const live = new Set<string>();
    const killed: number[] = [];
    let answer!: (p: TaggedProc[]) => void;
    const wd = deps({
      list: () => new Promise((r) => (answer = r)),
      liveCmds: () => live,
      kill: (p) => {
        killed.push(...p.map((x) => x.pid));
        return p.map((x) => x.pid);
      },
    });
    const done = wd.turnEnd("t1");
    await new Promise((r) => setImmediate(r));
    live.add("c41");
    answer([proc(40), proc(41)]);
    await done;
    expect(killed).toEqual([40]);
  });

  it("chooses for a second turn end only after the first has signalled", async () => {
    let procs = [proc(40)];
    const killed: number[] = [];
    const wd = deps({
      list: async () => procs,
      kill: (p) => {
        killed.push(...p.map((x) => x.pid));
        procs = [];
        return p.map((x) => x.pid);
      },
    });
    await Promise.all([wd.turnEnd("t1"), wd.turnEnd("t1")]);
    expect(killed).toEqual([40]);
  });

  it("does not list at a turn end of a thread it never tagged a command for", async () => {
    let lists = 0;
    const wd = deps({ list: () => (lists++, []), owners: () => ["t1/main", "t2/sub-1/conv9"] });
    await wd.turnEnd("t3");
    expect(lists).toBe(0);
    await wd.turnEnd("t1");
    await wd.turnEnd("t2/sub-1"); // a sub-agent's thread
    expect(lists).toBe(2);
  });

  it("on stop drops a tick still listing, and settles only after a turn end still listing has signalled", async () => {
    const answers: Array<(p: TaggedProc[]) => void> = [];
    const killed: number[] = [];
    const wd = deps({
      list: () => new Promise((r) => answers.push(r)),
      threadAlive: () => false,
      kill: (p) => {
        killed.push(...p.map((x) => x.pid));
        return p.map((x) => x.pid);
      },
    });
    void wd.tick();
    void wd.turnEnd("t1");
    await new Promise((r) => setImmediate(r)); // the tick is listing
    let settled = false;
    const stopped = wd.stop().then(() => (settled = true));
    await new Promise((r) => setImmediate(r));
    answers[0]!([proc(40)]);
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);
    answers[1]!([proc(41)]);
    await stopped;
    expect(killed).toEqual([41]);
  });
});

describe("RunawayWatchdog when listings are slow or fail", () => {
  const wdWith = (o: Partial<ConstructorParameters<typeof RunawayWatchdog>[0]>) =>
    new RunawayWatchdog(
      {
        list: () => [],
        kill: () => [],
        now: () => 0,
        threadAlive: () => true,
        liveCmds: () => new Set(),
        loadavg: () => [0],
        protectedPids: () => [],
        ownWolfd: "aaaa1111",
        wolfdAlive: () => false,
        ...o,
      },
      { intervalS: 60, orphanGraceS: 0, cpuPct: 90, cpuMinutes: 2 },
    );
  const turn = () => new Promise((r) => setImmediate(r));

  it("logs a failing listing once, and again only after one has worked", async () => {
    const lines: string[] = [];
    let fail = true;
    const wd = wdWith({
      list: async () => {
        if (fail) throw new Error("ps timed out");
        return [];
      },
      log: (l) => lines.push(l),
    });
    await expect(wd.tick()).rejects.toThrow("ps timed out");
    await expect(wd.turnEnd("t1")).rejects.toThrow("ps timed out");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("ps timed out");
    fail = false;
    await wd.tick();
    fail = true;
    await expect(wd.tick()).rejects.toThrow("ps timed out");
    expect(lines).toHaveLength(2);
  });

  it("does not start another tick while one is still listing", async () => {
    let lists = 0;
    let answer!: (p: TaggedProc[]) => void;
    const wd = wdWith({ list: () => (lists++, new Promise((r) => (answer = r))) });
    const ticks = [wd.tick(), wd.tick(), wd.tick()];
    await turn();
    answer([]);
    await turn();
    expect(lists).toBe(1);
    await Promise.all(ticks);
    void wd.tick();
    await turn();
    expect(lists).toBe(2);
    answer([]);
  });

  it("does not list for a tick still queued when stopped", async () => {
    let lists = 0;
    let answer!: (p: TaggedProc[]) => void;
    const wd = wdWith({ list: () => (lists++, new Promise((r) => (answer = r))) });
    void wd.turnEnd("t1");
    void wd.tick();
    const stopped = wd.stop();
    await turn();
    answer([]);
    await turn();
    expect(lists).toBe(1);
    await stopped;
  });
});

describe("realKill", () => {
  const boundary = { protectedPids: () => [], ownPgid: () => -1 };
  const watchdog = (
    chosen: TaggedProc[],
    atSignal: () => TaggedProc[],
    signalled: Array<[number, string]>,
    batches: KillRecord[][],
    later: Array<() => void>,
  ) =>
    new RunawayWatchdog(
      {
        list: () => chosen,
        kill: (p) => realKill(p, { ...boundary, list: atSignal, signal: (pid, sig) => signalled.push([pid, sig]), later: (_ms, fn) => later.push(fn) }),
        now: () => 0,
        threadAlive: () => false,
        liveCmds: () => new Set(),
        loadavg: () => [0],
        protectedPids: () => [],
        ownWolfd: "aaaa1111",
        wolfdAlive: () => false,
        onKills: (b) => batches.push(b),
      },
      { intervalS: 60, orphanGraceS: 0, cpuPct: 90, cpuMinutes: 2 },
    );

  it("signals and reports only what is still there with the same tag and keep at signal time", async () => {
    const chosen = [50, 51, 52, 53].map((pid) => proc(pid, { command: `loop ${pid}` }));
    // 50 is another command now, 51 is gone, 52 turned keep
    let now = [proc(50, { cmdId: "other" }), proc(52, { keep: true }), proc(53)];
    const signalled: Array<[number, string]> = [];
    const batches: KillRecord[][] = [];
    const wd = watchdog(chosen, () => now, signalled, batches, []);
    await wd.tick();
    expect(signalled).toEqual([[53, "SIGTERM"]]);
    expect(batches.map((b) => b.map((k) => k.command))).toEqual([["loop 53"]]);
    now = [];
    expect(await wd.turnEnd("t1")).toEqual([]);
    expect(batches).toHaveLength(1);
    expect(wd.state().kills).toHaveLength(1);
  });

  it("sends SIGKILL to a survivor whose keep dropped after the SIGTERM", async () => {
    let now = [proc(60, { keep: true })];
    const signalled: Array<[number, string]> = [];
    const later: Array<() => void> = [];
    realKill(now, { ...boundary, list: () => now, signal: (pid, sig) => signalled.push([pid, sig]), later: (_ms, fn) => later.push(fn) });
    now = [proc(60, { keep: false })];
    for (const fn of later) fn();
    expect(signalled).toEqual([
      [60, "SIGTERM"],
      [60, "SIGKILL"],
    ]);
  });
});
