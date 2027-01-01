import type { ThreadMessage } from "../index.js";

/** Largest page a client may ask for (`limit` above it is clamped). */
export const MAX_PAGE_LIMIT = 500;

/** A page read `since` a message is never shorter than this, however few the reader holds. */
const SINCE_MIN_PAGE = 25;

export interface PageOptions {
  /** Page size. Absent = no paging (the whole transcript, the pre-paging behaviour). */
  limit?: number;
  /** Cursor: a message id; the page ends just before it (older messages). Absent = the newest page. */
  before?: string;
  /** The oldest message the reader holds: without `limit`, the page runs from it to the end. Unknown = no paging. */
  since?: string;
  strip?: boolean;
  /** Tool call ids of pending cards; the newest page always starts early enough to include their messages. */
  requiredCallIds?: readonly string[];
}

export interface Page {
  /** [start, end) of the slice in the full list. */
  start: number;
  end: number;
  hasMore: boolean;
  /** Id of the oldest message in the page: pass as `before` for the next older page. Absent when empty. */
  cursor?: string;
}

/** Oldest index the pinned strip reads (the console pin store's rules, cut short). `changedFrom`: only objects a later show or pin call names. */
function stripStart(messages: readonly ThreadMessage[], changedFrom?: number): number {
  const calls = messages.slice(changedFrom ?? messages.length).flatMap((m) => m.tools ?? []);
  const changed = new Set(calls.filter((t) => (t.name === "pin" || t.name.startsWith("show_")) && !t.isError).map((t) => argId(t.args)));
  const shown = new Map<string, { at: number; id: string; type: string; seq: number }>();
  const unpinned = new Map<string, number>();
  let task = messages.length;
  messages.forEach((m, at) => {
    for (const o of m.objects ?? []) {
      const frame = o.type === "view" && (o.data as { kind?: unknown } | null)?.kind === "frame";
      if (o.pinned === false && changed.has(o.objectId)) unpinned.set(o.type, Math.min(at, unpinned.get(o.type) ?? at));
      if (o.pinned === false || (o.type === "view" && !frame)) continue;
      const key = frame && o.pinned ? `pinned:${o.objectId}` : o.type;
      if ((o.seq ?? 0) >= (shown.get(key)?.seq ?? 0)) shown.set(key, { at, id: o.objectId, type: o.type, seq: o.seq ?? 0 });
    }
    if (m.tools?.some((t) => t.name === "pin" && argId(t.args) === "task" && t.result !== undefined && !t.isError)) task = at;
  });
  let wanted = [...shown.values()];
  if (changedFrom !== undefined) {
    wanted = wanted.filter((w) => changed.has(w.id) || unpinned.has(w.type));
    task = messages.length;
  }
  return Math.min(task, ...unpinned.values(), ...wanted.map((w) => w.at));
}

const argId = (args: unknown): unknown => (args as { objectId?: unknown } | null | undefined)?.objectId;

/**
 * Pure page maths over the full ordered message list. Newest page (`before` absent): the last `limit` messages,
 * extended further back to hold any pending card's message.
 * Older pages (`before` set): exactly the `limit` messages before the cursor (unknown cursor = empty, no more).
 */
export function pageRange(messages: readonly ThreadMessage[], opts: PageOptions): Page {
  const n = messages.length;
  const limit = opts.limit === undefined ? undefined : Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(opts.limit)));
  let start = 0;
  let end = n;
  const since = limit === undefined && opts.since !== undefined ? messages.findIndex((m) => m.id === opts.since) : -1;
  const paged = limit !== undefined || since >= 0;
  if (paged) {
    if (limit !== undefined && opts.before !== undefined) {
      end = messages.findIndex((m) => m.id === opts.before);
      if (end < 0) return { start: 0, end: 0, hasMore: false };
      start = Math.max(0, end - limit);
    } else {
      start = Math.max(0, limit !== undefined ? n - limit : Math.min(since, n - SINCE_MIN_PAGE));
      if (opts.strip) start = Math.min(start, stripStart(messages, since >= 0 ? since : undefined));
      const need = new Set(opts.requiredCallIds ?? []);
      if (need.size) {
        const first = messages.findIndex((m) => m.tools?.some((t) => need.has(t.callId)));
        if (first >= 0) start = Math.min(start, first);
      }
    }
  }
  const first = messages[start];
  return { start, end, hasMore: start > 0, ...(first && paged ? { cursor: first.id } : {}) };
}
