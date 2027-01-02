import { parseRecord, type RunHeader } from "../record.js";
import { growth, growthName } from "./growth.js";
import { rules } from "./index.js";
import { STARTING_LIMITS } from "./limits.js";
import { type Finding, named, notProven, recorded, type Run, spread, sum, type Verdict } from "./rule.js";

const NEEDED = STARTING_LIMITS["runs needed for a verdict"];

export function parseRun(text: string): Run {
  const [first, ...lines] = text.split("\n").filter(Boolean);
  const header = JSON.parse(first ?? "null") as RunHeader | null;
  if (header?.v !== 1 || !Array.isArray(header.conditions)) throw new Error("not a run file: no header on the first line");
  const records = lines.map((line, i) => {
    const record = parseRecord(JSON.parse(line));
    if (!record) throw new Error(`not a debug record on line ${i + 2}`);
    return record;
  });
  return { header, records: records.sort((a, b) => a.t - b.t) };
}

const sizeOf = (run: Run) => JSON.stringify(run.header.dataSize && Object.entries(run.header.dataSize).sort(([a], [b]) => a.localeCompare(b)));

function codeOf(run: Run): unknown {
  const { commit, dirty, tree } = run.header;
  if (commit && dirty === false) return commit;
  return commit && tree ? `${commit} ${tree}` : run;
}

const SAME: Record<string, (run: Run) => unknown> = {
  "build type": (run) => run.header.build,
  conditions: (run) => JSON.stringify([...run.header.conditions].sort()),
  "data size": sizeOf,
  commit: codeOf,
};

function refuse(runs: Run[], fields: string[]) {
  const differs = fields.filter((field) => new Set(runs.map(SAME[field]!)).size > 1);
  if (differs.length) throw new Error(`refused: runs differ in ${differs.join(", ")}`);
}

const loadOf = (h: RunHeader) => Math.max(h.load, h.loadEnd ?? 0);

function doubt(runs: Run[]): string | undefined {
  if (runs.length < NEEDED) return `${runs.length} run(s), ${NEEDED} needed`;
  if (runs.some((r) => !r.header.cpus)) return "a run does not say how many CPUs the host has, so its load cannot be judged";
  if (runs.some((r) => loadOf(r.header) >= r.header.cpus!))
    return `high load: ${runs.map((r) => `${loadOf(r.header).toFixed(1)} on ${r.header.cpus} CPUs`).join(", ")}`;
  if (runs.some((r) => r.records.some((x) => x.name === "recorder.dropped"))) return "the recorder dropped records";
}

function stopped(run: Run): string[] {
  const from = Math.min(...run.records.map((r) => r.t));
  const until = Math.max(...run.records.map((r) => r.t + (r.name.startsWith("window.") ? r.ms! : 0)));
  const work = run.records.filter((r) => r.name.startsWith("window.") || (r.src === "wolf" && r.name === "submit"));
  const loaded = Math.min(...(work.length ? work : named(run, "console", "recorder.cost")).map((r) => r.t));
  return [
    ...(recorded(run, "console", "recorder.cost", loaded, until) ? [] : ["console"]),
    ...(["wolf", "hub"] as const).filter((src) => !recorded(run, src, "loop.delay.max", from, until)),
  ];
}

function complete(found: Finding, runs: Run[]): Finding {
  if (found.result !== "pass") return found;
  const silent = [...new Set(runs.flatMap(stopped))];
  return silent.length ? notProven(`stopped recording partway in a run: ${silent.join(", ")}`, found.measured) : found;
}

function verdict(rule: string, runs: Run[], finding: () => Finding, judged = runs): Verdict {
  const found = complete(finding(), judged);
  const why = doubt(runs);
  const recorderMs = Object.fromEntries(
    (["console", "hub", "wolf"] as const).map((src) => [src, spread(runs.map((run) => sum(named(run, src, "recorder.cost").map((r) => r.ms!))))]),
  );
  const { build, conditions } = runs[0]!.header;
  return {
    rule,
    ...(why ? notProven(found.why ? `${why}; also: ${found.why}` : why, found.measured) : found),
    runs: runs.length,
    load: runs.map((r) => Math.round(loadOf(r.header) * 100) / 100),
    build,
    conditions,
    recorderMs,
  };
}

function ordered(a: Run[], b: Run[]): [Run[], Run[]] | undefined {
  const [x, y] = [a[0]!.header.dataSize, b[0]!.header.dataSize];
  if (!x || !y) return undefined;
  const keys = [...new Set([...Object.keys(x), ...Object.keys(y)])];
  if (keys.every((k) => (x[k] ?? 0) <= (y[k] ?? 0))) return [a, b];
  if (keys.every((k) => (x[k] ?? 0) >= (y[k] ?? 0))) return [b, a];
}

export function judgeRuns(runs: Run[]): { dataSize: RunHeader["dataSize"]; verdicts: Verdict[] }[] {
  if (!runs.length) throw new Error("no runs to judge");
  refuse(runs, ["build type", "conditions", "commit"]);
  const sizes = [...new Set(runs.map(sizeOf))].map((size) => runs.filter((run) => sizeOf(run) === size));
  const sets = sizes.map((set) => ({ dataSize: set[0]!.header.dataSize, verdicts: rules.map((rule) => verdict(rule.name, set, () => rule.judge(set))) }));
  const pair = sizes.length === 2 ? ordered(sizes[0]!, sizes[1]!) : undefined;
  const fewest = [...sizes].sort((a, b) => a.length - b.length)[0]!;
  const grown = verdict(
    growthName,
    pair ? (pair[0].length < pair[1].length ? pair[0] : pair[1]) : fewest,
    () => (pair ? growth(...pair) : notProven("needs runs at two recorded data sizes, one larger in every count")),
    pair?.flat(),
  );
  const load = (pair ? pair.flat() : runs).map((r) => loadOf(r.header));
  const high = pair && (doubt(pair[0]) ?? doubt(pair[1]));
  return [
    ...sets,
    { dataSize: null, verdicts: [{ ...grown, ...(high ? notProven(high, grown.measured) : {}), runs: pair ? pair.flat().length : runs.length, load }] },
  ];
}

export function compareRuns(before: Run[], after: Run[]) {
  if (!before.length || !after.length) throw new Error("refused: nothing to compare");
  if ([...before, ...after].some((run) => !run.header.dataSize)) throw new Error("refused: the data size of a run is unknown");
  refuse([...before, ...after], ["build type", "conditions", "data size"]);
  refuse(before, ["commit"]);
  refuse(after, ["commit"]);
  return { before: judgeRuns(before)[0]!, after: judgeRuns(after)[0]! };
}
