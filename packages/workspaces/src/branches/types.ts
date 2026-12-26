export type BranchKind = "workspace" | "folder" | "base" | "thread" | "subagent";

export interface Stats {
  /** Tracked + untracked (not ignored) files in the worktree. */
  files: number;
  lines: number;
  /** Lines in files whose path looks like a test (see stats.ts). */
  testLines: number;
  /** ms epoch: newest of the HEAD commit, dirty file mtimes and the latest tracker event. */
  lastChange?: number;
  /** Against the parent branch (merge-base diff). */
  delta?: { files: number; added: number; removed: number };
}

export interface Health {
  stale: boolean;
  unmerged: boolean;
  dirty: boolean;
  /** No thread or sub-agent owns the worktree. */
  orphan: boolean;
  /** Git failed, HEAD is detached or the base is missing: no other flag is set. */
  unknown: boolean;
  /** A thread or sub-agent that is not closed works here. */
  live: boolean;
  /** merged && !dirty && !unknown && !live && status checked recently: the only flag a cleanup may act on. `reasons` says why not. */
  safeToDelete: boolean;
  reasons: string[];
}

export interface BranchNode {
  kind: BranchKind;
  branch?: string;
  path: string;
  threadId?: string;
  subagentId?: string;
  parentBranch?: string;
  stats: Stats;
  health: Health;
  children: BranchNode[];
  computedAt: number;
  /** The node was listed but its stats are not computed yet. */
  pending?: boolean;
}

export interface Owner {
  path: string;
  threadId: string;
  kind: "thread" | "subagent";
  subagentId?: string;
  /** A thread or sub-agent that is not closed. */
  live: boolean;
}
