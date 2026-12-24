// Pure model of the Now strip and the Today timeline: cron occurrences, day bounds and dot placement in a time zone, strip selection, progress.
import type { LoopItem, Run } from "./loops-model";

const MIN = 60_000;
const DAY = 86_400_000;

/** Offset of `tz` from UTC at `ms` (default: the browser's zone), in ms. */
function offsetMs(ms: number, tz?: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      ...(tz ? { timeZone: tz } : {}),
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, +x.value]),
  ) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/** Start and end (ms) of the local day containing `nowMs`. A 24h day: DST shifts are ignored. */
export function dayBounds(nowMs: number, tz?: string): { start: number; end: number } {
  const off = offsetMs(nowMs, tz);
  const start = Math.floor((nowMs + off) / DAY) * DAY - off;
  return { start, end: start + DAY };
}

/** Position of `ms` in its day, 0..100, in `tz`. */
export function dayPercent(ms: number, nowMs: number, tz?: string): number {
  const { start } = dayBounds(nowMs, tz);
  return Math.min(100, Math.max(0, ((ms - start) / DAY) * 100));
}

function field(spec: string, lo: number, hi: number): Set<number> | undefined {
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return undefined;
    const step = m[2] ? +m[2] : 1;
    if (step < 1) return undefined;
    let a = lo;
    let b = hi;
    if (m[1] !== "*") {
      const [x, y] = m[1]!.split("-");
      a = +x!;
      b = y === undefined ? (m[2] ? hi : a) : +y;
    }
    if (a < lo || b > hi || a > b) return undefined;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

/** Times (ms, ascending) in [fromMs, toMs) at which a 5-field cron fires, in `tz`. Handles numbers, star, star-slash-N, a-b, a-b/N, lists and day-of-week (0 or 7 = Sunday). Unknown shapes give []. */
export function cronOccurrences(cron: string, fromMs: number, toMs: number, tz?: string): number[] {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return [];
  const [min, hour, dom, mon, dow] = [field(f[0]!, 0, 59), field(f[1]!, 0, 23), field(f[2]!, 1, 31), field(f[3]!, 1, 12), field(f[4]!, 0, 7)];
  if (!min || !hour || !dom || !mon || !dow) return [];
  if (dow.has(7)) dow.add(0);
  const domAny = f[2] === "*";
  const dowAny = f[4] === "*";
  const off = offsetMs(fromMs, tz);
  const out: number[] = [];
  for (let t = Math.ceil(fromMs / MIN) * MIN; t < toMs; t += MIN) {
    const d = new Date(t + off);
    if (!min.has(d.getUTCMinutes()) || !hour.has(d.getUTCHours()) || !mon.has(d.getUTCMonth() + 1)) continue;
    const domOk = dom.has(d.getUTCDate());
    const dowOk = dow.has(d.getUTCDay());
    // cron: when both day fields are restricted, either matches.
    if (domAny || dowAny ? domOk && dowOk : domOk || dowOk) out.push(t);
  }
  return out;
}

/** Loops to show on the Now strip: running first, then waiting; each group keeps the given order. */
export function nowStripLoops(loops: readonly LoopItem[]): LoopItem[] {
  const by = (s: Run["status"]) => loops.filter((l) => l.current?.status === s);
  return [...by("running"), ...by("waiting")];
}

/** Elapsed over the cap, 0..∞ (over 1 means past the cap). 0 without a start. */
export function progressFraction(run: Run, capMinutes: number, nowMs: number): number {
  if (!run.startedAt || capMinutes <= 0) return 0;
  return Math.max(0, (nowMs - Date.parse(run.startedAt)) / (capMinutes * MIN));
}

/** "3:12" for elapsed, "15:00" for the cap. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function hhmm(ms: number, tz?: string): string {
  return new Date(ms).toLocaleTimeString("en-GB", { ...(tz ? { timeZone: tz } : {}), hour: "2-digit", minute: "2-digit" });
}

/** "Thu 24 Dec". */
export function dayLabel(nowMs: number, tz?: string): string {
  return new Date(nowMs).toLocaleDateString("en-GB", { ...(tz ? { timeZone: tz } : {}), weekday: "short", day: "numeric", month: "short" });
}

export interface TimelineDot {
  key: string;
  at: number;
  status: Run["status"] | "scheduled";
  summary?: string;
}

/** One lane's dots today: its runs started today, plus the cron's future slots until the day ends (skipped when disabled or already covered by a run). */
export function laneDots(loop: LoopItem, runs: readonly Run[], nowMs: number, tz?: string): TimelineDot[] {
  const { start, end } = dayBounds(nowMs, tz);
  const all = loop.current && !runs.some((r) => r.runId === loop.current!.runId) ? [loop.current, ...runs] : runs;
  const dots: TimelineDot[] = all
    .filter((r) => r.startedAt && Date.parse(r.startedAt) >= start && Date.parse(r.startedAt) < end)
    .map((r) => ({ key: r.runId, at: Date.parse(r.startedAt!), status: r.status, ...(r.summary ? { summary: r.summary } : {}) }));
  if (loop.loop.enabled) {
    for (const t of cronOccurrences(loop.loop.repeat, Math.max(nowMs, start), end, tz)) {
      if (!dots.some((d) => Math.abs(d.at - t) < 5 * MIN)) dots.push({ key: `s${t}`, at: t, status: "scheduled" });
    }
  }
  return dots.sort((a, b) => a.at - b.at);
}
