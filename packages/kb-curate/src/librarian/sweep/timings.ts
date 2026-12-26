/**
 * Per-tick step timings for the sweep tick: where the synchronous time goes (the hub's event loop must not block).
 * `add` accumulates milliseconds per step name; `line` renders one log line; the longest event-loop stall during the
 * tick is measured with a perf_hooks histogram started/stopped around it.
 */
import { performance, monitorEventLoopDelay } from "node:perf_hooks";

export interface Timings {
  /** Run `fn`, add its elapsed time to `step`, return its result (also when it throws). */
  time<T>(step: string, fn: () => T): T;
  add(step: string, ms: number): void;
  /** Stop the loop monitor and render `tick timings: ledger 12ms · scan 140ms · … · loopMax 95ms`. */
  line(steps: readonly string[]): string;
}

/** `track(label)` marks a step in flight and returns its end (the hub passes its activity tracker). */
export function createTimings(track?: (label: string) => () => void): Timings {
  const ms = new Map<string, number>();
  const hist = monitorEventLoopDelay({ resolution: 5 });
  hist.enable();
  const lag = new Map<string, number>();
  let overall = 0;
  // The histogram is reset at every step boundary: the longest loop block since the previous boundary belongs to this step.
  const takeLoopMax = () => {
    const m = Number.isFinite(hist.max) ? hist.max / 1e6 : 0;
    hist.reset();
    overall = Math.max(overall, m);
    return m;
  };
  const add = (step: string, d: number) => {
    ms.set(step, (ms.get(step) ?? 0) + d);
    lag.set(step, Math.max(lag.get(step) ?? 0, takeLoopMax()));
  };
  return {
    add,
    time(step, fn) {
      const t0 = performance.now();
      const end = track?.(`curator:${step}`);
      try {
        return fn();
      } finally {
        end?.();
        add(step, performance.now() - t0);
      }
    },
    line(steps) {
      const tail = takeLoopMax(); // after the last step: work no step claims
      hist.disable();
      const parts = steps.map((s) => `${s} ${Math.round(ms.get(s) ?? 0)}ms (lag ${Math.round(lag.get(s) ?? 0)}ms)`);
      parts.push(`other (lag ${Math.round(tail)}ms)`);
      parts.push(`loopMax ${Math.round(overall)}ms`);
      return `tick timings: ${parts.join(" · ")}`;
    },
  };
}

export const TICK_STEPS = ["ledger", "scan", "sections", "oversized", "writeSections", "render", "compact-hashes", "compact", "overlap", "commit"] as const;
