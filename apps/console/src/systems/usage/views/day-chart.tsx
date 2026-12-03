import type { UsageStats } from "@wolfpack/client";
import { formatUsd, summarize } from "../model/usage-model";

/** Cost per UTC day as plain SVG bars; colours follow the theme through currentColor. */
export function DayChart({ stats }: { stats: UsageStats }) {
	const { lines } = summarize(stats);
	if (lines.length === 0) return null;
	const max = Math.max(...lines.map((l) => l.costUsd), 0.000001);
	const w = 100 / lines.length;
	return (
		<figure className="text-blue-600 dark:text-blue-400">
			<p className="text-xs text-neutral-500">Top of chart: {formatUsd(max)} per day</p>
			{/* "none" is kept on purpose: the SVG holds only filled rects, so stretching just scales bar widths to the screen. */}
			<svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={`Cost per day, up to ${formatUsd(max)}`}>
				{lines.map((l, i) => {
					const h = (l.costUsd / max) * 38;
					return (
						<rect key={l.key} x={i * w + w * 0.1} y={40 - h} width={w * 0.8} height={h} fill="currentColor">
							<title>{`${l.key}: ${formatUsd(l.costUsd)}`}</title>
						</rect>
					);
				})}
			</svg>
			<figcaption className="flex justify-between text-xs text-neutral-500">
				<span>{lines[0]!.key}</span>
				<span>{lines[lines.length - 1]!.key}</span>
			</figcaption>
		</figure>
	);
}
