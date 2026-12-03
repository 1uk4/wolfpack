/**
 * `GET|PATCH /v1/wolves/:name/memory/settings` (F9a-3, ADR 0020). The six memory settings of design 08 §5, each with
 * value, default, source and live size. Reads resolve through `resolveMemorySettings` (the one reader); writes go
 * through the wolf settings store (the one wolf.yaml writer) and apply on restart.
 */
import { resolveMemorySettings, type ResolvedSetting } from "@wolfpack/engine";
import { readDenTopics } from "@wolfpack/memory";
import { MemorySettingsPatchSchema, type MemorySettingsUpdate, type MemorySettingsView } from "@wolfpack/protocol";
import { getPoolStats } from "../memory/consolidation.js";
import { HttpError } from "./http-error.js";
import { SettingsError, type WolfSettingsStore } from "./wolf-settings.js";

type Live = MemorySettingsView["observe"]["live"];
const none: Live = { tokens: null, costUsd: null, costState: "ok" };
const pending: Live = { tokens: null, costUsd: null, costState: "pending" };
/** The pool's own estimator (getPoolStats): characters / 4. */
const tokensOf = (text: string) => Math.ceil(text.length / 4);

/**
 * The consolidate setting's live size: the next run's input tokens and cost. F9a-5 fills it from the plan
 * (input tokens, cost via engine usage/pricing.ts). Until then it is pending.
 */
export async function liveConsolidate(_den: string | undefined): Promise<Live> {
  return pending;
}

/** The pack's per-wolf budget (F5, pack.yaml `wolves.<name>.budget`, PR #101). Seam: nothing to read until that merges. */
export function readPackBudget(): Record<string, unknown> | null {
  return null;
}

const s = <T>(r: ResolvedSetting<T>, live: Live) => ({ value: r.value, default: r.default, source: r.source, live });

export async function readMemorySettingsView(store: WolfSettingsStore, den: string | undefined): Promise<MemorySettingsView> {
  const r = resolveMemorySettings(store.rawDoc().doc);
  const pool = den ? await getPoolStats(den) : { count: 0, tokens: 0 };
  const topics = den ? readDenTopics(den) : [];
  const record = topics.reduce((n, t) => n + tokensOf(t.body), 0);
  const promotable = topics.filter((t) => t.promotable && !t.work).reduce((n, t) => n + tokensOf(t.body), 0);
  const consolidate = await liveConsolidate(den);
  return {
    observe: s(r.observe, { tokens: pool.tokens, costUsd: null, costState: "ok" }),
    consolidate: {
      trigger: s(r.trigger, none),
      threshold: s(r.threshold, none),
      interval: s(r.interval, none),
      poolTarget: s(r.poolTarget, none),
      maxTopics: s(r.maxTopics, none),
      send: { value: "changed+index", default: "changed+index", source: "default", live: consolidate },
    },
    record: { mode: s(r.recordMode, { tokens: record, costUsd: null, costState: "ok" }) },
    promote: { auto: s(r.promoteAuto, { tokens: promotable, costUsd: null, costState: "ok" }), dailyPass: true },
    extract: { onThreadEnd: s(r.extractOnThreadEnd, pending) },
    budget: { value: readPackBudget(), source: "pack" },
  };
}

/** Patch body -> wolf.yaml dotted keys. Strict: an unknown field (`send`, `dailyPass`, `budget`, ...) is refused by name. */
export function memoryPatchToSet(raw: unknown): Record<string, unknown> {
  const parsed = MemorySettingsPatchSchema.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    const unknown = i.code === "unrecognized_keys" ? [...i.path, ...i.keys].join(".") : undefined;
    throw new HttpError("invalid_request", unknown ? `unknown field ${unknown}` : `${i.path.join(".") || "(body)"}: ${i.message}`);
  }
  const p = parsed.data;
  const set: Record<string, unknown> = {};
  const put = (key: string, v: unknown) => { if (v !== undefined) set[key] = v; };
  put("memory.observe", p.observe);
  for (const k of ["trigger", "threshold", "interval", "poolTarget", "maxTopics"] as const) put(`memory.consolidation.${k}`, p.consolidate?.[k]);
  put("memory.record.mode", p.record?.mode);
  put("memory.promote.auto", p.promote?.auto);
  put("memory.extract.onThreadEnd", p.extract?.onThreadEnd);
  return set;
}

export async function patchMemorySettings(store: WolfSettingsStore, den: string | undefined, raw: unknown, ifMatch: string | undefined): Promise<MemorySettingsUpdate> {
  const set = memoryPatchToSet(raw);
  try {
    // The writer requires the etag it handed out; a caller with none writes against the file as it is now.
    if (Object.keys(set).length > 0) store.write(set, ifMatch ?? store.rawDoc().etag);
  } catch (e) {
    if (e instanceof SettingsError) throw new HttpError(e.code, e.message);
    throw e;
  }
  return { ...(await readMemorySettingsView(store, den)), appliesOn: "restart" };
}
