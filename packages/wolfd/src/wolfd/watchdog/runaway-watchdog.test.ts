import { describe, expect, it } from "vitest";
import type { TaggedProc } from "@wolfpack/engine/tools/proc-tag.js";
import { RunawayWatchdog, type KillRecord } from "./runaway-watchdog.js";

const proc = (pid: number, o: Partial<TaggedProc> = {}): TaggedProc => ({ pid, ppid: 1, pgid: pid, owner: "t1/main", cmdId: `c${pid}`, keep: false, keepMark: "", treeMark: "", cpu: 0, elapsedS: 5, command: "node -e loop", ...o });

function rig(procs: TaggedProc[], cfg: Partial<{ orphanGraceS: number; cpuMinutes: number }> = {}) {
  let now = 0;
  const killed: number[] = [];
  const batches: KillRecord[][] = [];
  const alive = new Set<string>();
  const live = new Set<string>();
  const wd = new RunawayWatchdog(
    { list: () => procs, kill: (p) => killed.push(...p.map((x) => x.pid)), now: () => now, threadAlive: (t) => alive.has(t), liveCmds: () => live, loadavg: () => [1, 2, 3], protectedPids: () => [], onKills: (b) => batches.push(b) },
    { intervalS: 60, orphanGraceS: 60, cpuPct: 90, cpuMinutes: 2, ...cfg },
  );
  return { wd, killed, batches, alive, live, advance: (ms: number) => { now += ms; } };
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

  it("spares live owners, live commands and keep-marked processes from the orphan rule", () => {
    const r = rig([proc(10), proc(11), proc(12, { keep: true })], { orphanGraceS: 0 });
    r.alive.add("t1");
    r.wd.tick();
    r.alive.clear();
    r.live.add("c10");
    r.live.add("c11");
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("kills a cpu runaway after the window even when keep-marked", () => {
    const hot = proc(20, { keep: true, cpu: 99 });
    const r = rig([hot], { orphanGraceS: 9999 });
    r.alive.add("t1");
    r.wd.tick();
    expect(r.killed).toEqual([]);
    r.wd.tick();
    expect(r.killed).toEqual([20]);
    expect(r.batches[0]![0]!.reason).toBe("cpu");
  });

  it("never kills wolfd's own process or its ancestors", () => {
    const self = proc(process.pid, { ppid: 500 });
    const parent = proc(500, { ppid: 1 });
    const r = rig([self, parent], { orphanGraceS: 0 });
    r.wd.tick();
    expect(r.killed).toEqual([]);
  });

  it("turn end reaps the thread's finished commands but not running ones", () => {
    const r = rig([proc(30), proc(31), proc(32, { owner: "t2/main" })]);
    r.live.add("c31");
    r.alive.add("t1");
    r.wd.turnEnd("t1");
    expect(r.killed).toEqual([30]);
    expect(r.batches[0]![0]!.reason).toBe("turn-end");
  });
});
