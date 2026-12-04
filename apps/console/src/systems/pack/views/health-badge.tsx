"use client";
// The health badge beside the sidebar's Settings entry (PK-02): a dot in the pack's worst tone, with the one-line summary as its name. Refreshes on the health poll.
import type { ReactNode } from "react";
import { useHealth } from "../hooks";
import { useHealthRefresh } from "../hooks-machines";
import { healthSummary } from "../model";

export function PackHealthBadge(): ReactNode {
	const q = useHealth();
	useHealthRefresh(q);
	const h = q.data;
	if (!h) return null;
	const tone = h.status === "ok" ? "bg-emerald-500" : h.status === "down" ? "bg-destructive" : "bg-amber-500";
	return <span role="img" aria-label={`Pack health: ${healthSummary(h)}`} title={healthSummary(h)} className={`ml-auto size-2 rounded-full ${tone}`} />;
}
