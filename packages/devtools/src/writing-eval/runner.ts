/** Sends writing-eval cases through the real system prompts and records output, model, prompt hash, tokens and cost. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { orchestratorRules } from "@wolfpack/agents";
import {
  CONSOLIDATE_SYSTEM,
  DISTILL_GRADUATION,
  DISTILL_SYSTEM,
  OBSERVER_SYSTEM,
  PRODUCE_SYSTEM,
  STEP_TIERS,
  WORK_COMPACT_SYSTEM,
  WORK_DISTILL_SYSTEM,
  WORK_LOG_SYSTEM,
  WORK_RECORD_SYSTEM,
  WORK_TIDY_SYSTEM,
  type EngineStep,
  type KnowledgeAdapter,
  type ThinkingLevel,
  type Tier,
} from "@wolfpack/engine";
import { LlmOpinion } from "@wolfpack/kb-core/knowledge";
import { ConsolidationResultSchema, DistillOutputSchema, ObserverResultSchema, WorkRecordSchema } from "@wolfpack/memory";
import { DEFAULT_PRICES } from "@wolfpack/usage";

const ACTIONS = [
  "answer_myself",
  "edit_myself",
  "ask_owner",
  "spawn_scout",
  "spawn_investigator",
  "spawn_researcher",
  "spawn_worker",
  "spawn_parallel",
  "spawn_reviewer",
  "start_fresh_worker_same_worktree",
  "message_existing_worker",
  "open_feature_thread",
  "leave_merge_to_owner",
  "merge_it_myself",
] as const;

const Lines = z.object({ lines: z.array(z.unknown()) });

interface PromptSpec {
  system: () => string;
  /** The tier the step runs on in production. */
  tier: Tier | "main";
  schema: z.ZodType<unknown>;
}
const step = (s: EngineStep, system: string, schema: z.ZodType<unknown>): PromptSpec => ({ system: () => system, tier: STEP_TIERS[s], schema });

const PROMPTS: Record<string, PromptSpec> = {
  observer: step("classify", OBSERVER_SYSTEM, ObserverResultSchema),
  consolidate: step("consolidate", CONSOLIDATE_SYSTEM, ConsolidationResultSchema),
  workRecord: step("workRecord", WORK_RECORD_SYSTEM, WorkRecordSchema),
  workLog: step("workLog", WORK_LOG_SYSTEM, Lines),
  workDistill: step("workDistill", WORK_DISTILL_SYSTEM, Lines),
  workCompact: step("workCompact", WORK_COMPACT_SYSTEM, Lines),
  workTidy: step("workTidy", WORK_TIDY_SYSTEM, Lines),
  distill: step("distill", DISTILL_SYSTEM, DistillOutputSchema),
  graduation: step("distill", `${DISTILL_SYSTEM}\n\n${DISTILL_GRADUATION}`, DistillOutputSchema),
  produce: step("produce", PRODUCE_SYSTEM, LlmOpinion),
  rules: {
    system: () => orchestratorRules({ opsRef: "~/ops.md", surface: "wolfd" }),
    tier: "main",
    schema: z.object({ action: z.enum(ACTIONS), reason: z.string() }),
  },
};

export interface EvalCase {
  id: string;
  /** Key of PROMPTS. */
  prompt: string;
  /** The user prompt, frozen. */
  input: string;
  /** rules only: the action written down before any run. */
  expected?: string;
}

export interface EvalResult {
  id: string;
  prompt: string;
  run: number;
  model: string;
  promptHash: string;
  input: string;
  expected?: string;
  output?: unknown;
  error?: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export type Models = Record<Tier | "main", { model: string; thinking?: ThinkingLevel }>;

export interface RunOptions {
  models: Models;
  /** Runs per rules case (results vary). */
  rulesRuns?: number;
  only?: string;
  limit?: number;
  budgetUsd: number;
  /** Replacement system texts by prompt name (a candidate version that is not in the code). */
  systems?: Record<string, string>;
}

export interface Planned {
  c: EvalCase;
  run: number;
  model: string;
  thinking?: ThinkingLevel;
  system: string;
  schema: z.ZodType<unknown>;
}

export function plan(cases: readonly EvalCase[], o: RunOptions): Planned[] {
  const picked = cases.filter((c) => !o.only || c.prompt === o.only).slice(0, o.limit);
  return picked.flatMap((c) => {
    const spec = PROMPTS[c.prompt];
    if (!spec) throw new Error(`case ${c.id}: unknown prompt "${c.prompt}"`);
    const system = o.systems?.[c.prompt] ?? spec.system();
    const runs = c.prompt === "rules" ? (o.rulesRuns ?? 3) : 1;
    return Array.from({ length: runs }, (_, i) => ({ c, run: i + 1, ...o.models[spec.tier], system, schema: spec.schema }));
  });
}

/** Cost at list price; an unknown model is priced as the dearest one, so the budget errs on the safe side. */
function priceUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = DEFAULT_PRICES.models[`anthropic/${model}`] ?? DEFAULT_PRICES.models["anthropic/claude-opus-5-6"]!;
  return (inputTokens * price.input + outputTokens * price.output) / 1e6;
}

/** Before the run: 4 characters a token, and a generous output size per kind. */
export function estimateUsd(planned: readonly Planned[]): number {
  return planned.reduce((n, p) => n + priceUsd(p.model, Math.ceil((p.system.length + p.c.input.length) / 4) + 500, p.c.prompt === "rules" ? 300 : 3000), 0);
}

export async function runPlanned(
  adapter: KnowledgeAdapter,
  planned: readonly Planned[],
  budgetUsd: number,
  onResult: (all: EvalResult[]) => void = () => {},
): Promise<{ results: EvalResult[]; stoppedAtBudget: boolean }> {
  const results: EvalResult[] = [];
  let spent = 0;
  for (const p of planned) {
    // Stop before the call that would cross the limit, not after it.
    if (spent + estimateUsd([p]) > budgetUsd) return { results, stoppedAtBudget: true };
    const base = {
      id: p.c.id,
      prompt: p.c.prompt,
      run: p.run,
      model: p.model,
      promptHash: createHash("sha256").update(p.system).digest("hex").slice(0, 12),
      input: p.c.input,
      ...(p.c.expected ? { expected: p.c.expected } : {}),
    };
    try {
      const r = await adapter.extract(p.schema, { system: p.system, prompt: p.c.input, model: p.model, thinking: p.thinking, maxTokens: 16_000 });
      const u = r.usage;
      const costUsd = u.costUsd || priceUsd(p.model, u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0), u.outputTokens);
      results.push({ ...base, output: r.data, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd });
      spent += costUsd;
    } catch (e) {
      // A failed call reports no usage: count its estimate so the budget still holds.
      const costUsd = estimateUsd([p]);
      results.push({ ...base, error: (e as Error).message.slice(0, 300), inputTokens: 0, outputTokens: 0, costUsd });
      spent += costUsd;
    }
    onResult(results);
  }
  return { results, stoppedAtBudget: false };
}
