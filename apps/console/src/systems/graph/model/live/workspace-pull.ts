/**
 * BRANCH PULL (pure): a branch subtree drifts toward the feature thread working on that branch, and the Workspace node floats between its
 * subtrees like the home wolf floats between its feature wolves (balancePoint, live-wolf-float.ts). Live visual offsets only, never saved.
 * Matching works on the old hub's presence (no `workspace`, no focus events): thread field, then work id in the branch name, then subagents.
 * work-wolfpack-YP16nuz (replaces the whole-workspace lean of work-wolfpack-a2jRuOS).
 */
import { balancePoint, type Pt } from "./live-wolf-float";
import type { LiveTuning } from "./live-tuning";

/** A branch node of a workspace tree: its node id, branch name, parent node (a branch node or the Workspace node) and live thread. */
export interface WsBranchRef {
  node: string;
  branch: string;
  parent: string | null;
  thread: string | null;
  merged?: boolean;
  /** The branch's worktree directory, when it has one. */ path?: string | null;
}
export interface WsTreeRef {
  id: string;
  members: readonly string[];
  branches?: readonly WsBranchRef[];
  /** The home branch (it is the Workspace node `node`): matched like a branch row. */ home?: { node: string; branch: string; path?: string | null };
}
/** A thread or subagent that works now. `workItem` is the full work id when known; `ws` the workspace name when an event said so. */
export interface WorkingThread {
  key: string;
  id: string;
  workItem?: string;
  subagent?: string;
  parentThreadId?: string;
  ws?: string;
  /** The checkout the thread summary reports (`workspace.branch`, `workspace.path`): an exact match beats every other rule. */ branch?: string;
  path?: string;
  pos: Pt;
}
export interface BranchMatch {
  key: string;
  node: string;
  ws: string;
  pos: Pt;
}

const shortOf = (id: string, workItem?: string): string | null =>
  /-([A-Za-z0-9]+)$/.exec(workItem ?? "")?.[1] ?? /feature-work-[^-/]+-([A-Za-z0-9]+)$/.exec(id)?.[1] ?? null;

type Row = { branch: string; thread: string | null; merged?: boolean; path?: string | null };

/** The row whose branch name or worktree path equals the thread's own checkout; a row's `thread` (possibly stale) is not consulted. Path first: a branch name can be reused, a directory cannot. */
function byCheckout(rows: readonly Row[], branch?: string, path?: string): string | null {
  if (path) {
    const r = rows.find((x) => x.path === path);
    if (r) return r.branch;
  }
  if (branch) {
    const r = rows.find((x) => x.branch === branch);
    if (r) return r.branch;
  }
  return null;
}

/** Thread-field rows first, then unmerged over merged; the first of equals keeps the row order. */
function best(rows: readonly Row[], thread: string | null): string | null {
  let top: Row | null = null;
  let topScore = -1;
  for (const r of rows) {
    const score = (thread && r.thread === thread ? 2 : 0) + (r.merged ? 0 : 1);
    if (score > topScore) {
      top = r;
      topScore = score;
    }
  }
  return top?.branch ?? null;
}

function baseBranch(rows: readonly Row[], id: string, workItem?: string): string | null {
  const byThread = rows.filter((r) => r.thread === id);
  if (byThread.length > 0) return best(byThread, id);
  const s = shortOf(id, workItem);
  if (!s) return null;
  const feat = `feat/${s}`;
  const fix = `fix/${s}`;
  // Exact name or `<prefix>-…`: the id never matches inside a longer id.
  return best(
    rows.filter((r) => r.branch === feat || r.branch === fix || r.branch.startsWith(`${feat}-`) || r.branch.startsWith(`${fix}-`)),
    null,
  );
}

/** A subagent's own branch `<base>--<name>-<hash>`, found without a parent thread: the base must carry the work id, or be the only such branch. */
function ownSubBranch(rows: readonly Row[], name: string, workItem?: string): string | null {
  const s = /-([A-Za-z0-9]+)$/.exec(workItem ?? "")?.[1] ?? null;
  const marker = `--${name}-`;
  const hits = rows.filter((r) => {
    const i = r.branch.indexOf(marker);
    return i > 0 && /^[A-Za-z0-9]+$/.test(r.branch.slice(i + marker.length));
  });
  const mine = s ? hits.filter((r) => r.branch.startsWith(`feat/${s}-`) || r.branch.startsWith(`fix/${s}-`)) : hits;
  return mine.length === 1 || (s && mine.length > 1) ? best(mine, null) : null;
}

/** The branch a working thread is on: its `thread` row, else its work id in `feat|fix/<id>-…`; a subagent: `<parent branch>--<name>-<hash>`, else its own such branch, else the parent's branch. */
export function matchBranch(
  t: Pick<WorkingThread, "id" | "workItem" | "subagent" | "parentThreadId"> & Partial<Pick<WorkingThread, "branch" | "path">>,
  rows: readonly Row[],
): string | null {
  const exact = byCheckout(rows, t.branch, t.path);
  if (exact) return exact;
  if (!t.subagent) return baseBranch(rows, t.id, t.workItem);
  const parent = t.parentThreadId ? baseBranch(rows, t.parentThreadId, t.workItem) : null;
  if (parent) return rows.find((r) => r.branch.startsWith(`${parent}--${t.subagent}-`))?.branch ?? parent;
  return ownSubBranch(rows, t.subagent, t.workItem);
}

/** Each working thread's branch node. A thread naming its workspace is matched there only; otherwise every tree is tried (first hit wins). */
export function matchWorking(trees: readonly WsTreeRef[], working: readonly WorkingThread[]): BranchMatch[] {
  const out: BranchMatch[] = [];
  for (const w of working) {
    for (const tr of trees) {
      const name = tr.id.replace(/^ws:/, "");
      if (w.ws && w.ws !== name) continue;
      const rows = tr.home
        ? [...(tr.branches ?? []), { node: tr.home.node, branch: tr.home.branch, parent: null, thread: null, path: tr.home.path ?? null }]
        : (tr.branches ?? []);
      const b = matchBranch(w, rows);
      const node = b ? rows.find((r) => r.branch === b)?.node : undefined;
      if (node) {
        out.push({ key: w.key, node, ws: name, pos: w.pos });
        break;
      }
    }
  }
  return out;
}

/** The offset goal of each matched branch node: `wsPull` of the way to its working threads' centroid. */
export function branchGoals(
  matches: readonly BranchMatch[],
  rest: (node: string) => Pt | null,
  t: Pick<LiveTuning, "wsPull">,
  reduced: boolean,
): Map<string, Pt> {
  const out = new Map<string, Pt>();
  if (reduced) return out;
  const by = new Map<string, Pt[]>();
  for (const m of matches) {
    const l = by.get(m.node);
    if (l) l.push(m.pos);
    else by.set(m.node, [m.pos]);
  }
  for (const [node, ps] of by) {
    const r = rest(node);
    if (!r) continue;
    const cx = ps.reduce((s, p) => s + p.x, 0) / ps.length;
    const cy = ps.reduce((s, p) => s + p.y, 0) / ps.length;
    out.set(node, { x: (cx - r.x) * t.wsPull, y: (cy - r.y) * t.wsPull });
  }
  return out;
}

/**
 * How far each node of a tree is drawn from rest (`held`: nodes under the pointer, never displaced). A pulled branch carries its whole subtree (ride = sum of the pulls on it and its ancestors).
 * Every parent (a branch with child branches, and the Workspace node `facs:<name>`) floats at the balance point of itself and its
 * ACTIVE children's final positions (a child with a pull on it or a descendant), each weighing the same. IDLE children ride their parent's
 * displacement, so the cluster moves as a unit toward the active work.
 */
interface TreeShape {
  order: WsBranchRef[];
  kids: Map<string, WsBranchRef[]>;
  parentOf: Map<string, string | null>;
}
const shapes = new WeakMap<WsTreeRef, TreeShape>();

function shapeOf(tree: WsTreeRef): TreeShape {
  let sh = shapes.get(tree);
  if (sh) return sh;
  const branches = tree.branches ?? [];
  const parentOf = new Map(branches.map((b) => [b.node, b.parent] as const));
  const kids = new Map<string, WsBranchRef[]>();
  for (const b of branches) {
    if (!b.parent) continue;
    const l = kids.get(b.parent);
    if (l) l.push(b);
    else kids.set(b.parent, [b]);
  }
  const depth = (n: string): number => {
    let d = 0;
    for (let p = parentOf.get(n); p && d < 64; p = parentOf.get(p)) d++;
    return d;
  };
  const deep = new Map(branches.map((b) => [b.node, depth(b.node)] as const));
  sh = { order: [...branches].sort((a, b) => deep.get(b.node)! - deep.get(a.node)!), kids, parentOf };
  shapes.set(tree, sh);
  return sh;
}

export function treeDisplacements(
  tree: WsTreeRef,
  off: ReadonlyMap<string, Pt>,
  rest: (node: string) => Pt | null,
  held?: ReadonlySet<string>,
): Map<string, Pt> {
  const out = new Map<string, Pt>();
  if (off.size === 0) return out;
  const { order, kids, parentOf } = shapeOf(tree);
  // ACTIVE: the branch or any descendant has an explicit pull (deepest first, so it climbs to the Workspace node).
  const active = new Set<string>();
  for (const b of order) {
    if (off.has(b.node)) active.add(b.node);
    if (active.has(b.node) && b.parent) active.add(b.parent);
  }
  /** A parent's float: balance of itself (with its ride) and its ACTIVE children's final spots. Idle children are not inputs. */
  const float = (node: string, rx: number, ry: number): Pt | null => {
    const r = rest(node);
    if (!r) return null;
    const pulls = [{ x: r.x + rx, y: r.y + ry, w: 1 }];
    for (const k of kids.get(node) ?? []) {
      const kr = rest(k.node);
      const d = out.get(k.node);
      if (!kr || !d || !active.has(k.node)) continue;
      pulls.push({ x: kr.x + d.x, y: kr.y + d.y, w: 1 });
    }
    const p = balancePoint(pulls, r);
    return { x: p.x - r.x, y: p.y - r.y };
  };
  for (const b of order) {
    // deepest first: a parent reads its active children's final displacement
    if (!active.has(b.node)) continue;
    let x = 0;
    let y = 0;
    for (let n: string | null | undefined = b.node, i = 0; n && i < 64; n = parentOf.get(n), i++) {
      const o = off.get(n);
      if (o) {
        x += o.x;
        y += o.y;
      }
    }
    const d = float(b.node, x, y) ?? { x, y };
    if (d.x !== 0 || d.y !== 0) out.set(b.node, d);
  }
  const wsNode = tree.members.find((m) => m.startsWith("facs:"));
  if (wsNode && active.has(wsNode)) {
    const f = float(wsNode, 0, 0);
    if (f && (f.x !== 0 || f.y !== 0)) out.set(wsNode, f);
  }
  // IDLE branches ride their parent's displacement (shallowest first), so a floating parent carries its idle children.
  for (let i = order.length - 1; i >= 0; i--) {
    const b = order[i]!;
    if (active.has(b.node) || !b.parent) continue;
    const d = out.get(b.parent);
    if (d) out.set(b.node, d);
  }
  // A node under the pointer is drawn exactly at its (pinned) rest spot: the live offset never fights a drag.
  if (held) for (const h of held) out.delete(h);
  return out;
}

/** One frame of the ease: an exponential approach with time constant `wsEaseSec` (dt clamped like the other springs). */
export function easeOffset(cur: Pt, goal: Pt, dtSec: number, t: Pick<LiveTuning, "wsEaseSec">): Pt {
  const dt = Math.min(Math.max(dtSec, 0), 0.05);
  const a = 1 - Math.exp(-dt / Math.max(t.wsEaseSec, 0.05));
  return { x: cur.x + (goal.x - cur.x) * a, y: cur.y + (goal.y - cur.y) * a };
}
