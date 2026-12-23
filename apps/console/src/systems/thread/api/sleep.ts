/** Waits `ms`, or less when `signal` aborts (it never rejects). */
export const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (signal?.aborted) return done();
    const stop = () => {
      clearTimeout(t);
      done();
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      done();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });

/** Exponential delay: `base` for step 0, doubling, never above 30 s. */
export const backoffMs = (step: number, base = 1000): number => Math.min(30_000, base * 2 ** step);
