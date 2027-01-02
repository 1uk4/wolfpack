/** Sends writing-eval cases through the real system prompts and records output, model, prompt and input hashes, tokens and cost. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { discoverAgents, formatRosterLines, orchestratorRules } from "@wolfpack/agents";
import {
  CONSOLIDATE_SYSTEM,
  DEFAULT_MAX_TOKENS,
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
import { resolvePrice } from "@wolfpack/usage";

const ACTIONS = [
  "answer_myself",
  "edit_myself",
  "ask_owner",
  "spawn_scout",
  "spawn_investigator",
  "spawn_researcher",
  "spawn_planner",
  "spawn_visualizer",
  "spawn_worker",
  "spawn_worker_fast_tier",
  "spawn_parallel",
  "spawn_reviewer",
  "start_fresh_worker_same_worktree",
  "message_existing_worker",
  "message_existing_reviewer",
  "open_feature_thread",
  "leave_merge_to_owner",
  "merge_it_myself",
] as const;

const Lines = z.object({ lines: z.array(z.unknown()) });

interface PromptSpec {
  system: () => string;
  tier: Tier | "main";
  schema: z.ZodType<unknown>;
}
const step = (s: EngineStep, system: string, schema: z.ZodType<unknown>): PromptSpec => ({ system: () => system, tier: STEP_TIERS[s], schema });

/** The orchestrator block as wolfd's context.ts lays it out, with the shipped roster. A candidate text goes through the same filling. */
function rulesSystem(candidate?: string): string {
  const home = mkdtempSync(join(tmpdir(), "writing-eval-home-"));
  try {
    if (candidate !== undefined) {
      mkdirSync(join(home, "agent", "prompts"), { recursive: true });
      writeFileSync(join(home, "agent", "prompts", "orchestrator-rules.md"), candidate);
    }
    const rules = orchestratorRules({ opsRef: "~/ops.md", surface: "wolfd", ...(candidate === undefined ? {} : { wolfHome: home }) });
    const roster = formatRosterLines(discoverAgents({ cwd: home, agentDir: join(home, "agent") }));
    return `# Orchestrator rules\n\n${rules}\n\nSubagent roster:\n${roster.join("\n")}`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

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
  rules: { system: () => rulesSystem(), tier: "main", schema: z.object({ action: z.enum(ACTIONS), reason: z.string() }) },
};

function specOf(prompt: string): PromptSpec {
  const spec = PROMPTS[prompt];
  if (!spec) throw new Error(`unknown prompt "${prompt}" (known: ${Object.keys(PROMPTS).join(", ")})`);
  return spec;
}
export const baseSystem = (prompt: string): string => specOf(prompt).system();

export interface EvalCase {
  id: string;
  prompt: string;
  input: string;
  content?: string;
  suffix?: string;
  existing?: string;
  expected?: string;
}

export interface EvalResult {
  id: string;
  prompt: string;
  run: number;
  model: string;
  promptHash: string;
  inputHash: string;
  content: string;
  existing?: string;
  expected?: string;
  output?: unknown;
  error?: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface RunFile {
  spentUsd: number;
  skipped: string[];
  results: EvalResult[];
}

export type Models = Record<Tier | "main", { model: string; thinking?: ThinkingLevel }>;

export interface RunOptions {
  models: Models;
  rulesRuns?: number;
  runs?: number;
  only?: string;
  limit?: number;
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

export function positive(name: string, value: string | number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${value}"`);
  return n;
}

export function plan(cases: readonly EvalCase[], o: RunOptions): Planned[] {
  const systems = o.systems ?? {};
  Object.keys(systems).forEach(specOf);
  const limit = o.limit === undefined ? undefined : positive("--limit", o.limit);
  const picked = cases.filter((c) => !o.only || c.prompt === o.only).slice(0, limit);
  return picked.flatMap((c) => {
    const spec = specOf(c.prompt);
    const given = systems[c.prompt];
    const system = (c.prompt === "rules" && given !== undefined ? rulesSystem(given) : (given ?? spec.system())) + (c.suffix ?? "");
    const runs = positive("--runs", c.prompt === "rules" ? (o.rulesRuns ?? 3) : (o.runs ?? 2));
    return Array.from({ length: runs }, (_, i) => ({ c, run: i + 1, ...o.models[spec.tier], system, schema: spec.schema }));
  });
}

/** List price; an unknown model is priced as Opus, so the budget errs on the safe side. */
function priceUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = (resolvePrice("anthropic", model) ?? resolvePrice("anthropic", "claude-opus-5-6")!).model.cost;
  return (inputTokens * price.input + outputTokens * price.output) / 1e6;
}
const inputTokens = (p: Planned) => Math.ceil((p.system.length + p.c.input.length) / 4) + 500;
const ATTEMPTS = 3;

export function estimateUsd(planned: readonly Planned[]): number {
  return planned.reduce((n, p) => n + priceUsd(p.model, inputTokens(p), p.c.prompt === "rules" ? 300 : 3000), 0);
}
/** Every attempt used, each at the full output cap. */
export function worstUsd(planned: readonly Planned[]): number {
  return planned.reduce((n, p) => n + ATTEMPTS * priceUsd(p.model, inputTokens(p), DEFAULT_MAX_TOKENS), 0);
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const key = (id: string, run: number) => `${id}#${run}`;

export async function runPlanned(
  adapter: KnowledgeAdapter,
  planned: readonly Planned[],
  budgetUsd: number,
  onSave: (run: RunFile) => void = () => {},
  previous?: RunFile,
): Promise<RunFile & { stoppedAtBudget: boolean }> {
  positive("--budget", budgetUsd);
  const done = new Map((previous?.results ?? []).filter((r) => !r.error).map((r) => [key(r.id, r.run), r]));
  for (const p of planned) {
    const r = done.get(key(p.c.id, p.run));
    if (r && (r.inputHash !== sha(p.c.input) || r.promptHash !== sha(p.system) || r.model !== p.model))
      throw new Error(`cannot resume: ${key(p.c.id, p.run)} was recorded with another input, prompt or model`);
  }
  const results = [...done.values()];
  let spentUsd = previous?.spentUsd ?? 0;
  const file = (): RunFile => ({
    spentUsd,
    skipped: planned.map((p) => key(p.c.id, p.run)).filter((k) => !results.some((r) => key(r.id, r.run) === k)),
    results,
  });
  for (const p of planned) {
    if (done.has(key(p.c.id, p.run))) continue;
    // Stop before a call that could cross the limit, not after it.
    if (spentUsd + worstUsd([p]) > budgetUsd) {
      onSave(file());
      return { ...file(), stoppedAtBudget: true };
    }
    const base = {
      id: p.c.id,
      prompt: p.c.prompt,
      run: p.run,
      model: p.model,
      promptHash: sha(p.system),
      inputHash: sha(p.c.input),
      content: p.c.content ?? p.c.input,
      ...(p.c.existing ? { existing: p.c.existing } : {}),
      ...(p.c.expected ? { expected: p.c.expected } : {}),
    };
    try {
      const r = await adapter.extract(p.schema, {
        system: p.system,
        prompt: p.c.input,
        model: p.model,
        thinking: p.thinking,
        maxTokens: DEFAULT_MAX_TOKENS,
        maxRetries: ATTEMPTS - 1,
      });
      const u = r.usage;
      const sent = u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
      const silent = !sent && !u.outputTokens && !u.costUsd;
      const costUsd = silent ? worstUsd([p]) : u.costUsd || priceUsd(p.model, sent, u.outputTokens);
      if (silent)
        console.warn(`WARNING: ${key(p.c.id, p.run)} reported no tokens and no cost; counting its worst case $${costUsd.toFixed(2)} toward the limit`);
      results.push({ ...base, output: r.data, inputTokens: u.inputTokens, outputTokens: u.outputTokens, costUsd });
      spentUsd += costUsd;
    } catch (e) {
      // A failed call reports no usage: count its worst case so the budget still holds.
      const costUsd = worstUsd([p]);
      results.push({ ...base, error: (e as Error).message.slice(0, 300), inputTokens: 0, outputTokens: 0, costUsd });
      spentUsd += costUsd;
    }
    onSave(file());
  }
  return { ...file(), stoppedAtBudget: false };
}
