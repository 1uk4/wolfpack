/**
 * Memory orchestrator — the agent-agnostic coordinator.
 *
 * This is the main entry point that any agent runtime calls.
 * It owns the full lifecycle:
 *   1. Observe new conversation chunks → buffer observations
 *   2. Consolidate overflow → session topic files
 *   3. On session end → promote to den (wolf memory)
 *   4. Auto-claim → submit to Librarian
 *
 * The orchestrator is stateful per-session but never imports any
 * agent-specific code. The runtime feeds it events and content.
 */
import type { Engine } from "@wolfpack/engine";
import { CONSOLIDATE_SYSTEM } from "@wolfpack/engine";
import { SESSION_CONSOLIDATION_USER_PROMPT } from "../config/prompts/consolidations.js";
import { fillPromptTemplate } from "../config/prompts/template.js";
import type { AgentRuntime, ConversationChunk } from "../pool/runtime.js";
import { observe } from "../observer/observe.js";
import { buildDomainContext } from "../observer/domain-context.js";
import { ConsolidationResultSchema } from "../pool/schemas.js";
import { renderExistingSection } from "../den/existing-section.js";
import type { Observation, LedgerEvent } from "../ledger/types.js";
import { foldLedger, poolTokens, selectPromotionOverflow } from "../ledger/fold.js";
import { sessionMemoryRoot, readTopics, readJourney, writeTopic, renderIndex } from "../session/memory.js";
import { consolidateSession, type ConsolidateResult } from "./consolidate.js";
import type { DenConfig } from "../den/den.js";
import type { KbRoots } from "@wolfpack/kb-core";
import type { KbPort } from "../kb-port/kb-port.js";
import { consolidateWorkRecords, type WorkRecordOutcome, type WorkRecordStore } from "../work-log/work-record.js";
import { appendWorkLog } from "../work-log/work-log.js";
import { WorkPendingState, appendArchive, type ArchiveItem } from "../work-log/work-pending.js";
import { observationIds } from "../pool/observation-id.js";

/** `memory.workLog: append`: flush a target's pending observations once this many wait for it... */
export const WORK_LOG_FLUSH_COUNT = 6;
/** ...or once the oldest of them is this old (ms). */
export const WORK_LOG_FLUSH_AGE_MS = 10 * 60 * 1000;

/**
 * The batching rule of append mode, per target: flush at `WORK_LOG_FLUSH_COUNT` pending observations or when the oldest
 * is `WORK_LOG_FLUSH_AGE_MS` old. `oldestAt` and `nowMs` are epoch ms; an unknown age (undefined) never triggers by itself.
 */
export function shouldFlushWorkLog(pendingCount: number, oldestAt: number | undefined, nowMs: number): boolean {
  if (pendingCount <= 0) return false;
  if (pendingCount >= WORK_LOG_FLUSH_COUNT) return true;
  return oldestAt !== undefined && nowMs - oldestAt >= WORK_LOG_FLUSH_AGE_MS;
}

/** The work item a session is bound to right now. */
export interface BoundWork {
  taskId: string;
  featureId?: string | null;
}

export interface OrchestratorConfig {
  /** Tokens per observer chunk */
  chunkTokens: number;
  /** Pool size that triggers consolidation */
  consolidateAtPoolTokens: number;
  /** Target pool size after consolidation */
  poolTargetTokens: number;
  /** Max parallel observers */
  observerConcurrency: number;
  /** KB roots; when set, promotion emits contribution deltas to the librarian. */
  kbRoots?: KbRoots;
  /** The KB door; needed with `kbRoots` for promotion to emit. */
  kb?: KbPort;
  /** Default domain hint for emitted deltas (default: "wolfpack"). */
  defaultDomain?: string;
  /** All domains the wolf subscribes to. Enables per-observation domain classification. */
  domains?: string[];
  /** Path to KB base directory (for building domain context). */
  kbBasePath?: string;
  /**
   * The task the session is bound to, read at observation time. While one is
   * bound, observations are stamped `work: <task id>`; they feed that item's
   * Record instead of den topics.
   */
  getBoundWork?: () => BoundWork | null | undefined;
  /** `memory.generalToDen`: observations the observer flags `general` skip the work tag (origin only) and go to the den. Default off. */
  generalToDen?: boolean;
  /** `memory.workLog`: `append` (default when absent) adds lines to the task's or feature's own log, batched; `fold` rewrites the Record from work observations. */
  workLog?: "fold" | "append";
  /** Clock in epoch ms (tests). */
  now?: () => number;
  /** Where Records are written (the Work API). Absent: tagged observations fall back to the den. */
  workRecordStore?: WorkRecordStore;
  /** The wolf's den root: the discard log and retry state live in `<denRoot>/.memory/pool/` (default: WOLF_DEN; none: not persisted). */
  denRoot?: string;
}

export const DEFAULT_CONFIG: OrchestratorConfig = {
  chunkTokens: 5000,
  consolidateAtPoolTokens: 20000,
  poolTargetTokens: 10000,
  observerConcurrency: 4,
};

export interface MemoryOrchestrator {
  /**
   * Process new conversation content. Call this when the runtime has
   * new chunks to observe. Fires observers for each chunk, commits
   * results to the ledger, and triggers consolidation if needed.
   */
  processChunks(chunks: ConversationChunk[]): Promise<void>;

  /**
   * Force consolidation now (ignores threshold).
   */
  consolidateNow(): Promise<void>;

  /**
   * Promote session memory to wolf den. Call on session end.
   * Resolves with the consolidation result (counts + per-topic details).
   */
  promoteToWolfMemory(denConfig: DenConfig): Promise<ConsolidateResult>;

  /**
   * Get the current observation buffer for context injection.
   */
  getActiveObservations(): Observation[];

  /**
   * Change the domain stamped on observations the observer leaves untagged.
   * Applies to observations recorded from now on; already-pooled ones keep
   * the domain they were stamped with.
   */
  setDefaultDomain(domain: string): void;

  /**
   * Get the session memory root path.
   */
  getMemoryRoot(): string;

  /**
   * Graduation: fold this session's pending observations tagged with any of these work ids (a tag on the item or on
   * its feature) into their Records now, ignoring retry backoff, and drop them from the pool. Serialized with
   * consolidation. Rejects when any stays pending, so graduation can stop before anything is archived. Only this
   * session's ledger is reachable.
   */
  drainWork(workIds: string[], opts?: { timeoutMs?: number }): Promise<{ folded: number; discarded: number }>;

  /**
   * Append mode: write the pending work observations to their logs now, ignoring the batching thresholds (and retry
   * backoff stays in force). `targets` limits it to those task/feature ids. Serialized with consolidation. No-op in
   * fold mode. Never rejects: what cannot be written stays in the pool.
   */
  flushWorkLog(targets?: string[]): Promise<{ written: number; pending: number }>;
}

/**
 * Create an orchestrator for a session.
 */
export function createOrchestrator(engine: Engine, runtime: AgentRuntime, config: Partial<OrchestratorConfig> = {}): MemoryOrchestrator {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const memRoot = sessionMemoryRoot(runtime.cwd, runtime.sessionId);
  const appendMode = cfg.workLog !== "fold";
  const nowMs = () => (cfg.now ?? Date.now)();
  /** When this process first saw a tagged observation (by timestamp). Observations restored from the ledger fall back to their own timestamp. */
  const firstSeen = new Map<string, number>();

  // Build domain context once at startup for per-observation classification
  const domainContext = cfg.domains && cfg.domains.length > 1 ? buildDomainContext(cfg.domains, cfg.kbBasePath ?? cfg.kbRoots?.kbBase) : "";

  // In-memory ledger events (also persisted via runtime)
  // The runtime stores generic LedgerEntry; we extract the typed data.
  let ledgerEvents: LedgerEvent[] = runtime
    .readLedger()
    .map((entry) => entry.data as LedgerEvent)
    .filter((e): e is LedgerEvent => e != null && typeof e === "object" && "type" in e);

  function appendEvent(event: LedgerEvent): void {
    ledgerEvents.push(event);
    runtime.appendLedger({
      type: event.type,
      timestamp: new Date().toISOString(),
      data: event,
    });
  }

  function estimateTokens(text: string): number {
    // Rough estimate: ~4 chars per token
    return Math.ceil(text.length / 4);
  }

  /**
   * Assign unique timestamps to observations.
   * Mirrors OM's assignObservationTimestamps: normalizes minute-resolution
   * model timestamps ("YYYY-MM-DD HH:MM") to second-resolution ids
   * ("YYYY-MM-DDTHH:MM:00") and appends ".01", ".02" for collisions.
   */
  function assignUniqueTimestamps<T extends { timestamp: string; content: string }>(observations: T[]): T[] {
    const used = new Set<string>();
    // Seed with already-known timestamps from the ledger
    const folded = foldLedger(ledgerEvents);
    for (const ts of folded.byTimestamp.keys()) used.add(ts);

    const pad = (n: number) => n.toString().padStart(2, "0");

    // Normalize "YYYY-MM-DD HH:MM" → "YYYY-MM-DDTHH:MM:00"
    function toBase(modelTs: string): string {
      const m = modelTs.trim().match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/);
      if (m) return `${m[1]}T${m[2]}:00`;
      // Already has seconds or is ISO — use as-is
      return modelTs.replace(" ", "T");
    }

    return observations.map((o) => {
      const base = toBase(o.timestamp);
      let ts = base;
      if (used.has(ts)) {
        let suffix = 1;
        do {
          ts = `${base}.${pad(suffix)}`;
          suffix++;
        } while (used.has(ts));
      }
      used.add(ts);
      return { ...o, timestamp: ts };
    });
  }

  async function processChunks(chunks: ConversationChunk[]): Promise<void> {
    // Observe each chunk (could parallelize later)
    for (const chunk of chunks) {
      const result = await observe({ engine, chunkText: chunk.text, domainContext: domainContext || undefined, generalFlag: cfg.generalToDen === true });

      if (result.observations.length > 0) {
        const uniqueObs = assignUniqueTimestamps(result.observations);
        // Stamp untagged observations with the domain current at observe
        // time, so a later domain switch can't reroute them at promote.
        let bound: BoundWork | null | undefined;
        try {
          bound = cfg.getBoundWork?.();
        } catch {
          bound = undefined;
        }
        const observations: Observation[] = uniqueObs.map((o) => {
          const ids = bound?.taskId ? { work: bound.taskId, ...(bound.featureId ? { feature: bound.featureId } : {}) } : null;
          // General observations (preferences, rules, tooling facts) go to the den: keep the bound ids as origin only.
          const toDen = !!ids && cfg.generalToDen === true && o.general === true;
          return {
            timestamp: o.timestamp,
            content: o.content,
            tokenCount: estimateTokens(o.content),
            domain: o.domain || cfg.defaultDomain,
            ...(ids ? (toDen ? { origin: ids } : ids) : {}),
          };
        });

        appendEvent({
          type: "observations_recorded",
          observations,
          coversUpToId: chunk.id,
        });
        if (appendMode) for (const o of observations) if (o.work || o.feature) firstSeen.set(o.timestamp, nowMs());

        runtime.notify?.(`memory: +${observations.length} observations`, "info");
      }
    }

    if (appendMode) {
      // Like flushWorkLog: a failed flush leaves the observations pending and must not reject processChunks.
      await serialized(() => flushAppendBody(false)).catch((err) => {
        runtime.notify?.(`memory: work log flush failed: ${err instanceof Error ? err.message : err}`, "warning");
      });
    }

    // Check if consolidation is needed
    const folded = foldLedger(ledgerEvents);
    if (poolTokens(folded.activeObservations) >= cfg.consolidateAtPoolTokens) {
      await runConsolidation();
    }
  }

  // Consolidation and promotion mutate the same session topics on disk, and
  // each snapshots the pool when it starts. Run them one at a time so a
  // background /wolf:promote, the auto-consolidation trigger and a shutdown
  // save can't consolidate the same observations twice or interleave topic
  // writes. Each run re-folds the ledger when it gets the lock, and tombstones
  // only the observations it consolidated, so observations recorded meanwhile
  // stay in the pool.
  let memoryOpTail: Promise<unknown> = Promise.resolve();
  function serialized<T>(op: () => Promise<T>): Promise<T> {
    const run = memoryOpTail.then(op, op);
    memoryOpTail = run.catch(() => {});
    return run;
  }

  let warnedNoDen = false;

  function runConsolidation(forceAll: boolean = false): Promise<void> {
    return serialized(() => consolidatePool(forceAll));
  }

  /**
   * Apply Record/log outcomes to the pool, the one writer for both modes: written/discarded leave the pool (dropped
   * event) and go to the archive with outcome and target; pending (or no outcome) stays.
   */
  function settleTagged(
    tagged: Observation[],
    idOf: Map<Observation, string>,
    outcomes: Array<Pick<WorkRecordOutcome, "ids" | "status" | "work"> & { reason?: string }>,
    coversUpToId: string | undefined,
    poolRoot: string | undefined,
  ): { consumed: string[]; held: string[] } {
    const status = new Map(outcomes.flatMap((o) => o.ids.map((id) => [id, o] as const)));
    const consumed: string[] = [];
    const held: string[] = [];
    const archived: ArchiveItem[] = [];
    for (const o of tagged) {
      const out = status.get(idOf.get(o)!);
      if (out?.status === "written") {
        consumed.push(o.timestamp);
        archived.push({ obs: o, id: idOf.get(o), outcome: "written", target: out.work });
      } else if (out?.status === "discarded") {
        consumed.push(o.timestamp);
        archived.push({ obs: o, id: idOf.get(o), outcome: "discarded", target: out.reason ?? "" });
      } else held.push(o.timestamp); // pending or no outcome: never the den
    }
    if (consumed.length > 0) {
      appendEvent({ type: "observations_dropped", observationTimestamps: consumed, coversUpToId: coversUpToId ?? "" });
      for (const t of consumed) firstSeen.delete(t);
    }
    // The archive skips an observation it already holds, so a failed drop that reruns does not log twice.
    if (poolRoot) appendArchive(poolRoot, archived, (m) => runtime.notify?.(`memory: ${m}`, "warning"));
    const discarded = archived.filter((a) => a.outcome === "discarded").length;
    if (discarded > 0) runtime.notify?.(`memory: ${discarded} work observation(s) discarded (item archived or deleted)`, "info");
    return { consumed, held };
  }

  /** Append mode: write due targets' pending observations to their logs. Runs inside the serialized queue. */
  async function flushAppendBody(force: boolean, targets?: string[]): Promise<{ written: number; pending: number }> {
    const folded = foldLedger(ledgerEvents);
    const ids = observationIds(folded.activeObservations);
    const idOf = new Map(folded.activeObservations.map((o, i) => [o, ids[i]!] as const));
    const only = targets ? new Set(targets) : undefined;
    const groups = new Map<string, Observation[]>();
    for (const o of folded.activeObservations) {
      const key = o.work || o.feature;
      if (!key || (only && !only.has(key) && !(o.feature && only.has(o.feature)))) continue;
      groups.set(key, [...(groups.get(key) ?? []), o]);
    }
    const t = nowMs();
    const due = [...groups.values()]
      .filter((g) => {
        if (force) return true;
        const oldest = Math.min(...g.map((o) => firstSeen.get(o.timestamp) ?? Date.parse(o.timestamp.replace(" ", "T")) ?? NaN));
        return shouldFlushWorkLog(g.length, Number.isFinite(oldest) ? oldest : undefined, t);
      })
      .flat();
    if (due.length === 0 || !cfg.workRecordStore) return { written: 0, pending: 0 };
    const poolRoot = cfg.denRoot || process.env.WOLF_DEN || undefined;
    const state = new WorkPendingState(poolRoot, undefined);
    runtime.notify?.(`memory: appending ${due.length} work observation(s) to their logs`, "info");
    const outcomes = await appendWorkLog({
      store: cfg.workRecordStore,
      engine,
      pending: state,
      onProgress: (m) => runtime.notify?.(`memory: ${m}`, "warning"),
      src: runtime.name,
      observations: due.map((o) => ({ id: idOf.get(o)!, timestamp: o.timestamp, content: o.content, work: o.work ?? "", feature: (o.feature ?? o.work)! })),
    });
    const settled = settleTagged(due, idOf, outcomes, folded.latestCoverageId, poolRoot);
    return { written: settled.consumed.length, pending: settled.held.length };
  }

  async function consolidatePool(forceAll: boolean): Promise<void> {
    const folded = foldLedger(ledgerEvents);
    // One id per observation, the same scheme as the pool, the route and the Records.
    const ids = observationIds(folded.activeObservations);

    // Tagged observations never count toward (or hide behind) the den's overflow: a group stuck pending must not
    // starve the untagged ones. They are all offered to the Record step each run; its backoff paces the retries.
    const isTagged = (o: { work?: string; feature?: string }) => !!(o.work || o.feature);
    const untaggedActive = folded.activeObservations.filter((o) => !isTagged(o));
    const taggedActive = folded.activeObservations.filter(isTagged);
    let promote: typeof folded.activeObservations;
    if (forceAll) {
      // Force mode: consolidate everything
      promote = [...untaggedActive, ...taggedActive];
    } else {
      // Normal mode: only promote overflow above target
      ({ promote } = selectPromotionOverflow(untaggedActive, cfg.poolTargetTokens));
      promote = [...promote, ...taggedActive];
    }

    if (promote.length === 0) return;

    // Observations tagged with a work item feed that item's Record, not the
    // den. Their outcome decides what the den pass sees: written → consumed;
    // discarded (item archived/deleted) → logged and dropped, never the den;
    // pending (Work API down or not configured, infra error) → left in the pool for the next run.
    const consumedWork = new Set<string>();
    const heldWork = new Set<string>();
    const tagged = promote.filter(isTagged);
    if (appendMode) {
      // Append mode: tagged observations never reach the fold; they go to their logs, batched (all of them when forced).
      await flushAppendBody(forceAll);
    } else if (tagged.length > 0) {
      // Never the cwd: on the pi path that is the project being coded in, not the den.
      const poolRoot = cfg.denRoot || process.env.WOLF_DEN || undefined;
      if (!poolRoot && !warnedNoDen) {
        warnedNoDen = true;
        runtime.notify?.("memory: no den configured (denRoot / WOLF_DEN): archived work observations are not kept in a file", "warning");
      }
      const state = new WorkPendingState(poolRoot, undefined);
      runtime.notify?.(`memory: updating Records from ${tagged.length} work observation(s)`, "info");
      const idOf = new Map(folded.activeObservations.map((o, i) => [o, ids[i]!] as const));
      const outcomes = await consolidateWorkRecords({
        engine,
        store: cfg.workRecordStore,
        observations: tagged.map((o) => ({
          id: idOf.get(o)!,
          timestamp: o.timestamp,
          content: o.content,
          work: (o.work ?? o.feature)!,
          ...(o.feature ? { feature: o.feature } : {}),
        })),
        state,
        onProgress: (m) => runtime.notify?.(`memory: ${m}`, "info"),
      });
      const settled = settleTagged(tagged, idOf, outcomes, folded.latestCoverageId, poolRoot);
      for (const t of settled.consumed) consumedWork.add(t);
      for (const t of settled.held) heldWork.add(t);
    }
    // Defense in depth: nothing tagged reaches the den pass.
    promote = promote.filter((o) => !isTagged(o) && !consumedWork.has(o.timestamp) && !heldWork.has(o.timestamp));
    if (promote.length === 0) return;

    runtime.notify?.(`memory: consolidating ${promote.length} observations`, "info");

    // Build prompt from observations
    const obsLines = promote
      .map((o) => {
        const domainTag = o.domain ? ` [${o.domain}]` : "";
        return `${o.timestamp}${domainTag}  ${o.content}`;
      })
      .join("\n");

    // Read existing session topics for context
    const existingTopics = readTopics(memRoot);
    const journey = readJourney(memRoot);

    // Not live in the daemon (nothing calls createOrchestrator); kept on the shared renderer, every topic in full.
    const existingSection = renderExistingSection(existingTopics, null, "(empty — no session memory yet)").text;

    const prompt = fillPromptTemplate(SESSION_CONSOLIDATION_USER_PROMPT, {
      obsLines,
      existingSection,
      journeyBlock: journey ? `===== CURRENT JOURNEY =====\n${journey}\n===== END JOURNEY =====\n` : "",
    });

    let system = CONSOLIDATE_SYSTEM;
    if (domainContext) {
      system += `\n\nObservations carry domain tags [domain]. When creating or merging topics, set the domain field to match the dominant domain of the observations in that group. NEVER merge observations from different domains into the same topic.\n\n${domainContext}`;
    }

    // No retry: a retry resends the whole (topic-store sized) prompt; the next consolidation run is the retry.
    const result = await engine.call("consolidate", ConsolidationResultSchema, {
      system,
      prompt,
      maxRetries: 0,
    });

    const now = new Date().toISOString().replace("T", " ").slice(0, 16);

    // If the consolidator drops a topic's domain, fall back to the batch's
    // domain when the batch has exactly one; otherwise leave it unset.
    const batchDomains = new Set(promote.map((o) => o.domain).filter(Boolean));
    const soleDomain = batchDomains.size === 1 ? [...batchDomains][0] : undefined;

    // Where this run's notes came from; stamped so a live topic is never read as a missing-sources one.
    // A "legacy" stamp is kept on live updates on purpose: the topic stays migration-eligible until it is promoted.
    // A run with no ids writes no sources, which is fine because a missing field is no longer read as legacy.
    const runSources = [...new Set(promote.flatMap((o) => [o.work ?? "", o.feature ?? "", o.origin?.work ?? "", o.origin?.feature ?? ""]).filter(Boolean))];

    // Write results
    const topicIds: string[] = [];
    for (const action of result.actions) {
      if (action.action === "skip" || !action.result) continue;
      topicIds.push(action.result.id);

      writeTopic(memRoot, {
        id: action.result.id,
        title: action.result.title,
        summary: action.result.summary,
        updated: now,
        body: action.result.body,
        domain: action.result.domain || soleDomain,
        sources: [...new Set([...(existingTopics.find((t) => t.id === action.result!.id)?.sources ?? []), ...runSources])],
      });
    }

    // Tombstone promoted observations (kept in the archive: they folded into session topics)
    const poolRoot = cfg.denRoot || process.env.WOLF_DEN || undefined;
    if (poolRoot) {
      const idOfObs = new Map(folded.activeObservations.map((o, i) => [o, ids[i]!] as const));
      appendArchive(
        poolRoot,
        promote.map((o) => ({ obs: o, id: idOfObs.get(o), outcome: "den" as const, target: topicIds.join(",") || "skipped" })),
        (m) => runtime.notify?.(`memory: ${m}`, "warning"),
      );
    }
    const timestamps = promote.map((o) => o.timestamp);
    if (timestamps.length > 0) {
      appendEvent({
        type: "observations_dropped",
        observationTimestamps: timestamps,
        coversUpToId: folded.latestCoverageId ?? "",
      });
    }

    // Regenerate index
    renderIndex(memRoot);

    runtime.notify?.(`memory: consolidated ${promote.length} observations into session topics`, "info");
  }

  async function consolidateNow(): Promise<void> {
    // Force mode: promote ALL observations, not just overflow
    await runConsolidation(true);
  }

  function promoteToWolfMemory(denConfig: DenConfig): Promise<ConsolidateResult> {
    return serialized(() => promoteSession(denConfig));
  }

  async function promoteSession(denConfig: DenConfig): Promise<ConsolidateResult> {
    runtime.notify?.("memory: promoting session to wolf memory", "info");

    const result = await consolidateSession({
      engine,
      den: denConfig,
      memoryRoot: sessionMemoryRoot(runtime.cwd, ""),
      sessionId: runtime.sessionId,
      kbRoots: cfg.kbRoots,
      kb: cfg.kb,
      defaultDomain: cfg.defaultDomain,
      skipClaims: false,
      onProgress: (msg) => runtime.notify?.(`memory: ${msg}`, "info"),
    });

    runtime.notify?.("memory: session promoted to wolf memory", "info");
    return result;
  }

  function drainWork(workIds: string[], o: { timeoutMs?: number } = {}): Promise<{ folded: number; discarded: number }> {
    const ms = o.timeoutMs ?? 3 * 60 * 1000;
    // A hung model or Work API must not stall the memory queue: after the timeout the late result is ignored.
    return serialized(() => {
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new Error(`timed out after ${Math.round(ms / 1000)}s`));
        }, ms);
      });
      return Promise.race([drainBody(workIds, () => timedOut), timeout]).finally(() => clearTimeout(timer));
    });
  }

  function drainBody(workIds: string[], cancelled: () => boolean): Promise<{ folded: number; discarded: number }> {
    return (async () => {
      const ids = new Set(workIds);
      const active = foldLedger(ledgerEvents).activeObservations;
      const activeIds = observationIds(active);
      const idOf = new Map(active.map((o, i) => [o, activeIds[i]!] as const));
      const mine = active.filter((o) => (o.work && ids.has(o.work)) || (o.feature && ids.has(o.feature)));
      if (mine.length === 0) return { folded: 0, discarded: 0 };
      runtime.notify?.(`memory: folding ${mine.length} pending observation(s) into the Record for graduation`, "info");
      // No retry state: graduation tries now, and a 404 here is not a grace-period question.
      const outcomes = await consolidateWorkRecords({
        engine,
        store: cfg.workRecordStore,
        observations: mine.map((o) => ({
          id: idOf.get(o)!,
          timestamp: o.timestamp,
          content: o.content,
          work: (o.work ?? o.feature)!,
          ...(o.feature ? { feature: o.feature } : {}),
        })),
        onProgress: (m) => runtime.notify?.(`memory: ${m}`, "info"),
      });
      const status = new Map(outcomes.flatMap((o) => o.ids.map((id) => [id, o] as const)));
      const statusOf = (o: (typeof mine)[number]) => status.get(idOf.get(o)!);
      if (cancelled()) throw new Error("cancelled");
      const done = mine.filter((o) => statusOf(o)?.status === "written" || statusOf(o)?.status === "discarded").map((o) => o.timestamp);
      if (done.length > 0) {
        appendEvent({ type: "observations_dropped", observationTimestamps: done, coversUpToId: foldLedger(ledgerEvents).latestCoverageId ?? "" });
      }
      const archived: ArchiveItem[] = mine.flatMap((o): ArchiveItem[] => {
        const out = statusOf(o);
        if (out?.status === "written") return [{ obs: o, id: idOf.get(o), outcome: "written", target: out.work }];
        if (out?.status === "discarded") return [{ obs: o, id: idOf.get(o), outcome: "discarded", target: out.reason }];
        return [];
      });
      const discarded = archived.filter((a) => a.outcome === "discarded");
      const poolRoot = cfg.denRoot || process.env.WOLF_DEN || undefined;
      if (poolRoot) appendArchive(poolRoot, archived, (m) => runtime.notify?.(`memory: ${m}`, "warning"));
      const stuck = outcomes.find((o) => o.status === "pending");
      if (stuck && stuck.status === "pending") throw new Error(`work ${stuck.work}: ${stuck.reason}`);
      runtime.notify?.(`memory: graduation drain: ${done.length - discarded.length} folded, ${discarded.length} discarded`, "info");
      return { folded: done.length - discarded.length, discarded: discarded.length };
    })();
  }

  function flushWorkLog(targets?: string[]): Promise<{ written: number; pending: number }> {
    if (!appendMode) return Promise.resolve({ written: 0, pending: 0 });
    return serialized(() => flushAppendBody(true, targets)).catch((err) => {
      runtime.notify?.(`memory: work log flush failed: ${err instanceof Error ? err.message : err}`, "warning");
      return { written: 0, pending: 0 };
    });
  }

  function getActiveObservations(): Observation[] {
    return foldLedger(ledgerEvents).activeObservations;
  }

  function getMemoryRoot(): string {
    return memRoot;
  }

  function setDefaultDomain(domain: string): void {
    cfg.defaultDomain = domain;
  }

  return {
    processChunks,
    consolidateNow,
    promoteToWolfMemory,
    getActiveObservations,
    getMemoryRoot,
    setDefaultDomain,
    drainWork,
    flushWorkLog,
  };
}
