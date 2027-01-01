import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { cpus, freemem, homedir, platform, totalmem } from "node:os";
import type { MachineLoad } from "@wolfpack/protocol";

/**
 * Machine load and per-wolf process load for the presence report (work-wolfpack-3NmKPJh). One `sample` per report: CPU from the
 * cores' tick counters, memory from the OS (vm_stat on macOS, where free memory leaves out the reclaimable cache), disk from the home
 * volume, and each wolf's process tree (the wolfd and everything under it) from one `ps` call. CPU figures are deltas since the
 * previous sample, so the first sample reads 0 and a sample sooner than `minWindowMs` after the last repeats the last figures.
 */

interface WolfLoad {
  rssMb: number;
  cpuPct: number;
}
export interface LoadSample {
  machine?: MachineLoad;
  wolves: Map<string, WolfLoad>;
}
export interface LoadSampler {
  /** roots: each wolf's process id (its wolfd). A wolf without one, or whose process is gone, is left out. Never throws. */
  sample(roots: { name: string; pid: number }[]): Promise<LoadSample>;
  /** Machine figures only: no per-wolf `ps` scan (the live 1 s loop). */
  sampleMachine(): Promise<MachineLoad | undefined>;
  /** CPU from the tick counters, memory only when asked. undefined until there is a previous reading to compare with. */
  sampleLight(readMemory: boolean): Promise<{ cpuPct: number; memPct?: number } | undefined>;
}

export interface LoadDeps {
  now: () => number;
  /** Per core: idle ticks and total ticks since boot. */
  cpuTicks: () => { idle: number; total: number }[];
  totalMem: () => number;
  /** Bytes available to new work (Linux: MemAvailable). */
  freeMem: () => number;
  platform: string;
  /** Runs a command and resolves its stdout; rejects on failure. */
  run: (cmd: string, args: string[]) => Promise<string>;
  /** The disk holding `path`: total and available bytes. */
  disk: (path: string) => Promise<{ total: number; avail: number }>;
  home: string;
  minWindowMs: number;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;
const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (n: number) => Math.min(100, Math.max(0, round1(n)));

const defaults = (): LoadDeps => ({
  now: Date.now,
  cpuTicks: () =>
    cpus().map((c) => {
      const t = c.times;
      return { idle: t.idle, total: t.user + t.nice + t.sys + t.idle + t.irq };
    }),
  totalMem: totalmem,
  freeMem: freemem,
  platform: platform(),
  run: (cmd, args) =>
    new Promise((resolve, reject) => execFile(cmd, args, { timeout: 5_000, maxBuffer: 4 * MB }, (err, out) => (err ? reject(err) : resolve(String(out))))),
  disk: async (path) => {
    const s = await statfs(path);
    return { total: s.blocks * s.bsize, avail: s.bavail * s.bsize };
  },
  home: homedir(),
  minWindowMs: 5_000,
});

/** `ps` TIME: [[dd-]hh:]mm:ss[.cc] -> seconds. NaN when it does not parse. */
function cpuSeconds(s: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(s.trim());
  if (!m) return Number.NaN;
  return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number(m[4]);
}

interface Proc {
  ppid: number;
  rssKb: number;
  cpuS: number;
}
function parsePs(out: string): Map<number, Proc> {
  const procs = new Map<number, Proc>();
  for (const line of out.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f.length < 4) continue;
    const [pid, ppid, rssKb, cpuS] = [Number(f[0]), Number(f[1]), Number(f[2]), cpuSeconds(f[3]!)];
    if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isFinite(rssKb) && Number.isFinite(cpuS)) procs.set(pid, { ppid, rssKb, cpuS });
  }
  return procs;
}

/** The root and all its descendants: summed resident KB and CPU seconds. undefined when the root is not running. */
function treeOf(procs: Map<number, Proc>, kids: Map<number, number[]>, root: number): { rssKb: number; cpuS: number } | undefined {
  if (!procs.has(root)) return undefined;
  let rssKb = 0;
  let cpuS = 0;
  const seen = new Set<number>();
  const stack = [root];
  while (stack.length) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = procs.get(pid);
    if (!p) continue;
    rssKb += p.rssKb;
    cpuS += p.cpuS;
    stack.push(...(kids.get(pid) ?? []));
  }
  return { rssKb, cpuS };
}

/** macOS: used = total - (free + inactive + speculative + purgeable) pages. undefined when vm_stat does not parse. */
function darwinAvailable(vmStat: string): number | undefined {
  const size = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  if (!size) return undefined;
  const pages = (label: string) => Number(new RegExp(`Pages ${label}:\\s+(\\d+)`).exec(vmStat)?.[1] ?? 0);
  return (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * size;
}

export function createLoadSampler(over: Partial<LoadDeps> = {}): LoadSampler {
  const d = { ...defaults(), ...over };
  let lastCpu: { at: number; ticks: { idle: number; total: number }[]; pct: number } | undefined;
  const lastWolf = new Map<string, { at: number; pid: number; cpuS: number; pct: number }>();

  const machineCpu = (t: number, ticks: { idle: number; total: number }[]): number => {
    if (lastCpu && t >= lastCpu.at && t - lastCpu.at < d.minWindowMs) return lastCpu.pct;
    let idle = 0;
    let total = 0;
    ticks.forEach((c, i) => {
      const prev = lastCpu?.ticks[i];
      if (!prev) return;
      idle += c.idle - prev.idle;
      total += c.total - prev.total;
    });
    const value = total > 0 ? pct((1 - idle / total) * 100) : 0;
    lastCpu = { at: t, ticks, pct: value };
    return value;
  };

  const memory = async (): Promise<{ used: number; total: number }> => {
    const total = d.totalMem();
    let avail = d.freeMem();
    if (d.platform === "darwin") avail = darwinAvailable(await d.run("vm_stat", []).catch(() => "")) ?? avail;
    return { used: Math.max(0, total - avail), total };
  };

  const machine = async (t: number): Promise<MachineLoad | undefined> => {
    const ticks = d.cpuTicks();
    const cores = ticks.length;
    if (!cores) return undefined;
    const [mem, disk] = await Promise.all([memory(), d.disk(d.home).catch(() => undefined)]);
    const diskFields =
      disk && disk.total > 0
        ? {
            diskPct: pct(((disk.total - disk.avail) / disk.total) * 100),
            diskUsedGb: round1((disk.total - disk.avail) / GB),
            diskTotalGb: round1(disk.total / GB),
          }
        : {};
    return {
      cores,
      cpuPct: machineCpu(t, ticks),
      memPct: mem.total > 0 ? pct((mem.used / mem.total) * 100) : 0,
      memUsedMb: Math.round(mem.used / MB),
      memTotalMb: Math.round(mem.total / MB),
      ...diskFields,
    };
  };

  const wolves = async (t: number, roots: { name: string; pid: number }[]): Promise<Map<string, WolfLoad>> => {
    const out = new Map<string, WolfLoad>();
    const names = new Set(roots.map((r) => r.name));
    for (const n of lastWolf.keys()) if (!names.has(n)) lastWolf.delete(n);
    if (!roots.length) return out;
    const ps = await d.run("ps", ["-A", "-o", "pid=,ppid=,rss=,time="]).catch(() => "");
    const procs = parsePs(ps);
    const kids = new Map<number, number[]>();
    for (const [pid, p] of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), pid]);
    for (const r of roots) {
      const tree = treeOf(procs, kids, r.pid);
      if (!tree) continue;
      const prev = lastWolf.get(r.name);
      let cpuPct = 0;
      if (prev && prev.pid === r.pid && t - prev.at < d.minWindowMs) cpuPct = prev.pct;
      else if (prev && prev.pid === r.pid && t > prev.at) cpuPct = round1(Math.max(0, ((tree.cpuS - prev.cpuS) / ((t - prev.at) / 1000)) * 100));
      if (!prev || prev.pid !== r.pid || t - prev.at >= d.minWindowMs) lastWolf.set(r.name, { at: t, pid: r.pid, cpuS: tree.cpuS, pct: cpuPct });
      out.set(r.name, { rssMb: Math.round(tree.rssKb / 1024), cpuPct });
    }
    return out;
  };

  const run = async (roots: { name: string; pid: number }[]): Promise<LoadSample> => {
    const t = d.now();
    const [m, w] = await Promise.all([machine(t).catch(() => undefined), wolves(t, roots).catch(() => new Map<string, WolfLoad>())]);
    return { ...(m ? { machine: m } : {}), wolves: w };
  };
  /** Single flight: a sample asked for while one runs gets that one's result, so slow `ps` runs never pile up. */
  let inFlight: Promise<LoadSample> | undefined;
  let machineFlight: Promise<MachineLoad | undefined> | undefined;
  return {
    async sampleLight(readMemory) {
      const first = !lastCpu;
      const ticks = d.cpuTicks();
      if (!ticks.length) return undefined;
      const cpuPct = machineCpu(d.now(), ticks);
      const mem = readMemory ? await memory() : undefined;
      if (first) return undefined;
      return { cpuPct, ...(mem && mem.total > 0 ? { memPct: pct((mem.used / mem.total) * 100) } : {}) };
    },
    sampleMachine() {
      machineFlight ??= machine(d.now())
        .catch(() => undefined)
        .finally(() => {
          machineFlight = undefined;
        });
      return machineFlight;
    },
    sample(roots) {
      inFlight ??= run(roots).finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}
