/**
 * Wolf roles and the ONE role-to-permission table (03-pack.md §1, decision 0027). A wolf's access to a workspace is decided only by
 * the role it holds there, in `pack.yaml` (`wolves.<name>.roles`: workspace -> role). Coarse and cumulative (owner-signed):
 * reader reads; contributor also writes items; owner-assistant also assigns and approves per the gates; librarian also curates the KB.
 * Code asks `roleCan` / `wolfWorkspaceAccess`; nothing else may decide access.
 */

export const WOLF_ROLES = ["reader", "contributor", "owner-assistant", "librarian"] as const;
export type WolfRole = (typeof WOLF_ROLES)[number];

// `approve` is kept for later: nothing consults it yet. Deciding requests is owner-only (decision 0027, owner decision 3 Dec).
export const WORKSPACE_PERMISSIONS = ["read", "write-items", "assign", "approve", "curate-kb"] as const;
export type WorkspacePermission = (typeof WORKSPACE_PERMISSIONS)[number];

/** The table. Every role's row is spelled out; the hub reads nothing else. */
export const ROLE_PERMISSIONS: Readonly<Record<WolfRole, readonly WorkspacePermission[]>> = {
  reader: ["read"],
  contributor: ["read", "write-items"],
  "owner-assistant": ["read", "write-items", "assign", "approve"],
  librarian: ["read", "write-items", "assign", "approve", "curate-kb"],
};

export const roleCan = (role: WolfRole, permission: WorkspacePermission): boolean => ROLE_PERMISSIONS[role].includes(permission);

/** What a wolf may do in one workspace, from its per-workspace role map. No role there is no access. */
export function wolfWorkspaceAccess(roles: Readonly<Record<string, WolfRole>> | undefined, workspace: string): { read: boolean; write: boolean } {
  const role = roles !== undefined && Object.hasOwn(roles, workspace) ? roles[workspace] : undefined;
  return { read: role !== undefined && roleCan(role, "read"), write: role !== undefined && roleCan(role, "write-items") };
}

/** The workspaces a wolf can read. */
export const readableWorkspaces = (roles: Readonly<Record<string, WolfRole>> | undefined): string[] =>
  Object.keys(roles ?? {}).filter((w) => wolfWorkspaceAccess(roles, w).read);

/** A workspace's wolf -> role map, inverted from the pack's per-wolf maps (the derived, read-only `roles` of the workspace shape). */
export function workspaceRolesOf(
  wolves: Readonly<Record<string, { roles?: Readonly<Record<string, WolfRole>> }>>,
  workspace: string,
): Record<string, WolfRole> {
  const out: Record<string, WolfRole> = {};
  for (const [wolf, w] of Object.entries(wolves)) if (w.roles && Object.hasOwn(w.roles, workspace)) out[wolf] = w.roles[workspace]!;
  return out;
}
