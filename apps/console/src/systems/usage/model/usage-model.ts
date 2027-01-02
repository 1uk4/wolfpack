// Pure shaping of /v1/usage/stats and /v1/limits answers into what the page draws. Days are UTC, as the hub counts them.
import type { UsageStats } from "@wolfpack/client";
import type { LimitEntry, ThreadColor } from "@wolfpack/protocol";

type Group = UsageStats["groups"][number];
export type Period = "week" | "month" | "all";

const DAY = 864e5;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Everything spent or estimated; `apiUsd` alone is what was paid per call (a flat plan fee is in neither). */
export const valueOf = (g: { apiUsd: number; notionalUsd: number; otherUsd: number }) => g.apiUsd + g.notionalUsd + g.otherUsd;
const sum = <T>(list: readonly T[], f: (x: T) => number) => list.reduce((a, x) => a + f(x), 0);

export const usd = (v: number) => (v > 0 && v < 1 ? "<$1" : `$${Math.round(v).toLocaleString("en-US")}`);
export const count = (n: number) => n.toLocaleString("en-US");
const one = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export function tokenText(n: number): string {
  const v = Math.round(n);
  if (v >= 999.95e6) return `${one(v / 1e9)}B`;
  if (v >= 999_950) return `${one(v / 1e6)}M`;
  return v >= 1e3 ? `${one(v / 1e3)}k` : String(v);
}
export const tokensOf = (g: Group) => g.input + g.output + g.cacheRead + g.cacheWrite;

export type Unit = "cost" | "tokens";
export const MEASURES = {
  cost: { unit: "cost", noun: "Value", of: valueOf, text: usd },
  tokens: { unit: "tokens", noun: "Tokens", of: tokensOf, text: tokenText },
} as const;
export type Measure = (typeof MEASURES)[Unit];
type Of = Measure["of"];

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const weekday = (t: number) => (new Date(t).getUTCDay() + 6) % 7;
const monday = (t: number) => t - weekday(t) * DAY;
const shortDay = (t: number) => `${new Date(t).getUTCDate()} ${MONTHS[new Date(t).getUTCMonth()]}`;
const dayName = (t: number) => `${WEEKDAYS[weekday(t)]} ${shortDay(t)}`;
export const monthName = (now: Date) => now.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });

const today = (now: Date) => at(iso(now.getTime()));
const firstDay = (days: readonly Group[], now: Date) => days.reduce((min, d) => Math.min(min, at(d.key)), today(now));
const byDay = (days: readonly Group[], of: Of) => new Map(days.map((d) => [d.key, of(d)]));

export function sinceOf(period: Period, now: Date): string | undefined {
  if (period === "all") return undefined;
  return iso(period === "week" ? monday(today(now)) : at(`${iso(now.getTime()).slice(0, 8)}01`));
}

function inRange(period: Period, days: readonly Group[], now: Date) {
  const since = sinceOf(period, now);
  const start = since ? at(since) : firstDay(days, now);
  const end = today(now);
  return { since, start, end, inside: days.filter((d) => at(d.key) >= start && at(d.key) <= end) };
}

export function rangeOf(period: Period, days: readonly Group[], now: Date, of: Of = valueOf) {
  const { since, start, end, inside } = inRange(period, days, now);
  const sameMonth = new Date(start).getUTCMonth() === new Date(end).getUTCMonth() && end - start < 32 * DAY;
  const from = sameMonth ? String(new Date(start).getUTCDate()) : shortDay(start);
  return {
    since,
    when: start === end ? shortDay(end) : `${from}${sameMonth ? "–" : " – "}${shortDay(end)}`,
    value: sum(inside, of),
    paid: sum(inside, (d) => d.apiUsd),
    unpriced: sum(inside, (d) => d.unpriced),
  };
}

const KINDS = [
  ["input", "Input"],
  ["output", "Output"],
  ["cacheRead", "Cache read"],
  ["cacheWrite", "Cache write"],
] as const;

export function tokenSplit(period: Period, days: readonly Group[], now: Date) {
  const { inside } = inRange(period, days, now);
  return KINDS.map(([id, label]) => ({ id, label, value: sum(inside, (d) => d[id]) }));
}

/** Monday to Sunday of this week: `value` is null for a day still to come, `ghost` is the same weekday last week. */
export function weekDays(days: readonly Group[], now: Date, of: Of = valueOf) {
  const values = byDay(days, of);
  return WEEKDAYS.map((short, i) => {
    const t = monday(today(now)) + i * DAY;
    return { label: dayName(t), short, value: t > today(now) ? null : (values.get(iso(t)) ?? 0), ghost: values.get(iso(t - 7 * DAY)) ?? 0 };
  });
}

export function monthDays(days: readonly Group[], now: Date, of: Of = valueOf) {
  const values = byDay(days, of);
  const first = at(sinceOf("month", now)!);
  return {
    offset: weekday(first),
    days: Array.from({ length: now.getUTCDate() }, (_, i) => ({ label: dayName(first + i * DAY), value: values.get(iso(first + i * DAY)) ?? 0 })),
  };
}

export function allWeeks(days: readonly Group[], now: Date, of: Of = valueOf) {
  const end = today(now);
  const weeks: { label: string; short: string; value: number; days: number }[] = [];
  for (let t = monday(firstDay(days, now)); t <= end; t += 7 * DAY) {
    const length = Math.min(7, (end - t) / DAY + 1);
    const value = sum(
      days.filter((d) => at(d.key) >= t && at(d.key) < t + 7 * DAY),
      of,
    );
    weeks.push({ label: `Week ${shortDay(t)}${length < 7 ? ` · ${length} ${length === 1 ? "day" : "days"}` : ""}`, short: shortDay(t), value, days: length });
  }
  return weeks;
}

const MEMORY_STEPS = new Set(["observe", "consolidate", "distill", "graduation", "tidy", "curate"]);
const THREADS = [
  { id: "main", label: "Main threads" },
  { id: "sub", label: "Sub-agents" },
  { id: "memory", label: "Memory" },
  { id: "other", label: "Other" },
] as const;
const threadOf = (step: string) => (step === "chat" ? "main" : step === "subagent" ? "sub" : MEMORY_STEPS.has(step) ? "memory" : "other");

export function threadGroups(steps: readonly Group[], of: Of = valueOf) {
  const total = sum(steps, of);
  return THREADS.map(({ id, label }) => {
    const value = sum(
      steps.filter((s) => threadOf(s.key) === id),
      of,
    );
    return { id, label, value, share: total > 0 ? value / total : 0 };
  }).filter((t) => t.id !== "other" || t.value > 0);
}

const biggest = (groups: readonly Group[], of: Of) => [...groups].sort((a, b) => of(b) - of(a) || a.key.localeCompare(b.key));
const nameOf = (key: string) => (key === "(none)" ? "Unknown" : key);

/** The four biggest wolves; two or more beyond them become Others. */
export function wolfRows(wolves: readonly Group[], of: Of = valueOf) {
  const sorted = biggest(wolves, of);
  const shown = sorted.length > 5 ? sorted.slice(0, 4) : sorted;
  const byCost = biggest(shown, valueOf);
  const rows = shown.map((w) => ({ key: w.key, name: nameOf(w.key), value: of(w), costRank: byCost.indexOf(w), others: false }));
  if (sorted.length > shown.length) rows.push({ key: "", name: "Others", value: sum(sorted.slice(4), of), costRank: shown.length, others: true });
  return rows;
}

const SPARE_COLORS: readonly ThreadColor[] = ["green", "purple", "orange", "cyan", "pink", "red", "blue", "yellow"];
/** One colour per wolf in a chart: a repeat takes a spare no wolf there has. */
export function distinctColors(own: readonly ThreadColor[], rank: readonly number[] = []): ThreadColor[] {
  const taken = new Set(own);
  const seen = new Set<ThreadColor>();
  const picked = [...own];
  for (const i of [...own.keys()].sort((a, b) => (rank[a] ?? a) - (rank[b] ?? b))) {
    const key = own[i]!;
    const color = seen.has(key) ? (SPARE_COLORS.find((c) => !taken.has(c)) ?? key) : key;
    seen.add(color);
    taken.add(color);
    picked[i] = color;
  }
  return picked;
}

/** Top five projects, the rest as Other, work outside any project as No project. `scale` is the full width of a bar. */
export function projectRows(groups: readonly Group[], of: Of = valueOf) {
  const named = biggest(
    groups.filter((g) => g.key !== "(none)"),
    of,
  );
  let untitled = 0;
  const rows: { key: string; name: string; value: number; kind: "project" | "rest" }[] = named.slice(0, 5).map((g) => {
    const name = g.title?.trim() || (++untitled === 1 ? "Untitled project" : `Untitled project ${untitled}`);
    return { key: g.key, name, value: of(g), kind: "project" };
  });
  const scale = (rows[0]?.value ?? 0) * 1.25;
  if (named.length > 5) rows.push({ key: "other", name: "Other", value: sum(named.slice(5), of), kind: "rest" });
  const none = groups.find((g) => g.key === "(none)");
  if (none) rows.push({ key: "(none)", name: "No project", value: of(none), kind: "rest" });
  return { rows, scale };
}

const MODEL_ROWS = 9;
export function modelRows(models: readonly Group[], of: Of = valueOf) {
  const sorted = biggest(models, of);
  const rows = sorted.slice(0, MODEL_ROWS).map((g) => ({ name: nameOf(g.key).replace(/^claude-/, ""), calls: g.calls, value: of(g) }));
  const rest = sorted.slice(MODEL_ROWS);
  if (rest.length > 0) rows.push({ name: "Other", calls: sum(rest, (g) => g.calls), value: sum(rest, of) });
  return rows;
}

export type LimitState = "ok" | "warn" | "crit" | "na";
export function stateOf(used: number | null, justReset?: boolean): { id: LimitState; word: string } {
  if (used === null) return { id: "na", word: justReset ? "Just reset" : "Not available" };
  if (used >= 90) return { id: "crit", word: "Critical" };
  return used >= 75 ? { id: "warn", word: "High" } : { id: "ok", word: "OK" };
}

/** How far through its window a limit is; null unless both ends are known. */
function passedOf(startsAt: string | null, resetsAt: string | null, now: Date): number | null {
  if (!startsAt || !resetsAt) return null;
  const from = Date.parse(startsAt);
  const to = Date.parse(resetsAt);
  return to > from ? Math.min(100, Math.max(0, ((now.getTime() - from) / (to - from)) * 100)) : null;
}

export function limitProviders(entries: readonly LimitEntry[], now: Date) {
  const seen = new Map<string, number>();
  const list = entries.map((e) => {
    const n = (seen.get(e.providerLabel) ?? 0) + 1;
    seen.set(e.providerLabel, n);
    const limits = (e.status === "ok" ? e.limits : [])
      .map((l) => ({
        id: l.id,
        label: l.label,
        used: l.usedPercent,
        passed: passedOf(l.startsAt, l.resetsAt, now),
        resetsAt: l.resetsAt,
        justReset: l.justReset === true,
      }))
      .sort((a, b) => (b.used ?? -1) - (a.used ?? -1));
    const name = n > 1 ? `${e.providerLabel} ${n}` : e.providerLabel;
    return { key: e.key, name, plan: e.plan, readAt: e.readAt, unavailable: limits.length === 0, limits };
  });
  return list.sort((a, b) => (b.limits[0]?.used ?? -1) - (a.limits[0]?.used ?? -1));
}
export type LimitProvider = ReturnType<typeof limitProviders>[number];
export type Limit = LimitProvider["limits"][number];

/** "Fri 4 PM" and "2d 8h"; beyond a week the date. Null once the reset has passed. `timeZone` defaults to the browser's. */
export function resetText(resetsAt: string | null, now: Date, timeZone?: string): { at: string; left: string } | null {
  const to = resetsAt ? Date.parse(resetsAt) : NaN;
  const ms = to - now.getTime();
  if (!(ms > 0)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).formatToParts(to);
  const p = (type: Intl.DateTimeFormatPartTypes) => parts.find((x) => x.type === type)?.value ?? "";
  const clock = `${p("hour")}${p("minute") === "00" ? "" : `:${p("minute")}`} ${p("dayPeriod")}`;
  const hours = Math.floor(ms / 36e5);
  const left = hours >= 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours >= 1 ? `${hours}h` : `${Math.max(1, Math.floor(ms / 6e4))}m`;
  return { at: ms < 7 * DAY ? `${p("weekday")} ${clock}` : `${p("day")} ${p("month")}`, left };
}

export const readText = (readAt: string) =>
  new Date(readAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short" });
