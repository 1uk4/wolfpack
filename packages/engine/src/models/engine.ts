/**
 * The engine — the central API surface.
 *
 * Create an engine with a config, get back typed methods for every
 * pipeline step. Each step uses the configured model (or its override)
 * and tracks usage automatically.
 *
 * Usage:
 *   const { table } = loadModelTable();
 *   const engine = createEngine({
 *     provider: table.tiers.smart.provider,
 *     defaultModel: table.tiers.smart.model,
 *     steps: engineSteps(table),
 *   });
 *
 *   const result = await engine.call("classify", Schema, { system, prompt });
 *   console.log(engine.usage.summarize());
 */
import type { z } from "zod";
import type { KnowledgeAdapter, UsageRecord } from "../providers/adapters/adapter.js";
import { createAdapter } from "../providers/adapters/index.js";
import {
  type EngineConfig,
  type PipelineStep,
  resolveModel,
} from "../config/engine-config.js";
import { UsageTracker } from "./usage.js";
import * as path from "node:path";
import { appendUsageEvent, billingFor, machineId, type Step, type UsageEvent } from "@wolfpack/usage";

export interface Engine {
  /** The underlying adapter (for advanced use) */
  adapter: KnowledgeAdapter;
  /** Usage tracker — call .summarize() for totals */
  usage: UsageTracker;
  /** The config this engine was created with */
  config: EngineConfig;

  /**
   * Make a typed extraction call for a specific pipeline step.
   * Resolves model config from step overrides, validates with Zod,
   * retries on failure, and tracks usage.
   */
  call<T>(
    step: PipelineStep,
    schema: z.ZodType<T>,
    options: { system: string; prompt: string; signal?: AbortSignal; maxRetries?: number }
  ): Promise<T>;
}

/**
 * Create an engine instance from config.
 */
export function createEngine(config: EngineConfig): Engine {
  const adapter = createAdapter(config);
  const usage = new UsageTracker();
  const log = usageLogTarget(config);

  async function call<T>(
    step: PipelineStep,
    schema: z.ZodType<T>,
    options: { system: string; prompt: string; signal?: AbortSignal; maxRetries?: number }
  ): Promise<T> {
    const modelConfig = resolveModel(config, step);

    const result = await adapter.extract(schema, {
      system: options.system,
      prompt: options.prompt,
      model: modelConfig.model,
      thinking: modelConfig.thinking,
      temperature: modelConfig.temperature,
      maxTokens: modelConfig.maxTokens,
      signal: options.signal,
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    });

    // Tag the usage record with the step name
    const tagged: UsageRecord = { ...result.usage, step };
    usage.record(tagged);
    if (log) appendUsageEvent(log.den, { ...usageEvent(tagged, config.provider, log.wolf), ...stampFields(config) });

    return result.data;
  }

  return { adapter, usage, config, call };
}

/** The den to log usage to: explicit config, else WOLF_DEN / WOLF_NAME, else none. */
function usageLogTarget(config: EngineConfig): { den: string; wolf: string } | undefined {
  if (config.usageLog === false) return undefined;
  if (config.usageLog) return config.usageLog;
  const den = process.env.WOLF_DEN;
  if (!den) return undefined;
  return { den, wolf: process.env.WOLF_NAME || path.basename(path.dirname(den)) };
}

/** Engine step → the usage doc's `step` value. Total: a new engine step must pick one. */
export const ENGINE_STEP_TO_STEP: Record<PipelineStep, Step> = {
  classify: "observe",
  consolidate: "consolidate",
  distill: "distill",
  workRecord: "consolidate",
  workDistill: "graduation",
  workLog: "other",
  workCompact: "other",
  workTidy: "tidy",
  produce: "curate",
  contradict: "curate",
  classifyToSection: "curate",
  matchSubject: "curate",
  confirmSubject: "curate",
  sectionSummary: "curate",
  labelSection: "curate",
  splitSection: "curate",
};

/** machine / workspace / item for an engine row; unset values are left out. `thread` waits on F13. */
function stampFields(config: EngineConfig): Pick<UsageEvent, "machine" | "workspace" | "item"> {
  const s = config.usageStamp?.() ?? {};
  return {
    machine: s.machine || machineId(),
    ...(s.workspace ? { workspace: s.workspace } : {}),
    ...(s.item ? { item: s.item } : {}),
  };
}

function usageEvent(r: UsageRecord, provider: string, wolf: string): UsageEvent {
  const billing = billingFor(provider);
  const reported = typeof r.costUsd === "number" && r.costUsd > 0;
  return {
    ts: r.timestamp,
    wolf,
    source: "engine",
    use: `step:${r.step}`,
    step: ENGINE_STEP_TO_STEP[r.step as PipelineStep] ?? "other",
    provider,
    billing,
    model: r.model,
    input: r.inputTokens,
    output: r.outputTokens,
    cacheRead: r.cacheReadTokens ?? 0,
    cacheWrite: r.cacheWriteTokens ?? 0,
    ...(reported ? { costUsd: r.costUsd } : {}),
    // The Agent SDK's cost is the API equivalent; on the Max plan it's notional.
    costSource: reported ? (billing === "subscription" ? "notional" : "reported") : "unknown",
  };
}

