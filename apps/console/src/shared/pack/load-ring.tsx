import type { ReactNode } from "react";
import { cn } from "../ui/cn";
import { heatOf } from "./load-heat";

const STROKE = { ok: "stroke-status-online", warm: "stroke-status-attention", hot: "stroke-status-error" } as const;

export function LoadRing({
  label,
  title,
  pct,
  small = false,
  pressed = false,
  onPress,
}: {
  label: string;
  title: string;
  pct?: number;
  small?: boolean;
  pressed?: boolean;
  onPress?: () => void;
}): ReactNode {
  const value = pct === undefined ? undefined : Math.round(Math.min(100, Math.max(0, pct)));
  const ring = (
    <svg aria-hidden="true" viewBox="0 0 27 27" className={cn("block shrink-0", small ? "size-5" : "size-[27px]")}>
      <circle cx="13.5" cy="13.5" r="11.5" fill="none" strokeWidth={small ? 3.4 : 2.2} className="stroke-border" />
      {value === undefined ? null : (
        <circle
          cx="13.5"
          cy="13.5"
          r="11.5"
          fill="none"
          strokeWidth={small ? 3.4 : 2.2}
          pathLength={100}
          strokeDasharray={`${value} 100`}
          transform="rotate(-90 13.5 13.5)"
          className={STROKE[heatOf(value)]}
        />
      )}
      {small || value === undefined ? null : (
        <text x="13.5" y="16.5" textAnchor="middle" fontSize="8.5" className="fill-foreground tabular-nums">
          {value}
        </text>
      )}
    </svg>
  );
  if (!onPress) {
    return (
      <span role="img" aria-label={label} title={title} className="inline-flex shrink-0">
        {ring}
      </span>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      aria-pressed={pressed}
      onClick={onPress}
      className="group grid shrink-0 place-items-center max-md:size-11 md:p-0.5"
    >
      <span className={cn("rounded-full", pressed && "outline outline-[1.5px] outline-offset-2 outline-muted-foreground")}>{ring}</span>
    </button>
  );
}
