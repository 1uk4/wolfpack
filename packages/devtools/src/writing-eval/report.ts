/** Markdown reports of one saved run, and of a baseline against a new run. Nothing here says a run passed: a person decides. */
import { parseWorkCompactOutput, parseWorkDistillOutput, parseWorkLogOutput, parseWorkTidyOutput } from "@wolfpack/engine";
import { checkText, proseOf, type TextCheck } from "./checks.js";
import type { EvalResult, RunFile } from "./runner.js";

const PARSERS: Record<string, (text: string) => Array<{ text: string }>> = {
  workLog: parseWorkLogOutput,
  workDistill: (t) => parseWorkDistillOutput(t).map((l) => ({ ...l, text: l.text.slice(0, 240) })),
  workCompact: parseWorkCompactOutput,
  workTidy: parseWorkTidyOutput,
};

function kept(r: EvalResult): { output: unknown; dropped: number } {
  const parser = PARSERS[r.prompt];
  if (!parser) return { output: r.output, dropped: 0 };
  const raw = (r.output as { lines?: Array<{ text?: string }> } | undefined)?.lines ?? [];
  const lines = parser(JSON.stringify({ lines: raw }));
  const cut = r.prompt === "workDistill" ? raw.filter((l) => (l.text?.length ?? 0) > 240).length : 0;
  return { output: { lines }, dropped: raw.length - lines.length + cut };
}

const check = (r: EvalResult): TextCheck & { dropped: number } => {
  const k = kept(r);
  return { ...checkText(r.content, proseOf(k.output)), dropped: k.dropped };
};
const checkExisting = (r: EvalResult): TextCheck | undefined => (r.existing ? checkText(r.existing, proseOf(r.output)) : undefined);
const action = (r: EvalResult) => (r.output as { action?: string } | undefined)?.action ?? "error";
const total = (rs: EvalResult[]) => rs.reduce((n, r) => n + r.costUsd, 0).toFixed(2);

function hits(rs: EvalResult[]): string[] {
  const rules = rs.filter((r) => r.prompt === "rules");
  if (!rules.length) return [];
  const missed = rules.filter((r) => action(r) !== r.expected);
  return [
    `Rules: ${rules.length - missed.length}/${rules.length} expected actions.`,
    ...missed.map((r) => `- miss ${r.id}#${r.run}: expected ${r.expected}, got ${action(r)}`),
  ];
}

const list = (label: string, xs: string[]) => (xs.length ? [`  - ${label} not found (${xs.length}): ${xs.slice(0, 25).join(" | ")}`] : []);
const doubts = (label: string, c: TextCheck["lostDoubt"]) =>
  c.map((d) => `  - ${label} (${d.phrases.join(", ")}): "${d.sentence}" -> ${d.now ? `"${d.now}"` : "claim not found"}`);
const losses = (c: TextCheck, prefix = "") => [
  ...list(`${prefix}numbers`, c.lostNumbers),
  ...list(`${prefix}paths`, c.lostPaths),
  ...list(`${prefix}names`, c.lostNames),
  ...doubts(`${prefix}doubt lost`, c.lostDoubt),
];
const skippedLines = (label: string, run: RunFile) =>
  run.skipped.length ? [`${label}INCOMPLETE, not run (${run.skipped.length}): ${run.skipped.join(", ")}`] : [];

export function reportRun(run: RunFile): string {
  const { results } = run;
  return [
    `Cost: $${total(results)}. Every loss below is a candidate to look at, not proof.`,
    ...skippedLines("", run),
    ...hits(results),
    ...results
      .filter((r) => r.prompt !== "rules")
      .flatMap((r) => {
        if (r.error) return [`- ${r.id}#${r.run} (${r.prompt}): ERROR ${r.error}`];
        const c = check(r);
        const old = checkExisting(r);
        return [
          `- ${r.id}#${r.run} (${r.prompt}): ${c.inputChars} -> ${c.outputChars} chars`,
          ...(c.dropped ? [`  - production would drop or cut ${c.dropped} line(s)`] : []),
          ...losses(c),
          ...(old ? losses(old, "existing entry: ") : []),
        ];
      }),
  ].join("\n");
}

const pct = (a: number, b: number) => (a ? `${b >= a ? "+" : ""}${(((b - a) / a) * 100).toFixed(1)}%` : "n/a");
const mean = (xs: number[]) => xs.reduce((n, x) => n + x, 0) / Math.max(1, xs.length);

function union(rs: EvalResult[]) {
  const checks = rs.map(check);
  const old = rs.flatMap((r) => checkExisting(r) ?? []);
  const merge = (cs: TextCheck[]) => ({
    inputChars: 0,
    outputChars: 0,
    lostNumbers: [...new Set(cs.flatMap((c) => c.lostNumbers))],
    lostPaths: [...new Set(cs.flatMap((c) => c.lostPaths))],
    lostNames: [...new Set(cs.flatMap((c) => c.lostNames))],
    lostDoubt: [...new Map(cs.flatMap((c) => c.lostDoubt).map((d) => [d.sentence, d])).values()],
  });
  return { own: merge(checks), existing: merge(old), lengths: checks.map((c) => c.outputChars), dropped: mean(checks.map((c) => c.dropped)) };
}

function newly(a: TextCheck, b: TextCheck): TextCheck {
  const not = (x: string[], y: string[]) => y.filter((v) => !x.includes(v));
  return {
    ...b,
    lostNumbers: not(a.lostNumbers, b.lostNumbers),
    lostPaths: not(a.lostPaths, b.lostPaths),
    lostNames: not(a.lostNames, b.lostNames),
    lostDoubt: b.lostDoubt.filter((d) => !a.lostDoubt.some((e) => e.sentence === d.sentence)),
  };
}

export function compareRuns(base: RunFile, next: RunFile): string {
  const group = (run: RunFile) => {
    const byId = new Map<string, EvalResult[]>();
    for (const r of run.results) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
    return byId;
  };
  const before = group(base);
  const after = group(next);
  const missing: string[] = [];
  let a = 0;
  let b = 0;
  let compared = 0;
  const lines = [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const o = before.get(id);
    const n = after.get(id);
    if (!o || !n) {
      missing.push(`${id} (not in the ${o ? "new" : "baseline"} run)`);
      return [];
    }
    if (new Set([...o, ...n].map((r) => r.inputHash)).size > 1) return [`- ${id}: NOT COMPARED, the input changed between the runs`];
    if (new Set([...o, ...n].map((r) => r.model)).size > 1) return [`- ${id}: NOT COMPARED, the model differs between the runs`];
    const okO = o.filter((r) => !r.error);
    const okN = n.filter((r) => !r.error);
    if (!okO.length || !okN.length) return [`- ${id}: NOT COMPARED, every run failed on one side`];
    compared++;
    const failed = o.length + n.length - okO.length - okN.length;
    const head = `- ${id} (${o[0]!.prompt}), runs ${okO.length} -> ${okN.length}${failed ? `, ${failed} failed` : ""}`;
    if (o[0]!.prompt === "rules") return [];
    const x = union(okO);
    const y = union(okN);
    a += mean(x.lengths);
    b += mean(y.lengths);
    return [
      `${head}: length ${pct(mean(x.lengths), mean(y.lengths))} (baseline runs: ${x.lengths.join("/")}, new: ${y.lengths.join("/")})`,
      ...(y.dropped > x.dropped ? [`  - production would drop or cut more lines: ${x.dropped} -> ${y.dropped} a run`] : []),
      ...losses(newly(x.own, y.own), "newly "),
      ...losses(newly(x.existing, y.existing), "existing entry, newly "),
    ];
  });
  return [
    `Cases compared: ${compared}. Output length overall: ${pct(a, b)}. Cost: $${total(base.results)} -> $${total(next.results)}.`,
    ...(missing.length ? [`INCOMPLETE, missing: ${missing.join(", ")}`] : []),
    ...skippedLines("Baseline ", base),
    ...skippedLines("New ", next),
    "Baseline:",
    ...hits(base.results),
    "New:",
    ...hits(next.results),
    ...lines,
  ].join("\n");
}
