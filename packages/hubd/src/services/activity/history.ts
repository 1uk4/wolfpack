/**
 * The merged Activity reader (F11 task 7; `GET /v1/activity/history` and `/v1/kb/activity` wrap it in task 9).
 *
 * Three sources, one ordering (ts, id): the activity store, the work ledger and the KB ledger. The work and KB ledgers carry no
 * workspace stamp, so `workspace` and `domain` are resolved here, at read time, through the injected resolvers. With no hub there are
 * no ledgers to read and the result is only the local rows. A source that cannot be read contributes nothing.
 *
 * Order is newest first by (ts desc, id desc). `cursor` is opaque (base64url of the last returned position); pass `nextCursor` back
 * to continue. Rows are content-free: ids, verbs, actors, targets.
 */
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { readWorkLedger } from "@wolfpack/kb-store/client";
import { readLedger } from "@wolfpack/kb-curate/librarian";
import { ledgerFile, workLedgerFile, type KbRoots } from "@wolfpack/kb-store/shared";
import { parseLedgerTime } from "@wolfpack/protocol/ledger-time";
import type { ActivityActor, ActivityDetail, ActivityTarget } from "@wolfpack/protocol";
import type { ActivityStore } from "./store.js";

const DEFAULT_HISTORY_LIMIT = 50;
const MAX_HISTORY_LIMIT = 200;

interface ActivityHistoryRow {
  source: "activity" | "work" | "kb";
  /** Unique within its source; `work:<item>:<type>:<at>` for work rows, the event id for kb rows, the record id for activity rows. */
  id: string;
  ts: number;
  verb: string;
  actor?: ActivityActor;
  target?: ActivityTarget;
  domain?: string;
  workspace?: string;
  data?: ActivityDetail;
}

interface ActivityHistoryQuery {
  /** Only rows whose resolved workspace is in the set (undefined = no restriction; an empty set matches nothing). */
  workspaces?: ReadonlySet<string>;
  verb?: string;
  /** Matches `actor.wolf`, else `actor.kind`. */
  actor?: string;
  target?: { kind?: string; id: string };
  /** Epoch ms, inclusive. */
  since?: number;
  until?: number;
  limit?: number;
  cursor?: string;
}

interface ActivityHistoryPage {
  rows: ActivityHistoryRow[];
  nextCursor?: string;
}

export interface ActivityHistory {
  read(q: ActivityHistoryQuery): ActivityHistoryPage;
}

export interface ActivityHistoryOptions {
  roots: KbRoots;
  store: ActivityStore;
  /** domain -> workspace, resolved at read time. */
  workspaceOf: (domain: string) => string | undefined;
  /** work item id -> domain, for work events that do not carry one. Default: none. */
  workDomainOf?: (workId: string) => string | undefined;
  /** KB entry id -> domain, for ledger events that do not carry one. Default: none. */
  entryDomainOf?: (entryId: string) => string | undefined;
  /** Work-ledger source seam (F7 may replace it). Default reads the hub's work ledger. */
  workRows?: () => ActivityHistoryRow[];
  /** Page size when a query gives no limit, and the largest page. Defaults: DEFAULT_HISTORY_LIMIT and MAX_HISTORY_LIMIT. */
  defaultLimit?: number;
  maxLimit?: number;
}

const encode = (ts: number, id: string): string => Buffer.from(JSON.stringify([ts, id])).toString("base64url");
const decode = (c: string): [number, string] | undefined => {
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    return Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "string" ? [v[0], v[1]] : undefined;
  } catch {
    return undefined;
  }
};
/** Descending (ts, id) comparison. */
const newer = (a: { ts: number; id: string }, b: { ts: number; id: string }): number => (a.ts !== b.ts ? b.ts - a.ts : a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export function createActivityHistory(o: ActivityHistoryOptions, deps: { files?: SyncFilePort } = {}): ActivityHistory {
  const files = deps.files ?? createSyncFilePort();
  const activityRows = (): ActivityHistoryRow[] =>
    o.store.readAll().map((r) => {
      const domain = r.domain ?? r.target?.domain ?? (r.target?.kind === "domain" ? r.target.id : undefined);
      return {
        source: "activity",
        id: r.id,
        ts: r.ts,
        verb: r.verb,
        actor: r.actor,
        ...(r.target ? { target: r.target } : {}),
        ...(domain ? { domain } : {}),
        ...(r.workspace ? { workspace: r.workspace } : {}),
        ...(r.data ? { data: r.data } : {}),
      };
    });

  const defaultWorkRows = (): ActivityHistoryRow[] => {
    try {
      return readWorkLedger(o.roots).map((e) => {
        const ts = parseLedgerTime(e.at);
        const domain = ("domain" in e ? e.domain : undefined) ?? o.workDomainOf?.(e.id);
        const by = e.by;
        return {
          source: "work" as const,
          id: `work:${e.id}:${e.type}:${e.at}`,
          ts: Number.isNaN(ts) ? 0 : ts,
          verb: e.type,
          ...(by ? { actor: by === "owner" ? { kind: "owner" as const } : { kind: "wolf" as const, wolf: by } } : {}),
          target: { kind: "work-item" as const, id: e.id, ...(domain ? { domain } : {}) },
          ...(domain ? { domain } : {}),
        };
      });
    } catch {
      return [];
    }
  };

  const kbRows = (): ActivityHistoryRow[] => {
    try {
      const out: ActivityHistoryRow[] = [];
      for (const e of readLedger(o.roots)) {
        if (e.t !== "entry_written" && e.t !== "entry_retired" && e.t !== "entry_managed") continue;
        const ts = parseLedgerTime(e.at);
        const domain = e.t === "entry_managed" ? e.domain : o.entryDomainOf?.(e.entryId);
        const actor = e.t === "entry_written" ? undefined : e.actor ? { kind: "owner" as const } : undefined;
        out.push({
          source: "kb",
          id: e.id,
          ts: Number.isNaN(ts) ? 0 : ts,
          verb: `kb.${e.t}`,
          ...(actor ? { actor } : {}),
          target: { kind: "kb-entry", id: e.entryId, ...(domain ? { domain } : {}) },
          ...(domain ? { domain } : {}),
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  // Merged, sorted rows are cached under a signature of the three sources (activity bytes, work ledger and KB ledger mtime+size), so a
  // request with nothing new pages the cached array instead of re-parsing every file. A custom `workRows` seam has no signature: no cache.
  const statSig = (file: string): string => {
    try {
      const s = files.stat(file);
      return s ? `${s.mtimeMs}:${s.size}` : "-";
    } catch {
      return "-";
    }
  };
  let cache: { sig: string; rows: ActivityHistoryRow[] } | undefined;
  const merged = (): ActivityHistoryRow[] => {
    const sig = o.workRows ? undefined : `${o.store.sizeBytes()}|${statSig(workLedgerFile(o.roots))}|${statSig(ledgerFile(o.roots))}`;
    if (sig !== undefined && cache?.sig === sig) return cache.rows;
    const rows = [...activityRows(), ...(o.workRows ? o.workRows() : defaultWorkRows()), ...kbRows()].sort(newer);
    cache = sig !== undefined ? { sig, rows } : undefined;
    return rows;
  };

  return {
    read(q) {
      const limit = Math.min(Math.max(1, Math.floor(q.limit ?? o.defaultLimit ?? DEFAULT_HISTORY_LIMIT)), o.maxLimit ?? MAX_HISTORY_LIMIT);
      const after = q.cursor ? decode(q.cursor) : undefined;
      const rows: ActivityHistoryRow[] = [];
      for (const r of merged()) {
        const workspace = r.workspace ?? (r.domain ? o.workspaceOf(r.domain) : undefined);
        const row = workspace ? { ...r, workspace } : r;
        if (q.workspaces && (!row.workspace || !q.workspaces.has(row.workspace))) continue;
        if (q.verb && row.verb !== q.verb) continue;
        if (q.actor && row.actor?.wolf !== q.actor && row.actor?.kind !== q.actor) continue;
        if (q.target && (row.target?.id !== q.target.id || (q.target.kind && row.target.kind !== q.target.kind))) continue;
        if (q.since !== undefined && row.ts < q.since) continue;
        if (q.until !== undefined && row.ts > q.until) continue;
        if (after && newer(row, { ts: after[0], id: after[1] }) <= 0) continue;
        rows.push(row);
        if (rows.length > limit) break; // newest first: one row past the page already says there is a next page
      }
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return { rows: page, ...(rows.length > limit && last ? { nextCursor: encode(last.ts, last.id) } : {}) };
    },
  };
}
