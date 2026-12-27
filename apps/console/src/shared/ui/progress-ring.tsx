import type { ReactNode } from "react";

/**
 * A static ring just outside the wrapped avatar: faint track plus an arc swept clockwise from 12 o'clock, round caps
 * (the look of the graph's drawProgressRing). Renders only the children when total is 0. Combine with WorkingShimmer inside.
 */
export function ProgressRing({ done, total, size = 44, children }: { done: number; total: number; size?: number; children: ReactNode }): ReactNode {
  if (total <= 0) return children;
  const gap = Math.max(3, Math.round(size / 9));
  const sw = Math.max(1.6, size / 14);
  const w = size + gap * 2;
  const r = w / 2 - sw / 2;
  const fraction = Math.min(1, Math.max(0, done / total));
  return (
    <span
      role="group"
      aria-label={`${done} of ${total} tasks done`}
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {children}
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${w} ${w}`}
        className="pointer-events-none absolute -rotate-90 overflow-visible"
        style={{ inset: -gap, width: w, height: w }}
        data-fraction={fraction}
      >
        <circle cx={w / 2} cy={w / 2} r={r} fill="none" stroke="var(--progress-track)" strokeWidth={sw} />
        {fraction > 0 ? (
          <circle
            cx={w / 2}
            cy={w / 2}
            r={r}
            fill="none"
            stroke="var(--progress)"
            strokeWidth={sw}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={`${fraction} 2`}
          />
        ) : null}
      </svg>
    </span>
  );
}
