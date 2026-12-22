import { execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

/** A process that carries WOLFPACK_* tags in its environment (set on every agent bash command). */
export interface TaggedProc {
  pid: number;
  pgid: number;
  /** `<thread>/<agent>` */
  owner: string;
  cmdId: string;
  /** WOLFPACK_KEEP=1: a long-lived server an agent started on purpose */
  keep: boolean;
  /** average CPU percent over the process lifetime */
  cpu: number;
  elapsedS: number;
  command: string;
}

export const TAG_OWNER = "WOLFPACK_OWNER";
export const TAG_CMD = "WOLFPACK_CMD";
export const TAG_KEEP = "WOLFPACK_KEEP";

const cmdScope = new AsyncLocalStorage<string[]>();

/** Tags a bash execution's env with its owner and a fresh command id; the id is recorded for the enclosing `reapAfterBash`. */
export function tagEnv(env: Record<string, string | undefined>, thread: string | undefined, agent: string): string {
  const id = randomBytes(6).toString("hex");
  env[TAG_OWNER] = `${thread ?? "?"}/${agent}`.replace(/\s+/g, "_");
  env[TAG_CMD] = id;
  cmdScope.getStore()?.push(id);
  return id;
}

/** Parses the output of `ps -axww -E -o pid=,pgid=,etime=,pcpu=,command=` (environment appended after the command). */
export function parsePs(out: string): TaggedProc[] {
  const procs: TaggedProc[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[5]!;
    const tags: Record<string, string> = {};
    let first = -1;
    for (const t of rest.matchAll(/(?:^|\s)(WOLFPACK_(?:OWNER|CMD|KEEP))=(\S*)/g)) {
      tags[t[1]!] = t[2]!; // the environment comes last, so the last occurrence wins
      if (first < 0) first = t.index!;
    }
    if (!tags[TAG_CMD]) continue;
    procs.push({ pid: +m[1]!, pgid: +m[2]!, owner: tags[TAG_OWNER] ?? "", cmdId: tags[TAG_CMD], keep: tags[TAG_KEEP] === "1", cpu: +m[4]!, elapsedS: parseEtime(m[3]!), command: (first > 0 ? rest.slice(0, first) : rest).trim().slice(0, 300) });
  }
  return procs;
}

function parseEtime(s: string): number {
  const [d, hms] = s.includes("-") ? s.split("-") : ["0", s];
  const p = hms!.split(":").map(Number);
  while (p.length < 3) p.unshift(0);
  return +d! * 86400 + p[0]! * 3600 + p[1]! * 60 + p[2]!;
}

/** Reads one Linux process from its /proc files; undefined when it is not tagged. */
export function parseProc(pid: number, environ: string, stat: string, cmdline: string, uptimeS: number, ticks = 100): TaggedProc | undefined {
  const tags: Record<string, string> = {};
  for (const kv of environ.split("\0")) {
    const i = kv.indexOf("=");
    if (i > 0 && kv.startsWith("WOLFPACK_")) tags[kv.slice(0, i)] = kv.slice(i + 1);
  }
  if (!tags[TAG_CMD]) return undefined;
  const f = stat.slice(stat.lastIndexOf(")") + 2).split(" "); // fields from 3 (state) on
  const pgid = +f[2]!; // field 5
  const cpuTicks = +f[11]! + +f[12]!; // utime + stime: fields 14, 15
  const elapsedS = Math.max(0, uptimeS - +f[19]! / ticks); // starttime: field 22
  return { pid, pgid, owner: tags[TAG_OWNER] ?? "", cmdId: tags[TAG_CMD], keep: tags[TAG_KEEP] === "1", cpu: elapsedS > 0 ? (cpuTicks / ticks / elapsedS) * 100 : 0, elapsedS: Math.round(elapsedS), command: cmdline.split("\0").join(" ").trim().slice(0, 300) };
}

/** Every tagged process this user can read. */
export function listTagged(): TaggedProc[] {
  if (process.platform === "linux") {
    const up = +readFileSync("/proc/uptime", "utf8").split(" ")[0]!;
    const out: TaggedProc[] = [];
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const p = parseProc(+d, readFileSync(`/proc/${d}/environ`, "utf8"), readFileSync(`/proc/${d}/stat`, "utf8"), readFileSync(`/proc/${d}/cmdline`, "utf8"), up);
        if (p) out.push(p);
      } catch { /* gone, or not ours */ }
    }
    return out;
  }
  return parsePs(execFileSync("ps", ["-axww", "-E", "-o", "pid=,pgid=,etime=,pcpu=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
}

function ownPgid(): number {
  try {
    return +execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim();
  } catch {
    return -1;
  }
}

/** The system boundary of the killer: swap in fakes in tests or for the watchdog. */
export interface KillDeps {
  list: () => TaggedProc[];
  signal: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
  sleep: (ms: number) => Promise<void>;
  /** pids never killed */
  protectedPids: () => number[];
  ownPgid: () => number;
  graceMs: number;
}

const defaultDeps: KillDeps = {
  list: listTagged,
  signal: (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  protectedPids: () => [process.pid, process.ppid],
  ownPgid,
  graceMs: 2000,
};

/** SIGTERM the tagged processes the filter selects, SIGKILL those still there (same pid, same tag) after the grace. → the pids signalled. */
export async function killTagged(filter: (p: TaggedProc) => boolean, deps: Partial<KillDeps> = {}): Promise<number[]> {
  const d = { ...defaultDeps, ...deps };
  const safe = new Set(d.protectedPids());
  const pg = d.ownPgid();
  const pick = (): TaggedProc[] => d.list().filter((p) => !safe.has(p.pid) && p.pgid !== pg && filter(p));
  const first = pick();
  for (const p of first) d.signal(p.pid, "SIGTERM");
  if (!first.length) return [];
  await d.sleep(d.graceMs);
  const still = new Set(first.map((p) => `${p.pid}:${p.cmdId}`));
  for (const p of pick()) if (still.has(`${p.pid}:${p.cmdId}`)) d.signal(p.pid, "SIGKILL"); // re-listed: a reused pid has another tag
  return first.map((p) => p.pid);
}

/** Kills what a finished command left behind, except WOLFPACK_KEEP=1 processes. */
export function reapCommands(cmdIds: readonly string[], deps?: Partial<KillDeps>): Promise<number[]> {
  const ids = new Set(cmdIds);
  return killTagged((p) => ids.has(p.cmdId) && !p.keep, deps);
}

/** Kills what an owner (`<thread>/<agent>`) still has running, except WOLFPACK_KEEP=1 processes. */
export function reapOwner(owner: string, deps?: Partial<KillDeps>): Promise<number[]> {
  return killTagged((p) => p.owner === owner && !p.keep, deps);
}

/** Wraps a bash tool: once a call settles, the processes of the commands it ran (see `tagEnv`) are reaped. */
export function reapAfterBash<T extends { execute: (...a: any[]) => any }>(tool: T, deps?: Partial<KillDeps>): T {
  const inner = tool.execute;
  return {
    ...tool,
    execute: async (...a: unknown[]) => {
      const ids: string[] = [];
      try { return await cmdScope.run(ids, () => inner(...a)); }
      finally { if (ids.length) await reapCommands(ids, deps).catch(() => []); }
    },
  } as T;
}
