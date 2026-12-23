/**
 * THE TASK GRAPH MODEL (pure, deterministic): each task's status, the dependency edges and the "x/y shipped" progress of one feature,
 * from the item the Work page already read (its children with `dependsOn`). Ported from src/core/work/task-graph.ts; the input is the
 * work service's item read, not the old wolf Record response. Layout is task-graph-layout.ts, drawing is views/task-graph.tsx.
 */

import { isActiveStage, isDeliverableKind } from "./roles";
import { isCompleteStage, isDoneStage } from "./index";

export type TaskStatus = "shipped" | "building" | "ready" | "blocked" | "archived";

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
  /** The dependent (`to.dependsOn` contains `from`). */
  to: string;
}

/** What the graph needs of the feature and of each child. */
export interface GraphChild {
  id: string;
  title: string;
  kind: string;
  stage: string;
  archived?: boolean;
  dependsOn?: readonly string[];
}
export interface GraphFeature {
  id: string;
  title: string;
  stage: string;
  archived?: boolean;
  graduated?: boolean | string | null;
  container?: boolean;
  children: readonly GraphChild[];
}

export type TaskGraphModel =
  /** The feature is a holding container (Inbox): too large and unrelated to graph. */
  | { kind: "inbox"; featureId: string; title: string; count: number }
  | {
      kind: "graph";
      featureId: string;
      featureTitle: string;
      nodes: TaskNode[];
      edges: TaskEdge[];
      progress: { shipped: number; total: number };
      /** "7/9 shipped" */
      label: string;
    };

/** Appended to the progress label of a shipped feature (all tasks done, awaiting graduation). */
const READY_SUFFIX = " · ready to graduate";

/** Archived children are hidden (no node, edge or progress) unless the feature is archived. A dependency on an archived sibling counts as done; one missing from the list conservatively blocks. */
export function buildTaskGraph(feature: GraphFeature): TaskGraphModel {
  if (feature.container) return { kind: "inbox", featureId: feature.id, title: feature.title, count: feature.children.length };
  const kids = feature.children.filter((c) => feature.archived === true || c.archived !== true);
  const ids = new Set(kids.map((c) => c.id));
  const stageOf = new Map(feature.children.map((c) => [c.id, c.stage] as const));
  const satisfied = (d: string): boolean => {
    const st = stageOf.get(d);
    return st !== undefined && isCompleteStage(st);
  };
  const nodes: TaskNode[] = kids.map((c) => {
    let status: TaskStatus;
    if (c.archived === true) status = "archived";
    else if (isDoneStage(c.stage)) status = "shipped";
    else if (isActiveStage(c.stage)) status = "building";
    else status = (c.dependsOn ?? []).every(satisfied) ? "ready" : "blocked";
    return { id: c.id, title: c.title, kind: c.kind, stage: c.stage, status };
  });
  const edges: TaskEdge[] = [];
  for (const c of kids) for (const d of new Set(c.dependsOn ?? [])) if (ids.has(d) && d !== c.id) edges.push({ from: d, to: c.id });
  const shipped = nodes.filter((n) => n.status === "shipped").length;
  return {
    kind: "graph",
    featureId: feature.id,
    featureTitle: feature.title,
    nodes,
    edges,
    progress: { shipped, total: nodes.length },
    label: `${shipped}/${nodes.length} shipped${isDoneStage(feature.stage) && feature.archived !== true && !(feature as { graduated?: unknown }).graduated ? READY_SUFFIX : ""}`,
  };
}

/** Only a feature (deliverable) has a task graph. */
export const hasTaskGraph = (kind: string): boolean => isDeliverableKind(kind);

/** A work item id (`work-<domain>-<7 chars>`, the Work API's format). */
export const isWorkItemId = (id: string): boolean => /^work-[a-z0-9-]+-[0-9A-Za-z]{7}$/.test(id);

/** A memory event about a work item (a Record written, an observation tagged to it): the item's stage or tasks may have moved with it. */
export function isWorkEvent(e: { type?: unknown; target?: unknown }): boolean {
  if (e.type !== "record_written" && e.type !== "observation_captured") return false;
  return (e.target as { kind?: unknown } | undefined)?.kind === "work";
}
