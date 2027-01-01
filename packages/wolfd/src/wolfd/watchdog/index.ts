import os from "node:os";
import { listTaggedSweep, liveCmdIds, reapsSettled, setWolfdIdentity, taggedOwners, wolfdAlive } from "@wolfpack/engine/tools/proc-tag.js";
import { RunawayWatchdog, WATCHDOG_DEFAULTS, realKill, type KillRecord, type WatchdogConfig } from "./runaway-watchdog.js";

export interface WatchdogOptions {
  enabled?: boolean;
  intervalS?: number;
  orphanGraceS?: number;
  cpuPct?: number;
  cpuMinutes?: number;
  /** Is this thread (or subagent) still served and not finished? */
  threadAlive: (thread: string) => boolean;
  /** Called once per tick or turn-end with all kills of that batch. */
  onKills?: (batch: KillRecord[]) => void;
}

export interface WatchdogHandle {
  turnEnd(thread: string): void;
  state: RunawayWatchdog["state"];
  /** Ends the timer. → settles once the reaps in flight have signalled; may be called again. */
  stop(): Promise<unknown>;
}

/** Starts the per-interval watchdog (unref'd timer). `enabled: false` returns a handle that does nothing. */
export function startWatchdog(o: WatchdogOptions): WatchdogHandle {
  const ownWolfd = setWolfdIdentity();
  if (o.enabled === false) return { turnEnd: () => {}, state: () => ({ kills: [], load: undefined, lastTickAt: undefined }), stop: reapsSettled };
  const cfg: WatchdogConfig = {
    intervalS: o.intervalS ?? WATCHDOG_DEFAULTS.intervalS,
    orphanGraceS: o.orphanGraceS ?? WATCHDOG_DEFAULTS.orphanGraceS,
    cpuPct: o.cpuPct ?? WATCHDOG_DEFAULTS.cpuPct,
    cpuMinutes: o.cpuMinutes ?? WATCHDOG_DEFAULTS.cpuMinutes,
  };
  const wd = new RunawayWatchdog(
    {
      list: () => listTaggedSweep(),
      owners: taggedOwners,
      kill: realKill,
      now: Date.now,
      threadAlive: o.threadAlive,
      liveCmds: liveCmdIds,
      loadavg: os.loadavg,
      ownWolfd,
      wolfdAlive,
      protectedPids: () => [process.pid, process.ppid],
      ...(o.onKills ? { onKills: o.onKills } : {}),
    },
    cfg,
  );
  const timer = setInterval(() => {
    wd.tick().catch(() => {
      /* next tick retries */
    });
  }, cfg.intervalS * 1000);
  timer.unref();
  return {
    turnEnd: (thread) => {
      wd.turnEnd(thread).catch(() => {
        /* the watchdog tick retries */
      });
    },
    state: () => wd.state(),
    stop: () => {
      clearInterval(timer);
      return Promise.all([wd.stop(), reapsSettled()]);
    },
  };
}
