/**
 * The focus classifier's production model call (F13 task 6, ADR 0038). It reuses the engine's one-shot structured call
 * (`engine.call`, the path the memory pipeline uses), on the engine's `classify` step, which STEP_TIERS pins to the fast
 * tier: the same tier -> model mapping, provider and auth as every other fast-tier call. A `focusClassifierModel` of
 * "main" or "smart" uses that tier's model; any other value is taken as a model id on the fast tier's provider.
 *
 * It runs after a turn ends and never blocks one. Any failure (provider error, reply that fails the schema, timeout)
 * becomes an empty reply, which the classifier reads as "stay": no verdict, no card, nothing thrown.
 */
import { createEngine, engineSteps, FocusVerdictReply, type Engine, type ModelTable } from "@wolfpack/engine";
import type { ClassifierModelRequest } from "./classifier.js";

const CLASSIFIER_TIMEOUT_MS = 20_000;
const CLASSIFIER_MAX_TOKENS = 300;

export type ClassifierCall = (o: { system: string; prompt: string; signal: AbortSignal }) => Promise<unknown>;

/** Turns a structured completion into the classifier's text reply, with a timeout; failures give "" (no verdict). */
export function classifierModelFrom(call: ClassifierCall, opts: { timeoutMs?: number } = {}): (req: ClassifierModelRequest) => Promise<string> {
  const timeoutMs = opts.timeoutMs ?? CLASSIFIER_TIMEOUT_MS;
  return async (req) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const out = await Promise.race([
        call({ system: req.system, prompt: req.message, signal: ctl.signal }),
        new Promise<never>((_, rej) => ctl.signal.addEventListener("abort", () => rej(new Error("classifier timed out")))),
      ]);
      return JSON.stringify(out);
    } catch {
      return "";
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The wolf's classifier model: engines per tier/model id on the wolf's table, built on first use. */
export function buildClassifierModel(table: ModelTable, opts: { apiKey?: string; timeoutMs?: number } = {}): (req: ClassifierModelRequest) => Promise<string> {
  const engines = new Map<string, Engine>();
  const engineFor = (setting: string): Engine => {
    let e = engines.get(setting);
    if (!e) {
      const classify = engineSteps(table).classify;
      const tier = (setting === "main" || setting === "smart") && table.tiers[setting] ? table.tiers[setting] : undefined;
      const model = tier ? tier.model : setting === "fast" ? classify.model : setting;
      const provider = (tier ?? table.tiers[table.steps.classify.tier]).provider;
      e = createEngine({
        provider,
        ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
        defaultModel: model,
        steps: { classify: { model, maxTokens: CLASSIFIER_MAX_TOKENS } },
        requestTimeoutMs: opts.timeoutMs ?? CLASSIFIER_TIMEOUT_MS,
      });
      engines.set(setting, e);
    }
    return e;
  };
  return (req) =>
    classifierModelFrom(
      (o) => engineFor(req.model).call("classify", FocusVerdictReply, { ...o, maxRetries: 0 }),
      opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {},
    )(req);
}
