"use client";
import { useCallback, useId, useState, type PointerEvent } from "react";
import type { allWeeks, Measure, monthDays, weekDays } from "../model/usage-model";

/** The drawn width in pixels, so the text in a chart is never scaled. */
function useWidth() {
  const [width, setWidth] = useState(600);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const read = () => el.clientWidth && setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function scrub(index: (x: number) => number, select: (i: number) => void) {
  const go = (e: PointerEvent<SVGSVGElement>) => select(index(e.clientX - e.currentTarget.getBoundingClientRect().left));
  return { onPointerDown: go, onPointerMove: (e: PointerEvent<SVGSVGElement>) => (e.pointerType === "mouse" && !e.buttons ? undefined : go(e)) };
}

type Picked = { items: { label: string; value: number | null; ghost?: number }[]; sel: number; select: (i: number) => void; measure: Measure };

function Readout({ items, sel, select, measure }: Picked) {
  const item = items[sel]!;
  return (
    <div className="us-read">
      <button type="button" aria-label="Earlier" disabled={sel === 0} onClick={() => select(sel - 1)}>
        ‹
      </button>
      <p aria-live="polite">
        <b>{item.value === null ? "—" : measure.text(item.value)}</b>
        <span className="hud-lab us-lab">
          {item.label}
          {item.ghost === undefined ? "" : ` · last ${measure.text(item.ghost)}`}
        </span>
      </p>
      <button type="button" aria-label="Later" disabled={sel === items.length - 1} onClick={() => select(sel + 1)}>
        ›
      </button>
    </div>
  );
}

function usePick(length: number, start: number) {
  const [picked, setPicked] = useState<number | null>(null);
  const clamp = (i: number) => Math.max(0, Math.min(length - 1, i));
  return [clamp(picked ?? start), (i: number) => setPicked(clamp(i))] as const;
}

export function WeekChart({ days, measure }: { days: ReturnType<typeof weekDays>; measure: Measure }) {
  const todayAt = days.filter((d) => d.value !== null).length - 1;
  const [sel, select] = usePick(days.length, todayAt);
  const [ref, width] = useWidth();
  const fade = useId();
  const height = 200;
  const base = 172;
  const slot = width / 7;
  const bar = Math.min(46, slot * 0.56);
  const max = Math.max(1, ...days.map((d) => Math.max(d.value ?? 0, d.ghost)));
  const y = (v: number) => base - (v / max) * 148;
  return (
    <>
      <Readout items={days} sel={sel} select={select} measure={measure} />
      <div ref={ref} className="us-chart">
        <svg
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${measure.noun} by day, this week against last week`}
          {...scrub((x) => Math.floor(x / slot), select)}
        >
          <defs>
            <linearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="us-bar-top" />
              <stop offset="1" className="us-bar-foot" />
            </linearGradient>
          </defs>
          {[0, 1, 2, 3].map((i) => (
            <line key={i} className="us-grid" x1={0} x2={width} y1={base - i * 49.3} y2={base - i * 49.3} />
          ))}
          {days.map((d, i) => {
            const x = i * slot + slot / 2;
            return (
              <g key={d.label}>
                {i === sel ? <rect className="us-pick" x={i * slot + 1} y={0} width={slot - 2} height={height} rx={6} /> : null}
                <rect className="us-ghost" x={x - bar / 2 - 3} y={y(d.ghost)} width={bar + 6} height={base - y(d.ghost)} />
                {d.value === null ? null : (
                  <rect
                    className="us-bar us-grow"
                    fill={`url(#${fade})`}
                    style={{ animationDelay: `${i * 70}ms` }}
                    x={x - bar / 2 + 3}
                    y={y(d.value)}
                    width={Math.max(0, bar - 6)}
                    height={base - y(d.value)}
                    rx={2}
                  />
                )}
                <text x={x} y={height - 8} textAnchor="middle" className={i === todayAt ? "us-strong" : undefined}>
                  {d.short}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <ul className="sr-only">
        {days.map((d) => (
          <li key={d.label}>{`${d.label}: ${d.value === null ? "still to come" : measure.text(d.value)}, last week ${measure.text(d.ghost)}`}</li>
        ))}
      </ul>
      <p className="us-scale" aria-hidden="true">
        <i className="us-l5" />
        This week
        <i className="us-last" />
        Last week
      </p>
    </>
  );
}

export function MonthChart({ month, measure }: { month: ReturnType<typeof monthDays>; measure: Measure }) {
  const { days, offset } = month;
  const [sel, select] = usePick(days.length, days.length - 1);
  const max = Math.max(0, ...days.map((d) => d.value));
  const level = (v: number) => (v === 0 ? 0 : Math.min(5, Math.floor((v / max) * 5) + 1));
  return (
    <>
      <Readout items={days} sel={sel} select={select} measure={measure} />
      <div className="us-cal us-fade">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d} aria-hidden="true">
            {d}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}
        {days.map((d, i) => (
          <button
            key={d.label}
            type="button"
            className={`us-l${level(d.value)}`}
            aria-pressed={i === sel}
            aria-label={`${d.label}, ${d.value ? measure.text(d.value) : "nothing recorded"}`}
            onClick={() => select(i)}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <p className="us-scale">
        {measure.text(0)}
        {[1, 2, 3, 4, 5].map((l) => (
          <i key={l} className={`us-l${l}`} />
        ))}
        {measure.text(max)}
      </p>
    </>
  );
}

export function AllChart({ weeks, measure }: { weeks: ReturnType<typeof allWeeks>; measure: Measure }) {
  const n = weeks.length;
  const [sel, select] = usePick(n, n - 1);
  const [ref, width] = useWidth();
  const height = 210;
  const base = 182;
  const max = Math.max(1, ...weeks.map((w) => w.value));
  const x = (i: number) => (n === 1 ? width / 2 : 8 + (i * (width - 16)) / (n - 1));
  const y = (v: number) => base - (v / max) * 152;
  const full = weeks[n - 1]!.days < 7 && n > 1 ? n - 1 : n;
  const line = (from: number, to: number) =>
    weeks
      .slice(from, to)
      .map((w, k) => `${k ? "L" : "M"}${x(from + k)} ${y(w.value)}`)
      .join("");
  const peak = weeks.reduce((best, w, i) => (w.value > weeks[best]!.value ? i : best), 0);
  const marks = [...new Set([0, Math.floor(n / 2), n - 1])];
  return (
    <>
      <Readout items={weeks} sel={sel} select={select} measure={measure} />
      <div ref={ref} className="us-chart">
        <svg
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${measure.noun} by week since ${weeks[0]!.short}`}
          {...scrub((px) => Math.round(((px - 8) / (width - 16)) * (n - 1)), select)}
        >
          {[0, 1, 2, 3].map((i) => (
            <line key={i} className="us-grid" x1={0} x2={width} y1={base - i * 50.6} y2={base - i * 50.6} />
          ))}
          <path className="us-area us-fade" d={`${line(0, full)}L${x(full - 1)} ${base}L${x(0)} ${base}Z`} />
          <path className="us-line us-draw" pathLength={1} d={line(0, full)} />
          {full < n ? <path className="us-line us-part" d={line(n - 2, n)} /> : null}
          <text className="us-strong" x={Math.max(0, Math.min(width - 62, x(peak) - 28))} y={y(weeks[peak]!.value) - 10}>
            {measure.text(weeks[peak]!.value)}
          </text>
          {marks.map((i) => (
            <text key={i} x={i === 0 ? 0 : i === n - 1 ? width : x(i)} y={height - 6} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>
              {weeks[i]!.short}
            </text>
          ))}
          <line className="us-cursor" x1={x(sel)} x2={x(sel)} y1={8} y2={base} />
          <circle className="us-dot" r={5} cx={x(sel)} cy={y(weeks[sel]!.value)} />
        </svg>
      </div>
      <ul className="sr-only">
        {weeks.map((w) => (
          <li key={w.label}>{`${w.label}: ${measure.text(w.value)}`}</li>
        ))}
      </ul>
    </>
  );
}
