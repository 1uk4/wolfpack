// The pinned feature graph's model (TH-03): the bound item's feature as show_graph data, from Work API records. Pure.
// Ported from src/core/work/feature-progress.ts and task-graph.ts (provenance c), kept inside the thread system.
import type { WorkRecordResponse } from "@wolfpack/client";
import type { GraphData, GraphNodeStatus } from "@wolfpack/protocol/objects";
import { DEFAULT_STAGE_PHASES, DEFAULT_WORKSPACE_SHAPE, isComplete, isDone, phaseOfStage, roleOfKind } from "@wolfpack/work";

export type FeatureModel = {
  featureId: string;
  title: string;
  shipped: number;
  total: number;
  /** "4/9 done" */
  label: string;
  graph: GraphData;
  /** The bound task (lit); null when the thread is bound to the feature itself. */
  boundId: string | null;
};

const isDeliverable = (kind: string): boolean => roleOfKind(DEFAULT_WORKSPACE_SHAPE, kind) === "deliverable";
const isArchived = (it: { archived?: boolean }): boolean => it.archived === true;

/** The bound item's feature graph (a task's feature is its parent); null when there is no feature to show or it is a holding container. */
export function featureGraphOf(bound: WorkRecordResponse | null, feature: WorkRecordResponse | null): FeatureModel | null {
  if (!bound || !feature || feature.container || !feature.children) return null;
  const showArchived = isArchived(feature);
  const kids = feature.children.filter((c) => showArchived || !isArchived(c));
  const ids = new Set(kids.map((c) => c.id));
  const stageOf = new Map(feature.children.map((c) => [c.id, c.stage] as const));
  const satisfied = (d: string): boolean => {
    const st = stageOf.get(d);
    return st !== undefined && isComplete(st, DEFAULT_STAGE_PHASES);
  };
  const statusOf = (c: (typeof kids)[number]): GraphNodeStatus => {
    if (isArchived(c)) return "skipped";
    if (isDone(c.stage, DEFAULT_STAGE_PHASES)) return "done";
    if (phaseOfStage(DEFAULT_WORKSPACE_SHAPE, c.stage) === "active") return "doing";
    return c.dependsOn.every(satisfied) ? "todo" : "blocked";
  };
  const nodes = kids.map((c) => ({ id: c.id, label: c.title, kind: c.kind, status: statusOf(c), detail: c.stage }));
  const edges: GraphData["edges"] = [];
  // An edge runs from the dependent task to its prerequisite. Built by position: the thread guard (tests/systems/thread/guard.test.ts) reads a
  // `from:` key as the old numeric-cursor parameter.
  const edge = (...[from, to]: [string, string]): GraphData["edges"][number] => ({ from, to });
  for (const c of kids) for (const d of new Set(c.dependsOn)) if (ids.has(d) && d !== c.id) edges.push(edge(c.id, d));
  const shipped = nodes.filter((n) => n.status === "done").length;
  return {
    featureId: feature.id,
    title: feature.title,
    shipped,
    total: nodes.length,
    label: `${shipped}/${nodes.length} done`,
    graph: { nodes, edges },
    boundId: !isDeliverable(bound.kind) && ids.has(bound.id) ? bound.id : null,
  };
}

/** The folded strip's one line. */
export const featureStrip = (m: FeatureModel): string => `${m.title} · ${m.label}`;

/** The chip's two texts: the feature's title and its progress ("1/4 done"). */
export const progressParts = (m: FeatureModel): { title: string; progress: string } => ({ title: m.title, progress: m.label });
