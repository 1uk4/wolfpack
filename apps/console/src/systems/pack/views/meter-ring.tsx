import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";

const STROKE = { ok: "stroke-primary", warm: "stroke-status-attention", hot: "stroke-status-error" } as const;
// Heat glow (owner, 23 Dec): static on warm and hot, a gentle opacity pulse on hot; both off under prefers-reduced-motion for the pulse. Teal gets a faint glow.
const GLOW = {
  ok: "[filter:drop-shadow(0_0_1.5px_var(--primary))]",
  warm: "[filter:drop-shadow(0_0_3px_var(--status-attention))]",
  hot: "[filter:drop-shadow(0_0_4px_var(--status-error))] motion-safe:animate-pulse",
} as const;

/** A small circular gauge (0-100) with its figure in the middle and a tiny caption under it. Stroke colour follows `heat`. */
export function MeterRing({
  pct,
  heat,
  label,
  caption,
  size = 28,
  title,
}: {
  pct: number;
  heat: keyof typeof STROKE;
  label: string;
  caption?: string;
  size?: number;
  /** Native hover text; defaults to `label`. */
  title?: string;
}): ReactNode {
  const sw = 3;
  const r = (size - sw) / 2;
  const frac = Math.min(1, Math.max(0, pct / 100));
  return (
    <span title={title ?? label} className="flex flex-col items-center gap-0.5">
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="relative grid place-items-center"
        style={{ width: size, height: size }}
      >
        <svg aria-hidden="true" viewBox={`0 0 ${size} ${size}`} className={cn("absolute inset-0 -rotate-90", GLOW[heat])}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={sw} className="stroke-accent" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            strokeWidth={sw}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={`${frac} 2`}
            className={cn(STROKE[heat])}
          />
        </svg>
        <span className="text-[9px] leading-none tabular-nums text-foreground">{Math.round(pct)}</span>
      </span>
      {caption ? <span className="text-[9px] uppercase leading-none text-muted-foreground">{caption}</span> : null}
    </span>
  );
}
