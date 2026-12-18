/**
 * `GET /v1/wolves/:name/memory/plan` (F9a-5, ADR 0022): what the next consolidation would send and cost.
 *
 * A pure read: no model call, no write, no event. It renders the prompt with the same builder the live call uses
 * (`buildConsolidationPrompt`), from the same inputs the daemon's session-mode consolidation takes: the durable
 * session-topics location, the den-bound (untagged) observations of the batch the run would take, the domain context,
 * the wolf home (so edited templates count) and the last-run marker.
 */
import { resolveMemorySettings, loadModelTable, engineSteps, type ModelTable } from "@wolfpack/engine";
import { buildDomainContext, indexLine, readConsolidateState, readTopics, refuseTagged } from "@wolfpack/memory";
import { PageQuerySchema, type MemoryPlan } from "@wolfpack/protocol";
import { join } from "node:path";
import { memoryActionsFor } from "../memory/actions.js";
import { buildConsolidationPrompt, markerScope } from "@wolfpack/memory/consolidation";
import { durableSessionTopics, overflowAbove, readPool, type PoolObservation } from "@wolfpack/memory/consolidation";
import { costOf } from "../memory/plan-cost.js";
import { priceOverrideFromEnv } from "./usage-ingest.js";
import { HttpError } from "./http-error.js";

const tokensOf = (s: string): number => Math.ceil(s.length / 4);
const obsTokens = (o: PoolObservation): number => tokensOf(o.content);
const isTagged = (o: PoolObservation): boolean => !!(o.work || o.feature);

export interface MemoryPlanInput {
  wolf: string;
  den: string;
  /** The wolf.yaml document (`{}` when the wolf has none). */
  doc: Record<string, unknown>;
  wolfHome?: string;
  /** The consolidation config the daemon started with (what the extension actually uses); unset: the file's values. */
  running?: { threshold: number; poolTarget: number; trigger: "threshold" | "timer" | "hybrid" | "manual" };
  env?: NodeJS.ProcessEnv;
  /** The wolf's resolved model table; unset: loaded from the env, and an unloadable table leaves the cost pending. */
  modelTable?: ModelTable;
  /** The raw query: `limit` and `cursor` page the topic list. */
  query: Record<string, string>;
  now?: Date;
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d{1,7}$/.test(cursor)) throw new HttpError("invalid_request", "cursor is not one this route gave out");
  return Number(cursor);
}

function consolidateModel(input: MemoryPlanInput): { model: string; provider: string } | null {
  try {
    const table = input.modelTable ?? loadModelTable({ env: input.env ?? process.env }).table;
    return { model: engineSteps(table).consolidate.model, provider: table.tiers[table.steps.consolidate.tier].provider ?? "anthropic" };
  } catch {
    return null;
  }
}

export async function buildMemoryPlan(input: MemoryPlanInput): Promise<MemoryPlan> {
  const q = PageQuerySchema.safeParse(input.query);
  if (!q.success) throw new HttpError("invalid_request", q.error.issues[0]?.message ?? "bad query");
  const offset = parseCursor(q.data.cursor);

  const s = resolveMemorySettings(input.doc);
  // The wolf's domains are its `workspaces:` list (the legacy `domains:` key is refused by the loader, never read here).
  const domains = Array.isArray(input.doc.workspaces) ? input.doc.workspaces.filter((d): d is string => typeof d === "string") : [];
  // The extension passes kbBase through kbRoots, which exist only when KB_BASE and KB_OPS are both set.
  const env = input.env ?? process.env;
  const kbBase = env.KB_BASE && env.KB_OPS ? env.KB_BASE : undefined;
  const domainCtx = domains.length > 1 ? buildDomainContext(domains, kbBase) : "";

  const pool = await readPool(input.den);
  const poolTokens = pool.reduce((n, o) => n + obsTokens(o), 0);
  // The daemon's running config is what the extension uses; a wolf.yaml edit waits for a restart (ADR 0020). The file
  // values are the fallback when the host passes none.
  const threshold = input.running?.threshold ?? s.threshold.value;
  const trigger = input.running?.trigger ?? s.trigger.value;
  const poolTarget = input.running?.poolTarget ?? s.poolTarget.value;
  const byThreshold = (trigger === "threshold" || trigger === "hybrid") && poolTokens >= threshold;

  // The batch the next run takes. A threshold run (maybeConsolidate) consolidates down to poolTarget: the oldest untagged
  // observations beyond the newest `poolTarget` tokens. The timer and a manual consolidate take the whole pool. The
  // den-bound set is the untagged part (consolidatePoolInner's denObs; tagged ones feed Records, not the prompt).
  const untagged = pool.filter((o) => !isTagged(o));
  const batch = byThreshold ? overflowAbove(untagged, poolTarget) : untagged;
  const denObs = refuseTagged(batch);

  const sessionTopics = durableSessionTopics(input.den);
  const scope = markerScope(sessionTopics);
  const marker = readConsolidateState(input.den, scope);
  const built = buildConsolidationPrompt({
    wolfDen: input.den,
    sessionTopics,
    observations: denObs,
    domainCtx,
    // As the live call: after a recorded blind drop the topics the model aimed at go in full.
    forceFull: new Set(marker?.aimed ?? []),
    ...(input.wolfHome ? { wolfHome: input.wolfHome } : {}),
  });

  const topicsById = new Map(readTopics(join(sessionTopics.memoryRoot, sessionTopics.sessionId)).map((t) => [t.id, t]));
  const rows = [
    ...built.full.map((id) => ({ id, title: topicsById.get(id)?.title ?? "", mode: "full" as const, tokens: tokensOf(topicsById.get(id)?.body ?? "") })),
    ...built.index.map((id) => ({ id, title: topicsById.get(id)?.title ?? "", mode: "index" as const, tokens: tokensOf(topicsById.has(id) ? indexLine(topicsById.get(id)!) : "") })),
  ].sort((a, b) => a.id.localeCompare(b.id));
  const fullTokens = rows.filter((r) => r.mode === "full").reduce((n, r) => n + r.tokens, 0);
  const indexTokens = built.tokens.index;
  const observationTokens = denObs.reduce((n, o) => n + obsTokens(o), 0);
  const total = built.tokens.total;

  const m = consolidateModel(input);
  const cost = m ? costOf(m.model, total, m.provider, priceOverrideFromEnv(env, console.warn)) : { state: "pending" as const, usd: null, model: null };

  const actions = memoryActionsFor(input.den);
  const nextTimer = actions?.nextTimerAt?.() ?? null;
  const nowMs = (input.now ?? new Date()).getTime();
  const timerElapsed = nextTimer !== null && nextTimer <= nowMs && pool.length > 0;
  const state = actions?.consolidating?.() ? "running" : trigger === "manual" || !actions ? "disabled" : byThreshold || timerElapsed ? "due" : "idle";

  const page = rows.slice(offset, offset + q.data.limit);
  const next = offset + q.data.limit < rows.length ? String(offset + q.data.limit) : null;

  return {
    generatedAt: (input.now ?? new Date()).toISOString(),
    wolf: input.wolf,
    consolidate: {
      trigger: { mode: trigger, state, poolTokens, threshold, nextTimerAt: nextTimer === null ? null : new Date(nextTimer).toISOString() },
      input: {
        tokens: total,
        // Everything that is not an observation or a topic: system prompt, template text, domain rules, journey, framing.
        templateTokens: Math.max(0, total - observationTokens - fullTokens - indexTokens),
        observationTokens,
        fullTokens,
        indexTokens,
        marker: marker !== null ? "snapshot" : "none",
      },
      cost,
      topics: { items: page, next },
      attemptsMax: 2, // callWithMergeSafety can make a second call (ADR 0022)
    },
    extract: null,
  };
}

