/**
 * GET /v1/graph: the structure snapshot of the pack (11-graph.md, decisions 0050-0051). Pure gathering and a small TTL cache; the
 * route in server.ts decides who may see what and passes only the visible workspaces in. No live fields: presence and running
 * state are layered by the client from /v1/events.
 */
import { stallTracker } from "../activity/stall-tracker.js";
import type { GraphInput } from "@wolfpack/protocol/graph";
import { isCompleteStage } from "@wolfpack/kb-core";
import type { WorkListItem } from "@wolfpack/protocol";

/** The snapshot is served from cache for this long unless a revision in its key changed. */
const DEFAULT_GRAPH_CACHE_MS = 5_000;
/** Distinct cached snapshots kept (one per token scope and filter). */
const DEFAULT_GRAPH_CACHE_ENTRIES = 16;
/** KB entries drawn at most (newest first); the graph is a map of what is open, not an index. */
export const DEFAULT_GRAPH_MAX_ENTRIES = 200;

export interface GraphRouteSettings {
  cacheMs?: number;
  cacheEntries?: number;
  maxEntries?: number;
  /** Complete (shipped) work items changed within this many days are still drawn. Default 0: open items only. */
  workTouchedDays?: number;
}

/**
 * Work items for the graph, from the rows the hub work store serves for `GET /v1/work` (archived and graduated rows are already left out).
 * Open = the stage is not complete (shipped, live, cancelled). Touched = a complete item whose `updated` day is within `touchedDays` days of
 * `now`; it is still drawn (as open) so a just-shipped item does not vanish at once. `touchedDays` 0 (default) draws open items only.
 * Shape only: id, domain, title, open, partOf, dependsOn.
 */
export function loadGraphWorkItems(items: readonly WorkListItem[], now: number, touchedDays = 0): NonNullable<GraphInput["workItems"]> {
  const since = now - touchedDays * 86_400_000;
  return items
    .filter(
      (i) => i.container !== true && (!isCompleteStage(i.stage) || (touchedDays > 0 && i.updated !== undefined && Date.parse(i.updated) + 86_400_000 > since)),
    )
    .map((i) => ({ id: i.id, domain: i.domain, title: i.title, open: true, partOf: i.partOf ?? null, dependsOn: [...i.dependsOn] }));
}

export interface GraphKbEntry {
  id: string;
  domain: string;
  title: string;
  updated?: string;
}

/** The newest `max` entries as graph inputs, all drawn as open (the hub keeps no per-entry touch state). */
export function graphKbEntries(entries: readonly GraphKbEntry[], max: number): GraphInput["kbEntries"] {
  return [...entries]
    .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "") || a.id.localeCompare(b.id))
    .slice(0, max)
    .map((e) => ({ id: e.id, domain: e.domain, title: e.title, state: "open" as const }));
}

/** A tiny TTL cache of serialised snapshots; the key carries every revision and the caller's scope. */
export function createGraphCache(settings: GraphRouteSettings, now: () => number) {
  const ttl = settings.cacheMs ?? DEFAULT_GRAPH_CACHE_MS;
  const cap = settings.cacheEntries ?? DEFAULT_GRAPH_CACHE_ENTRIES;
  const map = new Map<string, { at: number; body: string }>();
  return {
    get(key: string, build: () => string): string {
      const t = now();
      const hit = map.get(key);
      if (hit !== undefined && t - hit.at < ttl) return hit.body;
      const body = stallTracker.wrap("graph:build", build);
      if (map.size >= cap) map.delete(map.keys().next().value as string);
      map.set(key, { at: t, body });
      return body;
    },
  };
}
