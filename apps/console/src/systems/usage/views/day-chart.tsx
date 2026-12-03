"use client";
import type { UsageStats } from "@wolfpack/client";
import { useState } from "react";
import { formatUsd, labelIndexes, shortDate, summarize } from "../model/usage-model";

const MAX_LABELS = 7;

/** Cost per UTC day as bars. Hover (desktop) or tap (phone, tap again to clear) shows the day in the readout. Colours follow the theme through currentColor. */
export function DayChart({ stats }: { stats: UsageStats }) {
	const { lines } = summarize(stats);
	const [picked, setPicked] = useState<number | null>(null);
	const [hover, setHover] = useState<number | null>(null);
	if (lines.length === 0) return null;
	const max = Math.max(...lines.map((l) => l.costUsd), 0.000001);
	const shown = hover ?? picked;
	const sel = shown !== null ? lines[shown] : undefined;
	const labelled = new Set(labelIndexes(lines.length, MAX_LABELS));
	return (
		<figure className="text-blue-600 dark:text-blue-400">
			<p className="min-h-5 text-xs text-neutral-700 dark:text-neutral-300" aria-live="polite">
				{sel ? `${shortDate(sel.key)}: ${formatUsd(sel.costUsd)}, ${sel.calls} ${sel.calls === 1 ? "call" : "calls"}` : "Tap a bar for its day."}
			</p>
			<p className="text-xs text-neutral-500">Top of chart: {formatUsd(max)} per day</p>
			<div role="group" aria-label="Cost per day" className="flex h-32 items-end gap-px border-b border-neutral-500/30" onMouseLeave={() => setHover(null)}>
				{lines.map((l, i) => (
					<button
						key={l.key}
						type="button"
						aria-label={`${shortDate(l.key)}: ${formatUsd(l.costUsd)}`}
						aria-pressed={picked === i}
						onClick={() => setPicked(picked === i ? null : i)}
						onMouseEnter={() => setHover(i)}
						className="flex h-full min-w-0 flex-1 items-end"
					>
						<span className={`block w-full rounded-t-sm bg-current ${shown === i ? "opacity-100" : "opacity-70"}`} style={{ height: `${Math.max((l.costUsd / max) * 100, l.costUsd > 0 ? 2 : 0)}%` }} />
					</button>
				))}
			</div>
			<div className="flex gap-px text-[10px] text-neutral-500" aria-hidden="true">
				{lines.map((l, i) => (
					<span key={l.key} className="relative h-4 min-w-0 flex-1">
						{labelled.has(i) && <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{shortDate(l.key)}</span>}
					</span>
				))}
			</div>
		</figure>
	);
}
