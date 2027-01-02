import { execFile } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { pidAlive } from "../config/host-lock.js";
import { RECORD_HOOK, recordHost } from "./command-record.js";
import { listTaggedAsync, parseWolfd, type TaggedProc } from "./proc-tag.js";

interface Row {
  pid: number;
  ppid: number;
  pgid: number;
  start: string;
  startedAt: number;
}
type Wolfd = NonNullable<ReturnType<typeof parseWolfd>>;
interface CommandRecord {
  cmdId: string;
  pid: number;
  wolfd: Wolfd;
  keep: boolean;
  writtenAt: number;
}

const PS_TIMEOUT_MS = 10_000;
const GONE_WAIT_MS = 2_000;
const RETRY_MS = 5_000;
const RETRIES = 12;
const FOREIGN_RECORD_MS = 7 * 86_400_000;

async function processTable(): Promise<Map<number, Row>> {
  const { stdout } = await promisify(execFile)("ps", ["-axww", "-o", "pid=,ppid=,pgid=,lstart="], {
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: PS_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const rows = new Map<number, Row>();
  for (const line of stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) rows.set(+m[1]!, { pid: +m[1]!, ppid: +m[2]!, pgid: +m[3]!, start: m[4]!.replace(/\s+/g, "_"), startedAt: Date.parse(`${m[4]!} UTC`) });
  }
  return rows;
}

function readRecords(dir: string, names: string[], log: (line: string) => void): CommandRecord[] {
  return names.flatMap((name) => {
    const file = join(dir, name);
    try {
      const m = /^(\d+) (\S+) ([0-9a-f]+) (keep|-) (\S+)\n$/.exec(readFileSync(file, "utf8"));
      const wolfd = m && parseWolfd(m[2]!);
      if (m && m[5] !== recordHost()) {
        if (Date.now() - statSync(file).mtimeMs > FOREIGN_RECORD_MS) rmSync(file, { force: true });
        return [];
      }
      if (m && wolfd && +m[1]! > 1) return [{ pid: +m[1]!, wolfd, cmdId: m[3]!, keep: m[4] === "keep", writtenAt: statSync(file).mtimeMs }];
      log(`ignoring a damaged command record: ${name}`);
      rmSync(file, { force: true });
    } catch (e) {
      log(`cannot read command record ${name}: ${String(e)}`);
    }
    return [];
  });
}

function isDead(w: Wolfd, rows: Map<number, Row>): boolean {
  if (!pidAlive(w.pid)) return true;
  const start = rows.get(w.pid)?.start;
  return w.start !== "?" && start !== undefined && start !== w.start;
}

function withDescendants(roots: Iterable<number>, rows: Map<number, Row>): Set<number> {
  const out = new Set(roots);
  for (const pid of out) for (const r of rows.values()) if (r.ppid === pid) out.add(r.pid);
  return out;
}

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

function kill(target: number): void {
  try {
    process.kill(target, "SIGKILL");
  } catch {
    return;
  }
}

async function sweep(dir: string, records: CommandRecord[], log: (line: string) => void): Promise<boolean> {
  const tagged: TaggedProc[] = await listTaggedAsync(undefined, PS_TIMEOUT_MS);
  const rows = await processTable();
  const dead = records.filter((r) => isDead(r.wolfd, rows));
  if (!dead.length) return true;

  const ids = new Set(dead.map((r) => r.cmdId));
  const targets = new Set(tagged.filter((p) => ids.has(p.cmdId)).map((p) => p.pid));
  const groups: number[] = [];
  const envKnown = new Set(tagged.map((p) => p.pid));
  const spared = new Set<number>();
  for (const r of dead) {
    const shell = rows.get(r.pid);
    const members = [...rows.values()].filter((p) => p.pgid === r.pid).map((p) => p.pid);
    const age = shell ? r.writtenAt - shell.startedAt : Number.NaN;
    if (shell?.pgid === r.pid && age > -1_000 && age < 60_000) {
      groups.push(r.pid);
      for (const pid of withDescendants(members, rows)) {
        if (r.keep && pid !== r.pid && !envKnown.has(pid)) {
          spared.add(pid);
          log(`leaving process ${pid} alone: its command names WOLFPACK_KEEP and its env cannot be read`);
        } else targets.add(pid);
      }
    } else if (members.length) log(`leaving process group ${r.pid} alone: cannot tell that a killed wolfd's command still leads it`);
  }

  for (const p of tagged) {
    const w = parseWolfd(p.wolfd);
    const otherLive = w && !ids.has(p.cmdId) && !isDead(w, rows);
    const keptTree = p.keep && p.treeMark !== "";
    if (otherLive || keptTree) for (const pid of withDescendants([p.pid], rows)) spared.add(pid);
    else if (p.keep) spared.add(p.pid);
  }
  const own = rows.get(process.pid)?.pgid;
  for (const pid of [process.pid, process.ppid]) spared.add(pid);
  for (const r of rows.values()) if (r.pgid === own) spared.add(r.pid);
  for (const pid of spared) targets.delete(pid);

  for (const g of groups) if (![...rows.values()].some((p) => p.pgid === g && !targets.has(p.pid))) kill(-g);
  for (const pid of targets) kill(pid);

  const until = Date.now() + GONE_WAIT_MS;
  while ([...targets].some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  const left = [...targets].filter(alive);
  if (left.length) log(`processes of a killed wolfd are still running: ${left.join(", ")}`);
  if (targets.size) log(`ended ${targets.size - left.length} processes a killed wolfd left running`);
  if (left.length) return false;
  for (const r of dead) rmSync(join(dir, r.cmdId), { force: true });
  return true;
}

function recordNames(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => n !== RECORD_HOOK);
  } catch {
    return [];
  }
}

export async function endDeadCommands(dir: string, log: (line: string) => void, retryMs = RETRY_MS): Promise<void> {
  let names = recordNames(dir);
  const attempt = async (retries: number): Promise<void> => {
    try {
      const records = readRecords(dir, names, log);
      if (!records.length || (await sweep(dir, records, log))) return;
      names = records.map((r) => r.cmdId);
    } catch (e) {
      log(`could not end the commands a killed wolfd left running: ${String(e)}`);
    }
    if (retries > 0) setTimeout(() => void attempt(retries - 1), retryMs).unref();
  };
  await attempt(RETRIES);
}
