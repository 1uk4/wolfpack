/** The flake log: JSONL of sightings (written by `flake scan`) and attempts at a fix. Append only. */
import type { Failure } from "./parse.js";
import type { FlakePort } from "./port.js";

export interface Sighting extends Failure {
  type: "sighting";
  testId: string;
  runId: number;
  attempt: number;
  job: string;
  sha: string;
  branch: string;
  date: string;
  url: string;
  status: "confirmed" | "unconfirmed";
}

export interface Attempt {
  type: "attempt";
  testId: string;
  date: string;
  outcome: "fixed" | "failed" | "parked";
}

export const sightingKey = (s: Sighting): string => `${s.testId}:${s.runId}:${s.attempt}:${s.job}`;

const text = (v: unknown): v is string => typeof v === "string";

function isRecord(v: unknown): v is Sighting | Attempt {
  const r = v as Partial<Record<keyof Sighting | "outcome", unknown>> | null;
  if (!r || !text(r.testId) || !text(r.date)) return false;
  if (r.type === "attempt") return r.outcome === "fixed" || r.outcome === "failed" || r.outcome === "parked";
  return r.type === "sighting" && [r.file, r.name, r.project, r.error, r.job, r.sha, r.branch, r.url, r.status].every(text);
}

/** Sightings one per key (a later "confirmed" line wins) and every attempt. A corrupt line is skipped with a warning. */
export function readFlakeLog(port: FlakePort, path: string): { sightings: Map<string, Sighting>; attempts: Attempt[] } {
  const sightings = new Map<string, Sighting>();
  const attempts: Attempt[] = [];
  for (const [i, line] of port.readLog(path).split("\n").entries()) {
    if (!line.trim()) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      record = undefined;
    }
    if (!isRecord(record)) port.warn(`flake log: skipped corrupt line ${i + 1}`);
    else if (record.type === "attempt") attempts.push(record);
    else if (sightings.get(sightingKey(record))?.status !== "confirmed") sightings.set(sightingKey(record), record);
  }
  return { sightings, attempts };
}

/** One write for all new records; a partial last line is closed first so it cannot swallow them. */
export function appendSightings(port: FlakePort, path: string, records: Sighting[]): void {
  if (!records.length) return;
  const before = port.readLog(path);
  const lead = before && !before.endsWith("\n") ? "\n" : "";
  port.appendLog(path, lead + records.map((r) => `${JSON.stringify(r)}\n`).join(""));
}
