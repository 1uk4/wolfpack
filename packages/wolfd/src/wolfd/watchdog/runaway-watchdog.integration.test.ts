import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { RunawayWatchdog, realKill, type KillRecord } from "./runaway-watchdog.js";
import { listTaggedShared, parseWolfd, wolfdAlive } from "@wolfpack/engine/tools/proc-tag.js";

const children: ChildProcess[] = [];
const killAll = () => {
  for (const c of children.splice(0))
    try {
      process.kill(c.pid!, "SIGKILL");
    } catch {
      /* gone */
    }
};
process.on("exit", killAll);
afterEach(killAll);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const start = (pid: number) =>
  execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" })
    .trim()
    .replace(/\s+/g, "_");
const OWN = "aaaa1111";

const IDLE = "setTimeout(()=>{},15000)";
const BUSY = "const d=Date.now()+5000;while(Date.now()<d){}"; // only the incident test burns CPU
/** n processes tagged with `wolfd`; idle unless `busy`; self-expiring (15 s / 5 s) and killed in afterEach. */
function loops(n: number, tag: string, wolfd: string, extra: Record<string, string> = {}, busy = false): number[] {
  const pids: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = spawn("node", ["-e", busy ? BUSY : IDLE], {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, WOLFPACK_OWNER: `${tag}/main`, WOLFPACK_CMD: `cmd${i}-${tag}`, WOLFPACK_WOLFD: wolfd, ...extra },
    });
    c.unref();
    children.push(c);
    pids.push(c.pid!);
  }
  return pids;
}

function watchdog(tag: string, batches: KillRecord[][] = []) {
  return new RunawayWatchdog(
    {
      list: async () => (await listTaggedShared()).filter((p) => p.owner.startsWith(tag)),
      kill: realKill,
      now: Date.now,
      threadAlive: () => false,
      liveCmds: () => new Set(),
      loadavg: () => [0],
      protectedPids: () => [process.pid, process.ppid],
      ownWolfd: OWN,
      wolfdAlive,
      onKills: (b) => batches.push(b),
    },
    { intervalS: 60, orphanGraceS: 0, cpuPct: 90, cpuMinutes: 30 },
  );
}
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("kills 30 orphaned busy loops of a dead thread in one tick", async () => {
  const tag = `dead${process.pid}`;
  const pids = loops(30, tag, `${OWN}:${process.pid}:${start(process.pid)}`, {}, true);
  await settle(1500);
  const batches: KillRecord[][] = [];
  await watchdog(tag, batches).tick();
  await settle(1000);
  const survivors = pids.filter(alive);
  killAll(); // free the CPU at once, not at afterEach
  await settle(300);
  expect(survivors).toEqual([]);
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(30);
}, 30_000);

it("leaves 30 idle processes of another live wolfd alone", async () => {
  const tag = `foreign${process.pid}`;
  // this test process plays the "other wolfd": alive, same start time
  const pids = loops(30, tag, `bbbb2222:${process.pid}:${start(process.pid)}`);
  await settle(1500);
  await watchdog(tag).tick();
  await settle(1000);
  expect(pids.filter(alive)).toHaveLength(30);
}, 30_000);

it("kills 30 idle processes of a dead wolfd (its pid is gone) but spares a KEEP-marked one", async () => {
  const tag = `ghost${process.pid}`;
  const ghost = spawn("true"); // exits at once: a real pid that no longer exists
  await new Promise((r) => ghost.on("exit", r));
  const foreign = `bbbb2222:${ghost.pid}:Mon_Dec_21_09:00:00_2026`;
  expect(parseWolfd(foreign)?.pid).toBe(ghost.pid);
  const pids = loops(30, tag, foreign);
  const keeper = spawn("sh", ["-c", "WOLFPACK_KEEP=$$ exec node -e 'setTimeout(()=>{},15000)'"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, WOLFPACK_OWNER: `${tag}/keep`, WOLFPACK_CMD: `keep-${tag}`, WOLFPACK_WOLFD: foreign },
  });
  keeper.unref();
  children.push(keeper);
  await settle(1500);
  await watchdog(tag).tick();
  await settle(1000);
  expect(pids.filter(alive)).toEqual([]);
  expect(alive(keeper.pid!)).toBe(true);
}, 30_000);
