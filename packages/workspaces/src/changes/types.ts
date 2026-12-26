export type FileStatus = "A" | "M" | "D";
export type FileSource = "journal" | "watcher" | "git";

export interface FileChange {
  /** Path relative to the set root, posix separators. */
  path: string;
  status: FileStatus;
  added: number;
  removed: number;
  binary: boolean;
  source: FileSource;
}

export interface ChangeSet {
  id: string;
  threadId: string;
  /** Set of the parent thread when this set is a sub-agent worktree. */
  parentSetId?: string;
  root: string;
  files: FileChange[];
  workIds: string[];
  baseRef?: string;
  updatedAt: number;
  /** Bumped on every published change; the live stream's resume marker. Always set on views from the tracker. */
  version: number;
}

export interface ChangeEvent {
  setId: string;
  paths: string[];
  version: number;
}
