"use client";

/**
 * When the floating chat bar is hidden. Two kinds of reason, as before: the pair page (sign-in, nothing to chat from yet), now read from the
 * FOCUSED pane's route instead of the browser path; and a surface that covers the whole window (a frame, the graph shown full screen), which
 * registers a reason while it is up and clears it when it goes.
 */
import { useSyncExternalStore } from "react";
import { useLayoutOptional } from "../panes/pane-context";
import { resolvePaneRoute } from "../panes/resolve";
import { useSystems } from "../shell/systems-context";

let reasons: readonly string[] = [];
const subs = new Set<() => void>();

export function setBarHidden(reason: string, hidden: boolean): void {
  const has = reasons.includes(reason);
  if (hidden === has) return;
  reasons = hidden ? [...reasons, reason] : reasons.filter((r) => r !== reason);
  for (const cb of subs) cb();
}

export function useBarHiddenReasons(): readonly string[] {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
    () => reasons,
    () => reasons,
  );
}

/** True when the bar must not draw: the focused pane shows the pair page, or any covering surface registered a reason. */
export function useBarHidden(): boolean {
  const layout = useLayoutOptional()?.layout ?? null;
  const { systems } = useSystems();
  const covering = useBarHiddenReasons();
  const focused = layout?.panes[layout.focus]?.route;
  const pairing = focused !== undefined && resolvePaneRoute(focused, systems).kind === "pair";
  return pairing || covering.length > 0;
}

/** The id of the focused pane (null without a pane provider): what the bar's dock slot is keyed by. */
export function useFocusedPaneId(): string | null {
  const layout = useLayoutOptional()?.layout ?? null;
  return layout?.panes[layout.focus]?.id ?? null;
}
