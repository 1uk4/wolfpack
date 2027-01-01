"use client";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../ui/cn";
import { heatOf } from "./load-heat";
import { hubNow, type LoadPoint } from "./load-history";

const WINDOW_MS = 3 * 60_000;
const GAP_MS = 2500;
const HEIGHT = 34;
const TONE = { ok: "text-status-online", warm: "text-status-attention", hot: "text-status-error" } as const;

export function graphSegments(points: readonly LoadPoint[], metric: "cpu" | "mem", now: number): { x: number; y: number }[][] {
  const segments: { x: number; y: number }[][] = [];
  let last = -Infinity;
  for (const p of points) {
    const y = metric === "cpu" ? p.cpuPct : p.memPct;
    if (!p.live || y === undefined || p.at < now - WINDOW_MS) continue;
    if (p.at - last > GAP_MS) segments.push([]);
    last = p.at;
    const x = Math.min(100, 100 - ((now - p.at) / WINDOW_MS) * 100);
    segments[segments.length - 1]!.push({ x, y: Math.min(100, Math.max(0, y)) });
  }
  return segments;
}

const line = (segment: { x: number; y: number }[]) =>
  segment.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(2)} ${(HEIGHT - 1 - (p.y * (HEIGHT - 2)) / 100).toFixed(1)}`).join("");

export function LoadGraph({ points, metric, name }: { points: readonly LoadPoint[] | undefined; metric: "cpu" | "mem"; name: string }): ReactNode {
  const [, setSecond] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSecond((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const segments = graphSegments(points ?? [], metric, hubNow());
  if (segments.reduce((n, s) => n + s.length, 0) < 2) return null;
  const latest = segments[segments.length - 1]!.at(-1)!.y;
  const label = metric === "cpu" ? "CPU" : "Memory";
  return (
    <div className="relative mb-1 mt-0.5 basis-full pl-6">
      <span className="pointer-events-none absolute left-7 top-0.5 rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground">{label}</span>
      <svg
        role="img"
        aria-label={`${name} ${label}, last 3 minutes`}
        viewBox={`0 0 100 ${HEIGHT}`}
        preserveAspectRatio="none"
        className={cn("block h-[34px] w-full rounded-[5px] bg-muted", TONE[heatOf(latest)])}
      >
        {segments.map((s) => (
          <g key={s[0]!.x}>
            <path d={`${line(s)}L${s.at(-1)!.x.toFixed(2)} ${HEIGHT}L${s[0]!.x.toFixed(2)} ${HEIGHT}Z`} fill="currentColor" fillOpacity={0.38} />
            <path d={line(s)} fill="none" stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
    </div>
  );
}
