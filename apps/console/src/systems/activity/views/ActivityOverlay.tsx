"use client";
import type { SlotProps } from "../../../shared/manifest";
import { ActivityPanel } from "./ActivityPanel";

/**
 * The graph.overlay view: the panel, drawn only while the graph's Live overlay is on. Off, nothing here subscribes to pack.activity, so the
 * hub stops asking for activity frames (the graph's own overlay and this feed share one ref-counted stream).
 */
export function ActivityOverlay({ host }: SlotProps["graph.overlay"]) {
	if (!host.settings.live.enabled) return null;
	return <ActivityPanel host={host} />;
}
