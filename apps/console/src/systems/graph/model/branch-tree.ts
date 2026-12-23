/**
 * The branch tree off a git workspace node (work-wolfpack-WFCDu7S). Pure: the rows of GET /v1/workspaces/:id/branches become `br:<ws>:<branch>`
 * nodes with `child-of` edges (the home branch hangs off the `ws:` node, a feature off home, a task branch off its feature) and `bound-to`
 * edges to the live thread (`thr:`) and the work item (`work:`) a branch belongs to. The ids are console-local: the hub graph never has them.
 */
import type { WorkspaceBranch } from "@wolfpack/protocol";

export type BranchStatus = "merged" | "ahead" | "behind" | "ahead+behind" | "even";

export interface BranchNode {
  id: string;
  kind: "branch";
  label: string;
  branch: string;
  branchKind: WorkspaceBranch["kind"];
  status: BranchStatus;
  merged: boolean;
  /** The thread to open on click, else the work item. */
  thread: string | null;
  workId: string | null;
}

export interface BranchEdge {
  from: string;
  to: string;
  kind: "child-of" | "bound-to";
}

export const branchNodeId = (ws: string, branch: string): string => `br:${ws}:${branch}`;

export function branchStatus(b: Pick<WorkspaceBranch, "ahead" | "behind" | "merged">): BranchStatus {
  if (b.merged) return "merged";
  if (b.ahead > 0 && b.behind > 0) return "ahead+behind";
  if (b.ahead > 0) return "ahead";
  if (b.behind > 0) return "behind";
  return "even";
}

/** "+3/-1" for a branch off home; the home branch itself is just its name. */
export function branchLabel(b: Pick<WorkspaceBranch, "name" | "kind" | "ahead" | "behind">): string {
  if (b.kind === "home") return b.name;
  const counts = [b.ahead > 0 ? `+${b.ahead}` : "", b.behind > 0 ? `-${b.behind}` : ""].filter(Boolean).join("/");
  return counts ? `${b.name} ${counts}` : b.name;
}

/** `ws` is the workspace node id ("ws:acme"); `has` says whether a `thr:`/`work:` node is on the map, so a binding to a missing node is not drawn. */
export function branchTreeNodes(
  ws: string,
  rows: readonly WorkspaceBranch[],
  has: (nodeId: string) => boolean = () => true,
): { nodes: BranchNode[]; edges: BranchEdge[] } {
  const nodes: BranchNode[] = [];
  const edges: BranchEdge[] = [];
  const names = new Set(rows.map((r) => r.name));
  const home = rows.find((r) => r.kind === "home")?.name;
  for (const r of rows) {
    const id = branchNodeId(ws, r.name);
    nodes.push({
      id,
      kind: "branch",
      label: branchLabel(r),
      branch: r.name,
      branchKind: r.kind,
      status: branchStatus(r),
      merged: r.merged,
      thread: r.thread ?? null,
      workId: r.workId ?? null,
    });
    edges.push({
      from: id,
      to:
        r.parent !== null && names.has(r.parent)
          ? branchNodeId(ws, r.parent)
          : r.kind !== "home" && home !== undefined && home !== r.name
            ? branchNodeId(ws, home)
            : ws,
      kind: "child-of",
    });
    if (r.thread && has(`thr:${r.thread}`)) edges.push({ from: id, to: `thr:${r.thread}`, kind: "bound-to" });
    if (r.workId && has(`work:${r.workId}`)) edges.push({ from: id, to: `work:${r.workId}`, kind: "bound-to" });
  }
  return { nodes, edges };
}

/** What a click on a branch opens: its thread, else its work item, else nothing. */
export function branchClickTarget(n: Pick<BranchNode, "thread" | "workId">): { thread: string } | { work: string } | null {
  return n.thread ? { thread: n.thread } : n.workId ? { work: n.workId } : null;
}
