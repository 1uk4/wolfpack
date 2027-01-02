/** Markdown reports of one saved run, and of a baseline against a new run. */
import { checkText, proseOf, type TextCheck } from "./checks.js";
import type { EvalResult } from "./runner.js";

const check = (r: EvalResult): TextCheck => checkText(r.input, proseOf(r.output));
const action = (r: EvalResult) => (r.output as { action?: string } | undefined)?.action ?? "error";
const key = (r: EvalResult) => `${r.id}#${r.run}`;
const total = (rs: EvalResult[]) => rs.reduce((n, r) => n + r.costUsd, 0).toFixed(2);

function hits(rs: EvalResult[]): string[] {
  const rules = rs.filter((r) => r.prompt === "rules");
  if (!rules.length) return [];
  const missed = rules.filter((r) => action(r) !== r.expected);
  return [
    `Rules: ${rules.length - missed.length}/${rules.length} expected actions.`,
    ...missed.map((r) => `- miss ${key(r)}: expected ${r.expected}, got ${action(r)}`),
  ];
}

const list = (label: string, xs: string[]) => (xs.length ? [`  - ${label} not found (${xs.length}): ${xs.slice(0, 25).join(" | ")}`] : []);

export function reportRun(results: EvalResult[]): string {
  const prose = results.filter((r) => r.prompt !== "rules");
  return [
    `Cost: $${total(results)}. Every loss below is a candidate to look at, not proof.`,
    ...hits(results),
    ...prose.flatMap((r) => {
      if (r.error) return [`- ${r.id} (${r.prompt}): ERROR ${r.error}`];
      const c = check(r);
      return [
        `- ${r.id} (${r.prompt}): ${c.inputChars} -> ${c.outputChars} chars`,
        ...list("numbers", c.lostNumbers),
        ...list("paths", c.lostPaths),
        ...list("names", c.lostNames),
        ...c.lostDoubt.map((d) => `  - doubt "${d.phrase}" ${d.input} -> ${d.output}: ${d.sentence}`),
      ];
    }),
  ].join("\n");
}

const pct = (a: number, b: number) => (a ? `${b >= a ? "+" : ""}${(((b - a) / a) * 100).toFixed(1)}%` : "n/a");
const newly = (a: string[], b: string[]) => b.filter((x) => !a.includes(x));

/** Only what the new run loses that the baseline kept, plus the change in output length. */
export function compareRuns(base: EvalResult[], next: EvalResult[]): string {
  const before = new Map(base.map((r) => [key(r), r]));
  let a = 0;
  let b = 0;
  const lines = next.flatMap((n) => {
    const o = before.get(key(n));
    if (!o || n.prompt === "rules") return [];
    if (o.error || n.error) return [`- ${n.id}: not compared (a call failed)`];
    const x = check(o);
    const y = check(n);
    a += x.outputChars;
    b += y.outputChars;
    const doubt = y.lostDoubt.filter((d) => d.output < (x.lostDoubt.find((e) => e.phrase === d.phrase)?.output ?? d.input));
    return [
      `- ${n.id} (${n.prompt}): length ${pct(x.outputChars, y.outputChars)}`,
      ...list("numbers", newly(x.lostNumbers, y.lostNumbers)),
      ...list("paths", newly(x.lostPaths, y.lostPaths)),
      ...list("names", newly(x.lostNames, y.lostNames)),
      ...doubt.map((d) => `  - doubt "${d.phrase}" newly reduced: ${d.sentence}`),
    ];
  });
  return [`Output length overall: ${pct(a, b)}. Cost: $${total(base)} -> $${total(next)}.`, "Baseline:", ...hits(base), "New:", ...hits(next), ...lines].join(
    "\n",
  );
}
