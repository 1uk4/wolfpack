/**
 * The memory limit per test file of `wolfpack run test`. A preload in NODE_OPTIONS makes each process that runs a test
 * file say which one; the runner then samples the process tree (/proc on Linux, `ps` elsewhere) and kills a file's tree
 * over the limit. What it cannot see: docs/testing.md.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

const SAMPLE_MS = 200;
const MAX_FAILED_SAMPLES = 5;
const PS_TIMEOUT_MS = 5000;
const RECORDS_ENV = "WOLFPACK_TEST_MEMORY_RECORDS";
const MB = 1024 * 1024;

// A test file's own process: `node <file>` under node's test runner (not the `--test` parent, whose argv[1] is the
// first file too), or a vitest fork, which learns its files by IPC.
const HOOK = `"use strict";
const fs = require("node:fs");
const dir = process.env.${RECORDS_ENV};
const say = (files) => { try { if (dir) fs.writeFileSync(dir + "/" + process.pid, JSON.stringify(files)); } catch {} };
const script = process.argv[1] || "";
if (/\\.test\\.[cm]?[jt]sx?$/.test(script) && !process.execArgv.includes("--test")) say([script]);
else if (process.send && /tinypool.*process\\.js$/.test(script)) {
  process.on("message", (m) => {
    const files = m && m.task && m.task.files;
    if (Array.isArray(files)) say(files.map((f) => (typeof f === "string" ? f : f.filepath)));
  });
}
`;

interface Proc {
  pid: number;
  ppid: number;
}

async function linuxProcs(): Promise<Proc[]> {
  const pids = (await readdir("/proc")).filter((n) => /^\d+$/.test(n));
  const all = await Promise.all(
    pids.map(async (n) => {
      try {
        const stat = await readFile(`/proc/${n}/stat`, "utf8");
        return { pid: Number(n), ppid: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]) };
      } catch {
        return undefined; // exited
      }
    }),
  );
  return all.filter((p) => p !== undefined);
}

/** Resident plus swapped bytes: a runaway that is being swapped out still counts. */
async function linuxBytes(pid: number): Promise<number> {
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    return [...status.matchAll(/^Vm(?:RSS|Swap):\s+(\d+) kB$/gm)].reduce((sum, m) => sum + Number(m[1]) * 1024, 0);
  } catch {
    return 0;
  }
}

const psTable = () =>
  new Promise<Array<Proc & { bytes: number }>>((res, rej) => {
    execFile("ps", ["-A", "-o", "pid=,ppid=,rss="], { maxBuffer: 8 * MB, timeout: PS_TIMEOUT_MS, killSignal: "SIGKILL" }, (err, out) => {
      if (err) return rej(err);
      res(
        out
          .trim()
          .split("\n")
          .map((line) => {
            const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number);
            return { pid: pid!, ppid: ppid!, bytes: kb! * 1024 };
          }),
      );
    });
  });

async function table(): Promise<{ procs: Proc[]; bytes: (pid: number) => Promise<number> }> {
  if (process.platform === "linux") return { procs: await linuxProcs(), bytes: linuxBytes };
  const rows = await psTable();
  const size = new Map(rows.map((r) => [r.pid, r.bytes]));
  return { procs: rows, bytes: async (pid) => size.get(pid) ?? 0 };
}

export interface MemoryWatch {
  /** The environment the test runner must be started with. */
  env: NodeJS.ProcessEnv;
  /** Sample the tree under `rootPid` until `stop`. */
  start(rootPid: number): void;
  /** Stops sampling; the files over the limit, each file's sampled peak in MB, and whether any process said it ran a test file. */
  stop(): { over: string[]; peaks: Record<string, number>; recorded: boolean };
}

// At a path that outlives the run: a detached process keeps NODE_OPTIONS, and node fails to start if the file is gone.
function writeHook(dir: string, fallback: string): string {
  const name = `test-memory-hook-${createHash("sha256").update(HOOK).digest("hex").slice(0, 12)}.cjs`;
  try {
    const file = join(dir, name);
    if (!existsSync(file) || readFileSync(file, "utf8") !== HOOK) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${file}.${process.pid}`, HOOK);
      renameSync(`${file}.${process.pid}`, file);
    }
    return file;
  } catch {
    const file = join(fallback, name);
    writeFileSync(file, HOOK);
    return file;
  }
}

export function watchMemory(o: {
  dir: string;
  hookDir: string;
  root: string;
  limitMb: number;
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
}): MemoryWatch {
  const records = join(o.dir, "procs");
  mkdirSync(records);
  const hook = writeHook(o.hookDir, o.dir);
  const env = { ...o.env, [RECORDS_ENV]: records, NODE_OPTIONS: `${o.env.NODE_OPTIONS ?? ""} --require ${JSON.stringify(hook)}`.trim() };

  const over: string[] = [];
  const peaks: Record<string, number> = {};
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const filesOf = (pid: number): string | undefined => {
    try {
      const files = JSON.parse(readFileSync(join(records, String(pid)), "utf8")) as string[];
      return files.map((f) => relative(o.root, f)).join(", ");
    } catch {
      return undefined;
    }
  };

  const sample = async (rootPid: number) => {
    const { procs, bytes } = await table();
    if (stopped) return;
    const known = new Set(readdirSync(records).map(Number));
    const children = new Map<number, number[]>();
    for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
    // the topmost recorded process of a branch owns everything below it
    const trees: Array<{ head: number; pids: number[] }> = [];
    const walk = (pid: number, tree?: number[]) => {
      if (!tree && known.has(pid)) trees.push({ head: pid, pids: (tree = []) });
      tree?.push(pid);
      for (const c of children.get(pid) ?? []) walk(c, tree);
    };
    walk(rootPid);
    for (const { head, pids } of trees) {
      const used = (await Promise.all(pids.map(bytes))).reduce((a, b) => a + b, 0);
      const file = filesOf(head);
      if (stopped || file === undefined) continue;
      peaks[file] = Math.max(peaks[file] ?? 0, Math.round(used / MB));
      if (used <= o.limitMb * MB) continue;
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone */
        }
      }
      if (!over.includes(file)) {
        over.push(file);
        o.log(overLine(file, o.limitMb));
      }
    }
  };

  return {
    env,
    start(rootPid) {
      let failed = 0;
      const again = () => {
        if (!stopped) timer = setTimeout(tick, SAMPLE_MS);
      };
      const tick = () => {
        sample(rootPid).then(
          () => {
            failed = 0;
            again();
          },
          (e: Error) => {
            if (++failed < MAX_FAILED_SAMPLES) again();
            else if (!stopped) o.log(`wolfpack test: no memory limit for this run: cannot read the process table (${e.message.split("\n")[0]})`);
          },
        );
      };
      tick();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      return { over, peaks, recorded: existsSync(records) && readdirSync(records).length > 0 };
    },
  };
}

export const overLine = (file: string, limitMb: number) =>
  `wolfpack test: ${file} used more than the memory limit of ${limitMb} MB per test file and was stopped (tests.memoryPerFileMb)`;

/** The last sampled peak of each test file, to check the limit against. Best effort: overlapping runs can lose each other's entries. */
export function recordPeaks(file: string, peaks: Record<string, number>): void {
  if (!Object.keys(peaks).length) return;
  try {
    let old: Record<string, number> = {};
    try {
      old = JSON.parse(readFileSync(file, "utf8")) as Record<string, number>;
    } catch {
      /* first record */
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify({ ...old, ...peaks }, null, 1));
    renameSync(`${file}.${process.pid}`, file);
  } catch {
    /* best effort */
  }
}
