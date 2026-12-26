/**
 * Pi-durable consolidation (session mode): read observations from .memory/pool/observations.jsonl, feed work-tagged ones
 * to their item's Record, fold the rest by LLM into session topics under .memory/sessions/<id>/ and archive the processed
 * observations. No den write and no claims: promoteSessionTopics later moves session topics to the den and emits distilled
 * contributions to the KB inbox.
 */
export { readPool, getPoolStats, type PoolObservation } from "./pool.js";
export { drainWorkObservations, type DrainWorkConfig } from "./work-step.js";
export { durableSessionTopics, DURABLE_SESSION_ID, type SessionTopicsLocation } from "./session-fold.js";
import { join } from "node:path";
import { loadModelTable, type Engine, type ModelTable } from "@wolfpack/engine";
import {
  buildDomainContext,
  consolidateSession,
  type ConsolidateResult,
  envDomains,
  type WorkRecordStore,
  refuseTagged,
  WorkPendingState,
  observationIds,
  shouldFlushWorkLog,
  type ArchiveOutcome,
} from "../index.js";
import { type KbRoots } from "@wolfpack/kb-core";
import { kbPortFor } from "./kb-port.js";
import { readPool, overflowAbove, settlePool, withPoolLock, safely, type PoolObservation, type Handled } from "./pool.js";
import { runWorkStep } from "./work-step.js";
import { consolidateToSessionTopics, createConsolidationEngine, defaultWorkStore, durableSessionTopics, type SessionTopicsLocation } from "./session-fold.js";

export interface ConsolidatedTopic {
  id: string;
  domain?: string;
  change: "create" | "merge";
  scope: "session" | "den";
  /** Observations in the batch this topic was folded from. */
  observationCount: number;
}

export interface ConsolidationConfig {
  /** Where the pool folds to (pi's /wolf:consolidate); a later promoteSessionTopics moves the topics to the den and the KB inbox. */
  sessionTopics: SessionTopicsLocation;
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
  /** Unused by consolidatePool since the legacy pool-to-den path was removed; kept so existing callers compile. */
  defaultDomain?: string;
  /** Wolf's subscribed domains (enables per-observation domain routing) */
  domains?: string[];
  /** Unused by consolidatePool since the legacy pool-to-den path was removed; kept so existing callers compile. */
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
  /** Called per session topic written. Metadata only. */
  onTopic?: (t: ConsolidatedTopic) => void;
  /** Called per Record rewritten from tagged observations. `work` is the item that holds the Record (the feature when the Record lives there). Metadata only. */
  onRecord?: (r: { work: string; observationCount: number; chars?: number }) => void;
  /** Unused by consolidatePool since the legacy pool-to-den path was removed; kept so existing callers compile (promote takes its own). */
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

export async function consolidatePool(config: ConsolidationConfig): Promise<ConsolidationResult> {
  const ids = new Set<string>();
  const result = await withPoolLock(config.wolfDen, () =>
    consolidatePoolInner({
      ...config,
      onTopic: (t) => {
        ids.add(t.id);
        config.onTopic?.(t);
      },
    }),
  );
  return { ...result, topicIds: [...ids] };
}

async function consolidatePoolInner(config0: ConsolidationConfig): Promise<ConsolidationResult> {
  // Topic ids written this run: the target of the observations folded into them.
  const topics = new Set<string>();
  const config: ConsolidationConfig = {
    ...config0,
    onTopic: (t) => {
      topics.add(t.id);
      config0.onTopic?.(t);
    },
  };
  const { wolfDen, wolfName, kbRoots, minObservations = 5, minTokens = 1000, onProgress } = config;

  // Build domain context for consolidation prompt
  const domainCtx = config.domains && config.domains.length > 1 ? buildDomainContext(config.domains, config.kbRoots?.kbBase) : "";

  // Read pool
  const pool = await readPool(wolfDen, onProgress);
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
  const totalTokens = observations.reduce((sum, o) => sum + Math.ceil(o.content.length / 4), 0);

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
  const denObs = refuseTagged(
    observations.filter((o) => !isTagged(o)),
    onProgress,
  );
  let discarded = 0;
  const denHandled = (outcome: ArchiveOutcome): Handled[] => denObs.map((obs) => ({ obs, outcome, target: [...topics].join(",") || "skipped" }));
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
      obs: workObs.map((o) => ({
        o,
        w: { id: poolIds.get(o)!, timestamp: o.timestamp, content: o.content, work: (o.work ?? o.feature)!, ...(o.feature ? { feature: o.feature } : {}) },
      })),
      onProgress,
    });
    for (const o of outcomes)
      if (o.status === "written")
        safely(() => config.onRecord?.({ work: o.target ?? o.work, observationCount: o.ids.length, ...(o.chars !== undefined ? { chars: o.chars } : {}) }));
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
    return {
      observationsProcessed: handled.length,
      topicsCreated: 0,
      topicsMerged: 0,
      topicsSkipped: 0,
      claimsSubmitted: 0,
      recordsWritten,
      observationsPending: pending,
      ...(retryAt ? { retryAt } : {}),
    };
  }

  const folded = await consolidateToSessionTopics(config, engine, denObs, domainCtx);
  // A write dropped as blind leaves its observations in the pool (the model gets them again next run).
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
