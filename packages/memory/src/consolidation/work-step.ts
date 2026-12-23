import type { ConsolidationConfig } from "./consolidation.js";
import { defaultWorkStore } from "./session-fold.js";
import { DEFAULT_CONSOLIDATION, type Engine } from "@wolfpack/engine";
import {
  consolidateWorkRecords,
  appendWorkLog,
  type WorkRecordOutcome,
  type WorkRecordStore,
  WorkPendingState,
  observationIds,
  shouldFlushWorkLog,
} from "../index.js";
import { withPoolLock, settlePool, readPool, safely, type PoolObservation, type Handled, poolKey } from "./pool.js";

/** Append mode batches per target by the memory package's one rule (`shouldFlushWorkLog`): the oldest pending observation decides the age. */
function dueToFlush(pendingForTarget: Array<{ recordedAt?: string; timestamp: string }>, now: Date): boolean {
  const times = pendingForTarget.map((o) => Date.parse(o.recordedAt ?? o.timestamp)).filter(Number.isFinite);
  return shouldFlushWorkLog(pendingForTarget.length, times.length ? Math.min(...times) : undefined, now.getTime());
}

type WorkObs = { id: string; timestamp: string; content: string; work: string; feature?: string };

/**
 * The work step over tagged observations: fold (rewrite the Record) or append (log lines). Append mode holds back targets
 * that `shouldFlushWorkLog` says wait (no outcome: they stay in the pool) unless `force`. Outcomes carry `target`.
 */
export async function runWorkStep(a: {
  mode: "fold" | "append" | undefined;
  force?: boolean;
  engine: Engine;
  store: WorkRecordStore | undefined;
  obs: Array<{ o: PoolObservation; w: WorkObs }>;
  state?: WorkPendingState;
  ignoreBackoff?: boolean;
  src: string;
  now?: () => Date;
  onProgress?: (m: string) => void;
}): Promise<Array<WorkRecordOutcome & { target?: string }>> {
  if (a.mode === "fold") {
    return consolidateWorkRecords({
      engine: a.engine,
      store: a.store,
      ...(a.state ? { state: a.state } : {}),
      ...(a.ignoreBackoff ? { ignoreBackoff: true } : {}),
      observations: a.obs.map((x) => x.w),
      onProgress: a.onProgress,
    });
  }
  const now = (a.now ?? (() => new Date()))();
  const groups = new Map<string, Array<{ o: PoolObservation; w: WorkObs }>>();
  for (const x of a.obs) {
    const key = x.o.work || x.o.feature!;
    groups.set(key, [...(groups.get(key) ?? []), x]);
  }
  const due = [...groups.values()]
    .filter(
      (g) =>
        a.force ||
        dueToFlush(
          g.map((x) => x.o),
          now,
        ),
    )
    .flat();
  if (due.length === 0 || !a.store) {
    if (due.length > 0) throw new Error("no Work API configured");
    return [];
  }
  return appendWorkLog({
    engine: a.engine,
    store: a.store,
    ...(a.state ? { pending: a.state } : {}),
    ...(a.onProgress ? { onProgress: a.onProgress } : {}),
    now: a.now,
    src: a.src,
    observations: due.map((x) => ({
      id: x.w.id,
      timestamp: x.w.timestamp,
      content: x.w.content,
      ...(x.o.work ? { work: x.o.work } : {}),
      ...(x.o.feature ? { feature: x.o.feature } : {}),
    })),
  });
}

export interface DrainWorkConfig {
  wolfDen: string;
  engine: Engine;
  /** The Work API; absent → anything pending for these ids is an error. */
  workStore?: WorkRecordStore;
  workIds: string[];
  /** "append": fold into the log (forced, thresholds ignored). Default "fold". */
  workLog?: "fold" | "append";
  /** Label on appended lines (default "wolf"). */
  wolfName?: string;
  onProgress?: (msg: string) => void;
  onRecord?: ConsolidationConfig["onRecord"];
  /** `memory.subagentMemory: on`: settle the pool under the cross-process pool lock. */
  poolLock?: boolean;
  /** Gives up (and frees the pool lock) after this long; default `DEFAULT_CONSOLIDATION.timeoutMs` (wolf.yaml `memory.consolidation.timeoutMs`, 6 minutes). */
  timeoutMs?: number;
}

/**
 * Graduation: fold the pool's pending observations tagged (work or feature) with any of `workIds` into their
 * Records now (same consolidateWorkRecords as normal consolidation, but ignoring retry backoff) and remove them
 * from the pool. Other observations stay. Throws when any of them stays pending (Work API or model error), so
 * graduation stops with nothing archived. Reaches only this wolf's pool.
 */
export async function drainWorkObservations(config: DrainWorkConfig): Promise<{ folded: number; discarded: number }> {
  const { wolfDen, engine, workIds, onProgress } = config;
  const ms = config.timeoutMs ?? DEFAULT_CONSOLIDATION.timeoutMs;
  return withPoolLock(wolfDen, () => {
    // A hung model or Work API must not hold the lock: after the timeout the late result is ignored.
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error(`timed out after ${Math.round(ms / 1000)}s`));
      }, ms);
    });
    return Promise.race([drainInner(() => timedOut), timeout]).finally(() => clearTimeout(timer));
  });
  async function drainInner(cancelled: () => boolean): Promise<{ folded: number; discarded: number }> {
    const ids = new Set(workIds);
    const pool = await readPool(wolfDen);
    const idList = observationIds(pool);
    const idOf = new Map(pool.map((o, i) => [o, idList[i]!] as const));
    const mine = pool.filter((o) => (o.work && ids.has(o.work)) || (o.feature && ids.has(o.feature)));
    if (mine.length === 0) return { folded: 0, discarded: 0 };
    onProgress?.(`Folding ${mine.length} pending observation(s) into the Record for graduation`);
    const outcomes = await runWorkStep({
      mode: config.workLog,
      force: true,
      engine,
      store: config.workStore ?? defaultWorkStore(),
      src: config.wolfName ?? "wolf",
      obs: mine.map((o) => ({
        o,
        w: { id: idOf.get(o)!, timestamp: o.timestamp, content: o.content, work: (o.work ?? o.feature)!, ...(o.feature ? { feature: o.feature } : {}) },
      })),
      onProgress,
    });
    for (const o of outcomes)
      if (o.status === "written")
        safely(() => config.onRecord?.({ work: o.target ?? o.work, observationCount: o.ids.length, ...(o.chars !== undefined ? { chars: o.chars } : {}) }));
    const status = new Map(outcomes.flatMap((o) => o.ids.map((id) => [id, o] as const)));
    const handled: Handled[] = [];
    let discarded = 0;
    for (const o of mine) {
      const out = status.get(idOf.get(o)!);
      if (out?.status === "written") handled.push({ obs: o, outcome: "written", target: out.target ?? out.work });
      else if (out?.status === "discarded") {
        handled.push({ obs: o, outcome: "discarded", target: out.reason });
        discarded++;
      }
    }
    if (cancelled()) throw new Error("cancelled");
    await settlePool(wolfDen, handled, onProgress, config.poolLock);
    onProgress?.(`Graduation drain: ${handled.length - discarded} folded, ${discarded} discarded, ${mine.length - handled.length} pending`);
    const stuck = outcomes.find((o) => o.status === "pending");
    if (stuck && stuck.status === "pending") throw new Error(`work ${stuck.work}: ${stuck.reason}`);
    return { folded: handled.length - discarded, discarded };
  }
}
