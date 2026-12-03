/**
 * GET /v1/graph: the structure snapshot of the pack (11-graph.md, decisions 0050-0051). Pure gathering and a small TTL cache; the
 * route in server.ts decides who may see what and passes only the visible workspaces in. No live fields: presence and running
 * state are layered by the client from /v1/events.
 */
import type { GraphInput } from "@wolfpack/graph";

/** The snapshot is served from cache for this long unless a revision in its key changed. */
export const DEFAULT_GRAPH_CACHE_MS = 5_000;
/** Distinct cached snapshots kept (one per token scope and filter). */
export const DEFAULT_GRAPH_CACHE_ENTRIES = 16;
/** KB entries drawn at most (newest first); the graph is a map of what is open, not an index. */
export const DEFAULT_GRAPH_MAX_ENTRIES = 200;

export interface GraphRouteSettings {
  cacheMs?: number;
  cacheEntries?: number;
  maxEntries?: number;
}

/**
 * Work items for the graph. F7 (hub work routes) is not merged, so this is empty on purpose.
 * TODO(F7): read the open work items of `workspaces` from the hub work store and map them to `{ id, domain, title, open, partOf, dependsOn }`.
 */
export function loadGraphWorkItems(_workspaces: readonly string[]): NonNullable<GraphInput["workItems"]> {
  return [];
}

export interface GraphKbEntry { id: string; domain: string; title: string; updated?: string }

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
      const body = build();
      if (map.size >= cap) map.delete(map.keys().next().value as string);
      map.set(key, { at: t, body });
      return body;
    },
  };
}
