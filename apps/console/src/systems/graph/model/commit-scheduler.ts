/** Debounced "rest state" commit with a flush: schedule() restarts the
 *  delay, cancel() drops it, flush() runs it NOW if one is pending. Pure
 *  (timers injectable) so the flush-on-replace/destroy law is testable. */
export function createCommitScheduler(
  delayMs: number,
  run: () => void,
  timers: {
    set: (fn: () => void, ms: number) => unknown;
    clear: (h: unknown) => void;
  } = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
): { schedule(): void; cancel(): void; flush(): void; pending(): boolean } {
  let handle: unknown = null;
  return {
    schedule() {
      if (handle !== null) timers.clear(handle);
      handle = timers.set(() => {
        handle = null;
        run();
      }, delayMs);
    },
    cancel() {
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
    flush() {
      if (handle === null) return;
      timers.clear(handle);
      handle = null;
      run();
    },
    pending: () => handle !== null,
  };
}
