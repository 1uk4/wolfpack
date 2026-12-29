/** CPU load beside a measured test: busy children of this process, never detached. */
import { execFileSync, spawn } from "node:child_process";
import { setPriority } from "node:os";

export interface LoadPlan {
  burners: number;
  nice: number;
  /** The CPU list test and burners are held to (Linux with taskset). */
  pinnedCpus?: string;
}

const NICE = 10;
const PINNED = { cpus: 4, burners: 6 };
/** A system tool (util-linux), only on Linux: not a package dependency. */
const TASKSET = "taskset";

function canPin(list: string): boolean {
  try {
    execFileSync(TASKSET, ["-c", list, "true"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function planLoad(cpus: number): LoadPlan {
  const list = `0-${Math.min(PINNED.cpus, cpus) - 1}`;
  if (process.platform === "linux" && canPin(list)) return { burners: PINNED.burners, nice: NICE, pinnedCpus: list };
  return { burners: Math.max(1, Math.floor(cpus / 2)), nice: NICE };
}

export const pinned = (list: string | undefined, cmd: string, args: string[]): [string, string[]] =>
  list ? [TASKSET, ["-c", list, cmd, ...args]] : [cmd, args];

/** Busy in 50 ms slices; exits at its own deadline, or as soon as its parent is no longer the one that started it. */
const BURN = `
const end = Date.now() + Number(process.argv[1]);
const parent = Number(process.argv[2]);
(function slice() {
  if (Date.now() >= end || process.ppid !== parent) process.exit(0);
  const until = Date.now() + 50;
  while (Date.now() < until);
  setImmediate(slice);
})();
`;

/** Starts the burners; the returned function kills them and resolves once all have exited. */
export function startLoad(plan: LoadPlan, lifetimeMs: number): () => Promise<void> {
  const args = ["-e", BURN, String(Math.ceil(lifetimeMs)), String(process.pid)];
  const exits: Promise<unknown>[] = [];
  const children = Array.from({ length: plan.burners }, () => {
    const child = spawn(...pinned(plan.pinnedCpus, process.execPath, args), { stdio: "ignore" });
    exits.push(
      new Promise((resolve) => {
        child.once("exit", resolve);
        child.on("error", () => {
          const neverSpawned = child.pid === undefined;
          if (neverSpawned) resolve(undefined);
        });
      }),
    );
    try {
      if (child.pid) setPriority(child.pid, plan.nice);
    } catch {
      // best effort
    }
    return child;
  });
  return async () => {
    children.forEach((child) => child.kill("SIGKILL"));
    await Promise.all(exits);
  };
}
