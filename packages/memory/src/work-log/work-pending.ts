/**
 * Bookkeeping for tagged observations that cannot be folded into a Record yet, shared by the durable and pi paths.
 * Everything lives under `<root>/.memory/pool/` (root = the wolf's den): the observation archive and `work-state.json`.
 * State is advisory: any read/write failure degrades to "no state" and never blocks consolidation.
 */
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { observationHash } from "../pool/observation-id.js";
import { clip } from "@wolfpack/work";

/**
 * Why a group is waiting. "forbidden": the hub refused the write (403) and said why. That is a final state, not an outage:
 * no backoff (the group is due again on the next consolidation run, so a reassign or rule change lets it fold), and the
 * observations are kept. The hub's message is stored on the entry (`message`) for the console.
 */
export type PendingCause = "work-api-unavailable" | "consolidation-failed" | "forbidden";

/** First retry delay for a pending group; doubles per failed attempt up to the cap. */
const BACKOFF_BASE_MS = 5 * 60_000;
const BACKOFF_CAP_MS = 6 * 3_600_000;
/** An item must stay 404 this long, or across this many runs, before its observations are discarded. */
const MISSING_GRACE_MS = 10 * 60_000;
const MISSING_GRACE_RUNS = 2;

export const poolDir = (root: string): string => join(root, ".memory", "pool");
/** The old discard log (ticket 1): still read, no longer written; its entries are folded into the archive. */
export const discardLogPath = (root: string): string => join(poolDir(root), "discarded.jsonl");
export const archivePath = (root: string): string => join(poolDir(root), "archive.jsonl");

/**
 * What became of an observation that left the pool:
 * written (folded into a Record), discarded (its item is archived or deleted), den (folded into a den or
 * session topic), promoted (its own topic emitted a KB claim; target = that topic). Only the durable (harness)
 * consolidation can say which topic an observation fed; the pi path folds into session topics that are promoted
 * later and archives as `den` only.
 */
export type ArchiveOutcome = "written" | "discarded" | "den" | "promoted";

/** One line of `.memory/pool/archive.jsonl`: the observation as it was, and where it went. Append-only. */
export interface ArchiveEntry {
  id: string;
  timestamp: string;
  recordedAt: string;
  content: string;
  work?: string;
  feature?: string;
  outcome: ArchiveOutcome;
  /** written: the work item holding the Record · discarded: the reason · den / promoted: the topic id(s). */
  target: string;
  /** When it was archived (ISO). */
  at: string;
}

export interface ArchiveItem {
  obs: { timestamp?: string; recordedAt?: string; content: string; work?: string; feature?: string };
  /** The observation's id (observationIds over the pool); absent: the hash without ordinal. */
  id?: string;
  outcome: ArchiveOutcome;
  target: string;
}

/** The archive rotates to `archive-<n>.jsonl` when `archive.jsonl` reaches this size (WOLF_ARCHIVE_ROTATE_BYTES overrides). */
const ARCHIVE_ROTATE_BYTES = 20 * 1024 * 1024;
const rotateBytes = (): number => Number(process.env.WOLF_ARCHIVE_ROTATE_BYTES) || ARCHIVE_ROTATE_BYTES;

/** Rotated files, oldest first, then the live one. */
function archiveFiles(root: string): string[] {
  let names: string[] = [];
  try {
    names = readdirSync(poolDir(root));
  } catch {
    /* none yet */
  }
  const rotated = names
    .map((n) => /^archive-(\d+)\.jsonl$/.exec(n))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => join(poolDir(root), m[0]));
  return [...rotated, archivePath(root)];
}

const sizeOf = (f: string): number => {
  try {
    return statSync(f).size;
  } catch {
    return 0;
  }
};

const CLOCK_SLACK_MS = 24 * 3_600_000;

/** Later of mtime (a restore can set it old) and the last line's `at`; Infinity (never skipped) when unreadable. */
function lastWritten(file: string): number {
  try {
    const { mtimeMs, size } = statSync(file);
    const tail = Buffer.alloc(Math.min(size, 64 * 1024));
    const fd = openSync(file, "r");
    try {
      readSync(fd, tail, 0, tail.length, size - tail.length);
    } finally {
      closeSync(fd);
    }
    for (const line of tail.toString("utf-8").split("\n").reverse()) {
      try {
        const at = Date.parse((JSON.parse(line) as ArchiveEntry).at);
        if (Number.isFinite(at)) return Math.max(at, mtimeMs);
      } catch {
        continue;
      }
    }
    return Infinity;
  } catch {
    return Infinity;
  }
}

// Keys of the live file and rotated ones written since `from`: an id hashes `recordedAt`, so older files cannot hold it.
const indexes = new Map<string, { sig: string; from: number; keys: Set<string> }>();
const signature = (root: string): string =>
  archiveFiles(root)
    .map((f) => `${f}:${sizeOf(f)}`)
    .join("|");
function keyIndex(root: string, from: number): { from: number; keys: Set<string> } {
  const sig = signature(root);
  const hit = indexes.get(root);
  if (hit && hit.sig === sig && hit.from <= from) return hit;
  const live = archivePath(root);
  const files = archiveFiles(root).filter((f) => f === live || lastWritten(f) >= from);
  const index = { sig, from, keys: new Set(readEntries(root, files).map((e) => `${e.id}\u0000${e.outcome}`)) };
  indexes.set(root, index);
  return index;
}

function earliestArchived(items: ArchiveItem[]): number {
  let from = Infinity;
  for (const { obs } of items) {
    const recorded = Date.parse(obs.recordedAt ?? "");
    if (!Number.isFinite(recorded)) return -Infinity;
    from = Math.min(from, recorded - CLOCK_SLACK_MS);
  }
  return from;
}

/** A small cross-process lock for read-dedupe-append (sync: the section is a few milliseconds). */
function withArchiveLock<T>(root: string, op: () => T): T {
  const lock = join(poolDir(root), "archive.lock");
  const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let held = false;
  for (let i = 0; i < 200 && !held; i++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      held = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000) unlinkSync(lock);
      } catch {
        /* raced */
      }
      sleep(10);
    }
  }
  try {
    return op();
  } finally {
    if (held)
      try {
        unlinkSync(lock);
      } catch {
        /* gone */
      }
  }
}

/**
 * Append observations that left the pool to the archive; guarded: a failed append is reported, never thrown.
 * Under a lock, an observation already archived with the same outcome is skipped (a settle that failed halfway
 * reruns safely); a torn last line is terminated before appending; a full file rotates first.
 */
export function appendArchive(root: string, items: ArchiveItem[], onError?: (msg: string) => void): boolean {
  if (items.length === 0) return true;
  try {
    mkdirSync(poolDir(root), { recursive: true });
    withArchiveLock(root, () => {
      const at = new Date().toISOString();
      const { from, keys } = keyIndex(root, earliestArchived(items));
      const lines: string[] = [];
      for (const { obs, id, outcome, target } of items) {
        const oid = id ?? observationHash(obs);
        const key = `${oid}\u0000${outcome}`;
        if (keys.has(key)) continue;
        keys.add(key);
        const e: ArchiveEntry = {
          id: oid,
          timestamp: obs.timestamp ?? "",
          recordedAt: obs.recordedAt ?? "",
          content: obs.content,
          ...(obs.work ? { work: obs.work } : {}),
          ...(obs.feature ? { feature: obs.feature } : {}),
          outcome,
          target,
          at,
        };
        lines.push(JSON.stringify(e) + "\n");
      }
      if (lines.length === 0) return;
      const file = archivePath(root);
      if (sizeOf(file) >= rotateBytes()) {
        const n = Math.max(0, ...archiveFiles(root).map((f) => Number(/archive-(\d+)\.jsonl$/.exec(f)?.[1] ?? 0))) + 1;
        renameSync(file, join(poolDir(root), `archive-${n}.jsonl`));
      }
      let prefix = "";
      const size = sizeOf(file);
      if (size > 0) {
        const fd = openSync(file, "r");
        try {
          const b = Buffer.alloc(1);
          readSync(fd, b, 0, 1, size - 1);
          if (b[0] !== 10) prefix = "\n"; // a torn line: end it so the next entry stands alone
        } finally {
          closeSync(fd);
        }
      }
      appendFileSync(file, prefix + lines.join(""));
      indexes.set(root, { sig: signature(root), from, keys });
    });
    return true;
  } catch (err) {
    indexes.delete(root);
    onError?.(`observation archive not written: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Append discarded observations with their reason (an archive entry with outcome `discarded`). */
export function appendDiscarded(
  root: string,
  items: Array<{ obs: ArchiveItem["obs"]; id?: string; reason: string }>,
  onError?: (msg: string) => void,
): boolean {
  return appendArchive(
    root,
    items.map(({ obs, id, reason }) => ({ obs, id, outcome: "discarded" as const, target: reason })),
    onError,
  );
}

function readJsonl(file: string): Array<Record<string, unknown>> {
  try {
    return readFileSync(file, "utf-8")
      .split("\n")
      .filter((l) => l.trim())
      .flatMap((l) => {
        try {
          const v: unknown = JSON.parse(l);
          return v && typeof v === "object" && !Array.isArray(v) ? [v as Record<string, unknown>] : [];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/**
 * The archive, oldest first, across rotated files. The old `discarded.jsonl` is read too (its lines become
 * `discarded` entries) when it exists and the archive does not already hold the observation. Torn lines are skipped.
 */
export function readArchive(root: string): ArchiveEntry[] {
  return readEntries(root, archiveFiles(root));
}

function readEntries(root: string, files: string[]): ArchiveEntry[] {
  const out = files.flatMap((f) => readJsonl(f)) as unknown as ArchiveEntry[];
  const legacy = readJsonl(discardLogPath(root));
  if (legacy.length === 0) return out;
  const have = new Set(out.map((e) => `${e.id}\u0000${e.outcome}`));
  for (const l of legacy) {
    const o = { timestamp: String(l.timestamp ?? ""), recordedAt: String(l.recordedAt ?? ""), content: String(l.content ?? "") };
    const id = observationHash(o);
    if (have.has(`${id}\u0000discarded`)) continue;
    out.push({
      id,
      ...o,
      ...(typeof l.work === "string" ? { work: l.work } : {}),
      ...(typeof l.feature === "string" ? { feature: l.feature } : {}),
      outcome: "discarded",
      target: String(l.reason ?? ""),
      at: String(l.discardedAt ?? ""),
    });
  }
  return out;
}

/** An archived observation by id (any outcome; the last entry wins). */
export const findArchived = (root: string, id: string): ArchiveEntry | undefined =>
  readArchive(root)
    .filter((e) => e.id === id)
    .pop();

export interface PendingEntry {
  firstPendingAt: number;
  tries: number;
  nextAttemptAt: number;
  cause: PendingCause;
  /** The hub's own words (clipped): the refusal for forbidden, the error for a failed append. */
  message?: string;
  /** cause forbidden: the wolf the item is assigned to, when known. */
  assignee?: string;
  /** Work API answered 404 for the item since this time / for this many runs. */
  missingSince?: number;
  missingRuns?: number;
}
type StateFile = Record<string, PendingEntry>;

export class WorkPendingState {
  private data: StateFile = {};
  private dirty = false;
  private file: string;

  /** `root` undefined: in-memory only (nothing read or written). */
  constructor(
    root: string | undefined,
    private now: () => number = Date.now,
  ) {
    this.file = root ? join(poolDir(root), "work-state.json") : "";
    if (root)
      try {
        this.data = JSON.parse(readFileSync(this.file, "utf-8")) as StateFile;
      } catch {
        this.data = {};
      }
  }

  /** False while the group waits out its backoff. */
  due(key: string): boolean {
    const e = this.data[key];
    return !e || e.nextAttemptAt <= this.now();
  }

  entry(key: string): PendingEntry | undefined {
    return this.data[key];
  }

  pending(key: string, cause: PendingCause, extra: { assignee?: string; message?: string } = {}): void {
    const e = this.data[key];
    const tries = (e?.tries ?? 0) + 1;
    // forbidden: no backoff timer, due on every run.
    const nextAttemptAt = cause === "forbidden" ? 0 : this.now() + Math.min(BACKOFF_BASE_MS * 2 ** (tries - 1), BACKOFF_CAP_MS);
    const entry: PendingEntry = { ...e, firstPendingAt: e?.firstPendingAt ?? this.now(), tries, cause, nextAttemptAt };
    if (extra.message) entry.message = clip(extra.message);
    else delete entry.message;
    if (cause === "forbidden" && extra.assignee) entry.assignee = extra.assignee;
    else delete entry.assignee;
    this.data[key] = entry;
    this.dirty = true;
  }

  /** Keys held in the state. */
  keys(): string[] {
    return Object.keys(this.data);
  }

  /** Written or discarded: forget the group. */
  clear(key: string): void {
    if (key in this.data) {
      delete this.data[key];
      this.dirty = true;
    }
  }

  /** The item answered 404. True once it has stayed missing long enough (or across enough runs) to discard. */
  missing(key: string): boolean {
    const e = this.data[key];
    const since = e?.missingSince ?? this.now();
    const runs = (e?.missingRuns ?? 0) + 1;
    this.data[key] = {
      firstPendingAt: e?.firstPendingAt ?? this.now(),
      tries: e?.tries ?? 0,
      cause: e?.cause ?? "work-api-unavailable",
      nextAttemptAt: e?.nextAttemptAt ?? 0,
      missingSince: since,
      missingRuns: runs,
    };
    this.dirty = true;
    return runs >= MISSING_GRACE_RUNS || this.now() - since >= MISSING_GRACE_MS;
  }

  save(): void {
    if (!this.dirty || !this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.data));
      renameSync(tmp, this.file);
      this.dirty = false;
    } catch {
      /* advisory */
    }
  }
}

/** The pending summary the observations route serves: keys waiting, and the oldest wait. */
export function readPendingSummary(
  root: string,
  now: number = Date.now(),
  live?: Set<string>,
): {
  keys: Record<string, PendingCause>;
  firstPendingAt: Record<string, number>;
  assignees: Record<string, string>;
  messages: Record<string, string>;
  nextAttemptAt: Record<string, number>;
  tries: Record<string, number>;
  oldestAgeMs?: number;
} {
  const st = new WorkPendingState(root, () => now);
  const keys: Record<string, PendingCause> = {};
  const firstPendingAt: Record<string, number> = {};
  const assignees: Record<string, string> = {};
  const messages: Record<string, string> = {};
  const nextAttemptAt: Record<string, number> = {};
  const tries: Record<string, number> = {};
  let oldest: number | undefined;
  for (const [k, e] of Object.entries((st as unknown as { data: StateFile }).data)) {
    if (e.tries === 0) continue;
    if (live && !live.has(k)) continue; // an orphan: nothing in the pool waits on it
    keys[k] = e.cause;
    tries[k] = e.tries;
    firstPendingAt[k] = e.firstPendingAt;
    nextAttemptAt[k] = e.nextAttemptAt;
    if (e.assignee) assignees[k] = e.assignee;
    if (e.message) messages[k] = e.message;
    oldest = Math.min(oldest ?? e.firstPendingAt, e.firstPendingAt);
  }
  return { keys, firstPendingAt, assignees, messages, nextAttemptAt, tries, ...(oldest !== undefined ? { oldestAgeMs: now - oldest } : {}) };
}

/**
 * Forget pending keys that can never clear: no pooled observation references them (`live` = the work/feature keys of the
 * tagged observations in the pool), or their item is archived (`isArchived`; a throw means the hub is unreachable and
 * the key stays). Returns what was dropped and why; the caller logs it.
 */
export async function sweepPending(
  root: string,
  opts: { live: Set<string>; isArchived?: (key: string) => Promise<boolean>; now?: number },
): Promise<Array<{ key: string; reason: "no observations" | "item archived" }>> {
  const st = new WorkPendingState(root, () => opts.now ?? Date.now());
  const dropped: Array<{ key: string; reason: "no observations" | "item archived" }> = [];
  for (const key of st.keys()) {
    if (!opts.live.has(key)) {
      dropped.push({ key, reason: "no observations" });
      continue;
    }
    if (!opts.isArchived) continue;
    try {
      if (await opts.isArchived(key)) dropped.push({ key, reason: "item archived" });
    } catch {
      /* hub unreachable: quiet, retried next tick */
    }
  }
  for (const d of dropped) st.clear(d.key);
  st.save();
  return dropped;
}

/** Keys whose backoff is over and that a timer may retry (cause forbidden waits for a rule change instead). */
export function dueKeys(root: string, now: number = Date.now()): string[] {
  const st = new WorkPendingState(root, () => now);
  return st.keys().filter((k) => st.entry(k)!.cause !== "forbidden" && st.entry(k)!.tries > 0 && st.due(k));
}
