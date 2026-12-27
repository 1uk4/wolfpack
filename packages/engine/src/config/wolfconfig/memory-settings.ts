/**
 * The one reader of the memory settings (F9a, design 08 §5). Takes a wolf.yaml-shaped object (the whole file, or the
 * extension's `memory:` block as `{ memory }`) and answers each setting's value, its default and where it came from.
 * Every default site (harness config, wolfd fallbacks, the memory extension) reads through here, so an existing
 * wolf.yaml gives the numbers it always did.
 */
import { DEFAULT_CONSOLIDATION } from "./schema.js";

export type MemorySettingSource = "default" | "wolf.yaml";
export interface ResolvedSetting<T> {
  value: T;
  default: T;
  source: MemorySettingSource;
}

export interface ResolvedMemorySettings {
  observe: ResolvedSetting<boolean>;
  trigger: ResolvedSetting<"threshold" | "timer" | "hybrid" | "manual">;
  threshold: ResolvedSetting<number>;
  interval: ResolvedSetting<string>;
  poolTarget: ResolvedSetting<number>;
  maxTopics: ResolvedSetting<number>;
  recordMode: ResolvedSetting<"append" | "fold">;
  promoteAuto: ResolvedSetting<boolean>;
  extractOnThreadEnd: ResolvedSetting<boolean>;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function pick<T>(raw: unknown, ok: (v: unknown) => v is T, dflt: T): ResolvedSetting<T> {
  return ok(raw) ? { value: raw, default: dflt, source: "wolf.yaml" } : { value: dflt, default: dflt, source: "default" };
}
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isMode = (v: unknown): v is "append" | "fold" => v === "append" || v === "fold";
const isTrigger = (v: unknown): v is ResolvedMemorySettings["trigger"]["value"] => v === "threshold" || v === "timer" || v === "hybrid" || v === "manual";

export function resolveMemorySettings(file: { memory?: unknown } | undefined): ResolvedMemorySettings {
  const m = rec(rec(file).memory);
  const c = rec(m.consolidation);
  const d = DEFAULT_CONSOLIDATION;
  const recordRaw = isMode(rec(m.record).mode) ? rec(m.record).mode : m.workLog; // record.mode wins over its older name
  return {
    observe: pick(m.observe, isBool, true),
    trigger: pick(c.trigger, isTrigger, d.trigger),
    threshold: pick(c.threshold, isPosInt, d.threshold),
    interval: pick(c.interval, isStr, d.interval),
    poolTarget: pick(c.poolTarget, isNonNegInt, d.poolTarget),
    maxTopics: pick(c.maxTopics, isPosInt, d.maxTopics),
    recordMode: pick(recordRaw, isMode, "append"),
    promoteAuto: pick(rec(m.promote).auto, isBool, false),
    extractOnThreadEnd: pick(rec(m.extract).onThreadEnd, isBool, false),
  };
}
