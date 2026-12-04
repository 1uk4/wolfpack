// A static read-out of how sure the owner was: a thin pill filled from the left to the value, tinted by the confidence ramp.
// Presentational and hidden from assistive tech (the percentage beside it carries the meaning). The usable width is inset by half a
// thumb so a live slider can lay a transparent range input over the same paint.
import type { ReactNode } from "react";
import { cn } from "../../../../shared/ui/cn";
import { CONFIDENCE_STOPS } from "../../model/ask-answer";

const TICKS = [30, 50, 70, 90] as const;
const THUMB_HALF = 8;

/** The ramp token for a value: a stop uses its own, anything else falls back to the 50 colour. */
const toneOf = (value: number): string => `var(--confidence-${CONFIDENCE_STOPS.includes(value) ? value : 50})`;

export function ConfidenceRail({ value, className }: { value: number; className?: string }): ReactNode {
	const shown = Math.min(100, Math.max(0, value));
	return (
		<div aria-hidden="true" data-testid="confidence-rail" className={cn("relative h-2 w-full rounded-full border border-border bg-background", className)}>
			<div className="absolute inset-y-0" style={{ left: THUMB_HALF, right: THUMB_HALF }}>
				{TICKS.map((t) => (
					<span key={t} data-tick={t} className="absolute inset-y-0 w-px bg-foreground/30" style={{ left: `${t}%` }} />
				))}
				<span data-testid="confidence-fill" className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${shown}%`, backgroundColor: toneOf(value) }} />
			</div>
		</div>
	);
}
