"use client";
// The desktop app's own update state. Null outside the desktop app or before any step. Subscribes to the pushed steps first, then seeds
// from the shell's last step (a push that landed during the seed wins), reducing each step through the shared `mapAppEvent`.
import { mapAppEvent, type AppUpdaterEvent, type UpdateState } from "@wolfpack/client/browser";
import { useEffect, useState } from "react";
import { useAppBridge } from "./app-bridge";

export function useAppUpdateState(opts: { version?: string | null; channel?: "stable" | "main" | null } = {}): UpdateState | null {
  const bridge = useAppBridge();
  const [state, setState] = useState<UpdateState | null>(null);
  const { version = null, channel = null } = opts;
  useEffect(() => {
    if (!bridge?.onUpdateStatus) {
      setState(null);
      return;
    }
    let live = true;
    let pushed = false;
    const apply = (e: unknown) => setState((prev) => mapAppEvent(prev ?? undefined, e as AppUpdaterEvent, { version, channel, now: Date.now() }));
    const off = bridge.onUpdateStatus((e) => {
      pushed = true;
      apply(e);
    });
    void bridge.getUpdateState?.().then((e) => {
      if (live && e && !pushed) apply(e);
    });
    return () => {
      live = false;
      off?.();
    };
  }, [bridge, version, channel]);
  return state;
}
