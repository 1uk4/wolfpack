/**
 * F11 graph contract (11-graph.md, decisions 0050-0051). Shape and counts only; the builder lives next to it in build.ts and delta.ts.
 */
import { z } from "zod";
import { GRAPH_LABEL_MAX } from "./positions.js";
import type { ActivityTarget } from "../schema/activity/activity.js";

export const PACK_GRAPH_NODE_STATUSES = ["active", "idle", "queued", "offline", "needs-you"] as const;
export const PackGraphNodeStatusSchema = z.enum(PACK_GRAPH_NODE_STATUSES);
export type PackGraphNodeStatus = z.infer<typeof PackGraphNodeStatusSchema>;

export const PACK_GRAPH_NODE_KINDS = [
  "hub",
  "machine",
  "wolf",
  "thread",
  "workspace",
  "kb-domain",
  "kb-entry",
  "work-item",
  "den-topic",
  "memory-pipeline",
] as const;
export const PackGraphNodeKindSchema = z.enum(PACK_GRAPH_NODE_KINDS);
export type PackGraphNodeKind = z.infer<typeof PackGraphNodeKindSchema>;
/** No event announces these: a client refetches `GET /v1/graph` to see them change (a delta for them is a no-op asking for a refetch). */
export const PACK_GRAPH_REFETCH_ONLY_KINDS = ["machine", "workspace", "memory-pipeline"] as const satisfies readonly PackGraphNodeKind[];
export function isRefetchOnlyPackGraphKind(kind: PackGraphNodeKind): boolean {
  return (PACK_GRAPH_REFETCH_ONLY_KINDS as readonly string[]).includes(kind);
}

export const PACK_GRAPH_EDGE_KINDS = ["hosts", "runs", "bound-to", "child-of", "depends-on", "in", "reads", "writes"] as const;
export const PackGraphEdgeKindSchema = z.enum(PACK_GRAPH_EDGE_KINDS);
export type PackGraphEdgeKind = z.infer<typeof PackGraphEdgeKindSchema>;

export const PackGraphNodeSchema = z
  .object({
    id: z.string().min(1),
    kind: PackGraphNodeKindSchema,
    label: z.string().max(GRAPH_LABEL_MAX),
    status: PackGraphNodeStatusSchema.optional(),
    workspace: z.string().min(1).optional(),
    /** Counts only, e.g. { waiting: 2, entries: 14 }. Never content. */
    counts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  })
  .strict();
export type PackGraphNode = z.infer<typeof PackGraphNodeSchema>;

export const PackGraphEdgeSchema = z.object({ from: z.string().min(1), to: z.string().min(1), kind: PackGraphEdgeKindSchema }).strict();
export type PackGraphEdge = z.infer<typeof PackGraphEdgeSchema>;

export const PACK_GRAPH_VERSION = 1 as const;
/** `v` is the shape version of this payload only; the wire contract version stays X-Protocol-Version. */
export const PackGraphSchema = z
  .object({
    v: z.literal(PACK_GRAPH_VERSION),
    pack: z.string().min(1),
    at: z.number().int().nonnegative(),
    nodes: z.array(PackGraphNodeSchema),
    edges: z.array(PackGraphEdgeSchema),
  })
  .strict();
export type PackGraph = z.infer<typeof PackGraphSchema>;

/**
 * Node id prefixes. `ent:`, `work:`, `den:` are the console's existing ids and must not change; the rest are new in F11.
 * `den:` ids are `den:<wolf>:<topic>` and have no Activity target kind.
 */
export const PACK_GRAPH_ID_PREFIXES = {
  "kb-entry": "ent:",
  "work-item": "work:",
  "den-topic": "den:",
  machine: "mach:",
  workspace: "ws:",
  thread: "thr:",
  "kb-domain": "dom:",
} as const;

const TARGET_KIND_BY_NODE_KIND = {
  "kb-entry": "kb-entry",
  "work-item": "work-item",
  machine: "machine",
  workspace: "workspace",
  thread: "thread",
  "kb-domain": "domain",
} as const;
type MappedNodeKind = keyof typeof TARGET_KIND_BY_NODE_KIND;

/** Graph node id to Activity target `{kind, id}` (bare id). Null for kinds with no target (den topics, wolves, hub, memory pipeline) or an unknown prefix. */
export function packGraphIdToActivityTarget(nodeId: string): Pick<ActivityTarget, "kind" | "id"> | null {
  for (const nodeKind of Object.keys(TARGET_KIND_BY_NODE_KIND) as MappedNodeKind[]) {
    const prefix = PACK_GRAPH_ID_PREFIXES[nodeKind];
    if (nodeId.startsWith(prefix) && nodeId.length > prefix.length) return { kind: TARGET_KIND_BY_NODE_KIND[nodeKind], id: nodeId.slice(prefix.length) };
  }
  return null;
}

/** Activity target to graph node id. Null for `kb-section`, which the map does not draw. */
export function activityTargetToPackGraphId(target: Pick<ActivityTarget, "kind" | "id">): string | null {
  for (const nodeKind of Object.keys(TARGET_KIND_BY_NODE_KIND) as MappedNodeKind[]) {
    if (TARGET_KIND_BY_NODE_KIND[nodeKind] === target.kind) return `${PACK_GRAPH_ID_PREFIXES[nodeKind]}${target.id}`;
  }
  return null;
}
