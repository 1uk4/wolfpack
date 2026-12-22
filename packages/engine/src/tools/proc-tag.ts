import { execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

/**
 * Process tags for the runaway watchdog. Every agent bash command gets WOLFPACK_OWNER (`<thread>/<agent>`) and a fresh
 * WOLFPACK_CMD in its env; when the command ends, whatever still carries that id is SIGTERMed (SIGKILL after a grace, in the background).
 *
 * Exemptions (long-lived servers on purpose). The marker is never inherited blindly:
 *  - WOLFPACK_KEEP=<pid>: only the process whose own pid equals the value is kept; copies inherited by children (or by a loop
 *    reparented to init) match nothing. The test runner starts the vitest root as `sh -c 'WOLFPACK_KEEP=$$ exec node ...'`, so workers
 *    and anything a test leaks stay reapable. There is no "self" form: an orphan's parent is pid 1, which would make it a root.
 *  - WOLFPACK_KEEP_TREE=self: the root and every descendant is kept (preview slot servers: next/vite workers survive).
 *    WOLFPACK_KEEP_TREE=<pid>: that pid and its descendants (ppid chain) are kept. Orphans of a kept tree that get reparented to init
 *    are kept too (they carry the mark); acceptable, the CPU rule still covers them.
 * `wolfpack run test &` is NOT exempt: it is reaped when the command ends. An agent that needs a long-lived server starts it as
 *   sh -c 'WOLFPACK_KEEP_TREE=$$ exec my-server' &
 * ($$ is the sh pid, which exec keeps as the server's pid; never use the bash tool's own $$, that would keep everything under it).
 * `keep` does not exempt from the CPU-runaway rule; it is only exposed on TaggedProc.
 */

/** A process that carries WOLFPACK_* tags in its environment (set on every agent bash command). */
export interface TaggedProc {
  pid: number;
  ppid: number;
  pgid: number;
  /** `<thread>/<agent>` */
  owner: string;
  cmdId: string;
  /** exempt from command-end reaping by WOLFPACK_KEEP / WOLFPACK_KEEP_TREE (see the header) */
  keep: boolean;
  /** raw WOLFPACK_KEEP / WOLFPACK_KEEP_TREE values ("" when unset) */
  keepMark: string;
  treeMark: string;
  /** average CPU percent over the process lifetime */
  cpu: number;
  elapsedS: number;
  command: string;
}

export const TAG_OWNER = "WOLFPACK_OWNER";
export const TAG_CMD = "WOLFPACK_CMD";
const TAG_KEEP = "WOLFPACK_KEEP";
const TAG_TREE = "WOLFPACK_KEEP_TREE";

const cmdScope = new AsyncLocalStorage<string[]>();
/** Command ids whose bash call has not settled yet: their processes are legitimately running. */
const live = new Set<string>();
export function liveCmdIds(): ReadonlySet<string> { return live; }

/** Tags a bash execution's env with its owner and a fresh command id; the id is recorded for the enclosing `reapAfterBash`. */
export function tagEnv(env: Record<string, string | undefined>, thread: string | undefined, agent: string): string {
  const id = randomBytes(6).toString("hex");
  env[TAG_OWNER] = `${thread ?? "?"}/${agent}`.replace(/\s+/g, "_");
  env[TAG_CMD] = id;
  const scope = cmdScope.getStore();
  if (scope) { scope.push(id); live.add(id); }
  return id;
}

/** Resolves `keep` from the marks: needs the whole tagged list for the parent and ancestor lookups. */
function withKeep(procs: TaggedProc[]): TaggedProc[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  /** p or an ancestor is the root named by a numeric mark (its own, or the one the ancestor carries: env may be scrubbed on the way down) */
  const underTree = (p: TaggedProc): boolean => {
    const own = /^\d+$/.test(p.treeMark) ? +p.treeMark : -1;
    for (let q: TaggedProc | undefined = p, n = 0; q && n < 64; q = byPid.get(q.ppid), n++) if (q.pid === own || (q.treeMark !== "" && q.treeMark === String(q.pid))) return true;
    return false;
  };
  for (const p of procs) {
    const keepSelf = /^\d+$/.test(p.keepMark) && +p.keepMark === p.pid;
    const tree = p.treeMark === "self" ? true : underTree(p);
    p.keep = keepSelf || tree;
  }
  return procs;
}

const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(.*)$/;

/**
 * Parses `ps -axww -o pid=,ppid=,pgid=,etime=,pcpu=,command=` (plain) and the same with `-E` (env appended to the command).
 * Tags are read only from the env suffix (the E line minus the plain command), so an argv that merely contains WOLFPACK_CMD=... is not tagged.
 */
export function parsePs(plain: string, withEnv: string): TaggedProc[] {
  const cmds = new Map<number, { m: RegExpExecArray; command: string }>();
  for (const line of plain.split("\n")) {
    const m = LINE.exec(line);
    if (m) cmds.set(+m[1]!, { m, command: m[6]!.trimEnd() });
  }
  const procs: TaggedProc[] = [];
  for (const line of withEnv.split("\n")) {
    const e = LINE.exec(line);
    const base = e && cmds.get(+e[1]!);
    if (!e || !base) continue;
    const rest = e[6]!;
    if (!rest.startsWith(base.command) || (rest.length > base.command.length && !/\s/.test(rest[base.command.length]!))) continue;
    const tags: Record<string, string> = {};
    for (const t of rest.slice(base.command.length).matchAll(/(?:^|\s)(WOLFPACK_(?:OWNER|CMD|KEEP_TREE|KEEP))=(\S*)/g)) tags[t[1]!] = t[2]!;
    if (!tags[TAG_CMD]) continue;
    const m = base.m;
    procs.push({ pid: +m[1]!, ppid: +m[2]!, pgid: +m[3]!, owner: tags[TAG_OWNER] ?? "", cmdId: tags[TAG_CMD], keep: false, keepMark: tags[TAG_KEEP] ?? "", treeMark: tags[TAG_TREE] ?? "", cpu: +m[5]!, elapsedS: parseEtime(m[4]!), command: base.command.slice(0, 300) });
  }
  return withKeep(procs);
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
  const ppid = +f[1]!; // field 4
  const pgid = +f[2]!; // field 5
  const cpuTicks = +f[11]! + +f[12]!; // utime + stime: fields 14, 15
  const elapsedS = Math.max(0, uptimeS - +f[19]! / ticks); // starttime: field 22
  return { pid, ppid, pgid, owner: tags[TAG_OWNER] ?? "", cmdId: tags[TAG_CMD], keep: false, keepMark: tags[TAG_KEEP] ?? "", treeMark: tags[TAG_TREE] ?? "", cpu: elapsedS > 0 ? (cpuTicks / ticks / elapsedS) * 100 : 0, elapsedS: Math.round(elapsedS), command: cmdline.split("\0").join(" ").trim().slice(0, 300) };
}

const PS_COLS = "pid=,ppid=,pgid=,etime=,pcpu=,command=";
const psOut = (args: string[]) => execFileSync("ps", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

/** Every tagged process this user can read. `hintIds`: on the Mac, skip the second `ps` when none of these command ids appears anywhere in the env listing. */
export function listTagged(hintIds?: readonly string[]): TaggedProc[] {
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
    return withKeep(out);
  }
  const env = psOut(["-axww", "-E", "-o", PS_COLS]);
  if (hintIds && !hintIds.some((id) => env.includes(`${TAG_CMD}=${id}`))) return [];
  return parsePs(psOut(["-axww", "-o", PS_COLS]), env);
}

let pgidCache: number | undefined;
function ownPgid(): number {
  if (pgidCache !== undefined) return pgidCache;
  try {
    return (pgidCache = +execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim());
  } catch {
    return -1;
  }
}

/** The system boundary of the killer: swap in fakes in tests or for the watchdog. */
export interface KillDeps {
  list: (hintIds?: readonly string[]) => TaggedProc[];
  signal: (pid: number, sig: "SIGTERM" | "SIGKILL") => void;
  /** runs `fn` after `ms` without keeping the process alive */
  later: (ms: number, fn: () => void) => void;
  /** pids never killed */
  protectedPids: () => number[];
  ownPgid: () => number;
  graceMs: number;
}

const defaultDeps: KillDeps = {
  list: listTagged,
  signal: (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } },
  later: (ms, fn) => { setTimeout(fn, ms).unref(); },
  protectedPids: () => [process.pid, process.ppid],
  ownPgid,
  graceMs: 2000,
};

/** SIGTERM the tagged processes the filter selects now; SIGKILL those still there (same pid, same tag) after the grace, in the background. → the pids signalled. */
export function killTagged(filter: (p: TaggedProc) => boolean, deps: Partial<KillDeps> = {}, hintIds?: readonly string[]): number[] {
  const d = { ...defaultDeps, ...deps };
  const safe = new Set(d.protectedPids());
  const pg = d.ownPgid();
  const pick = (): TaggedProc[] => d.list(hintIds).filter((p) => !safe.has(p.pid) && p.pgid !== pg && filter(p));
  const first = pick();
  if (!first.length) return [];
  for (const p of first) d.signal(p.pid, "SIGTERM");
  const still = new Set(first.map((p) => `${p.pid}:${p.cmdId}`));
  d.later(d.graceMs, () => {
    try { for (const p of pick()) if (still.has(`${p.pid}:${p.cmdId}`)) d.signal(p.pid, "SIGKILL"); } catch { /* the sweep retries */ } // re-listed: a reused pid has another tag
  });
  return first.map((p) => p.pid);
}

/** Kills what a finished command left behind, except keep-marked processes. */
export function reapCommands(cmdIds: readonly string[], deps?: Partial<KillDeps>): number[] {
  const ids = new Set(cmdIds);
  return killTagged((p) => ids.has(p.cmdId) && !p.keep, deps, cmdIds);
}

/** Kills what an owner (`<thread>/<agent>`) still has running, except keep-marked processes. */
export function reapOwner(owner: string, deps?: Partial<KillDeps>): number[] {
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
      finally { for (const i of ids) live.delete(i); if (ids.length) try { reapCommands(ids, deps); } catch { /* the sweep retries */ } }
    },
  } as T;
}
