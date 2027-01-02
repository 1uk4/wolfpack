import type { DebugRecord } from "../record.js";
import { judgeRuns, parseRun } from "../rules/judge.js";
import { STARTING_LIMITS } from "../rules/limits.js";
import type { Run, Verdict } from "../rules/rule.js";
import { timelines } from "../timeline.js";

const ROWS = 500;
const SOURCES = ["console", "hub", "wolf"] as const;

const round = (n: number) => Math.round(n * 10) / 10;
const unique = (values: unknown[]) => [...new Set(values.map(String))].join(", ");
const total = (records: DebugRecord[], key: "ms" | "bytes") => records.reduce((sum, r) => sum + (r[key] ?? 0), 0);

function summed(records: DebugRecord[], key: "ms" | "bytes", kind: DebugRecord["kind"]): string {
  const values = records.flatMap((r) => (r[key] === undefined ? [] : [r[key]]));
  if (!values.length) return "";
  const most = round(values.reduce((a, b) => Math.max(a, b), 0));
  if (kind === "sample") return `${round(values.reduce((a, b) => Math.min(a, b), Infinity))} to ${most}`;
  return `${round(total(records, key))} total, ${most} most`;
}

export const WORDS = [
  "console = the web page, hub = the server between the page and the wolves, wolf = the agent process.",
  "A rule is a check against a starting limit. Not proven means these runs cannot decide it: it is not a pass.",
];

function facts(runs: Run[]): [string, string][] {
  const headers = runs.map((r) => r.header);
  const sizes = headers.map((h) => (h.dataSize ? Object.entries(h.dataSize).map(([k, v]) => `${k} ${v}`) : ["not recorded"]).join(", "));
  const loads = headers.map((h) => `${h.load?.toFixed?.(2)}${h.loadEnd === undefined ? "" : ` to ${h.loadEnd.toFixed?.(2)}`}`);
  const cost = SOURCES.map((src) => {
    const ms = runs.map((run) =>
      round(
        total(
          run.records.filter((r) => r.src === src && r.name === "recorder.cost"),
          "ms",
        ),
      ),
    );
    const recorded = runs.some((run) => run.records.some((r) => r.src === src));
    return recorded ? `${src} ${ms.join(" / ")} ms` : `${src} not recorded`;
  });
  const lasted = runs.map((run) => `${round(((run.records.at(-1)?.t ?? 0) - (run.records[0]?.t ?? 0)) / 1000)} s`);
  return [
    ["Runs", String(runs.length)],
    ["Build", unique(headers.map((h) => h.build))],
    ["Commit", unique(headers.map((h) => `${h.commit ?? "unknown"}${h.dirty ? ` with uncommitted changes (tree ${h.tree ?? "not recorded"})` : ""}`))],
    ...(headers.some((h) => h.consoleExportCommit)
      ? [
          [
            "Console export built from",
            unique(headers.map((h) => `${h.consoleExportCommit ?? "not recorded"}${h.consoleExportDirty ? " with uncommitted changes" : ""}`)),
          ] as [string, string],
        ]
      : []),
    ["Data size", unique(sizes)],
    ["Load (1 minute), per run", `${loads.join(" / ")} on ${unique(headers.map((h) => h.cpus ?? "unknown"))} CPUs`],
    ["Records recorded over, per run", lasted.join(" / ")],
    ["Recorder's own cost, per run", cost.join("; ")],
  ];
}

function measurements(runs: Run[]) {
  const found = new Map<string, DebugRecord[]>();
  for (const r of runs.flatMap((run) => run.records)) {
    const key = `${r.src} ${r.kind} ${r.name}`;
    const group = found.get(key);
    if (group) group.push(r);
    else found.set(key, [r]);
  }
  return [...found]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, records]) => {
      const { src, kind, name } = records[0]!;
      return {
        src,
        kind,
        name,
        count: records.length,
        ms: summed(records, "ms", kind),
        bytes: summed(records, "bytes", kind),
      };
    });
}

function rows(run: Run) {
  const start = run.records[0]?.t ?? 0;
  return run.records.slice(0, ROWS).map(({ v: _, t, src, kind, name, ms, bytes, trace, ids, tags }) => ({
    at: String(round(t - start)),
    src,
    kind,
    name,
    ms: ms === undefined ? "" : String(round(ms)),
    bytes: bytes === undefined ? "" : String(bytes),
    more: Object.entries({ ...tags, ...ids, ...(trace ? { trace } : {}) })
      .map(([k, v]) => `${k}=${v}`)
      .join(" "),
  }));
}

export interface Report {
  refused?: string;
  facts: [string, string][];
  conditions: string[];
  verdicts: (Verdict & { size: string })[];
  limits: [string, number][];
  timelines: { run: string; messages: ReturnType<typeof timelines> }[];
  measurements: ReturnType<typeof measurements>;
  records: { run: string; total: number; rows: ReturnType<typeof rows> }[];
}

function judged(runs: Run[]): Pick<Report, "verdicts" | "refused"> {
  try {
    const sets = judgeRuns(runs);
    const sizes = sets.filter((set) => set.dataSize).length;
    return {
      verdicts: sets.flatMap((set) => {
        const size = sizes > 1 && set.dataSize ? JSON.stringify(set.dataSize) : "";
        return set.verdicts.map((verdict) => ({ ...verdict, size }));
      }),
    };
  } catch (e) {
    return { verdicts: [], refused: (e as Error).message };
  }
}

export function reportOf(texts: string[]): Report {
  const runs = texts.map(parseRun);
  const empty = { facts: [], conditions: [], verdicts: [], timelines: [], measurements: [], records: [] };
  const limits = Object.entries(STARTING_LIMITS);
  if (!runs.length) return { ...empty, limits };
  return {
    ...judged(runs),
    limits,
    facts: facts(runs),
    conditions: [...new Set(runs.flatMap((run) => run.header.conditions.map(String)))],
    timelines: runs.map((run) => ({ run: String(run.header.run), messages: timelines(run.records) })),
    measurements: measurements(runs),
    records: runs.map((run) => ({ run: String(run.header.run), total: run.records.length, rows: rows(run) })),
  };
}
