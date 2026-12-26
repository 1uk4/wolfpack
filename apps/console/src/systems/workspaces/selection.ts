// Wolf → Workspace → Thread selection rules (pure).
import type { WorkspaceInstance } from "../../shared/workspaces/registry";

export const lastWorkspaceKey = (wolf: string): string => `workspaces.last.${wolf}`;

/** The wolf's default workspace: the last one viewed, else the one holding its cwd, else the first. */
export function pickDefaultInstance(insts: readonly WorkspaceInstance[], last: string | undefined, cwd: string | undefined): WorkspaceInstance | undefined {
  return (
    (last ? insts.find((i) => i.workspace === last) : undefined) ??
    (cwd ? insts.find((i) => cwd === i.path || cwd.startsWith(`${i.path}/`) /* "/" is hardcoded: paths here are POSIX */) : undefined) ??
    insts[0]
  );
}

/** Threads of the workspace plus the home thread ("*"); a thread without the field (old wolfd) shows everywhere. */
export function threadsInWorkspace<T extends { workspaceName?: string | undefined }>(rows: readonly T[], workspace: string): T[] {
  return rows.filter((r) => r.workspaceName === undefined || r.workspaceName === "*" || r.workspaceName === workspace);
}

/** An old wolfd reports one instance without repos: no Workspace dropdown. */
export function showWorkspacePicker(insts: readonly WorkspaceInstance[]): boolean {
  return insts.length > 1 || insts.some((i) => (i.repos?.length ?? 0) > 0);
}

/** Git repos of a workspace (rel paths) that Rebuild and Clean up can act on; empty for a folder-only workspace. */
export function opRepos(inst: WorkspaceInstance): string[] {
  return (inst.repos ?? []).filter((r) => r.kind === "git").map((r) => r.rel);
}
