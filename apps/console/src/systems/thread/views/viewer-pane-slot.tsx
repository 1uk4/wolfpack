"use client";
// The "viewer.pane" slot: one pane of a viewer host that is not the thread page (the graph page draws it without importing Thread).
import type { ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { ViewerPanel } from "./viewer-panel";

export function ViewerPaneSlot({ wolf, threadId, pane, readers }: SlotProps["viewer.pane"]): ReactNode {
  return <ViewerPanel wolf={wolf} threadId={threadId} readers={readers} pane={pane} />;
}
