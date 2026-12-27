import { join } from "node:path";
import { wolfWorkIdentity } from "@wolfpack/client/node";
import { createEngine, engineSteps, type Engine, type ModelTable } from "@wolfpack/engine";
import {
  ConsolidationResultSchema,
  denLayout,
  placeFor,
  parsePlace,
  placeKey,
  type Place,
  consolidateSession,
  readTopics,
  enforceByteCap,
  retireTopic,
  TOPIC_CHAR_CAP,
  setAsideEvicted,
  writeTopic,
  targetHint,
  renderIndex,
  HttpWorkRecordStore,
  type WorkRecordStore,
  refuseTagged,
  writeConsolidateState,
  readConsolidateState,
  recordBlindDrop,
} from "../index.js";
import { isSafeSegment } from "@wolfpack/kb-core";
import { buildConsolidationPrompt, markerScope, type BuiltConsolidationPrompt } from "./consolidation-prompt.js";
import type { ConsolidationConfig } from "./consolidation.js";
import { safely, type PoolObservation } from "./pool.js";

const callOnce = (engine: Engine, built: BuiltConsolidationPrompt) =>
  engine.call("consolidate", ConsolidationResultSchema, { system: built.system, prompt: built.prompt });
type ConsolidationResultOut = Awaited<ReturnType<typeof callOnce>>;

/** The place for a topic the model cited [oN] sources for: derived from those observations, never chosen by the model. An unknown or missing citation files to the inbox. */
function placeForCited(sources: readonly string[] | null | undefined, observations: readonly PoolObservation[], existing?: Place): Place {
  const cited = (sources ?? [])
    .map((s) => Number(/\d+/.exec(s)?.[0]))
    .map((n) => observations[n - 1])
    .filter((o): o is PoolObservation => !!o);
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

/** Consolidation engine from the table: the consolidate step on its tier (smart). */
export function createConsolidationEngine(
  table: ModelTable,
  apiKey: string | undefined,
  usageStamp?: () => { machine?: string; workspace?: string; item?: string },
): Engine {
  const steps = engineSteps(table);
  const tier = table.tiers[table.steps.consolidate.tier];
  return createEngine({
    provider: tier.provider,
    apiKey,
    defaultModel: steps.consolidate.model,
    ...(usageStamp ? { usageStamp } : {}),
    steps: {
      consolidate: steps.consolidate,
      distill: steps.distill,
      workRecord: steps.workRecord,
      workLog: steps.workLog,
      workDistill: steps.workDistill,
      workCompact: steps.workCompact,
    },
  });
}

/** The Work API from the environment; undefined when it is not configured (tagged observations then stay pending). */
export function defaultWorkStore(): WorkRecordStore | undefined {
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
  const isBlind = (a: ConsolidationResultOut["actions"][number]) =>
    a.action !== "skip" && [a.result?.id, a.mergeTargetId ?? undefined].some((id) => !!id && blind.includes(id));
  return { ...result, blindDropped: blind, blindActions: result.actions.filter(isBlind), actions: result.actions.filter((a) => !isBlind(a)) };
}

/** Consecutive blind drops after which the non-blind writes are applied and the batch is archived. */
const MAX_BLIND_DROPS = 2;

/** Pi's session consolidation (orchestrator.consolidatePool) over durable pool observations. */
export async function consolidateToSessionTopics(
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
    buildConsolidationPrompt({
      wolfDen: config.wolfDen,
      sessionTopics: config.sessionTopics,
      observations,
      domainCtx,
      ...(config.wolfHome ? { wolfHome: config.wolfHome } : {}),
      forceFull: new Set([...aimedBefore, ...(forceFull ?? [])]),
    });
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
      result.actions.push({
        ...a,
        action: "create",
        mergeTargetId: null,
        result: {
          ...a.result,
          id,
          summary: `Meant to be merged into topic ${target}: ${a.result.summary}`,
          body: `Meant to be merged into topic ${target} (dropped as a blind write; merge it in a later run).\n\n${a.result.body}`,
        },
      });
      saved++;
    }
    onProgress?.(`  kept ${saved} blind write(s) as new topics`);
  }

  const now = new Date().toISOString().replace("T", " ").slice(0, 16);
  // As pi: a dropped topic domain falls back to the batch's domain when the batch has exactly one.
  const batchDomains = new Set(observations.map((o) => o.domain).filter(Boolean));
  const soleDomain = batchDomains.size === 1 ? [...batchDomains][0] : undefined;

  // Where this run's notes came from: thread ids and any work/feature ids, plus the newest observation time.
  const runSources = [
    ...new Set(
      observations
        .flatMap((o) => [o.thread ? `thread:${o.thread}` : "", o.work ?? "", o.feature ?? "", o.origin?.work ?? "", o.origin?.feature ?? ""])
        .filter(Boolean),
    ),
  ];
  const runLastNote = observations
    .map((o) => o.timestamp)
    .sort()
    .at(-1);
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
      const ok =
        split.actions.length > 1 &&
        split.actions.every((a) => a.action !== "skip" && a.result && a.result.body.length <= TOPIC_CHAR_CAP && isSafeSegment(a.result.id));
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
    const place =
      denLayout(config.wolfDen) === "focus" ? placeForCited(action.sources, observations, prev?.place ? parsePlace(prev.place) : undefined) : undefined;
    writeTopic(root, {
      ...(place ? { place: placeKey(place) } : {}),
      id: r.id,
      title: r.title,
      summary: r.summary,
      updated: now,
      body: r.body,
      domain: r.domain || soleDomain,
      sources: [...new Set([...(prev?.sources ?? []), ...runSources])],
      ...(runLastNote
        ? { lastNote: prev?.lastNote && prev.lastNote > runLastNote ? prev.lastNote : runLastNote }
        : prev?.lastNote
          ? { lastNote: prev.lastNote }
          : {}),
      ...(prev?.keepLocal ? { keepLocal: true } : {}),
      ...(() => {
        const hint = prev?.routingHint ?? (!isUpdate && config.resolveEntry ? targetHint(config.wolfDen, r.id, config.resolveEntry) : null);
        return hint ? { routingHint: hint } : {};
      })(),
    });
    safely(() =>
      config.onTopic?.({
        id: r.id,
        domain: r.domain || soleDomain,
        change: isUpdate ? "merge" : "create",
        scope: "session",
        observationCount: observations.length,
      }),
    );
    onProgress?.(`  ${isUpdate ? "updated" : "created"} session topic: ${r.title}`);
    if (isUpdate) merged++;
    else created++;
  }
  const capped = enforceByteCap({ den: config.wolfDen, root });
  if (capped.retired.length || capped.evicted.length)
    onProgress?.(`  180 KB cap: ${capped.retired.length} retired, ${capped.evicted.length} moved to evicted/`);
  renderIndex(root);
  await writeConsolidateState(config.wolfDen, readTopics(root), markerScope(config.sessionTopics));
  onProgress?.(`Done: ${created} session topic(s) created, ${merged} updated, ${skipped} skipped`);
  return { created, merged, skipped, blindDropped: 0 };
}
