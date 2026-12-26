/**
 * Branch trees on the canvas (work-wolfpack-WFCDu7S): the rows of each git workspace's branch tree, turned into canvas nodes and edges by
 * branch-tree.ts, are added to the canvas data after toCanvasData. No second layout and no outline: the tree hangs off the Workspace node (`facs:<name>`, see withBranchTrees), the child-of edges are ordinary hierarchy links, and a branch with a work item is linked to that node.
 */
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { branchClickTarget, branchTreeNodes, type BranchNode, type BranchStatus } from "./branch-tree";
import { tokenHex } from "../views/token-hex";
import { FACTORY_CHILD_DEPTH, WORKSPACE_PREFIX, type KbCanvasData, type KbCanvasGlyph, type NodeStyle } from "./kb-graph-model";
import type { WorkspaceGroup } from "./workspace-groups";

/** Theme tokens, read at draw time (tokenHex) so the tree follows the light/dark theme. */
export const BRANCH_STATUS_TOKEN: Record<BranchStatus, string> = {
  merged: "--muted-foreground",
  ahead: "--status-online",
  behind: "--status-attention",
  "ahead+behind": "--status-error",
  even: "--primary",
};

/** Open branches read at normal zoom; the home branch is the Workspace node itself. Merged ones stay small and dim. */
const BRANCH_STYLE: NodeStyle = { radius: 1.3, shape: "disc", ring: 0, dim: false, labelGate: 0.9, blocked: false };
const MERGED_STYLE = { radius: 0.7, shape: "ring" as const, ring: 0.3, dim: true, labelGate: 1.6 };
/** The rows carry no date, so "most recent" is the order the hub returns them in. */
const MERGED_CAP = 8;
const BRANCH_DEPTH = 3;
/** The KB graph names a work node `work:<id>`; a branch row carries the full id `work-<domain>-<id>`. */
const mapNode = (id: string): string => (id.startsWith("work:work-") ? `work:${workSuffix(id)}` : id);

/** The 7-character id at the end of a full work id (`work-<domain>-<id>`); the domain may hold `-` or `_`. Anything else comes back unchanged. */
export const workSuffix = (id: string): string => /-([A-Za-z0-9]{7})$/.exec(id)?.[1] ?? id;

/** The Workspace node's look: a disc the size of a section node, or replaced by its glyph. */
const WORKSPACE_STYLE: NodeStyle = { radius: 1.9, shape: "disc", ring: 0, dim: false, labelGate: 0.6, blocked: false };

/**
 * `trees` maps a workspace node id ("ws:acme") to its branch rows; null (a folder workspace, no wolf online) draws no branches. Each workspace
 * becomes the Workspace node `facs:<name>` under `fac:<name>` (else under `dom:<name>`); the trunk and the branch tree hang off it. The glyph is
 * git-branch for a git workspace or an unknown one with branch rows, folder for a folder workspace, and none (a plain disc) otherwise.
 */
export function withBranchTrees(
  canvas: KbCanvasData,
  trees: Readonly<Record<string, readonly WorkspaceBranch[] | null | undefined>>,
  workspaces: readonly WorkspaceGroup[] = [],
): KbCanvasData {
  const ids = new Set(canvas.nodes.map((n) => n.id));
  const nodes = [...canvas.nodes];
  const edges = [...canvas.edges];
  const depths = new Map(canvas.depths);
  const glyphs: KbCanvasGlyph[] = [];
  const wsTrees: NonNullable<KbCanvasData["wsTrees"]> = [];
  const wsHome: NonNullable<KbCanvasData["wsHome"]> = {};
  const subClusters = canvas.subClusters.map((c) => ({ ...c, members: [...c.members] }));
  const info = new Map(workspaces.map((w) => [w.id, w] as const));
  const wsIds = [...new Set([...workspaces.map((w) => w.id), ...Object.keys(trees)])].sort();
  for (const ws of wsIds) {
    const name = ws.replace(/^ws:/, "");
    const factory = `fac:${name}`;
    const parent = ids.has(factory) ? factory : ids.has(`dom:${name}`) ? `dom:${name}` : null;
    if (!parent) continue;
    const meta = info.get(ws);
    const listed = trees[ws] && trees[ws]!.length > 0 ? trees[ws]! : null;
    const wsNode = `${WORKSPACE_PREFIX}${name}`;
    const colour = canvas.nodes.find((n) => n.id === `dom:${name}`)?.color ?? tokenHex("--muted-foreground");
    if (!ids.has(wsNode)) {
      ids.add(wsNode);
      nodes.push({ id: wsNode, label: meta?.label || name || "Workspace", color: colour, ...WORKSPACE_STYLE });
      depths.set(wsNode, FACTORY_CHILD_DEPTH);
      edges.push({ from: parent, to: wsNode });
      subClusters.find((c) => c.id === factory)?.members.push(wsNode);
    }
    // "Has branch rows" never counts the home branch: it is the Workspace node.
    const hasBranches = !!listed && listed.some((r) => r.kind !== "home");
    const icon = meta?.kind === "folder" ? "folder" : meta?.kind === "git" || hasBranches ? "git-branch" : null;
    if (icon) glyphs.push({ node: wsNode, icon, color: colour });
    const members = [wsNode];
    let homeBranch: { node: string; branch: string; path: string | null } | undefined;
    const refs: { node: string; branch: string; parent: string | null; thread: string | null; merged?: boolean; path?: string | null }[] = [];
    if (listed && meta?.kind !== "folder") {
      // The home branch IS the Workspace node (its name, status and click target ride on `wsHome`); a checkout on a detached HEAD lists no home row, and every parent "HEAD" falls back to it.
      const homeRow = listed.find((r) => r.kind === "home");
      const rows = homeRow ? listed : [{ name, kind: "home" as const, parent: null, path: null, ahead: 0, behind: 0, merged: false, tip: "" }, ...listed];
      const tree = branchTreeNodes(ws, rows, (id) => ids.has(mapNode(id)));
      const homeNode = tree.nodes.find((n) => n.branchKind === "home");
      const homeId = homeNode?.id;
      if (homeNode && homeRow) wsHome[wsNode] = { branch: homeNode.branch, status: homeNode.status, thread: homeNode.thread, workId: homeNode.workId };
      if (homeNode && homeRow) homeBranch = { node: wsNode, branch: homeNode.branch, path: homeRow.path ?? null };
      const target = (id: string): string => (id === homeId || id === ws ? wsNode : mapNode(id));
      let mergedShown = 0;
      for (const n of tree.nodes) {
        if (n.id === homeId || ids.has(n.id)) continue;
        if (n.merged && ++mergedShown > MERGED_CAP) continue;
        ids.add(n.id);
        nodes.push({
          id: n.id,
          label: n.label,
          color: tokenHex(BRANCH_STATUS_TOKEN[n.status]),
          ...(n.merged ? { ...BRANCH_STYLE, ...MERGED_STYLE } : BRANCH_STYLE),
        });
        depths.set(n.id, BRANCH_DEPTH);
        members.push(n.id);
        refs.push({
          node: n.id,
          branch: n.branch,
          parent: null,
          thread: n.thread,
          merged: n.merged,
          path: rows.find((r) => r.name === n.branch)?.path ?? null,
        });
      }
      // Every link is parent -> child like the other hierarchy links, so the label tree sees the branches under the Workspace node; the home branch's own bindings (thread, work) leave the Workspace node.
      for (const e of tree.edges) {
        const from = target(e.from);
        const to = target(e.to);
        if (e.kind === "child-of") {
          if (e.from === homeId || !ids.has(from) || !ids.has(to)) continue;
          edges.push({ from: to, to: from });
          const ref = refs.find((r) => r.node === from);
          if (ref) ref.parent = to;
        } else if (ids.has(from) && ids.has(to)) edges.push({ from, to });
      }
    }
    wsTrees.push({ id: ws, members, branches: refs, ...(homeBranch ? { home: homeBranch } : {}) });
  }
  return { ...canvas, nodes, edges, depths, subClusters, glyphs, wsTrees, wsHome };
}

/** The `#/` href a click on a branch node opens: its live thread, else its work item; null for anything that is not a branch node or has neither. */
export function branchNodeTarget(
  id: string,
  trees: Readonly<Record<string, readonly WorkspaceBranch[] | null | undefined>>,
): ReturnType<typeof branchClickTarget> {
  // The Workspace node stands for the home branch.
  if (id.startsWith(WORKSPACE_PREFIX)) {
    const home = trees[`ws:${id.slice(WORKSPACE_PREFIX.length)}`]?.find((r) => r.kind === "home");
    return home ? branchClickTarget({ thread: home.thread ?? null, workId: home.workId ?? null }) : null;
  }
  if (!id.startsWith("br:")) return null;
  for (const [ws, rows] of Object.entries(trees)) {
    const prefix = `br:${ws}:`;
    if (!id.startsWith(prefix)) continue;
    const row = rows?.find((r) => r.name === id.slice(prefix.length));
    if (!row) continue;
    const n: Pick<BranchNode, "thread" | "workId"> = { thread: row.thread ?? null, workId: row.workId ?? null };
    return branchClickTarget(n);
  }
  return null;
}
