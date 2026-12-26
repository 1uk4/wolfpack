"use client";
import { useEffect, useRef, useState } from "react";

const POLL_MS = 2000;
const POLL_MAX_MS = 10_000;
/** A job that runs longer than this stops being polled; the owner can reload. */
const POLL_GIVE_UP_MS = 10 * 60_000;

/** The timers the poll uses; a test passes its own. */
export interface PollClock {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  now: () => number;
}
export const REAL_CLOCK: PollClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/**
 * While `running`, calls `reload` again and again: the next check waits for the previous answer, the gap grows from 2 s to 10 s, and after
 * 10 minutes it stops. Returns whether it gave up. Shared by the Graduate button and the graduation panel, so both agree on a running job.
 */
export function useGraduationPoll(running: boolean, reload: () => Promise<void>, clock: PollClock = REAL_CLOCK): boolean {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    setGaveUp(false);
    if (!running) return;
    let live = true;
    let timer: unknown;
    const started = clock.now();
    let delay = POLL_MS;
    const tick = (): void => {
      timer = clock.setTimeout(() => {
        void reloadRef.current().then(() => {
          if (!live) return;
          if (clock.now() - started > POLL_GIVE_UP_MS) {
            setGaveUp(true);
            return;
          }
          delay = Math.min(POLL_MAX_MS, Math.round(delay * 1.5));
          tick();
        });
      }, delay);
    };
    tick();
    return () => {
      live = false;
      clock.clearTimeout(timer);
    };
  }, [running, clock]);
  return gaveUp;
}
