/**
 * Compaction policy + context statistics, the engine-side half of the thread context chip.
 *
 * Policy: wolf.yaml `compaction: {startAt, reserveTokens?, keepRecentTokens?, enabled?}` becomes pi-durable
 * `HarnessSettings.compaction`. pi-durable's background threshold is relative (`backgroundTokens` below
 * `contextWindow - reserveTokens`), while `startAt` is absolute, so it is mapped per model through
 * `modelOverrides["provider/modelId"]`: backgroundTokens = max(default, window - reserve - startAt).
 */
import type { Models } from "@earendil-works/pi-ai/models";
import type { Message } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CompactionEntry, DEFAULT_COMPACTION_POLICY, ResetEntry, type Conversation, type EntryRecord } from "@earendil-works/pi-durable";
import { calculateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

export interface CompactionConfig {
  /** Absolute context size (tokens) at which the background summary starts. */
  startAt?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
  enabled?: boolean;
}

/** pi-durable's defaults, used for the derivation and the thresholds. */
export const DEFAULT_RESERVE_TOKENS = DEFAULT_COMPACTION_POLICY.reserveTokens;
export const DEFAULT_BACKGROUND_TOKENS = DEFAULT_COMPACTION_POLICY.backgroundTokens;

export interface CompactionSettingsOut {
  enabled?: boolean;
  reserveTokens?: number;
  keepRecentTokens?: number;
  modelOverrides?: Record<string, { backgroundTokens: number }>;
}

export function backgroundTokensFor(window: number, reserve: number, startAt: number): number {
  return Math.max(DEFAULT_BACKGROUND_TOKENS, window - reserve - startAt);
}

/** Undefined when nothing is configured (pi-durable defaults then apply unchanged). */
export function compactionSettings(models: Models, cfg: CompactionConfig | undefined): CompactionSettingsOut | undefined {
  if (!cfg || Object.keys(cfg).length === 0) return undefined;
  const out: CompactionSettingsOut = {
    ...(cfg.enabled !== undefined ? { enabled: cfg.enabled } : {}),
    ...(cfg.reserveTokens !== undefined ? { reserveTokens: cfg.reserveTokens } : {}),
    ...(cfg.keepRecentTokens !== undefined ? { keepRecentTokens: cfg.keepRecentTokens } : {}),
  };
  if (cfg.startAt !== undefined && cfg.enabled !== false) {
    const reserve = cfg.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
    const overrides: Record<string, { backgroundTokens: number }> = {};
    for (const m of models.getModels()) {
      if (typeof m.contextWindow !== "number" || m.contextWindow <= 0)
        console.warn(`[compaction] ${m.provider}/${m.id}: no context window, no startAt override`);
      else overrides[`${m.provider}/${m.id}`] = { backgroundTokens: backgroundTokensFor(m.contextWindow, reserve, cfg.startAt) };
    }
    if (Object.keys(overrides).length) out.modelOverrides = overrides;
  }
  return out;
}

export interface EngineContextStats {
  /** Current context size: last assistant usage + estimate of what came after (or an estimate of all of it). */
  tokens: number;
  /** Model context window; absent when the model is unknown to the registry. */
  window?: number;
  /** Background summary starts past this (effective, absolute); a generation waits for a compaction past `waitAt`. */
  startAt?: number;
  waitAt?: number;
  minStartAt?: number;
  maxStartAt?: number;
  compactions: { count: number; lastAt?: number };
}

export interface CompactionHistory {
  count: number;
  lastAt?: number;
  /** Resets (a fresh start or a handoff): the context was emptied without a compaction. */
  resets: number;
}

/** Reads only entries appended since the last call: they are never updated or deleted, and ids only increase (one writer process). */
export function createCompactionHistory(): (conv: Conversation) => Promise<CompactionHistory> {
  const cache = new Map<string, CompactionHistory & { top: number }>();
  const firstReads = new Map<string, Promise<CompactionHistory>>();
  const read = async (conv: Conversation): Promise<CompactionHistory> => {
    const id = String(conv.id);
    const seen = cache.get(id);
    const since = seen ? { minEntryId: (seen.top + 1) as never } : {};
    let top = seen?.top ?? 0;
    let count = 0;
    let lastAt: number | undefined;
    let resets = 0;
    let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
    let yielded = performance.now();
    do {
      const page = await conv.entries({ order: "descending", ...since }, 200, cursor, BACKGROUND_CONTEXT);
      for (const e of page.items) {
        top = Math.max(top, e.id as number);
        if (ResetEntry.is(e)) resets++;
        if (!CompactionEntry.is(e)) continue;
        count++;
        lastAt ??= (e.model?.[0] as { timestamp?: number } | undefined)?.timestamp;
      }
      cursor = page.next;
      // SQLite reads are synchronous: let the event loop run during a long first read.
      if (cursor && performance.now() - yielded > 10) {
        await new Promise((resolve) => setImmediate(resolve));
        yielded = performance.now();
      }
    } while (cursor);
    count += seen?.count ?? 0;
    lastAt ??= seen?.lastAt;
    resets += seen?.resets ?? 0;
    const history = { count, resets, ...(lastAt !== undefined ? { lastAt } : {}) };
    if (!((cache.get(id)?.top ?? 0) > top)) cache.set(id, { top, ...history });
    return history;
  };
  return (conv) => {
    const id = String(conv.id);
    if (cache.has(id)) return read(conv);
    const first = firstReads.get(id);
    if (first) return first.then(() => read(conv));
    const started = read(conv).finally(() => firstReads.delete(id));
    firstReads.set(id, started);
    return started;
  };
}

/** The effective thresholds for a model window under `cfg`. */
export function thresholds(window: number, cfg: CompactionConfig | undefined): { startAt?: number; waitAt?: number } {
  if (cfg?.enabled === false) return {};
  const reserve = cfg?.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
  const background = cfg?.startAt !== undefined ? backgroundTokensFor(window, reserve, cfg.startAt) : DEFAULT_BACKGROUND_TOKENS;
  return { startAt: Math.max(0, window - reserve - background), waitAt: Math.max(0, window - reserve) };
}

export function startAtRange(window: number, cfg: CompactionConfig | undefined): { minStartAt?: number; maxStartAt?: number } {
  if (cfg?.enabled === false) return {};
  const minStartAt = cfg?.keepRecentTokens ?? DEFAULT_COMPACTION_POLICY.keepRecentTokens;
  const maxStartAt = window - (cfg?.reserveTokens ?? DEFAULT_RESERVE_TOKENS) - DEFAULT_BACKGROUND_TOKENS;
  return { minStartAt, maxStartAt: Math.max(0, maxStartAt) };
}

/**
 * Context size of a view, mirroring pi-durable's `estimateContext` (not exported): trust the usage of the newest
 * assistant message appended AFTER the head marker (its request included the compaction summary); an assistant message
 * kept in the tail from before the compaction still reports the old, huge context and is ignored. Messages after the
 * measured one (or all of them when none qualifies) are estimated.
 */
export function contextTokens(view: {
  head: { id: number } | undefined;
  entries: readonly { id: number }[];
  contributions: readonly (readonly Message[])[];
  messages: readonly Message[];
}): number {
  const after = view.head?.id ?? Number.NEGATIVE_INFINITY;
  let measured: Message | undefined;
  for (let i = view.entries.length - 1; i >= 0 && measured === undefined; i--) {
    if (view.entries[i]!.id <= after) continue;
    const msgs = view.contributions[i]!;
    for (let j = msgs.length - 1; j >= 0 && measured === undefined; j--) {
      const m = msgs[j]!;
      if (m.role === "assistant" && calculateContextTokens(m.usage) > 0) measured = m;
    }
  }
  const from = measured === undefined ? 0 : view.messages.lastIndexOf(measured) + 1;
  let tokens = measured?.role === "assistant" ? calculateContextTokens(measured.usage) : 0;
  for (const m of view.messages.slice(from)) tokens += estimateMessageTokens(m);
  return tokens;
}

/**
 * The fixed part (system prompt, tools) of a context that was just reset: until the next generation writes its new
 * baseline, the view holds only the handoff, so this estimates the system messages of the context before the reset.
 */
export async function fixedTokensAfterReset(conv: Conversation, view: { head: EntryRecord | undefined; messages: readonly Message[] }): Promise<number> {
  let { head, messages } = view;
  // Once a generation has written its baseline, contextTokens already holds the fixed part.
  if (!ResetEntry.is(head) || messages.some((m) => m.role === "system")) return 0;
  // Two resets in a row leave no system message in between: walk further back.
  while (head && !messages.some((m) => m.role === "system")) {
    const before = await conv.entries({ order: "descending", maxEntryId: (head.id - 1) as never }, 1, undefined, BACKGROUND_CONTEXT);
    const at = before.items[0]?.id;
    if (at === undefined) return 0;
    ({ head, messages } = await conv.context(BACKGROUND_CONTEXT, { at }));
  }
  return messages.reduce((n, m) => (m.role === "system" ? n + estimateMessageTokens(m) : n), 0);
}
