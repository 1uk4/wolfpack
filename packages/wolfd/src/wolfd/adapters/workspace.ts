import {
  GitInfo,
  applyCleanup,
  createBranchIndex,
  createChangeTracker,
  createIgnore,
  createWatcher,
  gitBaseDiff,
  gitRaw,
  gitSync,
  insideGitCheckout,
  isBinaryBuffer,
  planCleanup,
  sweepChangeSnapshots,
} from "@wolfpack/workspaces";
import * as wsAll from "@wolfpack/workspaces";
import type { WorkspacePort } from "../ports/workspace.js";

const port: WorkspacePort = {
  ...wsAll,
  gitRaw,
  gitSync,
  insideGitCheckout,
  GitInfo,
  createBranchIndex,
  createChangeTracker,
  createIgnore,
  createWatcher,
  sweepChangeSnapshots,
  isBinaryBuffer,
  gitBaseDiff,
  planCleanup,
  applyCleanup,
};
/** The workspaces package behind the port. */
export const workspace = (): WorkspacePort => port;
