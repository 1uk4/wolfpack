import { STARTING_LIMITS } from "./limits.js";
import { type Finding, median, notProven, type Run, spread } from "./rule.js";

const RATIO = STARTING_LIMITS["growth: times as much at the larger size"];
const FLOOR = { ms: STARTING_LIMITS["growth: and more than this many ms"], bytes: STARTING_LIMITS["growth: and more than this many bytes"] };

function workOf(run: Run): Map<string, number> {
  const seen = new Set(run.records.filter((r) => r.src === "console" && r.name === "request").map((r) => r.trace));
  const found = new Map<string, number[]>();
  const counts = new Map<string, number>();
  const add = (key: string, value: number | undefined) => value !== undefined && found.set(key, [...(found.get(key) ?? []), value]);
  const tally = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const r of run.records) {
    if (r.src === "console" && r.name.startsWith("event.")) {
      add(`console apply ${r.name} ms`, r.ms);
      tally(`console apply ${r.name} count`);
    } else if (r.src === "wolf" && r.name === "submit") add("wolf submit ms", r.ms);
    else if (r.src === "hub" && r.name === "request" && r.trace && seen.has(r.trace) && r.tags?.route && !r.tags.route.endsWith("/stream")) {
      const key = `hub ${r.tags.stage ?? ""} ${r.tags.route}`;
      add(`${key} ms`, r.ms);
      add(`${key} bytes`, r.bytes);
      tally(`${key} calls`);
    }
  }
  return new Map([...[...found].map(([key, values]) => [key, median(values)] as const), ...counts]);
}

const floorOf = (key: string) => (key.endsWith(" ms") ? FLOOR.ms : key.endsWith(" bytes") ? FLOOR.bytes : 0);

export const growthName = "work per event does not grow with history";

export function growth(small: Run[], large: Run[]): Finding {
  const before = small.map(workOf);
  const after = large.map(workOf);
  const keys = [...new Set([...before, ...after].flatMap((work) => [...work.keys()]))].sort();
  const measured: string[] = [];
  const grown: string[] = [];
  const unclear: string[] = [];
  const skipped: string[] = [];
  const added: string[] = [];
  for (const key of keys) {
    if (![...before, ...after].every((work) => work.has(key))) {
      (after.every((work) => work.has(key)) ? added : skipped).push(key);
      continue;
    }
    const a = before.map((work) => work.get(key)!);
    const b = after.map((work) => work.get(key)!);
    measured.push(`${key}: smaller ${spread(a)}; larger ${spread(b)}`);
    if (median(b) <= median(a) * RATIO || median(b) - median(a) <= floorOf(key)) continue;
    (Math.min(...b) > Math.max(...a) ? grown : unclear).push(key);
  }
  const why = (label: string, list: string[]) => `${label}: ${list.join("; ")}`;
  if (skipped.length) measured.push(why("not in every run, so not compared", skipped));
  if (grown.length) return { result: "fail", measured, why: why(`more than ${RATIO} times as much at the larger size`, grown) };
  if (unclear.length) return notProven(why("higher at the larger size but the runs overlap", unclear), measured);
  if (added.length) return notProven(why("done in every run at the larger size but not at the smaller, so growth cannot be told", added), measured);
  if (keys.length === skipped.length) return notProven("no work was recorded in every run of both sizes", measured);
  return { result: "pass", measured };
}
