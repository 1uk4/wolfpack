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
  /**
   * For a stall of `stallMs`: non-http labels of any age plus http labels begun within the stall window plus 1 s, newest first, at most 8, then "(+N older)" for the rest
   * (long-lived streams stay out of the way). `in flight: b 6.9s, a 7.0s; last begun (hint): b`; "" when nothing was ever begun.
   */
  describe(stallMs?: number): string;
}

const MAX_IN_FLIGHT = 64;
const MAX_SHOWN = 8;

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
    describe(stallMs = 0) {
      if (last === undefined) return "";
      const t = now();
      // Non-http labels (curator:*, graph:*) are always listed: a long step that began before the stall is the likely culprit. http labels only inside the window.
      const recent = [...live].filter((e) => !e.label.startsWith("http:") || t - e.at <= stallMs + 1_000).sort((a, b) => b.at - a.at);
      const shown = recent.slice(0, MAX_SHOWN).map((e) => `${e.label} ${((t - e.at) / 1000).toFixed(1)}s`);
      const older = live.size - shown.length;
      return `in flight: ${shown.length ? shown.join(", ") : "none"}${older > 0 ? ` (+${older} older)` : ""}; last begun (hint): ${last}`;
    },
  };
}

/** The hub's one tracker: health.ts reads it, the curator, HTTP dispatch and graph builds write it. */
export const activity: ActivityTracker = createActivityTracker();
