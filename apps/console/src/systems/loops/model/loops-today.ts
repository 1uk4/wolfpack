// Pure model of the Now strip and the Today timeline: cron occurrences, day bounds and dot placement in a time zone, strip selection, progress.
import type { LoopItem, Run } from "./loops-model";

const MIN = 60_000;
const DAY = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
/** One formatter per zone: building an Intl.DateTimeFormat is the slow part of every time calculation here. */
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC at `ms`, in ms. */
function offsetMs(ms: number, tz: string): number {
  const p = Object.fromEntries(
    zoneFormat(tz)
      .formatToParts(new Date(ms))
      .map((x) => [x.type, +x.value]),
  ) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/** The UTC instant at which the local wall clock reads `wallMs` (as if UTC), settled across a DST shift near it. */
function wallToInstant(wallMs: number, guessOffset: number, tz: string): number {
  let t = wallMs - guessOffset;
  for (let i = 0; i < 2; i++) t = wallMs - offsetMs(t, tz);
  return t;
}

export interface Day {
  start: number;
  end: number;
}

/** Start and end (ms) of the local day containing `nowMs`: 23h or 25h on a DST day. */
export function dayBounds(nowMs: number, tz: string): Day {
  const off = offsetMs(nowMs, tz);
  const wallStart = Math.floor((nowMs + off) / DAY) * DAY;
  return { start: wallToInstant(wallStart, off, tz), end: wallToInstant(wallStart + DAY, off, tz) };
}

/** The hour labels of the day's axis, one per instant: every 4th local hour, so a 23h or 25h DST day keeps its real length. The end of the day is labelled "24". */
export function axisTicks(day: Day, tz: string): { at: number; label: string }[] {
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" });
  const out: { at: number; label: string }[] = [];
  for (let t = day.start; t < day.end; t += 3_600_000) {
    const h = hour.format(new Date(t));
    if (+h % 4 === 0) out.push({ at: t, label: h });
  }
  out.push({ at: day.end, label: "24" });
  return out;
}

/** Position of `ms` in the local `day`, 0..100. */
export function dayPercent(ms: number, day: Day): number {
  return Math.min(100, Math.max(0, ((ms - day.start) / (day.end - day.start)) * 100));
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

/** True when `cron` is five valid fields (ranges in bounds, steps above 0, a <= b, lists), whether or not it fires soon. */
export function validateCron(cron: string): boolean {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return false;
  const bounds: [number, number][] = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];
  return f.every((x, i) => field(x, bounds[i]![0], bounds[i]![1]) !== undefined);
}

const MAX_SPAN = 8 * DAY;

/** Times (ms, ascending) in [fromMs, toMs) at which a 5-field cron fires, in `tz`. Handles numbers, star, star-slash-N, a-b, a-b/N, lists and day-of-week (0 or 7 = Sunday). Invalid or unknown shapes give []. The window is clamped to 8 days.
 * DST follows the hub engine (croner): a cron with one minute and one hour (like "30 2 * * *") fires once a day: on the spring-forward day, a time that does not exist fires at the moment the clocks jump, and on the fall-back day, the repeated hour fires only the first time. Any other cron fires on every instant whose wall clock matches: nothing in the skipped hour, both passes of the repeated hour. */
export function cronOccurrences(cron: string, fromMs: number, toMs: number, tz: string): number[] {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return [];
  const [min, hour, dom, mon, dow] = [field(f[0]!, 0, 59), field(f[1]!, 0, 23), field(f[2]!, 1, 31), field(f[3]!, 1, 12), field(f[4]!, 0, 7)];
  if (!min || !hour || !dom || !mon || !dow) return [];
  if (dow.has(7)) dow.add(0);
  const domRestricted = f[2] !== "*";
  const dowRestricted = f[4] !== "*";
  const once = min.size === 1 && hour.size === 1;
  const matches = (d: Date): boolean => {
    if (!min.has(d.getUTCMinutes()) || !hour.has(d.getUTCHours()) || !mon.has(d.getUTCMonth() + 1)) return false;
    const domOk = dom.has(d.getUTCDate());
    const dowOk = dow.has(d.getUTCDay());
    // cron: when both day fields are restricted, either one matching is enough; otherwise both must match (an unrestricted field always does).
    return domRestricted && dowRestricted ? domOk || dowOk : domOk && dowOk;
  };
  const start = Math.ceil(fromMs / MIN) * MIN;
  const end = Math.min(toMs, start + MAX_SPAN);
  const out: number[] = [];
  let off = 0;
  let lastWall = -1;
  for (let t = start; t < end; t += MIN) {
    if (t === start || t % (30 * MIN) === 0) {
      const next = offsetMs(t, tz);
      if (once && t !== start && next > off) {
        // Clocks jumped forward at t: a matching wall time inside the skipped hour fires now.
        for (let w = t + off; w < t + next; w += MIN) if (matches(new Date(w))) out.push(t);
      }
      off = next;
    }
    if (!matches(new Date(t + off))) continue;
    // Repeated hour on the fall-back day: a once-a-day cron fires the first pass only.
    if (once && t + off === lastWall) continue;
    lastWall = t + off;
    out.push(t);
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

export function hhmm(ms: number, tz: string): string {
  return new Date(ms).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
}

/** Short zone name for an IANA zone at a date: "PT" (generic) when known, else the short name ("UTC"). */
export function zoneLabel(tz: string, atMs: number): string {
  const name = (style: "shortGeneric" | "short"): string | undefined => {
    try {
      return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: style }).formatToParts(new Date(atMs)).find((p) => p.type === "timeZoneName")
        ?.value;
    } catch {
      return undefined;
    }
  };
  const generic = name("shortGeneric");
  if (generic && !/^(GMT|UTC)[+-]/.test(generic) && generic !== "GMT") return generic;
  return name("short") ?? tz;
}

/** "Thu 24 Dec". */
export function dayLabel(nowMs: number, tz: string): string {
  return new Date(nowMs).toLocaleDateString("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" });
}

export interface TimelineDot {
  key: string;
  at: number;
  status: Run["status"] | "scheduled";
  summary?: string;
}

/** The loops whose runs the Today timeline needs: enabled ones, one with a current run, or one that last ended today. */
export function loopsWithRunsToday(loops: readonly LoopItem[], day: Day): LoopItem[] {
  return loops.filter((l) => {
    const ended = l.loop.lastRun?.endedAt ? Date.parse(l.loop.lastRun.endedAt) : undefined;
    return l.loop.enabled || l.current !== undefined || (ended !== undefined && ended >= day.start && ended < day.end);
  });
}

/** One lane's dots in `day`: its runs started in it, plus the cron's future slots until the day ends (skipped when disabled or already covered by a run within 5 minutes). */
export function laneDots(loop: LoopItem, runs: readonly Run[], nowMs: number, day: Day, tz: string): TimelineDot[] {
  const { start, end } = day;
  const all = loop.current && !runs.some((r) => r.runId === loop.current!.runId) ? [loop.current, ...runs] : runs;
  const dots: TimelineDot[] = all
    .filter((r) => r.startedAt && Date.parse(r.startedAt) >= start && Date.parse(r.startedAt) < end)
    .map((r) => ({ key: `r${r.runId}`, at: Date.parse(r.startedAt!), status: r.status, ...(r.summary ? { summary: r.summary } : {}) }));
  if (loop.loop.enabled) {
    for (const t of cronOccurrences(loop.loop.repeat, Math.max(nowMs, start), end, tz)) {
      if (!dots.some((d) => Math.abs(d.at - t) < 5 * MIN)) dots.push({ key: `s${t}`, at: t, status: "scheduled" });
    }
  }
  // A key never repeats in a lane: a run with no id, or the same id twice, gets a counter.
  const seen = new Map<string, number>();
  for (const d of dots) {
    const n = seen.get(d.key) ?? 0;
    seen.set(d.key, n + 1);
    if (n > 0) d.key = `${d.key}~${n}`;
  }
  return dots.sort((a, b) => a.at - b.at);
}
