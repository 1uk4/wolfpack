import { readFile, mkdir, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendArchive, withPoolLock as withPoolFileLock, writeFileAtomic, observationIds, type ArchiveItem, type ArchiveOutcome } from "../index.js";

/** Observation stored in pool JSONL */
export interface PoolObservation {
  timestamp: string;
  content: string;
  recordedAt: string;
  domain?: string;
  /** The conversation (thread) it was observed in. Absent on older lines; never part of the observation id. */
  thread?: string;
  /** Task bound when this was observed: it feeds that item's Record, not the den. */
  work?: string;
  /** The bound task's parent feature. */
  feature?: string;
  /** Bound ids of a general observation that went to the den untagged. Trace only; nothing routes on it. */
  origin?: { work?: string; feature?: string };
  /** The focus stamped when it was observed (F9c). Missing: unfocused, it files to the inbox. */
  focus?: { workspace: string; itemId?: string; featureId?: string };
}

/** Event callbacks are observers: they never break consolidation. */
export function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    /* ignore */
  }
}

/** Parse one pool line leniently: torn writes leave NUL bytes, so strip them first. Null when still unparseable. */
function parsePoolLine(line: string): { clean: string; obs: PoolObservation | null } {
  const clean = line.replace(/\u0000/g, "").trim();
  try {
    const o = JSON.parse(clean) as PoolObservation;
    return { clean, obs: o && typeof o.content === "string" ? o : null };
  } catch {
    return { clean, obs: null };
  }
}

/**
 * Read observations from the pool file. A damaged line is skipped (one warning via `onWarn`), never fatal.
 */
export async function readPool(wolfDen: string, onWarn?: (msg: string) => void): Promise<PoolObservation[]> {
  const poolFile = join(wolfDen, ".memory", "pool", "observations.jsonl");
  if (!existsSync(poolFile)) return [];

  let content: string;
  try {
    content = await readFile(poolFile, "utf-8");
  } catch {
    return [];
  }
  const out: PoolObservation[] = [];
  const bad: number[] = [];
  const segments = content.split("\n");
  const partialTail = !content.endsWith("\n") ? segments.length - 1 : -1; // maybe a half-written append: not damage
  segments.forEach((line, i) => {
    const { clean, obs } = parsePoolLine(line);
    if (!clean) return;
    if (obs) out.push(obs);
    else if (i !== partialTail) bad.push(i + 1);
  });
  if (bad.length > 0)
    onWarn?.(
      `Skipped ${bad.length} unreadable pool line(s) (line ${bad.join(", ")}); they are quarantined to corrupt.jsonl when the pool is next settled under the pool lock`,
    );
  return out;
}

/**
 * Get pool stats without reading all content.
 */
export async function getPoolStats(wolfDen: string): Promise<{ count: number; tokens: number }> {
  const observations = await readPool(wolfDen);
  const tokens = observations.reduce((sum, o) => sum + Math.ceil(o.content.length / 4), 0);
  return { count: observations.length, tokens };
}

/** The oldest observations (pool order is append order) beyond the newest `target` tokens. */
export function overflowAbove(pool: PoolObservation[], target: number): PoolObservation[] {
  let kept = 0;
  let firstKept = pool.length;
  for (let i = pool.length - 1; i >= 0; i--) {
    const t = Math.ceil(pool[i].content.length / 4);
    if (kept + t > target) break;
    kept += t;
    firstKept = i;
  }
  return pool.slice(0, firstKept);
}

export const poolKey = (o: PoolObservation) => `${o.recordedAt}\u0000${o.timestamp}\u0000${o.content}`;

/** What became of an observation this run handled (it goes to `.memory/pool/archive.jsonl`). */
export interface Handled {
  obs: PoolObservation;
  outcome: ArchiveOutcome;
  target: string;
}

/**
 * Archive the observations this run handled and leave the rest in the pool:
 * tagged observations that stay pending, and anything appended while the
 * consolidation was running. Each archived observation is first appended to
 * the archive (id, content, outcome, target), then the pool is rewritten
 * without it, so nothing vanishes.
 */
export function settlePool(wolfDen: string, handled: Handled[], onError?: (msg: string) => void, poolLock?: boolean): Promise<void> {
  // Only with `memory.subagentMemory: on` (subagents append to this pool from other processes): read, split and
  // rewrite under the pool lock (no model call inside) so a concurrent append is never dropped. Otherwise unchanged.
  if (poolLock !== true) return settlePoolLocked(wolfDen, handled, onError, false);
  return withPoolFileLock(wolfDen, () => settlePoolLocked(wolfDen, handled, onError, true));
}

async function settlePoolLocked(wolfDen: string, handled: Handled[], onError?: (msg: string) => void, quarantine = false): Promise<void> {
  const poolFile = join(wolfDen, ".memory", "pool", "observations.jsonl");
  if (!existsSync(poolFile)) return;

  const text = await readFile(poolFile, "utf-8");
  const segments = text.split("\n");
  // A last segment with no trailing newline may be a half-written append: it stays in the pool, never quarantined.
  const partialTail = !text.endsWith("\n") ? segments.length - 1 : -1;
  const lines: string[] = [];
  const parsed: PoolObservation[] = [];
  const keptBad: string[] = [];
  const corrupt: string[] = [];
  segments.forEach((raw, i) => {
    if (!raw.replace(/\u0000/g, "").trim()) return;
    const { clean, obs } = parsePoolLine(raw);
    if (obs) {
      lines.push(clean);
      parsed.push(obs);
    } else if (quarantine && i !== partialTail) corrupt.push(raw);
    else keptBad.push(raw); // unlocked mode, or a possibly half-written tail: left in place
  });
  if (handled.length === 0 && corrupt.length === 0) return;

  const done = new Map(handled.map((h) => [poolKey(h.obs), h] as const));
  // Ids over the readable pool in order: the same ones the route shows and the Records cite.
  const ids = observationIds(parsed);
  const archived: string[] = [];
  const kept: string[] = [];
  const items: ArchiveItem[] = [];
  lines.forEach((line, i) => {
    const o = parsed[i]!;
    const h = done.get(poolKey(o));
    if (h) {
      archived.push(line);
      items.push({ obs: o, id: ids[i], outcome: h.outcome, target: h.target });
    } else kept.push(line);
  });
  // Unreadable lines that stay keep their place at the end (their order against valid lines is not meaningful).
  kept.push(...keptBad);

  if (items.length > 0) {
    appendArchive(wolfDen, items, onError);
    const archiveDir = join(wolfDen, ".memory", "archive");
    await mkdir(archiveDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    await writeFileAtomic(join(archiveDir, `observations-${timestamp}.jsonl`), archived.map((l) => l + "\n").join(""));
  }
  await writeFileAtomic(poolFile, kept.map((l) => l + "\n").join(""));
  // Only after the pool rewrite succeeded: a crash in between leaves the lines in the pool, never lost.
  if (corrupt.length > 0) {
    await appendFile(join(wolfDen, ".memory", "pool", "corrupt.jsonl"), corrupt.map((l) => l.replace(/\u0000/g, "\\u0000") + "\n").join(""));
  }
}

// Consolidation and a graduation drain both rewrite the pool file: one at a time per wolf den.
const poolLocks = new Map<string, Promise<unknown>>();
export function withPoolLock<T>(wolfDen: string, op: () => Promise<T>): Promise<T> {
  const run = (poolLocks.get(wolfDen) ?? Promise.resolve()).then(op, op);
  const tail = run.catch(() => {});
  poolLocks.set(wolfDen, tail);
  void tail.then(() => {
    if (poolLocks.get(wolfDen) === tail) poolLocks.delete(wolfDen);
  });
  return run;
}
