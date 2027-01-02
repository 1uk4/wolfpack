import type { DebugRecord, RunHeader } from "../record.js";
import { STARTING_LIMITS } from "./limits.js";

export interface Run {
  header: RunHeader;
  records: DebugRecord[];
}
export interface Finding {
  result: "pass" | "fail" | "not proven";
  measured: string[];
  why?: string;
}
export interface Verdict extends Finding {
  rule: string;
  runs: number;
  load: number[];
  build: string;
  conditions: string[];
  recorderMs: Record<string, string>;
}
export interface Rule {
  name: string;
  judge: (runs: Run[]) => Finding;
}

const round = (n: number) => Math.round(n * 100) / 100;
export const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
};
export const spread = (values: number[]) => `median ${round(median(values))}, ${round(Math.min(...values))} to ${round(Math.max(...values))}`;
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const named = (run: Run, src: DebugRecord["src"], name: string) => run.records.filter((r) => r.src === src && r.name === name);

const SILENCE = STARTING_LIMITS["recording: longest gap between samples beyond recorded blocks, ms"];

export function recorded(run: Run, src: DebugRecord["src"], sample: string, from: number, until: number): boolean {
  const samples = named(run, src, sample).filter((r) => r.t >= from && r.t <= until);
  const blocks = run.records.filter((r) => r.src === src && (r.name === "long-task" || r.name === "loop.delay.max"));
  if (!samples.length) return false;
  const edges = [from, ...samples.map((r) => r.t).sort((a, b) => a - b), until];
  return edges.slice(1).every((end, i) => end - edges[i]! - sum(blocks.filter((b) => b.t > edges[i]! && b.t <= end).map((b) => b.ms!)) <= SILENCE);
}

export const notProven = (why: string, measured: string[] = []): Finding => ({ result: "not proven", why, measured });

export interface Limit {
  label: string;
  limit: number;
  values: (number | undefined)[];
}

export function within(limits: Limit[]): Finding {
  const measured: string[] = [];
  const over: string[] = [];
  const unclear: string[] = [];
  const missing: string[] = [];
  for (const { label, limit, values } of limits) {
    if (values.some((v) => v === undefined)) {
      missing.push(label);
      continue;
    }
    const all = values as number[];
    measured.push(`${label}: ${spread(all)} (limit ${limit})`);
    if (median(all) > limit) over.push(label);
    else if (Math.max(...all) > limit) unclear.push(label);
  }
  if (over.length) return { result: "fail", measured, why: `over the limit: ${over.join("; ")}` };
  if (missing.length) return notProven(`not recorded in every run: ${missing.join("; ")}`, measured);
  if (unclear.length) return notProven(`over the limit in some runs only: ${unclear.join("; ")}`, measured);
  return { result: "pass", measured };
}
