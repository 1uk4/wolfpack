"use client";
// The shared busy/disabled pattern for submit-style buttons. `run()` calls `action`; while a returned promise is pending a second `run()` is ignored
// (a ref guards the same tick). `busy` = `pending || external`, where `external` is a longer host-known event. Pair with BusyButton.
import { useCallback, useRef, useState } from "react";

export function useBusyAction<A extends unknown[]>(action: (...args: A) => unknown, external = false) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const latest = useRef(action);
  latest.current = action;
  const externalRef = useRef(external);
  externalRef.current = external;
  const run = useCallback((...args: A) => {
    if (inFlight.current || externalRef.current) return;
    const result = latest.current(...args);
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      inFlight.current = true;
      setPending(true);
      const done = () => {
        inFlight.current = false;
        setPending(false);
      };
      (result as PromiseLike<unknown>).then(done, done);
    }
    return result;
  }, []);
  return { run, pending, busy: pending || external };
}
