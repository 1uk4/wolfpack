import { LIVE_LOAD_INTERVAL_MS, WATCH_DEADMAN_MS, type MachineLoad } from "@wolfpack/protocol";

/**
 * Live Pack load (work-wolfpack-sf74RD4): while the hub says someone watches, sample the machine and send a `load` frame every
 * LIVE_LOAD_INTERVAL_MS. Single flight: the next sample is scheduled after the previous one finishes, so a slow sampler never overlaps.
 * A watch with no refresh stops itself after WATCH_DEADMAN_MS.
 */
export interface LiveLoad {
  /** Start (or, when running, only refresh the dead-man). */
  on(): void;
  off(): void;
}
export interface LiveLoadDeps {
  sample: () => Promise<MachineLoad | undefined>;
  send: (load: MachineLoad) => unknown;
  intervalMs?: number;
  deadmanMs?: number;
}

export function createLiveLoad(d: LiveLoadDeps): LiveLoad {
  const interval = d.intervalMs ?? LIVE_LOAD_INTERVAL_MS;
  const deadman = d.deadmanMs ?? WATCH_DEADMAN_MS;
  let running = false;
  let gen = 0;
  let tick: ReturnType<typeof setTimeout> | undefined;
  let dead: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    running = false;
    gen++;
    if (tick) clearTimeout(tick);
    if (dead) clearTimeout(dead);
    tick = dead = undefined;
  };
  const arm = () => {
    if (dead) clearTimeout(dead);
    dead = setTimeout(stop, deadman);
    dead.unref();
  };
  const loop = async (mine: number) => {
    tick = undefined;
    try {
      const load = await d.sample();
      if (mine === gen && running && load) d.send(load);
    } catch {
      // a failed sample or send skips this frame
    }
    // a stop (and maybe a restart) during the await bumped gen: this loop is stale and ends here
    if (mine === gen && running) {
      tick = setTimeout(() => void loop(mine), interval);
      tick.unref();
    }
  };
  return {
    on() {
      arm();
      if (running) return;
      running = true;
      void loop(gen);
    },
    off: stop,
  };
}
