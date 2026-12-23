import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";

const STROKE = { ok: "stroke-primary", warm: "stroke-status-attention", hot: "stroke-status-error" } as const;

/** A small circular gauge (0-100) with its figure in the middle and a tiny caption under it. Stroke colour follows `heat`. */
export function MeterRing({
  pct,
  heat,
  label,
  caption,
  size = 28,
}: {
  pct: number;
  heat: keyof typeof STROKE;
  label: string;
  caption?: string;
  size?: number;
}): ReactNode {
  const sw = 3;
  const r = (size - sw) / 2;
  const frac = Math.min(1, Math.max(0, pct / 100));
  return (
    <span className="flex flex-col items-center gap-0.5">
      <span
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
        className="relative grid place-items-center"
        style={{ width: size, height: size }}
      >
        <svg aria-hidden="true" viewBox={`0 0 ${size} ${size}`} className="absolute inset-0 -rotate-90">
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
