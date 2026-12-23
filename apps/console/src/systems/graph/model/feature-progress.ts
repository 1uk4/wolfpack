/**
 * Feature progress (work-wolfpack-tsASHFR): per work node with child work items, how many of those children are completed
 * (stage shipped, live or graduated). Archived children count in neither number; no remaining children means no entry (no ring).
 * Children are the targets of the node's `hierarchy` edges that are work nodes.
 */
export interface ProgressNode {
  id: string;
  kind: string;
  stage?: string;
}
export interface ProgressEdge {
  source: string;
  target: string;
  kind: string;
}
export interface FeatureProgress {
  done: number;
  total: number;
}

const COMPLETE_STAGES: ReadonlySet<string> = new Set(["shipped", "live", "graduated"]);

/** The 0-1 share for a ring, or undefined when there is nothing to show (no progress data, or no counted children). */
export function progressShare(p: FeatureProgress | null | undefined): number | undefined {
  return p && p.total > 0 ? Math.min(1, Math.max(0, p.done / p.total)) : undefined;
}

export function featureProgress(nodes: readonly ProgressNode[], edges: readonly ProgressEdge[]): Map<string, FeatureProgress> {
  const work = new Map<string, ProgressNode>();
  for (const n of nodes) if (n.kind === "work") work.set(n.id, n);
  const out = new Map<string, FeatureProgress>();
  for (const e of edges) {
    if (e.kind !== "hierarchy" || e.source === e.target) continue;
    const parent = work.get(e.source);
    const child = work.get(e.target);
    if (!parent || !child || child.stage === "archived") continue;
    const p = out.get(parent.id) ?? { done: 0, total: 0 };
    p.total++;
    if (child.stage && COMPLETE_STAGES.has(child.stage)) p.done++;
    out.set(parent.id, p);
  }
  return out;
}
