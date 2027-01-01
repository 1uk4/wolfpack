import { killTagged, listTaggedPatient, parseWolfd, type KillDeps, type TaggedProc } from "@wolfpack/engine/tools/proc-tag.js";

export interface WatchdogConfig {
  intervalS: number;
  /** seconds a process must have been seen orphaned before it is killed */
  orphanGraceS: number;
  cpuPct: number;
  cpuMinutes: number;
}

export const WATCHDOG_DEFAULTS: WatchdogConfig = { intervalS: 60, orphanGraceS: 30, cpuPct: 90, cpuMinutes: 30 };

export type KillReason = "orphan" | "cpu" | "turn-end";

export interface KillRecord {
  at: number;
  thread: string;
  agent: string;
  /** truncated command line */
  command: string;
  runtimeS: number;
  cpu: number;
  reason: KillReason;
  action: "killed";
}

export interface WatchdogState {
  kills: KillRecord[];
  /** os.loadavg() of the last tick */
  load: number[] | undefined;
  lastTickAt: number | undefined;
}

/** The system boundary: tests swap all of it. */
export interface WatchdogDeps {
  list: () => TaggedProc[] | Promise<TaggedProc[]>;
  /** SIGTERM (then a background SIGKILL) the given processes. → the pids signalled. */
  kill: (procs: TaggedProc[]) => number[];
  /** Every owner this wolfd has tagged a command with; without it every turn end lists. */
  owners?: () => Iterable<string>;
  now: () => number;
  /** Is the thread (or subagent) with this id still served and not finished? */
  threadAlive: (thread: string) => boolean;
  liveCmds: () => ReadonlySet<string>;
  loadavg: () => number[];
  protectedPids: () => number[];
  /** This wolfd's instance id (WOLFPACK_WOLFD prefix). */
  ownWolfd: string;
  /** Is the wolfd named by a foreign tag the same process still running? */
  wolfdAlive: (w: { pid: number; start: string }) => boolean;
  /** Called once per tick or turn-end with every kill of that batch (never with an empty batch). */
  onKills?: (batch: KillRecord[]) => void;
  log?: (line: string) => void;
}

const MAX_LOG = 200;

/** Walks the ppid chain from `pid` up through the listed processes: those pids are never killed. */
function ancestors(pid: number, procs: TaggedProc[]): Set<number> {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out = new Set<number>();
  for (let p = byPid.get(pid); p && !out.has(p.pid); p = byPid.get(p.ppid)) out.add(p.pid);
  return out;
}

/** `procs` were chosen from an earlier listing: they are listed again right before the signal, so a reused pid is not hit. → the pids signalled. */
export function realKill(procs: TaggedProc[], deps?: Partial<KillDeps>): number[] {
  const identity = (p: TaggedProc) => `${p.pid}:${p.cmdId}:${p.keep}`;
  const chosen = new Set(procs.map(identity));
  // SIGKILL goes by pid and tag alone: `keep` can drop once a tree's root has exited
  return killTagged(
    (p) => chosen.has(identity(p)),
    { list: listTaggedPatient, ...deps },
    undefined,
    () => true,
  );
}

export class RunawayWatchdog {
  private readonly log: KillRecord[] = [];
  private load: number[] | undefined;
  private lastTickAt: number | undefined;
  private readonly orphanSince = new Map<string, number>();
  private readonly hot = new Map<string, number>();
  private readonly cpuSeen = new Map<string, { t: number; at: number }>();
  /** ticks and turn ends run one at a time, so none chooses from a list taken before another's signals */
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private ticking: Promise<KillRecord[]> | undefined;
  private failing = false;

  constructor(
    private readonly d: WatchdogDeps,
    private readonly cfg: WatchdogConfig,
  ) {}

  state(): WatchdogState {
    return { kills: [...this.log], load: this.load, lastTickAt: this.lastTickAt };
  }

  /** One scan: kills orphans past their grace and CPU runaways. */
  tick(): Promise<KillRecord[]> {
    return (this.ticking ??= this.serial(() => this.scan()).finally(() => (this.ticking = undefined)));
  }

  /** Shutdown: a tick still listing is dropped (closing threads would look dead); turn ends still reap. → settles once the queue has drained. */
  stop(): Promise<unknown> {
    this.stopped = true;
    return this.queue;
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(run);
    this.queue = result.then(
      () => (this.failing = false),
      (e: unknown) => {
        if (!this.failing) (this.d.log ?? console.warn)(`[wolfd] watchdog could not check for leftover processes: ${String(e)}`);
        this.failing = true;
      },
    );
    return result;
  }

  private async scan(): Promise<KillRecord[]> {
    if (this.stopped) return [];
    const procs = await this.d.list();
    if (this.stopped) return [];
    const now = this.d.now();
    this.load = this.d.loadavg();
    this.lastTickAt = now;
    const safe = this.safeSet(procs);
    const live = this.d.liveCmds();
    const needed = Math.max(1, Math.ceil((this.cfg.cpuMinutes * 60) / this.cfg.intervalS));
    const seen = new Set<string>();
    const picked = new Map<number, KillReason>();
    const wolfdOk = new Map<string, boolean>();
    for (const p of procs) {
      const w = parseWolfd(p.wolfd);
      if (!w) continue; // not tagged by any wolfd
      const own = w.id === this.d.ownWolfd;
      if (!own) {
        // another wolfd's process: its watchdog owns it while that wolfd runs; a dead or pid-reused wolfd leaves orphans (restart cleanup)
        const k = `${w.pid}:${w.start}`;
        if (!wolfdOk.has(k)) wolfdOk.set(k, this.d.wolfdAlive(w));
        if (wolfdOk.get(k)) continue;
      }
      const key = `${p.pid}:${p.cmdId}`;
      seen.add(key);
      if (safe.has(p.pid)) continue;
      // CPU rule: cpu seconds used since the last tick over wall seconds (same on both platforms)
      const prev = this.cpuSeen.get(key);
      this.cpuSeen.set(key, { t: p.cpuTimeS, at: now });
      if (prev && now > prev.at) {
        const pct = ((p.cpuTimeS - prev.t) / ((now - prev.at) / 1000)) * 100;
        this.hot.set(key, pct >= this.cfg.cpuPct ? (this.hot.get(key) ?? 0) + 1 : 0);
      }
      if ((this.hot.get(key) ?? 0) >= needed) {
        picked.set(p.pid, "cpu");
        continue;
      }
      const thread = splitOwner(p.owner).thread;
      // an own process with no thread ("?") is exempt from the orphan rule while this wolfd lives
      const owned = own && (live.has(p.cmdId ?? "") || thread === "?" || this.d.threadAlive(thread));
      const orphan = !p.keep && !owned;
      if (!orphan) {
        this.orphanSince.delete(key);
        continue;
      }
      const since = this.orphanSince.get(key) ?? now;
      this.orphanSince.set(key, since);
      if (now - since >= this.cfg.orphanGraceS * 1000) picked.set(p.pid, "orphan");
    }
    for (const m of [this.orphanSince, this.hot, this.cpuSeen]) for (const k of m.keys()) if (!seen.has(k)) m.delete(k);
    return this.kill(
      procs.filter((p) => picked.has(p.pid)),
      (p) => picked.get(p.pid)!,
      now,
    );
  }

  /** A thread's turn ended: kill what its finished commands left behind (not still-running commands, not keep-marked). */
  turnEnd(thread: string): Promise<KillRecord[]> {
    // a thread this wolfd never tagged a command for has nothing to find
    if (this.d.owners && ![...this.d.owners()].some((o) => splitOwner(o).thread === thread)) return Promise.resolve([]);
    return this.serial(() => this.reapTurn(thread));
  }

  private async reapTurn(thread: string): Promise<KillRecord[]> {
    const procs = await this.d.list();
    const now = this.d.now();
    const safe = this.safeSet(procs);
    const live = this.d.liveCmds();
    const hit = procs.filter(
      (p) => !safe.has(p.pid) && !p.keep && parseWolfd(p.wolfd)?.id === this.d.ownWolfd && splitOwner(p.owner).thread === thread && !live.has(p.cmdId ?? ""),
    );
    return this.kill(hit, () => "turn-end", now);
  }

  private safeSet(procs: TaggedProc[]): Set<number> {
    const safe = ancestors(process.pid, procs);
    for (const pid of this.d.protectedPids()) safe.add(pid);
    return safe;
  }

  private kill(hit: TaggedProc[], reason: (p: TaggedProc) => KillReason, at: number): KillRecord[] {
    if (!hit.length) return [];
    const sent = new Set(this.d.kill(hit));
    const signalled = hit.filter((p) => sent.has(p.pid));
    if (!signalled.length) return [];
    const batch = signalled.map((p): KillRecord => {
      const o = splitOwner(p.owner);
      return {
        at,
        thread: o.thread,
        agent: o.agent,
        command: p.command.slice(0, 200),
        runtimeS: p.elapsedS,
        cpu: Math.round(p.cpu),
        reason: reason(p),
        action: "killed",
      };
    });
    this.log.push(...batch);
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    try {
      this.d.onKills?.(batch);
    } catch {
      /* a listener never stops the watchdog */
    }
    return batch;
  }
}

/** `<thread>/<agent>`; a subagent's thread id itself contains a slash (`<parent>/sub-x`), so split at the last one. */
function splitOwner(owner: string): { thread: string; agent: string } {
  const i = owner.lastIndexOf("/");
  return i < 0 ? { thread: owner, agent: "" } : { thread: owner.slice(0, i), agent: owner.slice(i + 1) };
}
