import { execFile, execFileSync } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { pidAlive, startOf } from "../config/host-lock.js";
import { forgetCommand, recordEnv } from "./command-record.js";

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
  /** WOLFPACK_WOLFD of the wolfd that started it: `<instance>:<wolfdPid>:<wolfdStart>` ("" when untagged) */
  wolfd: string;
  /** average CPU percent over the process lifetime */
  cpu: number;
  /** total CPU seconds used so far (user + system) */
  cpuTimeS: number;
  elapsedS: number;
  command: string;
}

export const TAG_OWNER = "WOLFPACK_OWNER";
export const TAG_CMD = "WOLFPACK_CMD";
const TAG_WOLFD = "WOLFPACK_WOLFD";
const TAG_KEEP = "WOLFPACK_KEEP";
const TAG_TREE = "WOLFPACK_KEEP_TREE";

const cmdScope = new AsyncLocalStorage<string[]>();
/** Command ids whose bash call has not settled yet: their processes are legitimately running. */
const live = new Set<string>();
export function liveCmdIds(): ReadonlySet<string> {
  return live;
}
/** Every WOLFPACK_OWNER handed out by this process: only these can be on a process tagged with this wolfd's instance id. */
const owners = new Set<string>();
export function taggedOwners(): ReadonlySet<string> {
  return owners;
}

let wolfdTag = "";
/** Start time of a process as one token, in UTC and the C locale; undefined when it cannot be read. */
export function processStart(pid: number): string | undefined {
  return startOf(pid, undefined, true)?.replace(/\s+/g, "_");
}
/** Called once at wolfd start: every bash command it runs is tagged `<instance>:<pid>:<start>`, so a watchdog tells its own processes from another wolfd's. → the instance id. */
export function setWolfdIdentity(): string {
  const id = `u${randomBytes(4).toString("hex")}`;
  wolfdTag = `${id}:${process.pid}:${processStart(process.pid) ?? "?"}`;
  return id;
}
/** Splits WOLFPACK_WOLFD; undefined when it is empty or malformed. */
export function parseWolfd(v: string): { id: string; pid: number; start: string } | undefined {
  const m = /^(u?)([0-9a-f]+):(\d+):(\S+)$/.exec(v);
  // no `u` (on the id, so that older wolfds skip ours): the start is in an unknown time zone, so it proves nothing
  return m ? { id: m[1]! + m[2]!, pid: +m[3]!, start: m[1] ? m[4]! : "?" } : undefined;
}
/** False only on proof that the wolfd named by a tag is gone. */
export function wolfdAlive(w: { pid: number; start: string }): boolean {
  if (!pidAlive(w.pid)) return false;
  const start = w.start === "?" ? undefined : processStart(w.pid);
  return start === undefined || start === w.start;
}

/** Tags a bash execution's env with its owner and a fresh command id; the id is recorded for the enclosing `reapAfterBash`. */
export function tagEnv(env: Record<string, string | undefined>, thread: string | undefined, agent: string): string {
  const id = randomBytes(6).toString("hex");
  env[TAG_OWNER] = `${thread ?? "?"}/${agent}`.replace(/\s+/g, "_");
  env[TAG_CMD] = id;
  owners.add(env[TAG_OWNER]);
  if (wolfdTag) env[TAG_WOLFD] = wolfdTag;
  recordEnv(env, id);
  const scope = cmdScope.getStore();
  if (scope) {
    scope.push(id);
    live.add(id);
  }
  return id;
}

/** Resolves `keep` from the marks: needs the whole tagged list for the parent and ancestor lookups. */
function withKeep(procs: TaggedProc[]): TaggedProc[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  /** p or an ancestor is the root named by a numeric mark (its own, or the one the ancestor carries: env may be scrubbed on the way down) */
  const underTree = (p: TaggedProc): boolean => {
    const own = /^\d+$/.test(p.treeMark) ? +p.treeMark : -1;
    for (let q: TaggedProc | undefined = p, n = 0; q && n < 64; q = byPid.get(q.ppid), n++)
      if (q.pid === own || (q.treeMark !== "" && q.treeMark === String(q.pid))) return true;
    return false;
  };
  for (const p of procs) {
    const keepSelf = /^\d+$/.test(p.keepMark) && +p.keepMark === p.pid;
    const tree = p.treeMark === "self" ? true : underTree(p);
    p.keep = keepSelf || tree;
  }
  return procs;
}

const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\S+)\s+(.*)$/;

/**
 * Parses `ps -axww -o pid=,ppid=,pgid=,etime=,pcpu=,command=` (plain) and the same with `-E` (env appended to the command).
 * Tags are read only from the env suffix (the E line minus the plain command), so an argv that merely contains WOLFPACK_CMD=... is not tagged.
 */
export function parsePs(plain: string, withEnv: string): TaggedProc[] {
  const cmds = new Map<number, { m: RegExpExecArray; command: string }>();
  for (const line of plain.split("\n")) {
    const m = LINE.exec(line);
    if (m) cmds.set(+m[1]!, { m, command: m[7]!.trimEnd() });
  }
  const procs: TaggedProc[] = [];
  for (const line of withEnv.split("\n")) {
    const e = LINE.exec(line);
    const base = e && cmds.get(+e[1]!);
    if (!e || !base) continue;
    const rest = e[7]!;
    if (!rest.startsWith(base.command) || (rest.length > base.command.length && !/\s/.test(rest[base.command.length]!))) continue;
    const tags: Record<string, string> = {};
    for (const t of rest.slice(base.command.length).matchAll(/(?:^|\s)(WOLFPACK_(?:OWNER|CMD|KEEP_TREE|KEEP|WOLFD))=(\S*)/g)) tags[t[1]!] = t[2]!;
    if (!tags[TAG_CMD]) continue;
    const m = base.m;
    procs.push({
      pid: +m[1]!,
      ppid: +m[2]!,
      pgid: +m[3]!,
      owner: tags[TAG_OWNER] ?? "",
      cmdId: tags[TAG_CMD],
      keep: false,
      keepMark: tags[TAG_KEEP] ?? "",
      treeMark: tags[TAG_TREE] ?? "",
      wolfd: tags[TAG_WOLFD] ?? "",
      cpu: +m[5]!,
      cpuTimeS: parseEtime(m[6]!),
      elapsedS: parseEtime(m[4]!),
      command: base.command.slice(0, 300),
    });
  }
  return withKeep(procs);
}

/** `[dd-][hh:]mm:ss[.cc]` -> seconds */
function parseEtime(s: string): number {
  const [d, hms] = s.includes("-") ? s.split("-") : ["0", s];
  const p = hms!.split(":").map(Number);
  while (p.length < 3) p.unshift(0);
  return Math.round((+d! * 86400 + p[0]! * 3600 + p[1]! * 60 + p[2]!) * 100) / 100;
}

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
  return {
    pid,
    ppid,
    pgid,
    owner: tags[TAG_OWNER] ?? "",
    cmdId: tags[TAG_CMD],
    keep: false,
    keepMark: tags[TAG_KEEP] ?? "",
    treeMark: tags[TAG_TREE] ?? "",
    wolfd: tags[TAG_WOLFD] ?? "",
    cpuTimeS: cpuTicks / ticks,
    cpu: elapsedS > 0 ? (cpuTicks / ticks / elapsedS) * 100 : 0,
    elapsedS: Math.round(elapsedS),
    command: cmdline.split("\0").join(" ").trim().slice(0, 300),
  };
}

const PS_COLS = "pid=,ppid=,pgid=,etime=,pcpu=,time=,command=";
const LIST_TIMEOUT_MS = 10_000;
/** per `ps` of the async look, which a bash result waits for; a healthy one stays under half a second at ~2,000 processes */
const LOOK_TIMEOUT_MS = 3_000;
/** for the watchdog and turn end, which nothing waits for and which must still see runaways on a machine they have swamped */
const SWEEP_TIMEOUT_MS = 30_000;
const PROC_CHUNK = 64;
const psOpts = { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 } as const;
const psOut = (args: string[], timeoutMs: number) => execFileSync("ps", args, { ...psOpts, timeout: timeoutMs, killSignal: "SIGKILL" });

function psAsync(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile("ps", args, psOpts, (err, out) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(out);
    });
    // not execFile's `timeout`: its callback waits for the exit, which a stuck `ps` may never reach
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      reject(new Error("ps timed out"));
    }, timeoutMs);
  });
}

const procUptime = (root: string) => +readFileSync(`${root}/uptime`, "utf8").split(" ")[0]!;
const procPids = (root: string) => readdirSync(root).filter((d) => /^\d+$/.test(d));
function readProc(root: string, pid: string, up: number): TaggedProc | undefined {
  try {
    const file = (name: string) => readFileSync(`${root}/${pid}/${name}`, "utf8");
    return parseProc(+pid, file("environ"), file("stat"), file("cmdline"), up);
  } catch {
    return undefined; // gone, or not ours
  }
}

export async function scanProc(root = "/proc", timeoutMs = LOOK_TIMEOUT_MS): Promise<TaggedProc[]> {
  const deadline = Date.now() + timeoutMs;
  const up = procUptime(root);
  const pids = procPids(root);
  const out: TaggedProc[] = [];
  for (let i = 0; i < pids.length; i += PROC_CHUNK) {
    await new Promise((r) => setImmediate(r));
    if (Date.now() > deadline) throw new Error("/proc scan timed out");
    for (const pid of pids.slice(i, i + PROC_CHUNK)) {
      const p = readProc(root, pid, up);
      if (p) out.push(p);
    }
  }
  return withKeep(out);
}

const ENV_ARGS = ["-axww", "-E", "-o", PS_COLS];
const PLAIN_ARGS = ["-axww", "-o", PS_COLS];
const noHint = (env: string, hintIds?: readonly string[]) => hintIds !== undefined && !hintIds.some((id) => env.includes(`${TAG_CMD}=${id}`));

/** Every tagged process this user can read. `hintIds`: on the Mac, skip the second `ps` when none of these command ids appears anywhere in the env listing. Blocks the event loop: for the check right before a signal; to only look, use `listTaggedShared`. */
export function listTagged(hintIds?: readonly string[], timeoutMs = LIST_TIMEOUT_MS): TaggedProc[] {
  if (process.platform === "linux") {
    const up = procUptime("/proc");
    return withKeep(procPids("/proc").flatMap((pid) => readProc("/proc", pid, up) ?? []));
  }
  const env = psOut(ENV_ARGS, timeoutMs);
  if (noHint(env, hintIds)) return [];
  return parsePs(psOut(PLAIN_ARGS, timeoutMs), env);
}
export const listTaggedPatient = (hintIds?: readonly string[]) => listTagged(hintIds, SWEEP_TIMEOUT_MS);

export async function listTaggedAsync(hintIds?: readonly string[], timeoutMs = LOOK_TIMEOUT_MS): Promise<TaggedProc[]> {
  if (process.platform === "linux") return scanProc("/proc", timeoutMs);
  const env = await psAsync(ENV_ARGS, timeoutMs);
  if (noHint(env, hintIds)) return [];
  return parsePs(await psAsync(PLAIN_ARGS, timeoutMs), env);
}

/** One listing at a time. It starts after every call it answers, so it holds what each caller's finished command left. */
export function shareListing(read: (hintIds?: readonly string[]) => Promise<TaggedProc[]>): (hintIds?: readonly string[]) => Promise<TaggedProc[]> {
  let last: Promise<unknown> = Promise.resolve();
  let next: { hints: Set<string> | undefined; result: Promise<TaggedProc[]> } | undefined;
  return (hintIds) => {
    if (!next) {
      const batch = { hints: new Set<string>() as Set<string> | undefined, result: Promise.resolve([] as TaggedProc[]) };
      batch.result = last.then(() => {
        next = undefined;
        return read(batch.hints && [...batch.hints]);
      });
      last = batch.result.catch(() => {});
      next = batch;
    }
    if (!hintIds) next.hints = undefined;
    else for (const id of hintIds) next.hints?.add(id);
    return next.result;
  };
}
export const listTaggedShared = shareListing((hintIds) => listTaggedAsync(hintIds));
/** The watchdog's and turn end's look: its own queue, so a bash result never waits behind its longer limit. */
export const listTaggedSweep = shareListing((hintIds) => listTaggedAsync(hintIds, SWEEP_TIMEOUT_MS));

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
  /** first look of `reapCommands`, off the signal path; `list` when only that is swapped */
  look?: (hintIds?: readonly string[]) => TaggedProc[] | Promise<TaggedProc[]>;
  /** `false`: not delivered */
  signal: (pid: number, sig: "SIGTERM" | "SIGKILL") => unknown;
  /** runs `fn` after `ms` without keeping the process alive */
  later: (ms: number, fn: () => void) => void;
  /** pids never killed */
  protectedPids: () => number[];
  ownPgid: () => number;
  graceMs: number;
}

const defaultDeps: KillDeps = {
  list: listTagged,
  signal: (pid, sig) => {
    try {
      return process.kill(pid, sig);
    } catch {
      return false; // gone, or not ours to signal
    }
  },
  later: (ms, fn) => {
    setTimeout(fn, ms).unref();
  },
  protectedPids: () => [process.pid, process.ppid],
  ownPgid,
  graceMs: 2000,
};

/** SIGTERM the tagged processes the filter selects now; SIGKILL those still there (same pid, same tag, selected by `again`) after the grace, in the background. → the pids the SIGTERM reached. */
export function killTagged(filter: (p: TaggedProc) => boolean, deps: Partial<KillDeps> = {}, hintIds?: readonly string[], again = filter): number[] {
  const d = { ...defaultDeps, ...deps };
  const safe = new Set(d.protectedPids());
  const pg = d.ownPgid();
  const pick = (want: typeof filter): TaggedProc[] => d.list(hintIds).filter((p) => !safe.has(p.pid) && p.pgid !== pg && want(p));
  const first = pick(filter);
  const sent = first.filter((p) => d.signal(p.pid, "SIGTERM") !== false);
  if (!sent.length) return [];
  const still = new Set(sent.map((p) => `${p.pid}:${p.cmdId}`));
  d.later(d.graceMs, () => {
    try {
      for (const p of pick(again)) if (still.has(`${p.pid}:${p.cmdId}`)) d.signal(p.pid, "SIGKILL");
    } catch {
      /* the sweep retries */
    } // re-listed: a reused pid has another tag
  });
  return sent.map((p) => p.pid);
}

/** Kills a finished command's leftovers, except keep-marked ones. `killTagged` lists again before signalling: no reused pid. */
export async function reapCommands(cmdIds: readonly string[], deps: Partial<KillDeps> = {}): Promise<number[]> {
  const ids = new Set(cmdIds);
  const left = (p: TaggedProc) => ids.has(p.cmdId) && !p.keep;
  const look = deps.look ?? deps.list ?? listTaggedShared;
  if (!(await look(cmdIds)).some(left)) return [];
  return killTagged(left, deps, cmdIds);
}

/** Kills what an owner (`<thread>/<agent>`) still has running, except keep-marked processes. */
export function reapOwner(owner: string, deps?: Partial<KillDeps>): number[] {
  return killTagged((p) => p.owner === owner && !p.keep, deps);
}

const reaping = new Set<Promise<unknown>>();
/** Settles once the reaps that finished bash calls have started are done; shutdown waits for it. */
export function reapsSettled(): Promise<unknown> {
  return Promise.all(reaping);
}

/** Wraps a bash tool: once a call settles, the processes of the commands it ran (see `tagEnv`) are reaped. */
export function reapAfterBash<T extends { execute: (...a: any[]) => any }>(tool: T, deps?: Partial<KillDeps>): T {
  const inner = tool.execute;
  return {
    ...tool,
    execute: async (...a: unknown[]) => {
      const ids: string[] = [];
      try {
        return await cmdScope.run(ids, () => inner(...a));
      } finally {
        if (ids.length) {
          const reap = reapCommands(ids, deps).catch(() => {
            /* the sweep retries */
          });
          reaping.add(reap);
          await reap;
          reaping.delete(reap);
        }
        // live until reaped, so a turn end or tick in between does not kill (and report) them a second time
        for (const i of ids) {
          live.delete(i);
          forgetCommand(i);
        }
      }
    },
  } as T;
}
