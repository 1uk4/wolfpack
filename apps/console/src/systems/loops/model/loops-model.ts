// Loops' pure model: the API shapes (owned by the engine; wiring the real API swaps only ../api), cron in words, countdowns, the status line and the filter.
export type RunStatus = "running" | "waiting" | "ok" | "failed" | "skipped";

export interface Run {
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
  title: string;
  assignee: string;
  /** Next run, ISO. */
  scheduledFor: string;
  durationMinutes: number;
  loop: {
    /** Cron expression. */
    repeat: string;
    whenBusy: "parallel" | "wait";
    ifOffline: "skip" | "retry";
    enabled: boolean;
    dropAfterMinutes?: number;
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

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n: number) => String(n).padStart(2, "0");
const isNum = (s: string) => /^\d+$/.test(s);

/** A 5-field cron in words ("Weekdays 08:00"). Shapes it does not know come back as the raw cron. */
export function cronWords(cron: string): string {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return cron;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === "*" && dow === "*") return `Every ${step[1]}m`;
  if (isNum(min) && dow === "*") {
    const hs = /^\*\/(\d+)$/.exec(hour);
    if (hour === "*") return min === "0" ? "Every hour" : cron;
    if (min !== "0" && (hs || /^\d+-\d+\/\d+$/.test(hour))) return cron;
    if (hs) return `Every ${hs[1]}h`;
    const range = /^(\d+)-(\d+)\/(\d+)$/.exec(hour);
    if (range) return `Every ${range[3]}h, ${pad(+range[1]!)}–${pad(+range[2]!)}`;
    if (isNum(hour)) return `Daily ${pad(+hour)}:${pad(+min)}`;
    return cron;
  }
  if (isNum(min) && isNum(hour)) {
    const at = `${pad(+hour)}:${pad(+min)}`;
    if (dow === "1-5") return `Weekdays ${at}`;
    if (isNum(dow) && +dow <= 7) return `${DAYS[+dow % 7]} ${at}`;
  }
  return cron;
}

/** "in 4m 05s", "in 3h 12m", "in 2d 4h"; "now" when due. */
export function countdown(targetMs: number, nowMs: number): string {
  const s = Math.floor((targetMs - nowMs) / 1000);
  if (s <= 0) return "now";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `in ${d}d ${h}h`;
  if (h > 0) return `in ${h}h ${m}m`;
  return `in ${m}m ${pad(s % 60)}s`;
}

/** The header pill: "2 running · 1 waiting · next: Inbox triage in 4m". Enabled loops only count as "next". */
export function statusLine(loops: readonly LoopItem[], nowMs: number): string {
  const running = loops.filter((l) => l.current?.status === "running").length;
  const waiting = loops.filter((l) => l.current?.status === "waiting").length;
  const parts: string[] = [];
  if (running) parts.push(`${running} running`);
  if (waiting) parts.push(`${waiting} waiting`);
  const next = loops
    .filter((l) => l.loop.enabled && Date.parse(l.scheduledFor) > nowMs)
    .sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor))[0];
  if (next) parts.push(`next: ${next.title} ${countdown(Date.parse(next.scheduledFor), nowMs).replace(/ \d+s$/, "")}`);
  return parts.length ? parts.join(" · ") : "Nothing scheduled";
}

export function filterLoops(loops: readonly LoopItem[], f: LoopFilter): LoopItem[] {
  const q = f.search.trim().toLowerCase();
  return loops.filter(
    (l) =>
      (f.domain === null || l.domain === f.domain) &&
      (!f.enabledOnly || l.loop.enabled) &&
      (q === "" || l.title.toLowerCase().includes(q) || l.assignee.toLowerCase().includes(q)),
  );
}

/** "Wed 08:00" or "Today 08:00" in `timeZone` (default: the browser's). The one place times are formatted. */
export function formatWhen(iso: string, nowMs: number, timeZone?: string): string {
  const d = new Date(iso);
  const tz = timeZone ? { timeZone } : {};
  const day = (x: Date) => x.toLocaleDateString("en-CA", tz);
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

/** The subscribed domains of a pack doc (GET /v1/pack `pack`): every domain of a non-retired wolf (its `roles` keys, or a `domains` list), plus a `subscriptions` list of {wolf, domain} when present. Sorted, unique. */
export function subscribedDomains(pack: Record<string, unknown> | undefined): string[] {
  const out = new Set<string>();
  const wolves = (pack?.wolves ?? {}) as Record<string, { status?: string; roles?: Record<string, unknown>; domains?: string[] }>;
  const retired = new Set(
    Object.entries(wolves)
      .filter(([, w]) => w?.status === "retired")
      .map(([n]) => n),
  );
  for (const [name, w] of Object.entries(wolves)) {
    if (!w || retired.has(name)) continue;
    for (const d of [...Object.keys(w.roles ?? {}), ...(Array.isArray(w.domains) ? w.domains : [])]) out.add(d);
  }
  const subs = Array.isArray(pack?.subscriptions) ? (pack.subscriptions as { wolf?: string; domain?: string }[]) : [];
  for (const s of subs) if (s.domain && !(s.wolf && retired.has(s.wolf))) out.add(s.domain);
  return [...out].sort();
}

/** Expanded history: the current running run on top, then the finished runs (never a duplicate). */
export function historyRuns(current: Run | undefined, finished: readonly Run[]): Run[] {
  return current?.status === "running" ? [current, ...finished.filter((r) => r.runId !== current.runId)] : [...finished];
}
