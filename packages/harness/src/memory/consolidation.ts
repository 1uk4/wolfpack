/**
 * Pi-durable consolidation. Two modes:
 *
 * Session mode (`sessionTopics` set; what the memory extension uses, pi parity):
 *   1. Read observations from .memory/pool/observations.jsonl
 *   2. Work-tagged observations feed their item's Record (those that fall back, or are untagged, continue)
 *   3. LLM consolidation (pi's session prompt) into session topics under .memory/sessions/<id>/
 *   4. Archive the processed observations. No den write and no claims: promoteSessionTopics later moves session
 *      topics to the den and emits distilled contributions to the KB inbox.
 *
 * Legacy mode (no `sessionTopics`): pool straight to the den, then deltas to the KB inbox:
 *   1. Read the pool; 2. archive absorbed den topics (reconcileDen) and read the rest for context;
 *   3. LLM consolidation; 4. write $WOLF_DEN/memory/topics/; 5. emit deltas to the KB inbox; 6. archive observations.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { wolfWorkIdentity } from "../wolfd/work-hub.js";
import {
  createEngine,
  engineSteps,
  loadModelTable,
  CONSOLIDATE_SYSTEM,
  type Engine,
  type ModelTable,
} from "@wolfpack/engine";
import {
  ConsolidationResultSchema,
  writeDenTopic,
  renderDenIndex,
  denLayout,
  placeFor,
  parsePlace,
  placeKey,
  readDenTopicStates,
  type Place,
  ensureDenDirs,
  readDenTopics,
  readPlacedDenTopics,
  gateDenTopic,
  buildDomainContext,
  consolidateSession,
  readTopics,
  enforceByteCap,
  retireTopic,
  TOPIC_CHAR_CAP,
  restoreEvicted,
  setAsideEvicted,
  DEFAULT_MAX_TOPICS,
  readJourney,
  writeTopic,
  targetHint,
  renderIndex,
  SESSION_CONSOLIDATION_USER_PROMPT,
  fillPromptTemplate,
  type ConsolidateResult,
  reconcileDen,
  promoteTopics,
  subscribedDomain,
  envDomains,
  consolidateWorkRecords,
  appendWorkLog,
  type WorkRecordOutcome,
  HttpWorkRecordStore,
  TOPIC_SOFT_CAP,
  type WorkRecordStore,
  refuseTagged,
  WorkPendingState,
  appendArchive,
  withPoolLock as withPoolFileLock,
  writeFileAtomic,
  writeConsolidateState,
  readConsolidateState,
  recordBlindDrop,
  observationIds,
  shouldFlushWorkLog,
  type ArchiveItem,
  type ArchiveOutcome,
} from "@wolfpack/memory";
import { isSafeSegment, type KbRoots } from "@wolfpack/kb/shared";
import { kbPortFor } from "./kb-port.js";
import { buildConsolidationPrompt, markerScope, type BuiltConsolidationPrompt } from "./consolidation-prompt.js";

const callOnce = (engine: Engine, built: BuiltConsolidationPrompt) =>
  engine.call("consolidate", ConsolidationResultSchema, { system: built.system, prompt: built.prompt });
type ConsolidationResultOut = Awaited<ReturnType<typeof callOnce>>;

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

/** The place for a topic the model cited [oN] sources for: derived from those observations, never chosen by the model. An unknown or missing citation files to the inbox. */
function placeForCited(sources: readonly string[] | null | undefined, observations: readonly PoolObservation[], existing?: Place): Place {
  const cited = (sources ?? []).map((s) => Number(/\d+/.exec(s)?.[0])).map((n) => observations[n - 1]).filter((o): o is PoolObservation => !!o);
  return placeFor(cited, existing);
}

/**
 * Where a durable wolf keeps its session topics: pi's layout (`<root>/<sessionId>/<topic>.md` + INDEX.md), under the
 * wolf's den. One session per wolf, not per run or per conversation: the observation pool is per wolf and survives
 * restarts, so the topics folded out of it must too (a per-run id would strand unpromoted topics at every restart,
 * and promote is an idempotent upsert, so a long-lived session is exactly what pi's own long sessions are).
 */
export interface SessionTopicsLocation {
  /** The directory holding session dirs (consolidateSession's `memoryRoot`). */
  memoryRoot: string;
  sessionId: string;
}

export const DURABLE_SESSION_ID = "durable";

export function durableSessionTopics(wolfDen: string): SessionTopicsLocation {
  return { memoryRoot: join(wolfDen, ".memory", "sessions"), sessionId: DURABLE_SESSION_ID };
}

/** Event callbacks are observers: they never break consolidation. */
function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    /* ignore */
  }
}

export interface ConsolidatedTopic {
  id: string;
  domain?: string;
  change: "create" | "merge";
  scope: "session" | "den";
  /** Observations in the batch this topic was folded from. */
  observationCount: number;
}

export interface ConsolidationConfig {
  /**
   * Fold the pool into session topics (pi's /wolf:consolidate) instead of straight into the den; a later
   * promoteSessionTopics moves them to the den and the KB inbox. Omitted: the legacy pool → den path.
   */
  sessionTopics?: SessionTopicsLocation;
  /** The kb package's resolveAliasedEntry as a function; a new session topic whose subject the routing index knows records the resolved entry as its hint. */
  resolveEntry?: (entryId: string) => string | null;
  wolfDen: string;
  wolfName: string;
  /** The wolf's resolved model table (default: loadModelTable(), i.e. the
   *  WOLFPACK_MODELS_FILE handed over by launch / the harness). */
  table?: ModelTable;
  /** API key for the api transport (default: the SDK's ANTHROPIC_API_KEY lookup). */
  apiKey?: string;
  /** KB roots for emitting deltas to the librarian (optional) */
  kbRoots?: KbRoots;
  /** Default domain hint for KB emissions (default: wolfpack) */
  defaultDomain?: string;
  /** Wolf's subscribed domains (enables per-observation domain routing) */
  domains?: string[];
  /** Skip emitting to KB (default: false) */
  skipClaims?: boolean;
  /**
   * Pool tokens to leave behind: consolidate only the oldest observations above this target and keep the newest
   * ones in the pool (pi's POOL_TARGET). Omitted: consolidate the whole pool.
   */
  poolTarget?: number;
  /** Minimum observations to consolidate (default: 5) */
  minObservations?: number;
  /** Minimum tokens to consolidate (default: 1000) */
  minTokens?: number;
  /** Try Record groups still inside their retry backoff (a manual Consolidate). Auto-consolidation leaves it off. */
  ignoreBackoff?: boolean;
  /** Optional progress callback */
  onProgress?: (msg: string) => void;
  /** Called per topic written (session topics or, on the legacy path, den topics). Metadata only. */
  onTopic?: (t: ConsolidatedTopic) => void;
  /** Called per Record rewritten from tagged observations. `work` is the item that holds the Record (the feature when the Record lives there). Metadata only. */
  onRecord?: (r: { work: string; observationCount: number; chars?: number }) => void;
  /** Called per den topic archived by the legacy path's reconcile (`entryId` null: rejected). */
  onArchive?: (a: { id: string; entryId: string | null }) => void;
  /** `memory.consolidation.maxTopics`: session topics the model is sent; the least recently updated move to `evicted/` (default 40). */
  maxTopics?: number;
  /** The wolf home: its edited memory prompt templates apply (see prompt-templates.ts). Unset: the shipped defaults. */
  wolfHome?: string;
  /** Engine override (tests); built from the table when omitted. */
  engine?: Engine;
  /** Stamp for the step rows of the engine built here (EngineConfig.usageStamp): wolfd supplies the wolf's workspace and the bound item. */
  usageStamp?: () => { machine?: string; workspace?: string; item?: string };
  /** Where work Records are written (default: the Work API from WORK_ENDPOINT / WORK_TOKEN, when set). */
  workStore?: WorkRecordStore;
  /** `memory.workLog`: "append" (default when absent) appends a few log lines per task, batched by `shouldFlushWorkLog`; "fold" rewrites the whole Record. */
  workLog?: "fold" | "append";
  /** `memory.subagentMemory: on`: settle the pool under the cross-process pool lock. Default off: no lock file. */
  poolLock?: boolean;
  /** Clock (tests); append mode's age check uses it. */
  now?: () => Date;
}

export interface ConsolidationResult {
  observationsProcessed: number;
  topicsCreated: number;
  topicsMerged: number;
  topicsSkipped: number;
  claimsSubmitted: number;
  /** Work Records rewritten from tagged observations. */
  recordsWritten?: number;
  /** Tagged observations left in the pool (the Work API or model was unavailable). */
  observationsPending?: number;
  /** Earliest next attempt (ms epoch) of a Record group that is backing off, when one was skipped or failed. */
  retryAt?: number;
  /** Ids of the topics created or merged by this run (distinct, in write order). */
  topicIds?: string[];
}

/**
 * Read observations from the pool file.
 */
export async function readPool(wolfDen: string): Promise<PoolObservation[]> {
  const poolFile = join(wolfDen, ".memory", "pool", "observations.jsonl");
  if (!existsSync(poolFile)) return [];

  try {
    const content = await readFile(poolFile, "utf-8");
    return content
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as PoolObservation);
  } catch {
    return [];
  }
}

/**
 * Get pool stats without reading all content.
 */
export async function getPoolStats(wolfDen: string): Promise<{ count: number; tokens: number }> {
  const observations = await readPool(wolfDen);
  const tokens = observations.reduce(
    (sum, o) => sum + Math.ceil(o.content.length / 4),
    0
  );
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

/** Append mode batches per target by the memory package's one rule (`shouldFlushWorkLog`): the oldest pending observation decides the age. */
function dueToFlush(pendingForTarget: Array<{ recordedAt?: string; timestamp: string }>, now: Date): boolean {
  const times = pendingForTarget.map((o) => Date.parse(o.recordedAt ?? o.timestamp)).filter(Number.isFinite);
  return shouldFlushWorkLog(pendingForTarget.length, times.length ? Math.min(...times) : undefined, now.getTime());
}

type WorkObs = { id: string; timestamp: string; content: string; work: string; feature?: string };

/**
 * The work step over tagged observations: fold (rewrite the Record) or append (log lines). Append mode holds back targets
 * that `shouldFlushWorkLog` says wait (no outcome: they stay in the pool) unless `force`. Outcomes carry `target`.
 */
async function runWorkStep(a: {
  mode: "fold" | "append" | undefined;
  force?: boolean;
  engine: Engine;
  store: WorkRecordStore | undefined;
  obs: Array<{ o: PoolObservation; w: WorkObs }>;
  state?: WorkPendingState;
  ignoreBackoff?: boolean;
  src: string;
  now?: () => Date;
  onProgress?: (m: string) => void;
}): Promise<Array<WorkRecordOutcome & { target?: string }>> {
  if (a.mode === "fold") {
    return consolidateWorkRecords({
      engine: a.engine,
      store: a.store,
      ...(a.state ? { state: a.state } : {}),
      ...(a.ignoreBackoff ? { ignoreBackoff: true } : {}),
      observations: a.obs.map((x) => x.w),
      onProgress: a.onProgress,
    });
  }
  const now = (a.now ?? (() => new Date()))();
  const groups = new Map<string, Array<{ o: PoolObservation; w: WorkObs }>>();
  for (const x of a.obs) {
    const key = x.o.work || x.o.feature!;
    groups.set(key, [...(groups.get(key) ?? []), x]);
  }
  const due = [...groups.values()].filter((g) => a.force || dueToFlush(g.map((x) => x.o), now)).flat();
  if (due.length === 0 || !a.store) {
    if (due.length > 0) throw new Error("no Work API configured");
    return [];
  }
  return appendWorkLog({
    engine: a.engine,
    store: a.store,
    ...(a.state ? { pending: a.state } : {}),
    ...(a.onProgress ? { onProgress: a.onProgress } : {}),
    now: a.now,
    src: a.src,
    observations: due.map((x) => ({ id: x.w.id, timestamp: x.w.timestamp, content: x.w.content, ...(x.o.work ? { work: x.o.work } : {}), ...(x.o.feature ? { feature: x.o.feature } : {}) })),
  });
}

const poolKey = (o: PoolObservation) => `${o.recordedAt}\u0000${o.timestamp}\u0000${o.content}`;

/** What became of an observation this run handled (it goes to `.memory/pool/archive.jsonl`). */
interface Handled {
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
function settlePool(wolfDen: string, handled: Handled[], onError?: (msg: string) => void, poolLock?: boolean): Promise<void> {
  // Only with `memory.subagentMemory: on` (subagents append to this pool from other processes): read, split and
  // rewrite under the pool lock (no model call inside) so a concurrent append is never dropped. Otherwise unchanged.
  if (poolLock !== true) return settlePoolLocked(wolfDen, handled, onError);
  return withPoolFileLock(wolfDen, () => settlePoolLocked(wolfDen, handled, onError));
}

async function settlePoolLocked(wolfDen: string, handled: Handled[], onError?: (msg: string) => void): Promise<void> {
  const poolFile = join(wolfDen, ".memory", "pool", "observations.jsonl");
  if (!existsSync(poolFile) || handled.length === 0) return;

  const done = new Map(handled.map((h) => [poolKey(h.obs), h] as const));
  const lines = (await readFile(poolFile, "utf-8")).split("\n").filter((l) => l.trim());
  const parsed = lines.map((line) => { try { return JSON.parse(line) as PoolObservation; } catch { return null; } });
  // Ids over the whole pool in order: the same ones the route shows and the Records cite.
  const ids = observationIds(parsed.map((o) => o ?? { content: "" }));
  const archived: string[] = [];
  const kept: string[] = [];
  const items: ArchiveItem[] = [];
  lines.forEach((line, i) => {
    const o = parsed[i];
    const h = o ? done.get(poolKey(o)) : undefined; // unparsable lines are kept
    if (o && h) {
      archived.push(line);
      items.push({ obs: o, id: ids[i], outcome: h.outcome, target: h.target });
    } else kept.push(line);
  });

  appendArchive(wolfDen, items, onError);
  const archiveDir = join(wolfDen, ".memory", "archive");
  await mkdir(archiveDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  await writeFileAtomic(join(archiveDir, `observations-${timestamp}.jsonl`), archived.map((l) => l + "\n").join(""));
  await writeFileAtomic(poolFile, kept.map((l) => l + "\n").join(""));
}

/**
 * Consolidate pool observations directly to den topics.
 * 
 * Mirrors Pi-CLI's consolidateSession but operates on the pool directly
 * instead of session topics. After writing to den, emits deltas to KB
 * (same as /wolf:promote).
 */
export async function consolidatePool(config: ConsolidationConfig): Promise<ConsolidationResult> {
  const ids = new Set<string>();
  const result = await withPoolLock(config.wolfDen, () => consolidatePoolInner({
    ...config,
    onTopic: (t) => {
      ids.add(t.id);
      config.onTopic?.(t);
    },
  }));
  return { ...result, topicIds: [...ids] };
}

// Consolidation and a graduation drain both rewrite the pool file: one at a time per wolf den.
const poolLocks = new Map<string, Promise<unknown>>();
function withPoolLock<T>(wolfDen: string, op: () => Promise<T>): Promise<T> {
  const run = (poolLocks.get(wolfDen) ?? Promise.resolve()).then(op, op);
  const tail = run.catch(() => {});
  poolLocks.set(wolfDen, tail);
  void tail.then(() => { if (poolLocks.get(wolfDen) === tail) poolLocks.delete(wolfDen); });
  return run;
}

export interface DrainWorkConfig {
  wolfDen: string;
  engine: Engine;
  /** The Work API; absent → anything pending for these ids is an error. */
  workStore?: WorkRecordStore;
  workIds: string[];
  /** "append": fold into the log (forced, thresholds ignored). Default "fold". */
  workLog?: "fold" | "append";
  /** Label on appended lines (default "wolf"). */
  wolfName?: string;
  onProgress?: (msg: string) => void;
  onRecord?: ConsolidationConfig["onRecord"];
  /** `memory.subagentMemory: on`: settle the pool under the cross-process pool lock. */
  poolLock?: boolean;
  /** Gives up (and frees the pool lock) after this long; default 3 minutes. */
  timeoutMs?: number;
}

/**
 * Graduation: fold the pool's pending observations tagged (work or feature) with any of `workIds` into their
 * Records now (same consolidateWorkRecords as normal consolidation, but ignoring retry backoff) and remove them
 * from the pool. Other observations stay. Throws when any of them stays pending (Work API or model error), so
 * graduation stops with nothing archived. Reaches only this wolf's pool.
 */
export async function drainWorkObservations(config: DrainWorkConfig): Promise<{ folded: number; discarded: number }> {
  const { wolfDen, engine, workIds, onProgress } = config;
  const ms = config.timeoutMs ?? 3 * 60 * 1000;
  return withPoolLock(wolfDen, () => {
    // A hung model or Work API must not hold the lock: after the timeout the late result is ignored.
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { timedOut = true; reject(new Error(`timed out after ${Math.round(ms / 1000)}s`)); }, ms); });
    return Promise.race([drainInner(() => timedOut), timeout]).finally(() => clearTimeout(timer));
  });
  async function drainInner(cancelled: () => boolean): Promise<{ folded: number; discarded: number }> {
    const ids = new Set(workIds);
    const pool = await readPool(wolfDen);
    const idList = observationIds(pool);
    const idOf = new Map(pool.map((o, i) => [o, idList[i]!] as const));
    const mine = pool.filter((o) => (o.work && ids.has(o.work)) || (o.feature && ids.has(o.feature)));
    if (mine.length === 0) return { folded: 0, discarded: 0 };
    onProgress?.(`Folding ${mine.length} pending observation(s) into the Record for graduation`);
    const outcomes = await runWorkStep({
      mode: config.workLog,
      force: true,
      engine,
      store: config.workStore ?? defaultWorkStore(),
      src: config.wolfName ?? "wolf",
      obs: mine.map((o) => ({ o, w: { id: idOf.get(o)!, timestamp: o.timestamp, content: o.content, work: (o.work ?? o.feature)!, ...(o.feature ? { feature: o.feature } : {}) } })),
      onProgress,
    });
    for (const o of outcomes) if (o.status === "written") safely(() => config.onRecord?.({ work: o.target ?? o.work, observationCount: o.ids.length, ...(o.chars !== undefined ? { chars: o.chars } : {}) }));
    const status = new Map(outcomes.flatMap((o) => o.ids.map((id) => [id, o] as const)));
    const handled: Handled[] = [];
    let discarded = 0;
    for (const o of mine) {
      const out = status.get(idOf.get(o)!);
      if (out?.status === "written") handled.push({ obs: o, outcome: "written", target: out.target ?? out.work });
      else if (out?.status === "discarded") {
        handled.push({ obs: o, outcome: "discarded", target: out.reason });
        discarded++;
      }
    }
    if (cancelled()) throw new Error("cancelled");
    await settlePool(wolfDen, handled, onProgress, config.poolLock);
    onProgress?.(`Graduation drain: ${handled.length - discarded} folded, ${discarded} discarded, ${mine.length - handled.length} pending`);
    const stuck = outcomes.find((o) => o.status === "pending");
    if (stuck && stuck.status === "pending") throw new Error(`work ${stuck.work}: ${stuck.reason}`);
    return { folded: handled.length - discarded, discarded };
  }
}

async function consolidatePoolInner(
  config0: ConsolidationConfig
): Promise<ConsolidationResult> {
  // Topic ids written this run: the target of the observations folded into them.
  const topics = new Set<string>();
  const config: ConsolidationConfig = { ...config0, onTopic: (t) => { topics.add(t.id); config0.onTopic?.(t); } };
  const {
    wolfDen,
    wolfName,
    kbRoots,
    defaultDomain = "wolfpack",
    skipClaims = false,
    minObservations = 5,
    minTokens = 1000,
    onProgress,
  } = config;

  // Build domain context for consolidation prompt
  const domainCtx = config.domains && config.domains.length > 1
    ? buildDomainContext(config.domains, config.kbRoots?.kbBase)
    : "";

  // Read pool
  const pool = await readPool(wolfDen);
  const idList = observationIds(pool);
  const poolIds = new Map(pool.map((o, i) => [o, idList[i]!] as const));
  // Tagged observations are offered to the Record step every run (its backoff paces retries); only untagged ones
  // count toward the den's overflow, so a group stuck pending cannot starve them.
  const isTagged = (o: PoolObservation) => !!(o.work || o.feature);
  const untaggedPool = pool.filter((o) => !isTagged(o));
  const observations = config.poolTarget === undefined ? pool : [...overflowAbove(untaggedPool, config.poolTarget), ...pool.filter(isTagged)];
  if (observations.length === 0) {
    onProgress?.("No observations to consolidate");
    return { observationsProcessed: 0, topicsCreated: 0, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0 };
  }

  // Estimate tokens
  const totalTokens = observations.reduce(
    (sum, o) => sum + Math.ceil(o.content.length / 4),
    0
  );

  // Check minimum thresholds (skip if pool too small)
  // (Work-tagged observations bypass it: a Record rewrite is cheap and the den pass re-checks its own share.)
  if (observations.length < minObservations && totalTokens < minTokens && !observations.some(isTagged)) {
    onProgress?.(`Pool too small (${observations.length} obs, ~${totalTokens} tokens) — skipping`);
    return { observationsProcessed: 0, topicsCreated: 0, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0 };
  }

  onProgress?.(`Consolidating ${observations.length} observations (~${totalTokens} tokens)`);

  const engine = config.engine ?? createConsolidationEngine(config.table ?? loadModelTable().table, config.apiKey, config.usageStamp);

  // Observations tagged with a work item feed that item's Record, not the den.
  // written → consumed; discarded (item archived/deleted) → logged and consumed, never the den;
  // pending (Work API or model unavailable) → stays in the pool for the next run.
  const handled: Handled[] = [];
  // The one den-bound set: nothing tagged (work or feature) gets in, whatever wrote the pool line.
  const denObs = refuseTagged(observations.filter((o) => !isTagged(o)), onProgress);
  let discarded = 0;
  const denHandled = (outcome: ArchiveOutcome): Handled[] => denObs.map((obs) => ({ obs, outcome, target: [...topics].join(",") || "skipped" }));
  // Legacy mode: the model says which observations went into which topic ([oN]); a den observation is `promoted`
  // only when its own topic emitted a claim, with that topic as the target. Unmapped ones stay `den`.
  const written: Array<{ topic: string; nums: Set<number> }> = [];
  const emittedTopics = new Set<string>();
  const denOutcomes = (): Handled[] =>
    denObs.map((obs, i) => {
      const own = written.filter((w) => w.nums.has(i + 1)).map((w) => w.topic);
      if (own.length === 0) return { obs, outcome: "den" as const, target: [...topics].join(",") || "skipped" };
      const hit = own.find((t) => [...emittedTopics].some((e) => e === t || e.startsWith(`${t}~`)));
      return hit ? { obs, outcome: "promoted" as const, target: hit } : { obs, outcome: "den" as const, target: own.join(",") };
    });
  let recordsWritten = 0;
  let pending = 0;
  let retryAt: number | undefined;
  const workObs = observations.filter(isTagged);
  if (workObs.length > 0) {
    const store = config.workStore ?? defaultWorkStore();
    const outcomes = await runWorkStep({
      mode: config.workLog,
      engine,
      store,
      state: new WorkPendingState(wolfDen),
      ignoreBackoff: config.ignoreBackoff,
      // A manual consolidate (ignoreBackoff) flushes everything now, like a forced drain.
      force: config.ignoreBackoff,
      src: wolfName,
      now: config.now,
      obs: workObs.map((o) => ({ o, w: { id: poolIds.get(o)!, timestamp: o.timestamp, content: o.content, work: (o.work ?? o.feature)!, ...(o.feature ? { feature: o.feature } : {}) } })),
      onProgress,
    });
    for (const o of outcomes) if (o.status === "written") safely(() => config.onRecord?.({ work: o.target ?? o.work, observationCount: o.ids.length, ...(o.chars !== undefined ? { chars: o.chars } : {}) }));
    const status = new Map(outcomes.flatMap((o) => o.ids.map((id) => [id, o] as const)));
    for (const o of workObs) {
      const out = status.get(poolIds.get(o)!);
      if (out?.status === "written") handled.push({ obs: o, outcome: "written", target: out.target ?? out.work });
      else if (out?.status === "discarded") {
        handled.push({ obs: o, outcome: "discarded", target: out.reason });
        discarded++;
      } else pending++; // pending, or no outcome: stays in the pool, never the den
    }
    if (discarded > 0) onProgress?.(`${discarded} work observation(s) discarded (item archived or deleted)`);
    recordsWritten = outcomes.filter((o) => o.status === "written").length;
    const retries = outcomes.flatMap((o) => (o.status === "pending" && o.retryAt ? [o.retryAt] : []));
    retryAt = retries.length ? Math.min(...retries) : undefined;
    if (pending > 0) onProgress?.(`${pending} work observation(s) stay pending`);
  }
  const denTokens = denObs.reduce((sum, o) => sum + Math.ceil(o.content.length / 4), 0);
  if (denObs.length === 0 || (workObs.length > 0 && denObs.length < minObservations && denTokens < minTokens)) {
    await settlePool(wolfDen, handled, onProgress, config.poolLock);
    return { observationsProcessed: handled.length, topicsCreated: 0, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0, recordsWritten, observationsPending: pending, ...(retryAt ? { retryAt } : {}) };
  }

  if (config.sessionTopics) {
    const folded = await consolidateToSessionTopics({ ...config, sessionTopics: config.sessionTopics }, engine, denObs, domainCtx);
    // A write dropped as blind leaves its observations in the pool (the model gets them again next run), as on the legacy path.
    const kept = folded.blindDropped > 0;
    if (kept) onProgress?.(`${denObs.length} observation(s) stay in the pool: ${folded.blindDropped} write(s) were dropped as blind`);
    await settlePool(wolfDen, [...handled, ...(kept ? [] : denHandled("den"))], onProgress, config.poolLock);
    return {
      observationsProcessed: handled.length + (kept ? 0 : denObs.length),
      topicsCreated: folded.created,
      topicsMerged: folded.merged,
      topicsSkipped: folded.skipped,
      claimsSubmitted: 0,
      recordsWritten,
      observationsPending: pending,
      ...(retryAt ? { retryAt } : {}),
    };
  }

  // Ensure den structure exists
  ensureDenDirs(wolfDen);

  // Daemon wolves promote here, not via consolidateSession, so reconcile here
  // too: absorbed topics leave the den before the LLM sees it. New observations
  // on an absorbed subject start a fresh small topic instead of regrowing the
  // old one; the sweep's alias merges it into the same entry.
  if (kbRoots) {
    try {
      const r = reconcileDen(wolfDen, kbRoots, wolfName);
      onProgress?.(`reconciled: ${r.archived.length} archived, ${r.pending.length} pending`);
      for (const a of r.archived) safely(() => config.onArchive?.(a));
    } catch (err) {
      onProgress?.(`reconcile skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Read the remaining (unabsorbed) den topics for context
  // The prompt (same format as Pi-CLI orchestrator) comes from the pure builder the plan route also calls.
  onProgress?.("Running LLM consolidation...");
  const result = await callWithMergeSafety(
    engine,
    (forceFull) => buildConsolidationPrompt({ wolfDen, observations: denObs, domainCtx, ...(config.wolfHome ? { wolfHome: config.wolfHome } : {}), ...(forceFull ? { forceFull } : {}) }),
    onProgress,
  );

  // Write results directly to den (same as Pi-CLI promote step)
  const now = new Date().toISOString().replace("T", " ").slice(0, 16);
  let created = 0;
  let merged = 0;
  let skipped = 0;
  let held = 0;
  let trivialSkipped = 0;

  const topicsDir = join(wolfDen, "memory", "topics");
  const updatedTopics: Array<{
    id: string;
    title: string;
    summary: string;
    body: string;
    domain?: string;
    change: "create" | "merge";
    place?: Place;
  }> = [];

  // The LLM's domain is only a hint, and the librarian quarantines undeclared domains
  // as unclassified. Observers on single-domain wolves get no domain list and
  // invent tags ("fitness", "telegram"), so only a subscribed domain survives;
  // anything else falls back to the wolf's default domain, or, when the default is
  // itself not subscribed (e.g. "wolfpack" on a personal-only wolf), to its first
  // subscribed domain: the emit guard refuses any other hint, so the topic would
  // otherwise be skipped forever.
  const allowedList = config.domains?.length ? config.domains : [defaultDomain];
  const domainOf = (d: string | undefined) => subscribedDomain(d, defaultDomain, allowedList);

  for (const action of result.actions) {
    if (action.action === "skip" || !action.result) {
      skipped++;
      onProgress?.(`  skipped: ${action.reasoning}`);
      continue;
    }

    const focusDen = denLayout(wolfDen) === "focus";
    const prior = focusDen ? readDenTopicStates(wolfDen).get(action.result.id) : undefined;
    const isUpdate = focusDen ? !!prior : existsSync(join(topicsDir, `${action.result.id}.md`));
    const change: "create" | "merge" = isUpdate ? "merge" : "create";
    const place = focusDen ? placeForCited(action.sources, denObs, prior?.place) : undefined;

    const gate = gateDenTopic(action.result);
    writeDenTopic(wolfDen, {
      id: action.result.id,
      title: action.result.title,
      summary: action.result.summary,
      updated: now,
      body: action.result.body,
      domain: domainOf(action.result.domain),
      ...gate,
    }, undefined, place);

    const res = action.result;
    written.push({ topic: res.id, nums: new Set((action.sources ?? []).map((s) => Number(/\d+/.exec(s)?.[0])).filter((n) => n > 0)) });
    safely(() => config.onTopic?.({ id: res.id, domain: domainOf(res.domain), change, scope: "den", observationCount: denObs.length }));
    onProgress?.(`  ${change === "merge" ? "updated" : "created"}: ${action.result.title}`);
    if (action.result.body.length > TOPIC_SOFT_CAP) onProgress?.(`  topic over ${TOPIC_SOFT_CAP} chars (${action.result.body.length}): ${action.result.id} — should be split by subject`);
    if (isUpdate) merged++;
    else created++;
    if (!gate.promotable) {
      held++;
      onProgress?.(`  held back (not promotable): ${action.result.id} — ${gate.promotableReason}`);
      continue;
    }

    updatedTopics.push({
      id: action.result.id,
      title: action.result.title,
      summary: action.result.summary,
      body: action.result.body,
      domain: domainOf(action.result.domain),
      change,
      ...(place ? { place } : {}),
    });
  }

  // Distill each changed topic into KB-grade contributions and emit them
  // (same as Pi-CLI promote; see @wolfpack/memory distill). Unchanged raw
  // topics cost no LLM call; a failed distill leaves the topic pending.
  let claimsSubmitted = 0;

  if (!skipClaims && kbRoots && updatedTopics.length > 0) {
    onProgress?.("Distilling and emitting to KB...");
    const stats = await promoteTopics(updatedTopics, {
      engine,
      kb: kbPortFor(kbRoots),
      roots: kbRoots,
      wolf: wolfName,
      defaultDomain,
      allowedDomains: config.domains,
      onProgress,
      onEmit: (c) => emittedTopics.add(c.denTopicId),
      onHold: (t, reason) =>
        writeDenTopic(wolfDen, { ...t, updated: now, domain: t.domain, promotable: false, promotableReason: reason }, undefined, updatedTopics.find((u) => u.id === t.id)?.place),
    });
    claimsSubmitted = stats.emitted;
    trivialSkipped += stats.trivialSkipped;
    held += stats.held;
    onProgress?.(`  distill: ${stats.distilled} distilled, ${stats.split} split, ${stats.held} held, ${stats.pending} pending`);
  }

  // Regenerate den index
  renderDenIndex(wolfDen);
  // Archive processed observations (move to .memory/archive/)
  await settlePool(wolfDen, [...handled, ...denOutcomes()], onProgress, config.poolLock);
  // The marker comes last: if settling the pool failed, the run did not finish and the old marker stays.
  await writeConsolidateState(wolfDen, readPlacedDenTopics(wolfDen), markerScope());

  onProgress?.(`Done: ${created} created, ${merged} updated, ${skipped} skipped, ${held} held back, ${trivialSkipped} trivial, ${claimsSubmitted} emitted to KB`);

  return {
    observationsProcessed: handled.length + denObs.length,
    topicsCreated: created,
    topicsMerged: merged,
    topicsSkipped: skipped,
    claimsSubmitted,
    recordsWritten,
    observationsPending: pending,
    ...(retryAt ? { retryAt } : {}),
  };
}

/** Consolidation engine from the table: the consolidate step on its tier (smart). */
function createConsolidationEngine(table: ModelTable, apiKey: string | undefined, usageStamp?: () => { machine?: string; workspace?: string; item?: string }): Engine {
  const steps = engineSteps(table);
  const tier = table.tiers[table.steps.consolidate.tier];
  return createEngine({
    provider: tier.provider,
    apiKey,
    defaultModel: steps.consolidate.model,
    ...(usageStamp ? { usageStamp } : {}),
    steps: { consolidate: steps.consolidate, distill: steps.distill, workRecord: steps.workRecord, workLog: steps.workLog, workDistill: steps.workDistill, workCompact: steps.workCompact },
  });
}

/** The Work API from the environment; undefined when it is not configured (tagged observations then stay pending). */
function defaultWorkStore(): WorkRecordStore | undefined {
  const w = wolfWorkIdentity(process.env, process.env.WOLF_NAME);
  const store = new HttpWorkRecordStore(w.endpoint, w.token, undefined, w.wolf);
  return store.configured ? store : undefined;
}

/**
 * One consolidation call. A topic sent as an index line only is never overwritten blind: when the model merges
 * into one, the call is repeated once with those topics' full bodies, and the repeat's answer replaces the first.
 * A write still aimed at an index-only topic after that is dropped, so a body the model never saw is never replaced.
 */
async function callWithMergeSafety(
  engine: Engine,
  build: (forceFull?: ReadonlySet<string>) => BuiltConsolidationPrompt,
  onProgress?: (msg: string) => void,
): Promise<ConsolidationResultOut & { blindDropped: string[]; blindActions: ConsolidationResultOut["actions"] }> {
  let built = build();
  let result = await callOnce(engine, built);
  const aimed = (r: ConsolidationResultOut, index: readonly string[]): string[] => {
    const ids = r.actions.flatMap((a) => (a.action === "skip" ? [] : [a.result?.id, a.mergeTargetId ?? undefined]));
    return [...new Set(ids.filter((id): id is string => !!id && index.includes(id)))];
  };
  const targets = aimed(result, built.index);
  if (targets.length === 0) return { ...result, blindDropped: [], blindActions: [] };
  onProgress?.(`Re-sending ${targets.length} index-only topic(s) in full: ${targets.join(", ")}`);
  built = build(new Set(targets));
  result = await callOnce(engine, built);
  const blind = aimed(result, built.index);
  if (blind.length === 0) return { ...result, blindDropped: [], blindActions: [] };
  onProgress?.(`  dropped writes to topics the model never saw in full: ${blind.join(", ")}`);
  const isBlind = (a: ConsolidationResultOut["actions"][number]) => a.action !== "skip" && [a.result?.id, a.mergeTargetId ?? undefined].some((id) => !!id && blind.includes(id));
  return { ...result, blindDropped: blind, blindActions: result.actions.filter(isBlind), actions: result.actions.filter((a) => !isBlind(a)) };
}

/** Consecutive blind drops after which the non-blind writes are applied and the batch is archived. */
const MAX_BLIND_DROPS = 2;

/** Pi's session consolidation (orchestrator.consolidatePool) over durable pool observations. */
async function consolidateToSessionTopics(
  config: ConsolidationConfig & { sessionTopics: SessionTopicsLocation },
  engine: Engine,
  observations: PoolObservation[],
  domainCtx: string,
): Promise<{ created: number; merged: number; skipped: number; blindDropped: number }> {
  const { onProgress } = config;
  // Defense in depth: anything still tied to a work item never becomes a session topic (promote would carry it to the KB).
  observations = refuseTagged(observations, onProgress);
  const root = join(config.sessionTopics.memoryRoot, config.sessionTopics.sessionId);
  // No count-based eviction before the call: the model sees every topic (changed ones in full, the rest as index lines). The 180 KB cap is enforced after the run.
  const existing = readTopics(root);
  // A previous blind drop in this scope: the topics the model aimed at go in full this time so it can merge legitimately.
  const scope = markerScope(config.sessionTopics);
  const prior = readConsolidateState(config.wolfDen, scope);
  const priorDrops = prior?.blindDrops ?? 0;
  const aimedBefore = prior?.aimed ?? [];
  const build = (forceFull?: ReadonlySet<string>) =>
    buildConsolidationPrompt({ wolfDen: config.wolfDen, sessionTopics: config.sessionTopics, observations, domainCtx, ...(config.wolfHome ? { wolfHome: config.wolfHome } : {}), forceFull: new Set([...aimedBefore, ...(forceFull ?? [])]) });
  const system = build().system;

  onProgress?.("Running LLM consolidation into session topics...");
  const result = await callWithMergeSafety(engine, build, onProgress);
  if (result.blindDropped.length > 0) {
    if (priorDrops + 1 < MAX_BLIND_DROPS) {
      // All or nothing: write none of the actions and keep the batch, so nothing is folded twice.
      await recordBlindDrop(config.wolfDen, scope, priorDrops + 1, result.blindDropped);
      onProgress?.(`  blind drop ${priorDrops + 1}: nothing written, the batch stays in the pool`);
      return { created: 0, merged: 0, skipped: 0, blindDropped: result.blindDropped.length };
    }
    onProgress?.(`  blind drop again (${result.blindDropped.join(", ")}): applying the other writes and draining the batch`);
    // Lossless: a blind write's content never replaces a body the model did not see, but it is not thrown away either.
    // It lands in a new topic that names its intended target; a later run can merge the two.
    const taken = new Set(existing.map((t) => t.id));
    let saved = 0;
    for (const a of result.blindActions) {
      if (!a.result) continue;
      const target = [a.result.id, a.mergeTargetId ?? undefined].find((id) => !!id && result.blindDropped.includes(id)) ?? a.result.id;
      let id = `${target}-unmerged`;
      for (let n = 2; taken.has(id); n++) id = `${target}-unmerged-${n}`;
      if (!isSafeSegment(id)) continue;
      taken.add(id);
      result.actions.push({ ...a, action: "create", mergeTargetId: null, result: { ...a.result, id, summary: `Meant to be merged into topic ${target}: ${a.result.summary}`, body: `Meant to be merged into topic ${target} (dropped as a blind write; merge it in a later run).\n\n${a.result.body}` } });
      saved++;
    }
    onProgress?.(`  kept ${saved} blind write(s) as new topics`);
  }

  const now = new Date().toISOString().replace("T", " ").slice(0, 16);
  // As pi: a dropped topic domain falls back to the batch's domain when the batch has exactly one.
  const batchDomains = new Set(observations.map((o) => o.domain).filter(Boolean));
  const soleDomain = batchDomains.size === 1 ? [...batchDomains][0] : undefined;

  // Where this run's notes came from: thread ids and any work/feature ids, plus the newest observation time.
  const runSources = [...new Set(observations.flatMap((o) => [o.thread ? `thread:${o.thread}` : "", o.work ?? "", o.feature ?? "", o.origin?.work ?? "", o.origin?.feature ?? ""]).filter(Boolean))];
  const runLastNote = observations.map((o) => o.timestamp).sort().at(-1);
  let created = 0;
  let merged = 0;
  let skipped = 0;
  // A topic over TOPIC_CHAR_CAP is sent back once, asking for a split by subject. Every part must be under the cap;
  // otherwise the oversized write is dropped and the original topic stays as it was.
  const actions: typeof result.actions = [];
  for (const action of result.actions) {
    const big = action.action !== "skip" && action.result && action.result.body.length > TOPIC_CHAR_CAP ? action.result : undefined;
    if (!big) {
      actions.push(action);
      continue;
    }
    let parts: typeof result.actions | undefined;
    try {
      const split = await engine.call("consolidate", ConsolidationResultSchema, {
        system,
        prompt: `The topic below is ${big.body.length} characters, over the ${TOPIC_CHAR_CAP}-character cap. Please split it by subject into separate topics, each body under ${TOPIC_CHAR_CAP} characters, losing no facts. Return one create action per part, each with its own id.\n\n### ${big.id} — ${big.title}\nSummary: ${big.summary}\n\n${big.body}`,
      });
      const ok = split.actions.length > 1 && split.actions.every((a) => a.action !== "skip" && a.result && a.result.body.length <= TOPIC_CHAR_CAP && isSafeSegment(a.result.id));
      // Merge-safety: a part may only carry the original id or a genuinely new one. One aimed at another existing
      // topic would overwrite a body the model never saw, so the whole split is refused and the original stays.
      const safe = split.actions.every((a) => !a.result || a.result.id === big.id || !existing.some((t) => t.id === a.result!.id));
      if (ok && safe) parts = split.actions;
    } catch {
      parts = undefined;
    }
    if (!parts) {
      skipped++;
      onProgress?.(`  split of ${big.id} failed; the original stays unchanged`);
      continue;
    }
    const orig = existing.find((t) => t.id === big.id);
    if (orig && !parts.some((p) => p.result?.id === big.id)) retireTopic(root, orig, new Date());
    actions.push(...parts);
  }
  for (const action of actions) {
    if (action.action === "skip" || !action.result) {
      skipped++;
      continue;
    }
    const r = action.result;
    if (!isSafeSegment(r.id)) {
      skipped++;
      onProgress?.(`  skipped topic with unsafe id ${JSON.stringify(r.id)}`);
      continue;
    }
    const isUpdate = existing.some((t) => t.id === r.id);
    // The model never saw an evicted topic. A merge into an evicted id therefore starts a fresh topic, and the old
    // body is kept as `<id>-evicted-<stamp>` (file and frontmatter id), so nothing is lost and promote reads both.
    if (!isUpdate) setAsideEvicted(root, r.id);
    const prev = existing.find((t) => t.id === r.id);
    const place = denLayout(config.wolfDen) === "focus" ? placeForCited(action.sources, observations, prev?.place ? parsePlace(prev.place) : undefined) : undefined;
    writeTopic(root, {
      ...(place ? { place: placeKey(place) } : {}),
      id: r.id, title: r.title, summary: r.summary, updated: now, body: r.body, domain: r.domain || soleDomain,
      sources: [...new Set([...(prev?.sources ?? []), ...runSources])],
      ...(runLastNote ? { lastNote: prev?.lastNote && prev.lastNote > runLastNote ? prev.lastNote : runLastNote } : prev?.lastNote ? { lastNote: prev.lastNote } : {}),
      ...(prev?.keepLocal ? { keepLocal: true } : {}),
      ...(() => {
        const hint = prev?.routingHint ?? (!isUpdate && config.resolveEntry ? targetHint(config.wolfDen, r.id, config.resolveEntry) : null);
        return hint ? { routingHint: hint } : {};
      })(),
    });
    safely(() => config.onTopic?.({ id: r.id, domain: r.domain || soleDomain, change: isUpdate ? "merge" : "create", scope: "session", observationCount: observations.length }));
    onProgress?.(`  ${isUpdate ? "updated" : "created"} session topic: ${r.title}`);
    if (isUpdate) merged++;
    else created++;
  }
  const capped = enforceByteCap({ den: config.wolfDen, root });
  if (capped.retired.length || capped.evicted.length) onProgress?.(`  180 KB cap: ${capped.retired.length} retired, ${capped.evicted.length} moved to evicted/`);
  renderIndex(root);
  await writeConsolidateState(config.wolfDen, readTopics(root), markerScope(config.sessionTopics));
  onProgress?.(`Done: ${created} session topic(s) created, ${merged} updated, ${skipped} skipped`);
  return { created, merged, skipped, blindDropped: 0 };
}

export interface PromoteSessionConfig {
  wolfDen: string;
  wolfName: string;
  engine: Engine;
  kbRoots?: KbRoots;
  defaultDomain?: string;
  /** The wolf's subscribed domains. A topic tagged outside them is emitted under a subscribed one. Omitted: `WOLF_DOMAINS` (set by the harness from wolf.yaml), else `defaultDomain`. */
  domains?: readonly string[];
  /** The wolf's own env (the extension's `context.env`), read for `WOLF_DOMAINS` when `domains` is omitted. Default: process.env. */
  env?: NodeJS.ProcessEnv;
  onProgress?: (msg: string) => void;
  /** Called per contribution written to the KB inbox (metadata only). */
  onEmit?: (c: { id: string; denTopicId: string; domain: string }) => void;
  /** Called per den topic the promote's reconcile step archived (`entryId` null: rejected). */
  onArchive?: (a: { id: string; entryId: string | null }) => void;
  /** Promote only these session topics (the promote pass chooses). Omitted: all. */
  onlyIds?: readonly string[];
  /** Resolved routing hints by topic id: the emit target for that topic. */
  targets?: Record<string, string>;
}

/**
 * Pi's promote: session topics → den topics → distilled contributions in the KB inbox. consolidateSession runs
 * reconcileDen first (when kbRoots is set), so absorbed topics leave the den before the promote reads it.
 */
export function promoteSessionTopics(config: PromoteSessionConfig): Promise<ConsolidateResult> {
  const loc = durableSessionTopics(config.wolfDen);
  return consolidateSession({
    engine: config.engine,
    den: { denRoot: config.wolfDen, wolfName: config.wolfName },
    memoryRoot: loc.memoryRoot,
    sessionId: loc.sessionId,
    kbRoots: config.kbRoots,
    ...(config.kbRoots ? { kb: kbPortFor(config.kbRoots, config.env) } : {}),
    defaultDomain: config.defaultDomain,
    allowedDomains: config.domains?.length ? config.domains : envDomains(config.env),
    skipClaims: false,
    ...(config.onlyIds ? { onlyIds: config.onlyIds } : {}),
    ...(config.targets ? { targets: config.targets } : {}),
    onProgress: config.onProgress,
    onEmit: config.onEmit,
    onArchive: config.onArchive,
  });
}
