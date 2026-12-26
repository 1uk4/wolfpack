"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** The words for a failed write: the server's own message, else a plain fallback. */
export function failureText(e: unknown, fallback: string): string {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" && m.trim() !== "" ? m : fallback;
}

/**
 * One write at a time: `busy` is true while it runs (the control disables itself on it), `error` holds a plain-words
 * failure until the next write starts. `run` resolves to whether the write worked.
 */
export function useWrite(): {
  busy: boolean;
  error: string | null;
  run: (write: () => Promise<unknown>, fallback: string) => Promise<boolean>;
  clear: () => void;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const running = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const run = useCallback(async (write: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await write();
      return true;
    } catch (e) {
      if (live.current) setError(failureText(e, fallback));
      return false;
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
    }
  }, []);
  const clear = useCallback(() => setError(null), []);
  return { busy, error, run, clear };
}
