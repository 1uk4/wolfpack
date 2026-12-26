/**
 * THE STATUS PANEL'S TASK GRAPH MODEL (pure, browser-safe, deterministic):
 * which feature the panel graphs, each node's status, the dependency edges
 * and the "x/y shipped" progress. Input is the records the panel already
 * fetches (the bound item and its feature's record with `children`); the
 * layout and drawing live in components/work/task-graph.tsx.
 */

import type { GraphNodeStatus } from "@wolfpack/protocol/objects";
import type { WorkRecordResponse } from "./kb-types.ts";
import { isCompleteStage, isDoneStage } from "./stage-phase.ts";
import { isActiveStage, isDeliverableKind } from "./roles.ts";

/** Hidden from the panel: the archived flag (an item that was archived, graduated or not; not a cancel). */
const isArchived = (it: { archived?: boolean }): boolean => it.archived === true;

export type TaskStatus = "shipped" | "building" | "ready" | "blocked" | "archived";

/** The show_graph vocabulary for each task status (the pinned feature graph and the chat card share it). */
export const GRAPH_STATUS_OF: Record<TaskStatus, GraphNodeStatus> = {
  shipped: "done",
  building: "doing",
  ready: "todo",
  blocked: "blocked",
  archived: "skipped",
};

export interface TaskNode {
  id: string;
  title: string;
  kind: string;
  stage: string;
  status: TaskStatus;
}

export interface TaskEdge {
  /** The dependency. */
  from: string;
  /** The dependent (`to.dependsOn ∋ from`). */
  to: string;
}

export type TaskGraphModel =
  /** Nothing to graph: no bound item, no parent feature, or the children could not be listed. */
  | { kind: "none" }
  /** The feature is a holding container (Inbox): too large and unrelated to graph, show a count. */
  | { kind: "inbox"; featureId: string; title: string; count: number | null }
  | {
      kind: "graph";
      featureId: string;
      featureTitle: string;
      nodes: TaskNode[];
      edges: TaskEdge[];
      /** The bound task (glows); null when the bound item is the feature itself (task_bind cannot bind a feature; that state only remains after its last task ships). */
      boundId: string | null;
      progress: { shipped: number; total: number };
      /** "7/9 shipped" */
      label: string;
    };

/** Appended to the progress label of a shipped feature (all tasks done, awaiting graduation). */
const READY_SUFFIX = " · ready to graduate";

/** Which feature the panel shows for a bound item: anything but a feature shows its parent; a feature binding (leftover state once its last task ships, never bound directly) shows itself. Null: none. */
export function featureIdFor(bound: Pick<WorkRecordResponse, "id" | "kind" | "partOf">): string | null {
  return isDeliverableKind(bound.kind) ? bound.id : (bound.partOf ?? null);
}

/**
 * `bound`: the bound item's record; `feature`: the record of featureIdFor(bound) (it is `bound` itself for a
 * feature). Archived children are hidden (no node, edge or progress) unless the feature is archived.
 */
export function buildTaskGraph(bound: WorkRecordResponse | null, feature: WorkRecordResponse | null): TaskGraphModel {
  if (!bound || !feature) return { kind: "none" };
  if (feature.container) {
    return { kind: "inbox", featureId: feature.id, title: feature.title, count: feature.childCount ?? feature.children?.length ?? null };
  }
  if (!feature.children) return { kind: "none" };

  const showArchived = isArchived(feature);
  const kids = feature.children.filter((c) => showArchived || !isArchived(c));
  const ids = new Set(kids.map((c) => c.id));
  // Links are same-feature only: an archived sibling counts as done; a dep missing from the list
  // (unknown, out of the feature, or cut by the cap) conservatively blocks.
  const stageOf = new Map(feature.children.map((c) => [c.id, c.stage] as const));
  const satisfied = (d: string): boolean => {
    const st = stageOf.get(d);
    return st !== undefined && isCompleteStage(st);
  };

  const nodes: TaskNode[] = kids.map((c) => {
    let status: TaskStatus;
    if (isArchived(c)) status = "archived";
    else if (isDoneStage(c.stage)) status = "shipped";
    else if (isActiveStage(c.stage)) status = "building";
    else status = c.dependsOn.every(satisfied) ? "ready" : "blocked";
    return { id: c.id, title: c.title, kind: c.kind, stage: c.stage, status };
  });

  const edges: TaskEdge[] = [];
  for (const c of kids) for (const d of new Set(c.dependsOn)) if (ids.has(d) && d !== c.id) edges.push({ from: d, to: c.id });

  const shipped = nodes.filter((n) => n.status === "shipped").length;
  const boundId = !isDeliverableKind(bound.kind) && ids.has(bound.id) ? bound.id : null;
  return {
    kind: "graph",
    featureId: feature.id,
    featureTitle: feature.title,
    nodes,
    edges,
    boundId,
    progress: { shipped, total: nodes.length },
    label: `${shipped}/${nodes.length} shipped${isDoneStage(feature.stage) && feature.archived !== true && !(feature as { graduated?: unknown }).graduated ? READY_SUFFIX : ""}`,
  };
}
