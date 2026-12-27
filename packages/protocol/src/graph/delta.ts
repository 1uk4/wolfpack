import {
  isRefetchOnlyPackGraphKind,
  type PackGraph,
  type PackGraphEdge,
  type PackGraphNode,
  type PackGraphNodeKind,
  type PackGraphNodeStatus,
} from "./schema.js";

/** A live change to apply to a built graph. `changed` mirrors the `graph.changed` event. */
export type GraphDelta =
  | { op: "upsert"; node: PackGraphNode; edges?: PackGraphEdge[] }
  | { op: "patch"; id: string; status?: PackGraphNodeStatus; counts?: Record<string, number> }
  | { op: "remove"; id: string }
  /** `graph.changed`: structure moved, the node data is not in the event, so the caller refetches. */
  | { op: "changed"; kinds: PackGraphNodeKind[] };

export interface DeltaResult {
  graph: PackGraph;
  /** True when the delta could not be applied here: the caller refetches `GET /v1/graph`. */
  refetch: boolean;
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const edgeKey = (e: PackGraphEdge) => `${e.from}\u0000${e.to}\u0000${e.kind}`;

/** Pure: returns a new graph (or the same one with `refetch: true`). Deltas for machine, workspace and memory-pipeline nodes are no-ops asking for a refetch. */
export function applyDelta(graph: PackGraph, delta: GraphDelta): DeltaResult {
  if (delta.op === "changed") return { graph, refetch: true };
  const id = delta.op === "upsert" ? delta.node.id : delta.id;
  const existing = graph.nodes.find((n) => n.id === id);
  const kind = delta.op === "upsert" ? delta.node.kind : existing?.kind;
  if (kind && isRefetchOnlyPackGraphKind(kind)) return { graph, refetch: true };

  if (delta.op === "patch") {
    if (!existing) return { graph, refetch: true };
    const patched: PackGraphNode = {
      ...existing,
      ...(delta.status ? { status: delta.status } : {}),
      ...(delta.counts ? { counts: { ...existing.counts, ...delta.counts } } : {}),
    };
    return { graph: { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? patched : n)) }, refetch: false };
  }
  if (delta.op === "remove") {
    if (!existing) return { graph, refetch: false };
    return {
      graph: { ...graph, nodes: graph.nodes.filter((n) => n.id !== id), edges: graph.edges.filter((e) => e.from !== id && e.to !== id) },
      refetch: false,
    };
  }
  const nodes = [...graph.nodes.filter((n) => n.id !== id), delta.node].sort(byId);
  const merged = new Map(graph.edges.map((e) => [edgeKey(e), e]));
  for (const e of delta.edges ?? []) merged.set(edgeKey(e), e);
  const edges = [...merged.values()].sort((a, b) => (edgeKey(a) < edgeKey(b) ? -1 : 1));
  return { graph: { ...graph, nodes, edges }, refetch: false };
}
