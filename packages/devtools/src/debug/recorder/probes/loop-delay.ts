import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Probe } from "../probe.js";

const RESOLUTION = 10;
const overInterval = (nanoseconds: number) => Math.max(0, nanoseconds / 1e6 - RESOLUTION);

export const loopDelay: Probe = (emit) => {
  const intervals = monitorEventLoopDelay({ resolution: RESOLUTION });
  intervals.enable();
  return {
    flush() {
      if (!intervals.count) return;
      const t = Date.now();
      emit({ t, kind: "sample", name: "loop.delay.p99", ms: overInterval(intervals.percentile(99)) });
      emit({ t, kind: "sample", name: "loop.delay.max", ms: overInterval(intervals.max) });
      intervals.reset();
    },
    stop: () => intervals.disable(),
  };
};
