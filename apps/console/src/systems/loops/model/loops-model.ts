// Loops' pure model: the API shapes (owned by the engine; wiring the real API swaps only ../api), cron in words, countdowns, the status line and the filter.
import type { LoopListItem, LoopRun } from "@wolfpack/protocol";

/** A loop's own model pick. */
export type LoopModel = NonNullable<LoopListItem["loop"]["model"]>;

export type RunStatus = "running" | "waiting" | "ok" | "failed" | "skipped";

/** `model` is what the run used; `fallbackFrom` is the loop's pick that failed, only on a fallback. */
export interface Run extends Pick<LoopRun, "model" | "fallbackFrom"> {
  runId: string;
  threadId?: string;
  wolf: string;
  status: RunStatus;
  reason?: "busy" | "offline";
  startedAt?: string;
  endedAt?: string;
  dropsAt?: string;
  summary?: string;
}

export interface LoopItem {
  id: string;
  domain: string;
  /** The domain's Loops initiative this loop sits under (set for loops made in the console). */
  parentId?: string;
  title: string;
  /** The wolf the item is assigned to; absent when unassigned. */
  assignee?: string;
  /** Next run, ISO; absent when none is scheduled. */
  scheduledFor?: string;
  /** The loop's prompt (the item's ## Prompt section). */
  prompt?: string;
  durationMinutes: number;
  loop: {
    /** Cron expression. */
    repeat: string;
    whenBusy: "parallel" | "wait";
    ifOffline: "skip" | "retry";
    enabled: boolean;
    dropAfterMinutes?: number;
    /** Absent: the loop follows the wolf's default model. */
    model?: LoopModel;
    lastRun?: Run;
  };
  current?: Run;
  runs7d: { ok: number; failed: number; skipped: number };
}

export interface LoopFilter {
  domain: string | null;
  enabledOnly: boolean;
  search: string;
}

export { cronWords } from "../../../shared/cron-words";
const pad = (n: number) => String(n).padStart(2, "0");

/** "in 4m 05s", "in 3h 12m", "in 2d 4h"; "now" when due. */
export function countdown(targetMs: number, nowMs: number, opts: { seconds?: boolean } = {}): string {
  const s = Math.floor((targetMs - nowMs) / 1000);
  if (s <= 0) return "now";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${m}m`;
  return opts.seconds === false ? `in ${m}m` : `in ${m}m ${pad(s % 60)}s`;
}

/** The header pill: "2 running · 1 waiting · next: Inbox triage in 4m". Enabled loops only count as "next". */
export function statusLine(loops: readonly LoopItem[], nowMs: number): string {
  const running = loops.filter((l) => l.current?.status === "running").length;
  const waiting = loops.filter((l) => l.current?.status === "waiting").length;
  const parts: string[] = [];
  if (running) parts.push(`${running} running`);
  if (waiting) parts.push(`${waiting} waiting`);
  const next = loops
    .filter((l) => l.loop.enabled && l.scheduledFor !== undefined && Date.parse(l.scheduledFor) > nowMs)
    .sort((a, b) => Date.parse(a.scheduledFor!) - Date.parse(b.scheduledFor!))[0];
  if (next) parts.push(`next: ${next.title} ${countdown(Date.parse(next.scheduledFor!), nowMs, { seconds: false })}`);
  return parts.length ? parts.join(" · ") : "Nothing scheduled";
}

export function filterLoops(loops: readonly LoopItem[], f: LoopFilter): LoopItem[] {
  const q = f.search.trim().toLowerCase();
  return loops.filter(
    (l) =>
      (f.domain === null || l.domain === f.domain) &&
      (!f.enabledOnly || l.loop.enabled) &&
      (q === "" || l.title.toLowerCase().includes(q) || (l.assignee ?? "").toLowerCase().includes(q)),
  );
}

/** The local calendar day of an instant in `timeZone`, "2026-12-24": equal keys are the same day there. */
export function dayKey(ms: number, timeZone: string): string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** "Wed 08:00" or "Today 08:00" in `timeZone` (the owner's zone from GET /v1/loops). */
export function formatWhen(iso: string, nowMs: number, timeZone: string): string {
  const d = new Date(iso);
  const tz = { timeZone };
  const day = (x: Date) => dayKey(x.getTime(), timeZone);
  const time = d.toLocaleTimeString("en-GB", {
    ...tz,
    hour: "2-digit",
    minute: "2-digit",
  });
  if (day(d) === day(new Date(nowMs))) return `Today ${time}`;
  return `${d.toLocaleDateString("en-GB", { ...tz, weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

/** "3m 05s" for a finished run, "4m so far" while running, "—" for skipped, waiting or missing times. */
export function runDuration(r: Run, nowMs: number = Date.now()): string {
  if (r.status === "running") return r.startedAt ? `${Math.max(0, Math.round((nowMs - Date.parse(r.startedAt)) / 60000))}m so far` : "—";
  if (r.status === "skipped" || r.status === "waiting" || !r.startedAt || !r.endedAt) return "—";
  const s = Math.max(0, Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000));
  return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
}

export function runsText(r: LoopItem["runs7d"]): string {
  return [`${r.ok} ok`, `${r.failed} failed`, ...(r.skipped > 0 ? [`${r.skipped} skipped`] : [])].join(" · ");
}

/** The domain tabs: every distinct domain that has at least one loop, sorted. */
export function loopDomains(loops: readonly LoopItem[]): string[] {
  return [...new Set(loops.map((l) => l.domain))].sort();
}

/** Expanded history: the current running run on top, then the finished runs (never a duplicate). */
export function historyRuns(current: Run | undefined, finished: readonly Run[]): Run[] {
  return current?.status === "running" ? [current, ...finished.filter((r) => r.runId !== current.runId)] : [...finished];
}
