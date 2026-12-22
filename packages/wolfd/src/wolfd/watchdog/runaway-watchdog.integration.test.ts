import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { RunawayWatchdog, realKill, type KillRecord } from "./runaway-watchdog.js";
import { listTagged } from "@wolfpack/engine/tools/proc-tag.js";

const children: ChildProcess[] = [];
const killAll = () => { for (const c of children) try { process.kill(c.pid!, "SIGKILL"); } catch { /* gone */ } };
process.on("exit", killAll);
afterEach(killAll);

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it("kills 30 orphaned busy loops of a dead thread in one tick", async () => {
  const tag = `dead${process.pid}`;
  const pids: number[] = [];
  for (let i = 0; i < 30; i++) {
    // bounded to the test: the loop exits by itself after 30 s
    const c = spawn("node", ["-e", "const d=Date.now()+30000;while(Date.now()<d){}"], { detached: true, stdio: "ignore", env: { ...process.env, WOLFPACK_OWNER: `${tag}/main`, WOLFPACK_CMD: `cmd${i}-${process.pid}` } });
    c.unref();
    children.push(c);
    pids.push(c.pid!);
  }
  await new Promise((r) => setTimeout(r, 1500));
  const batches: KillRecord[][] = [];
  const wd = new RunawayWatchdog(
    { list: () => listTagged().filter((p) => p.owner.startsWith(tag)), kill: realKill, now: Date.now, threadAlive: () => false, liveCmds: () => new Set(), loadavg: () => [0], protectedPids: () => [process.pid, process.ppid], onKills: (b) => batches.push(b) },
    { intervalS: 60, orphanGraceS: 0, cpuPct: 90, cpuMinutes: 10 },
  );
  wd.tick();
  await new Promise((r) => setTimeout(r, 1000));
  expect(pids.filter(alive)).toEqual([]);
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(30);
}, 30_000);
