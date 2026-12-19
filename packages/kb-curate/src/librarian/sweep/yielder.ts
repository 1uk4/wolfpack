/**
 * yielder.ts — time-based yielding for long synchronous loops on the hub's single event loop.
 *
 * Counting work units (every 25 rows) says nothing about how long they take; a unit can cost microseconds or seconds.
 * These helpers look at the clock instead: a loop calls the check at every cheap boundary and only really gives the
 * loop back once `budgetMs` has passed since the last time it did.
 */
export const DEFAULT_YIELD_BUDGET_MS = 15;

/** Sync check for generator-driven scans: true when the slice budget is spent (and the slice restarts). */
export function timeSlice(budgetMs = DEFAULT_YIELD_BUDGET_MS, now: () => number = () => performance.now()): () => boolean {
  let last = now();
  return () => {
    const t = now();
    if (t - last < budgetMs) return false;
    last = t;
    return true;
  };
}

export const yieldToLoop = (): Promise<void> => new Promise<void>((r) => setImmediate(r));

/** Async form: `await maybeYield()` at loop boundaries; really yields (setImmediate) only past the budget. */
export function yielder(budgetMs = DEFAULT_YIELD_BUDGET_MS, now: () => number = () => performance.now()): () => Promise<void> {
  const due = timeSlice(budgetMs, now);
  return async () => { if (due()) await yieldToLoop(); };
}
