/** What wolfd uses of the workspaces package. Types only; the adapter in ../adapters/workspace.ts is the one importer of @wolfpack/workspaces. */
import type * as ws from "@wolfpack/workspaces";

export type { BranchIndex, BranchNode, Owner, BaseDiff, ChangeSet, ChangeEvent, ChangeTracker, WatcherClock } from "@wolfpack/workspaces";

export type GitInfo = InstanceType<typeof ws.GitInfo>;

export interface WorkspacePort extends Pick<
  typeof import("@wolfpack/workspaces"),
  | "defaultInstallLimiter"
  | "loadManifest"
  | "locatePnpm"
  | "manifestDigest"
  | "manifestRef"
  | "rebuildWorkspace"
  | "validateOrigin"
  | "discoverWorkspaces"
  | "listRepos"
  | "workspaceOfPath"
  | "parseWorkspaceFile"
  | "WriterGuard"
  | "abandonChild"
  | "dependenciesLine"
  | "installDependencies"
  | "wantsInstall"
  | "gitOk"
  | "shellQuote"
  | "mergeChild"
  | "createChildWorkspace"
  | "createHomeChildWorkspace"
  | "defaultIsolation"
  | "ensureFeatureWorkspace"
  | "isWriter"
  | "repoOf"
  | "resolveWorkspacesRoot"
  | "workspaceConflict"
  | "featureBranch"
  | "uncleanReason"
  | "isHomeChildBranch"
> {
  gitRaw: typeof ws.gitRaw;
  gitSync: typeof ws.gitSync;
  insideGitCheckout: typeof ws.insideGitCheckout;
  GitInfo: typeof ws.GitInfo;
  createBranchIndex: typeof ws.createBranchIndex;
  createChangeTracker: typeof ws.createChangeTracker;
  createIgnore: typeof ws.createIgnore;
  createWatcher: typeof ws.createWatcher;
  sweepChangeSnapshots: typeof ws.sweepChangeSnapshots;
  isBinaryBuffer: typeof ws.isBinaryBuffer;
  isWithin: typeof ws.isWithin;
  gitBaseDiff: typeof ws.gitBaseDiff;
  planCleanup: typeof ws.planCleanup;
  applyCleanup: typeof ws.applyCleanup;
}
