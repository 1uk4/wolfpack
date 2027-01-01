"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PUSH_SAVED_KEY, pushBrowser } from "../query/push-browser";
import { useFramePushCalls, useFramePushStatus } from "../shell/frame-data";

const REREAD_MS = 60_000;

export function useFront(fn: () => void, { on, atStart }: { on: boolean; atStart: boolean }): void {
  useEffect(() => {
    if (!on) return;
    let front = !atStart && document.visibilityState === "visible";
    const see = () => {
      const now = document.visibilityState === "visible";
      if (now && !front) fn();
      front = now;
    };
    const away = () => {
      front = false;
    };
    see();
    document.addEventListener("visibilitychange", see);
    window.addEventListener("focus", see);
    window.addEventListener("blur", away);
    return () => {
      document.removeEventListener("visibilitychange", see);
      window.removeEventListener("focus", see);
      window.removeEventListener("blur", away);
    };
  }, [fn, on, atStart]);
}

/**
 * Keeps this page's view of push true and the hub's copy of the subscription current: push can be turned off or dropped from another tab,
 * the browser or the hub without this page hearing of it. A hidden tab counts too, because its in-page notifier depends on the answer.
 */
export function usePushWatch(): { hasPush: boolean } {
  const calls = useFramePushCalls();
  const status = useFramePushStatus();
  const hasPush = status.data !== undefined;
  const olderHub = status.error?.status === 404 || status.error?.code === "not_found";
  const [pushable] = useState(() => {
    const browser = pushBrowser();
    return browser.supported && !browser.desktop;
  });
  // After a failed read the data is old, and resync may drop a subscription on it.
  const latest = useRef(status.data);
  latest.current = status.error ? undefined : status.data;
  const failed = useRef(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!pushable || !latest.current) return;
    failed.current = false;
    void calls
      .resync(pushBrowser(), latest.current)
      .catch((e: { status?: number }) => {
        const refused = e.status !== undefined && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
        failed.current = !refused;
      })
      .then(calls.reread);
  }, [calls, pushable, hasPush, round]);

  const again = useCallback(() => setRound((n) => n + 1), []);
  const [front, setFront] = useState(0);
  const cameToFront = useCallback(() => setFront((n) => n + 1), []);
  useFront(cameToFront, { on: !olderHub, atStart: false });
  useEffect(() => {
    if (front > 0) void calls.reread().then(again);
  }, [calls, front, again]);

  // A browser without push needs this only until the first answer, which the active beat waits for.
  const watching = !olderHub && (pushable || !hasPush);
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => {
      void calls.reread();
      if (failed.current) again();
    }, REREAD_MS);
    const stored = (e: StorageEvent) => {
      if (e.key === null || e.key === PUSH_SAVED_KEY) void calls.reread();
    };
    window.addEventListener("storage", stored);
    return () => {
      clearInterval(timer);
      window.removeEventListener("storage", stored);
    };
  }, [calls, watching, again]);

  return { hasPush };
}
