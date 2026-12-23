/**
 * Read-only memory resources served by wolfd (`GET .../memory`, `.../memory/topics/:id`): topics, status and observations.
 * Pure reads of the wolf's own den; nothing here writes except `setTopicKeepLocal`. The topic lookup matches ids
 * against what the readers found on disk, so a request id is never joined into a path.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type {
  MemoryTopicRow,
  MemoryTopics,
  BoundWork,
  LastPromote,
  MemoryObservation,
  MemoryObservations,
  MemoryState,
  MemoryStatus,
  MemoryTopic,
  MemoryTopicRef,
} from "@wolfpack/protocol";
import { DURABLE_SESSION_ID, getPoolStats, readPool } from "../consolidation/index.js";
import { setKeepLocal } from "../consolidation/promote-pass.js";
import { readDenTopics } from "../den/den.js";
import { observationIds } from "../pool/observation-id.js";
import { readPromoteState } from "../pool/promote-state.js";
import { readTopics } from "../session/memory.js";
import { readPendingSummary } from "../work-log/work-pending.js";
import { fetchWorkItem } from "./work-read.js";

/** A cursor the reader did not hand out. The wolfd route maps it to an `invalid_request` error. */
export class InvalidCursorError extends Error {}

/** What wolfd knows of this wolf's memory configuration (wolf.yaml, after the sandbox redirect). */
export interface MemoryReadConfig {
  /** wolf.yaml `sandbox` is on: a running memory is in `sandbox` mode, otherwise `live`. */
  sandbox: boolean;
  /** `memory.enabled: false`: the extension is gated off by the owner. */
  disabled?: boolean;
  consolidation: { threshold: number; poolTarget: number; trigger: "threshold" | "timer" | "hybrid" | "manual"; interval?: string };
}

/** Cheap sanity check on a topic id; acceptance is an exact match against the topics listed on disk. */
export const isTopicId = (id: string): boolean => id !== "" && id.length <= 512 && !id.includes("/") && !id.includes("\0");

function sessionTopicsRoot(den: string): string {
  return join(den, ".memory", "sessions", DURABLE_SESSION_ID);
}

const TOPICS_CAP_BYTES = 180 * 1024;

/** The Memory panel's Topics section: live session topics, the retired ones, and the byte budget. */
/** Offset cursor of the optional paging on the topics and observations reads: digits only, anything else is a bad request. */
export function parseOffsetCursor(cursor: string | null | undefined): number {
  if (cursor === null || cursor === undefined) return 0;
  if (!/^\d{1,7}$/.test(cursor)) throw new InvalidCursorError("cursor is not one this route gave out");
  return Number(cursor);
}

/** `limit` and `cursor` are optional: with neither, every topic comes back, as before. `next` is set only when a limit cut the list. */
export function readSessionTopics(den: string, page: { limit?: number; cursor?: string | null } = {}): MemoryTopics {
  const root = sessionTopicsRoot(den);
  const state = readPromoteState(den).topics;
  const row =
    (dir: string, retired: boolean) =>
    (t: ReturnType<typeof readTopics>[number]): MemoryTopicRow => {
      const st = state[t.id];
      let bytes = 0;
      try {
        bytes = statSync(join(dir, t.filename)).size;
      } catch {
        /* vanished */
      }
      const confirmed = st?.receipt && st.receipt.outcome !== "reject";
      const kind = retired
        ? "retired"
        : t.state === "parked"
          ? "parked"
          : confirmed
            ? "promoted"
            : st?.heldRewriteTried
              ? "held"
              : st?.promotedAt
                ? "promoted"
                : "active";
      return {
        id: t.id,
        title: t.title,
        bytes,
        updated: t.updated,
        sources: t.sources ?? [], // a missing field is "unknown", not "legacy": only topics-migrate stamps that word
        state: kind,
        ...(kind === "held" ? { reason: "distill held it; one rewrite tried" } : {}),
        keepLocal: t.keepLocal === true,
        entryIds: confirmed ? st!.receipt!.entryIds : [],
      };
    };
  const topics = readTopics(root).map(row(root, false));
  const retiredDir = join(root, "retired");
  const start = parseOffsetCursor(page.cursor);
  const shown = page.limit === undefined && start === 0 ? topics : topics.slice(start, page.limit === undefined ? undefined : start + page.limit);
  const next = page.limit !== undefined && start + page.limit < topics.length ? String(start + page.limit) : undefined;
  // totalBytes is the whole store's, not the page's.
  return {
    topics: shown,
    ...(next ? { next } : {}),
    totalBytes: topics.reduce((n, t) => n + t.bytes, 0),
    capBytes: TOPICS_CAP_BYTES,
    retired: readTopics(retiredDir).map(row(retiredDir, true)),
  };
}

/** Set or clear keep-local on a live session topic; false when it does not exist. */
export function setTopicKeepLocal(den: string, topicId: string, keepLocal: boolean): boolean {
  return setKeepLocal(sessionTopicsRoot(den), topicId, keepLocal);
}

const ref = (t: { id: string; title: string; summary: string; updated: string }, domain?: string): MemoryTopicRef => ({
  id: t.id,
  title: t.title,
  summary: t.summary,
  updated: t.updated,
  ...(domain ? { domain } : {}),
});

/** Newest first; topics without an `updated` sort last. */
const byUpdated = (a: MemoryTopicRef, b: MemoryTopicRef) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id);

export interface MemoryStateInput {
  den: string | undefined;
  /** Is the memory extension installed on this wolf? undefined: not known. */
  extensionInstalled: boolean | undefined;
  /** The memory extension registered its actions on this den: it passed its gate and is running. */
  running: boolean;
  config: MemoryReadConfig;
}

/** live | sandbox | inert | off, with one line saying why. */
export function memoryState(i: MemoryStateInput): { state: MemoryState; reason: string } {
  if (!i.den || i.extensionInstalled === false)
    return { state: "off", reason: "memory is off: the memory extension is not loaded (add `memory` to extensions in wolf.yaml)" };
  if (i.running) {
    return i.config.sandbox
      ? { state: "sandbox", reason: "running against the sandbox dev root (wolf.yaml sandbox)" }
      : { state: "live", reason: "running against the live roots (memory.live: true)" };
  }
  if (i.config.disabled) return { state: "off", reason: "memory is off: disabled by memory.enabled: false" };
  return { state: "inert", reason: "memory is inert: the extension is loaded but gated off (set `sandbox` or `memory.live` in wolf.yaml)" };
}

const PENDING_MESSAGE_MAX = 200;

/** The work/feature keys the tagged observations in the pool are grouped under: a pending key outside this set is an orphan. */
export const pooledKeys = (pool: Array<{ work?: string; feature?: string }>): Set<string> =>
  new Set(pool.flatMap((o) => [o.work, o.feature].filter((k): k is string => !!k)));

/** The compact stuck-saves summary the status route serves: group count, oldest wait, soonest retry, the first message (clipped). Undefined when nothing waits. */
export function summarizePending(p: ReturnType<typeof readPendingSummary>, now: number): NonNullable<MemoryStatus["pending"]> | undefined {
  const keys = Object.keys(p.keys);
  if (keys.length === 0) return undefined;
  const next = Math.min(...keys.map((k) => p.nextAttemptAt[k] ?? now));
  const message = keys.map((k) => p.messages[k]).find(Boolean);
  const oldest = p.oldestAgeMs ?? Math.max(...keys.map((k) => now - (p.firstPendingAt[k] ?? now)));
  const tries = Math.max(...keys.map((k) => p.tries?.[k] ?? 1));
  return {
    stuck: keys.length,
    oldestAgeMs: Math.max(0, oldest),
    nextRetryInMs: Math.max(0, next - now),
    tries,
    ...(message ? { message: message.slice(0, PENDING_MESSAGE_MAX) } : {}),
  };
}

export async function readMemoryStatus(
  i: MemoryStateInput,
  lastPromote: LastPromote | null,
  bound: BoundWork | null,
  promotingJobId: string | null = null,
): Promise<MemoryStatus> {
  const { state, reason } = memoryState(i);
  const promoting = promotingJobId ? { promoting: { jobId: promotingJobId } } : {};
  if (!i.den || (state !== "live" && state !== "sandbox")) {
    return { state, reason, pool: null, sessionTopics: [], denTopics: [], lastPromote, ...promoting, bound };
  }
  const stats = await getPoolStats(i.den);
  const c = i.config.consolidation;
  const pending = summarizePending(readPendingSummary(i.den, Date.now(), pooledKeys(await readPool(i.den))), Date.now());
  return {
    state,
    reason,
    pool: {
      count: stats.count,
      tokens: stats.tokens,
      consolidateAtTokens: c.threshold,
      poolTarget: c.poolTarget,
      trigger: c.trigger,
      ...(c.interval ? { interval: c.interval } : {}),
    },
    sessionTopics: readTopics(sessionTopicsRoot(i.den))
      .map((t) => ref(t, t.domain))
      .sort(byUpdated),
    denTopics: readDenTopics(i.den)
      .map((t) => ref(t))
      .sort(byUpdated),
    lastPromote,
    ...promoting,
    ...(pending ? { pending } : {}),
    bound,
  };
}

const PROBE_TTL_MS = 30_000;
const probeCache = new Map<string, { at: number; unavailable: boolean }>();

/** Whether tagged observations are waiting on the Work API; probed at most once per 30 s per den. */
async function workApiUnavailable(den: string, probeId: string, api: { endpoint?: string; token?: string }, now: number): Promise<boolean> {
  const hit = probeCache.get(den);
  if (hit && now - hit.at < PROBE_TTL_MS) return hit.unavailable;
  const r = await fetchWorkItem(probeId, api);
  const unavailable = r.kind === "unconfigured" || r.kind === "error";
  probeCache.set(den, { at: now, unavailable });
  return unavailable;
}

/** Test hook: forget cached probes. */
/** @internal Test-only: clears the read cache between tests. No production caller. */
export const resetObservationProbeCache = (): void => probeCache.clear();

/**
 * The wolf's observation pool (`<den>/.memory/pool/observations.jsonl`), newest first: by recordedAt, ties by
 * the later append. Ids hash the entry (an ordinal tells identical entries apart), so the same entry keeps its id
 * from read to read until consolidation archives it.
 */
export async function readMemoryObservations(
  den: string,
  limit?: number,
  work?: { endpoint?: string; token?: string },
  now: number = Date.now(),
  cursor?: string | null,
): Promise<MemoryObservations> {
  const pool = await readPool(den);
  const tagged = pool.filter((o) => o.work || o.feature);
  // Same resolution as consolidation: the configured Work API, else WORK_ENDPOINT / WORK_TOKEN.
  const api = { endpoint: work?.endpoint || process.env.WORK_ENDPOINT, token: work?.token || process.env.WORK_TOKEN };
  const unavailable = tagged.length > 0 && (await workApiUnavailable(den, tagged[0]!.work || tagged[0]!.feature!, api, now));
  const waiting = readPendingSummary(den, now, pooledKeys(pool));
  // A state entry blocks an observation only if it is not an orphan: it must be under a key the observation
  // is grouped under (feature or work) and started after the observation was recorded. An entry older than the
  // observation was left by an earlier grouping and is ignored (consolidation clears it on the next success).
  // An entry is live when some observation grouped under its key was recorded at or before it first went
  // pending (that one could have caused it): then every observation under the key waits, including later ones.
  // An entry older than all of its key's observations was left by an earlier grouping: an orphan.
  const oldestRec = new Map<string, number>();
  for (const p of pool) {
    const r = p.recordedAt ? Date.parse(p.recordedAt) : NaN;
    for (const k of [p.feature, p.work]) if (k) oldestRec.set(k, Math.min(oldestRec.get(k) ?? Infinity, Number.isNaN(r) ? -Infinity : r));
  }
  const waitOf = (o: {
    work?: string;
    feature?: string;
    recordedAt?: string;
  }):
    | { cause: "work-api-unavailable" | "consolidation-failed" | "forbidden"; since: number; key?: string; assignee?: string; message?: string }
    | undefined => {
    for (const k of [o.feature, o.work]) {
      const t = k ? waiting.firstPendingAt[k] : undefined;
      if (k && t !== undefined && t >= (oldestRec.get(k) ?? -Infinity))
        return {
          cause: waiting.keys[k]!,
          since: t,
          key: k,
          ...(waiting.assignees[k] ? { assignee: waiting.assignees[k] } : {}),
          ...(waiting.messages[k] ? { message: waiting.messages[k] } : {}),
        };
    }
    // A failed Work API probe does not mark individual observations: they are simply not flushed yet. The response's
    // top-level `blocked` carries it, so the console shows one section-level warning.
    return undefined;
  };
  let oldestWait: number | undefined;
  const blocked = unavailable;
  // The same ids the Records and the archive use (observationIds, in @wolfpack/memory).
  const poolIds = observationIds(pool);
  const all = pool.map((o, i): MemoryObservation & { _i: number } => {
    const w = waitOf(o);
    if (w) oldestWait = Math.max(oldestWait ?? 0, now - w.since);
    return {
      id: poolIds[i]!,
      timestamp: o.timestamp ?? "",
      ...(o.recordedAt ? { recordedAt: o.recordedAt } : {}),
      content: o.content ?? "",
      tokenCount: Math.ceil((o.content ?? "").length / 4),
      ...(o.domain ? { domain: o.domain } : {}),
      ...(o.work ? { work: o.work } : {}),
      ...(o.feature ? { feature: o.feature } : {}),
      ...(w
        ? {
            blocked: w.cause,
            ...(w.key ? { blockedKey: w.key } : {}),
            ...(w.assignee ? { assignee: w.assignee } : {}),
            ...(w.message ? { blockedMessage: w.message } : {}),
          }
        : {}),
      _i: i,
    };
  });
  const pendingCount = all.filter((o) => o.blocked).length;
  all.sort((a, b) => (b.recordedAt ?? b.timestamp).localeCompare(a.recordedAt ?? a.timestamp) || b._i - a._i);
  const start = parseOffsetCursor(cursor);
  const kept = limit === undefined && start === 0 ? all : all.slice(start, limit === undefined ? undefined : start + limit);
  const next = limit !== undefined && start + limit < all.length ? String(start + limit) : undefined;
  return {
    observations: kept.map(({ _i, ...o }) => o),
    ...(next ? { next } : {}),
    total: all.length,
    ...(blocked ? { blocked: "work-api-unavailable" as const } : {}),
    ...(pendingCount > 0 ? { pending: { count: pendingCount, ...(oldestWait !== undefined ? { oldestAgeMs: oldestWait } : {}) } } : {}),
  };
}

/** One topic by id. `scope` restricts the store; otherwise den first, then session. Undefined: no such topic. */
export function readMemoryTopic(den: string, id: string, scope?: "den" | "session"): MemoryTopic | undefined {
  if (scope !== "session") {
    const t = readDenTopics(den).find((x) => x.id === id);
    if (t) return { ...ref(t), scope: "den", body: t.body, related: t.related, promotable: t.promotable };
  }
  if (scope !== "den") {
    const t = readTopics(sessionTopicsRoot(den)).find((x) => x.id === id);
    if (t) return { ...ref(t, t.domain), scope: "session", body: t.body };
  }
  return undefined;
}
