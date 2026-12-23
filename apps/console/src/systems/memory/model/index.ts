// Types and pure state of the Memory system: what the pool bar and the Den row read from a wolf's status and tree.
import { providersByCapability } from "@wolfpack/client/browser";
import { poolSummary } from "../../../shared/memory-models";
import type { MemoryPoolStatus, MemoryTree } from "../../../shared/memory-models";

export const SECTIONS = ["observations", "topics"] as const;
export type Section = (typeof SECTIONS)[number];

/** `?section=`: an unknown or missing one is Observations. */
export function sectionOf(raw: string | null): Section {
  return raw === "topics" ? "topics" : "observations";
}

/** The pool line and bar. BUG-09 (a wolf with a stale status showed a bare "–" and no bar): no pool now says so in words; the bar is drawn only with a reading. */
export function poolReading(pool: MemoryPoolStatus | null): { text: string; fill: number | null } {
  const s = poolSummary(pool);
  return s ? { text: s.tokensText, fill: s.fill } : { text: "No pool reading yet", fill: null };
}

/** BUG-07 (a wrong Den count on the stable channel): the Den is the tree's untagged pending, not a total taken from the pool, which also holds tagged work. */
export function denCount(tree: MemoryTree | null, _pool: { count: number }): number | null {
  return tree ? tree.den.pending : null;
}

export const NEEDS_KEY_NOTE = "Add a key in Pack → Keys to use memory";

/** The add-a-key hint shows only when actions are hidden AND the pool has no reading: a reading proves memory is working. */
export function keyNoteShown(hidden: boolean, pool: MemoryPoolStatus | null): boolean {
  return hidden && poolReading(pool).fill === null;
}

/** A Record without its HTML comments (source markers such as `<!-- src:124c… -->`). */
export function recordText(record: string): string {
  return record.replace(/<!--[\s\S]*?-->/g, "");
}

/** ME-04.6: Consolidate and Promote are replaced by the note when every machine that reported its keys has no chat key set. An unreadable or empty answer never hides them. */
export function actionsHiddenBy(machines: readonly { keys: readonly { name: string; set: boolean }[]; subscription?: boolean }[] | null | undefined): boolean {
  if (!machines || machines.length === 0) return false;
  const chat = new Set<string>(providersByCapability("chat").flatMap((p) => p.slots.map((s) => s.id)));
  return machines.every((m) => !m.subscription && !m.keys.some((k) => k.set && chat.has(k.name)));
}

/** Consolidate and Promote hide only when no machine has a chat key AND the pool has no reading: a reading proves memory works (e.g. a subscription wolf with no API key). */
export function memoryActionsHidden(machines: Parameters<typeof actionsHiddenBy>[0], pool: MemoryPoolStatus | null): boolean {
  return actionsHiddenBy(machines) && poolReading(pool).fill === null;
}

export const FEED_LIMIT = 100;

/** ME-04.4: the pool's observations as a feed, newest first, capped; where each is headed ("Record of <title>" for a work tag, else the pool). */
export function feedOf(
  pool: readonly { id: string; timestamp: string; recordedAt?: string; content: string; work?: string; feature?: string }[],
  titles: Readonly<Record<string, string>>,
): { key: string; at: string; summary: string; destination: string }[] {
  return [...pool]
    .sort((a, b) => (b.recordedAt ?? b.timestamp).localeCompare(a.recordedAt ?? a.timestamp))
    .slice(0, FEED_LIMIT)
    .map((o) => {
      const w = o.work || o.feature;
      return { key: o.id, at: o.recordedAt ?? o.timestamp, summary: o.content, destination: w ? `Record of ${titles[w] ?? w}` : "pool" };
    });
}

/** ME-01.4: the stuck-saves line; a refusal that names an assignee reads "not allowed: assigned to <wolf>". */
export function stuckNote(p: { stuck: number; message?: string | null }): string {
  const who = /assigned to ([\w.-]+)/.exec(p.message ?? "")?.[1];
  const why = who ? `not allowed: assigned to ${who}` : p.message;
  return `Saves stuck for ${p.stuck} group${p.stuck === 1 ? "" : "s"}${why ? `: ${why}` : ""}`;
}

/** 312000 → "312k", 1000000 → "1M". */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

/** The Context row of a thread (ME-01.1): "312k / 1M", the compaction detail, and whether the summary is due. */
export function contextReading(c: { tokens: number; window?: number; startAt?: number; compactions: { count: number; lastAt?: string } }): {
  label: string;
  fill: number | null;
  due: boolean;
  detail: string | null;
} {
  const last = c.compactions.lastAt ? new Date(c.compactions.lastAt) : null;
  const clock = last ? `${String(last.getHours()).padStart(2, "0")}:${String(last.getMinutes()).padStart(2, "0")}` : "";
  return {
    label: c.window ? `${formatTokens(c.tokens)} / ${formatTokens(c.window)}` : formatTokens(c.tokens),
    fill: c.window ? Math.min(1, c.tokens / c.window) : null,
    due: c.startAt !== undefined && c.tokens > c.startAt,
    detail: c.compactions.count > 0 ? `${c.compactions.count}× compacted${clock ? ` · last ${clock}` : ""}` : null,
  };
}
