/**
 * The Activity store (F11, 12-activity.md §2-3, decisions 0050-0054): persisted activity records, append-only, in monthly files
 * `<dataDir>/ledger/activity-YYYY-MM.jsonl` (path helper `activityLedgerFile` in @wolfpack/kb-store/shared, beside the other ledger paths).
 * The month is the UTC month of the hub clock at append, not the record's `ts`: a record replayed from an outbox after an outage
 * still lands in a file the start-up tail scan covers. Files are never deleted or rewritten; archive is manual.
 *
 * Dedupe is on the record `id`. The hub keeps a bounded in-memory set of recent ids, rebuilt on start from the tail of the current
 * month's file and the previous month's file (the previous month covers a replay that crosses the month boundary).
 * `append` is synchronous: when it returns "stored" the row is on disk, so a caller that publishes after it can crash in between
 * without losing the row.
 */
import { join } from "node:path";
import { activityLedgerDir, activityLedgerFile } from "@wolfpack/kb-store/shared";
import { ActivityRecordSchema, type ActivityEvent, type ActivityRecord } from "@wolfpack/protocol";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { hubRoots } from "../../ports/layout.js";

/** Settings (HubOptions `activityRecentIds`, `activityTailRows`): how many recent ids the dedupe set holds, and how many trailing rows of each of the two newest monthly files seed it on start. */
const DEFAULT_ACTIVITY_RECENT_IDS = 20_000;
const DEFAULT_ACTIVITY_TAIL_ROWS = 5_000;

/** The stored form of a live event: no pack, no ttl; `detail` becomes `data`; `domain` is the event's, else its target's. The verb is not checked here (the store does). */
export function eventToRecord(e: ActivityEvent): ActivityRecord {
  const domain = e.domain ?? e.target?.domain;
  return {
    v: 1,
    id: e.id,
    ts: e.ts,
    verb: e.verb as ActivityRecord["verb"],
    actor: e.actor,
    ...(e.target ? { target: e.target } : {}),
    ...(domain ? { domain } : {}),
    ...(e.detail ? { data: e.detail } : {}),
  };
}

export interface ActivityStoreOptions {
  dataDir: string;
  now?: () => number;
  recentMax?: number;
  tailRows?: number;
}

type AppendResult = "stored" | "duplicate" | "invalid";

export interface ActivityStore {
  /** Validate, dedupe on `id`, append. Never publishes. Throws only when the disk write fails (the id is then not remembered). */
  append(record: ActivityRecord): AppendResult;
  /** Every stored record, oldest file first, in file order. Unparseable lines are skipped. */
  readAll(): ActivityRecord[];
  /** Total bytes of all monthly files (for a Pack health size row; no health row exists to wire it into yet). */
  sizeBytes(): number;
}

const FILE_RE = /^activity-(\d{4}-\d{2})\.jsonl$/;
const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);
const prevMonth = (m: string): string => {
  const [y, mo] = m.split("-").map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
};

export function createActivityStore(o: ActivityStoreOptions, deps: { files?: SyncFilePort } = {}): ActivityStore {
  const files = deps.files ?? createSyncFilePort();
  const roots = hubRoots(o.dataDir);
  const now = o.now ?? Date.now;
  const recentMax = o.recentMax ?? DEFAULT_ACTIVITY_RECENT_IDS;
  const tailRows = o.tailRows ?? DEFAULT_ACTIVITY_TAIL_ROWS;
  const recent = new Set<string>(); // insertion order = age
  const remember = (id: string): void => {
    recent.delete(id);
    recent.add(id);
    if (recent.size > recentMax) recent.delete(recent.values().next().value as string);
  };
  const parseLines = (file: string): ActivityRecord[] => {
    let text: string | undefined;
    try {
      text = files.read(file);
    } catch {
      return []; // unreadable reads as empty, like a missing file
    }
    if (text === undefined) return [];
    const out: ActivityRecord[] = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const r = ActivityRecordSchema.safeParse(JSON.parse(line));
        if (r.success) out.push(r.data);
      } catch {
        /* a torn last line after a crash: skip it */
      }
    }
    return out;
  };

  const sizeOf = (file: string): number => {
    const st = files.stat(file);
    if (!st) throw new Error(`cannot stat ${file}`); // sizeBytes answers 0 when any ledger file is unreadable
    return st.size;
  };

  const month = monthOf(now());
  for (const m of [prevMonth(month), month]) for (const r of parseLines(activityLedgerFile(roots, m)).slice(-tailRows)) remember(r.id);

  return {
    append(record) {
      const parsed = ActivityRecordSchema.safeParse(record);
      if (!parsed.success) return "invalid";
      if (recent.has(parsed.data.id)) return "duplicate";
      files.appendInDir(activityLedgerDir(roots), activityLedgerFile(roots, monthOf(now())), JSON.stringify(parsed.data) + "\n");
      remember(parsed.data.id);
      return "stored";
    },
    readAll() {
      let names: string[];
      try {
        names = files
          .list(activityLedgerDir(roots))
          .filter((n) => FILE_RE.test(n))
          .sort();
      } catch {
        return [];
      }
      return names.flatMap((n) => parseLines(join(activityLedgerDir(roots), n)));
    },
    sizeBytes() {
      try {
        return files
          .list(activityLedgerDir(roots))
          .filter((n) => FILE_RE.test(n))
          .reduce((s, n) => s + sizeOf(join(activityLedgerDir(roots), n)), 0);
      } catch {
        return 0;
      }
    },
  };
}
