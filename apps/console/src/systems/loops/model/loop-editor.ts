// The loop editor's pure model: schedule presets <-> cron, validation, the plain-language summary and the settings chips.
import type { LoopItem, LoopModel } from "./loops-model";
import { cronWords } from "./loops-model";
import { cronOccurrences, validateCron } from "./loops-today";

export type Schedule =
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "minutes"; n: number }
  | { kind: "hours"; n: number; from?: number; to?: number }
  | { kind: "weekly"; days: number[]; time: string }
  | { kind: "custom"; cron: string };

/** What the editor edits: the loop block's owner-set fields plus the item's time cap. */
export interface LoopSettings {
  repeat: string;
  whenBusy: "parallel" | "wait";
  ifOffline: "skip" | "retry";
  dropAfterMinutes?: number;
  durationMinutes: number;
  /** The model picked for this loop; null or absent: the wolf's default. */
  model?: LoopModel | null;
}

export const DEFAULT_SETTINGS: LoopSettings = { repeat: "0 9 * * 1-5", whenBusy: "wait", ifOffline: "skip", durationMinutes: 15 };
export const CAP_RANGE = { min: 1, max: 240 };
export const DROP_RANGE = { min: 1, max: 1440 };
export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number) => String(n).padStart(2, "0");
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const splitTime = (t: string): [number, number] => {
  const m = TIME.exec(t);
  return m ? [+m[2]!, +m[1]!] : [0, 0];
};

const clamp = (n: number, lo: number, hi: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo);

export function scheduleToCron(s: Schedule): string {
  switch (s.kind) {
    case "daily": {
      const [m, h] = splitTime(s.time);
      return `${m} ${h} * * *`;
    }
    case "weekdays": {
      const [m, h] = splitTime(s.time);
      return `${m} ${h} * * 1-5`;
    }
    case "minutes":
      return `*/${clamp(s.n, 1, 59)} * * * *`;
    case "hours": {
      const n = clamp(s.n, 1, 23);
      if (s.from === undefined || s.to === undefined) return `0 */${n} * * *`;
      const from = clamp(s.from, 0, 23);
      return `0 ${from}-${Math.max(from, clamp(s.to, 0, 23))}/${n} * * *`;
    }
    case "weekly": {
      const [m, h] = splitTime(s.time);
      return `${m} ${h} * * ${[...new Set(s.days)].sort((a, b) => a - b).join(",")}`;
    }
    case "custom":
      return s.cron.trim();
  }
}

/** The preset a cron came from, or Custom when no preset writes exactly it. */
export function parseCron(cron: string): Schedule {
  const f = cron.trim().split(/\s+/);
  const custom: Schedule = { kind: "custom", cron: cron.trim() };
  if (f.length !== 5) return custom;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return custom;
  const num = /^\d+$/;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === "*" && dow === "*" && +step[1]! >= 1 && +step[1]! <= 59) return { kind: "minutes", n: +step[1]! };
  if (min === "0" && dow === "*") {
    const hs = /^\*\/(\d+)$/.exec(hour);
    if (hs && +hs[1]! >= 1 && +hs[1]! <= 23) return { kind: "hours", n: +hs[1]! };
    const r = /^(\d+)-(\d+)\/(\d+)$/.exec(hour);
    if (r && +r[1]! <= +r[2]! && +r[2]! <= 23 && +r[3]! >= 1) return { kind: "hours", n: +r[3]!, from: +r[1]!, to: +r[2]! };
  }
  if (num.test(min) && num.test(hour) && +min < 60 && +hour < 24) {
    const time = `${pad(+hour)}:${pad(+min)}`;
    if (dow === "*") return { kind: "daily", time };
    if (dow === "1-5") return { kind: "weekdays", time };
    if (/^[0-6](,[0-6])*$/.test(dow)) {
      const days = dow.split(",").map(Number);
      const sorted = [...new Set(days)].sort((a, b) => a - b);
      if (sorted.join(",") === dow) return { kind: "weekly", days: sorted, time };
    }
  }
  return custom;
}

export interface Problems {
  cron?: string;
  cap?: string;
  drop?: string;
}

export interface Validation {
  problems: Problems;
  valid: boolean;
  /** Differs from `original`; a brand-new loop (no original) always counts as changed. */
  changed: boolean;
}

export const sameModel = (a: LoopModel | null | undefined, b: LoopModel | null | undefined): boolean => a?.provider === b?.provider && a?.id === b?.id;

const sameSettings = (a: LoopSettings, b: LoopSettings) =>
  a.repeat.trim() === b.repeat.trim() &&
  a.whenBusy === b.whenBusy &&
  a.ifOffline === b.ifOffline &&
  a.dropAfterMinutes === b.dropAfterMinutes &&
  a.durationMinutes === b.durationMinutes &&
  sameModel(a.model, b.model);

export function validateSettings(s: LoopSettings, original?: LoopSettings): Validation {
  const problems: Problems = {};
  if (s.repeat.trim().split(/\s+/).length !== 5) problems.cron = "A cron has 5 fields: minute hour day month weekday";
  else if (!validateCron(s.repeat)) problems.cron = "Not a valid cron: check the ranges and steps";
  if (!Number.isInteger(s.durationMinutes) || s.durationMinutes < CAP_RANGE.min || s.durationMinutes > CAP_RANGE.max)
    problems.cap = `Time cap is ${CAP_RANGE.min}–${CAP_RANGE.max} minutes`;
  if (s.dropAfterMinutes !== undefined && (!Number.isInteger(s.dropAfterMinutes) || s.dropAfterMinutes < DROP_RANGE.min || s.dropAfterMinutes > DROP_RANGE.max))
    problems.drop = `Drop after is ${DROP_RANGE.min}–${DROP_RANGE.max} minutes`;
  return { problems, valid: Object.keys(problems).length === 0, changed: !original || !sameSettings(s, original) };
}

/** "weekdays at 08:00", "every 2 hours between 07 and 19"; the raw cron for shapes no preset writes. */
export function schedulePhrase(cron: string): string {
  const s = parseCron(cron);
  switch (s.kind) {
    case "daily":
      return `every day at ${s.time}`;
    case "weekdays":
      return `weekdays at ${s.time}`;
    case "minutes":
      return s.n === 1 ? "every minute" : `every ${s.n} minutes`;
    case "hours": {
      const every = s.n === 1 ? "every hour" : `every ${s.n} hours`;
      return s.from !== undefined && s.to !== undefined ? `${every} between ${pad(s.from)}:00 and ${pad(s.to)}:00` : every;
    }
    case "weekly":
      return `${s.days.map((d) => DAY_NAMES[d]).join(", ")} at ${s.time}`;
    case "custom":
      return `on cron ${s.cron}`;
  }
}

/** One plain sentence for all the settings: "Runs weekdays at 08:00 on atlas; if atlas is busy it waits, if it is offline it skips the run, and it drops the run after 30 min." */
export function describeLoop(s: LoopSettings, wolf?: string): string {
  const who = wolf || "the wolf";
  const busy = s.whenBusy === "wait" ? "it waits" : "it runs in parallel";
  const off = s.ifOffline === "skip" ? "it skips the run" : "it retries";
  const drop = s.dropAfterMinutes !== undefined ? `, and it drops the run after ${s.dropAfterMinutes} min` : "";
  return `Runs ${schedulePhrase(s.repeat)}${wolf ? ` on ${wolf}` : ""}; if ${who} is busy ${busy}, if ${who} is offline ${off}${drop}. Each run stops after ${s.durationMinutes} min.`;
}

/** The chips of the detail panel, in order. `modelName` is the readable name of the loop's pick. */
export function loopChips(l: LoopItem, modelName?: string): string[] {
  return [
    cronWords(l.loop.repeat),
    ...(l.assignee ? [l.assignee] : []),
    l.domain,
    ...(l.loop.model ? [`Model: ${modelName ?? l.loop.model.id}`] : []),
    `${l.durationMinutes} min cap`,
    l.loop.whenBusy === "wait" ? "waits if busy" : "runs in parallel",
    l.loop.ifOffline === "skip" ? "skips if offline" : "retries if offline",
    ...(l.loop.dropAfterMinutes !== undefined ? [`drops after ${l.loop.dropAfterMinutes} min`] : []),
  ];
}

export const settingsOf = (l: LoopItem): LoopSettings => ({
  repeat: l.loop.repeat,
  whenBusy: l.loop.whenBusy,
  ifOffline: l.loop.ifOffline,
  ...(l.loop.dropAfterMinutes !== undefined ? { dropAfterMinutes: l.loop.dropAfterMinutes } : {}),
  durationMinutes: l.durationMinutes,
  ...(l.loop.model ? { model: l.loop.model } : {}),
});

/** "Thu 08:00, Fri 08:00, Mon 08:00": the next `count` runs in `tz`; "" when none. */
export function nextRunsPreview(cron: string, nowMs: number, tz: string, count = 3): string {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return cronOccurrences(cron, nowMs, nowMs + 8 * 86_400_000, tz)
    .slice(0, count)
    .map((t) => fmt.format(new Date(t)).replace(",", ""))
    .join(", ");
}
