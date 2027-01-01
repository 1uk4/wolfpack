import { LIVE_LOAD_INTERVAL_MS, WATCH_DEADMAN_MS, type LoadPoint, type MachineLoad } from "@wolfpack/protocol";
import { createLoadRing } from "./load-ring.js";

/** Always records one reading per interval; while the hub says someone watches, also sends each one (work-wolfpack-BSJufV0). */
export interface LiveLoad {
  start(): void;
  stop(): void;
  /** Start watching (sends the history) or, when watched, only refresh the dead-man. */
  on(): void;
  off(): void;
}
export interface LiveLoadDeps {
  sample: () => Promise<MachineLoad | undefined>;
  sampleLight: (readMemory: boolean) => Promise<{ cpuPct: number; memPct?: number } | undefined>;
  send: (load: MachineLoad) => unknown;
  sendHistory: (points: LoadPoint[]) => unknown;
  /** Unwatched, memory is read at most this often (macOS spawns vm_stat for it). 0: every reading. */
  memoryEveryMs?: number;
  intervalMs?: number;
  deadmanMs?: number;
  now?: () => number;
  /** Monotonic ms for the schedule. */
  clock?: () => number;
}

export function createLiveLoad(d: LiveLoadDeps): LiveLoad {
  const interval = d.intervalMs ?? LIVE_LOAD_INTERVAL_MS;
  const deadman = d.deadmanMs ?? WATCH_DEADMAN_MS;
  const now = d.now ?? Date.now;
  const clock = d.clock ?? (() => performance.now());
  const ring = createLoadRing(now);
  let tick: ReturnType<typeof setTimeout> | undefined;
  let dead: ReturnType<typeof setTimeout> | undefined;
  let due = 0;
  let busy = false;
  let watched = false;
  let memoryAt = -Infinity;

  const read = async () => {
    if (busy) return;
    busy = true;
    try {
      const at = now();
      if (watched) {
        const load = await d.sample();
        if (!load) return;
        memoryAt = clock();
        ring.add({ at, cpuPct: load.cpuPct, memPct: load.memPct });
        if (watched) d.send(load);
      } else {
        // half an interval of slack, so timer jitter does not push a due read to the next slot
        const readMemory = clock() - memoryAt >= (d.memoryEveryMs ?? 0) - interval / 2;
        if (readMemory) memoryAt = clock();
        const light = await d.sampleLight(readMemory);
        if (light) ring.add({ at, ...light });
      }
    } catch {
      // a failed sample or send leaves a gap
    } finally {
      busy = false;
    }
  };
  const schedule = () => {
    // missed slots are skipped, never replayed
    do due += interval;
    while (due <= clock());
    tick = setTimeout(() => {
      schedule();
      void read();
    }, due - clock());
    tick.unref();
  };
  const off = () => {
    watched = false;
    if (dead) clearTimeout(dead);
    dead = undefined;
  };
  return {
    start() {
      if (tick) return;
      due = clock();
      void read();
      schedule();
    },
    stop() {
      off();
      if (tick) clearTimeout(tick);
      tick = undefined;
    },
    on() {
      if (dead) clearTimeout(dead);
      dead = setTimeout(off, deadman);
      dead.unref();
      if (watched) return;
      watched = true;
      d.sendHistory(ring.list());
    },
    off,
  };
}
