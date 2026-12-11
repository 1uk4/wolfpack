/**
 * In-process "what is running" tracker for the stall watch (work-wolfpack-uydjXfT). A stall is synchronous, so the line logged when
 * it ends names the labels in flight (oldest first, with age) and the label begun most recently. Coarse boundaries only: no stack
 * capture, one small object per begin, the set is capped.
 */
export interface ActivityTracker {
  /** Mark `label` in flight; call the returned function once when it ends (extra calls are ignored). */
  begin(label: string): () => void;
  /** Run `fn` (sync or async) under `label`. */
  wrap<T>(label: string, fn: () => T): T;
  /** `in flight: a 7.0s, b 6.9s; last begun: b`, or "" when nothing was ever begun. */
  describe(): string;
}

const MAX_IN_FLIGHT = 64;

export function createActivityTracker(now: () => number = Date.now): ActivityTracker {
  const live = new Set<{ label: string; at: number }>();
  let last: string | undefined;
  const begin = (label: string): (() => void) => {
    const e = { label, at: now() };
    last = label;
    if (live.size >= MAX_IN_FLIGHT) live.delete(live.values().next().value as { label: string; at: number }); // oldest dropped: a leaked end() cannot grow the set
    live.add(e);
    return () => void live.delete(e);
  };
  return {
    begin,
    wrap<T>(label: string, fn: () => T): T {
      const end = begin(label);
      let r: T;
      try {
        r = fn();
      } catch (e) {
        end();
        throw e;
      }
      if (r instanceof Promise) return r.finally(end) as T;
      end();
      return r;
    },
    describe() {
      if (last === undefined) return "";
      const t = now();
      const flight = [...live].sort((a, b) => a.at - b.at).map((e) => `${e.label} ${((t - e.at) / 1000).toFixed(1)}s`);
      return `in flight: ${flight.length ? flight.join(", ") : "none"}; last begun: ${last}`;
    },
  };
}

/** The hub's one tracker: health.ts reads it, the curator, HTTP dispatch and graph builds write it. */
export const activity: ActivityTracker = createActivityTracker();
