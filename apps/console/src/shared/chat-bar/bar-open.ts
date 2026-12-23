"use client";
// How the bar opens a thread: in a pane, through the pane controller, and never by changing the layout otherwise.
// A pane that already shows the thread takes focus; else the thread opens beside the focused pane (openInOther).
import { useCallback } from "react";
import type { SystemManifest } from "../manifest";
import type { Layout } from "../panes/layout";
import { useLayoutOptional, type PaneController } from "../panes/pane-context";
import { useSystems } from "../shell/systems-context";
import { paneShowing, threadPaneRoute } from "./chat-bar-io";

/** Pure-ish: the one decision (focus an existing pane or open beside), applied to a controller. */
export function openThreadFromBar(
  layout: Layout,
  ctl: Pick<PaneController, "focus" | "openInOther">,
  systems: readonly SystemManifest[],
  threadId: string,
): void {
  const at = paneShowing(layout, systems, threadId);
  if (at >= 0) ctl.focus(at);
  else ctl.openInOther(layout.focus, threadPaneRoute(threadId));
}

/** Opens a thread from the bar. A no-op without a pane provider (a standalone render). */
export function useOpenThread(): (threadId: string) => void {
  const value = useLayoutOptional();
  const { systems } = useSystems();
  return useCallback(
    (threadId) => {
      if (value) openThreadFromBar(value.layout, value.ctl, systems, threadId);
    },
    [value, systems],
  );
}
