# 0027. Roles replace `reads`; one role-to-permission table; workspace roles are derived

Status: accepted (work-wolfpack-5VtaFVx F6-2, feature F6). Frozen docs: 03-pack.md §1, 01-workspace.md. Builds on decisions 0014–0017 and 0025.

## Context

F5 kept an interim `reads` allow-list per wolf in `pack.yaml` beside an optional `roles` map (workspace -> role). Doc 03 §1 defines roles once, per wolf, in `pack.yaml`; doc 01 says `workspace.yaml` roles are derived, read-only output of that map. Decision 0025 left the hub shape's `roles` as a free wolf -> string map, and `PATCH /v1/workspaces/:id` could set it.

## Decision

1. **`reads` is removed** from the pack schema. A wolf's access to a workspace is decided only by its `roles.<workspace>` entry. No role there is no access.
2. **One table**, `ROLE_PERMISSIONS` in `packages/work/src/roles.ts` (re-exported by `@wolfpack/protocol`; helpers `roleCan`, `wolfWorkspaceAccess`, `readableWorkspaces`, `workspaceRolesOf`). The roles are the owner-signed coarse four, read as a ladder: `reader` read; `contributor` also write-items; `owner-assistant` also assign and approve (per the gates); `librarian` also curate-kb. Librarian includes everything below it. This is an interpretation of "also" (the signed text does not say whether librarian carries assign); it is one line in the table to change.
3. **Consumers.** The registry view that the Work proxy, KB sync and the contribute check read lists `domains` per wolf as the workspaces where the wolf holds any role (`readableWorkspaces`). The generated wolf.yaml `workspaces` list uses the same function. Registry writes (the legacy `/v1/registry/wolves` calls) map `domains` to roles: a listed workspace keeps its role (a new one starts as `contributor`), a workspace that is no longer listed loses its role. A workspace with role holders cannot be deleted (409), as it could not with subscribers.
4. **Workspace shape roles are derived.** `shape.roles` is typed `wolf -> WolfRole`, never stored from a request, and filled from the pack on every read and every push response. `PATCH /v1/workspaces/:id` no longer accepts `roles` (400, strict schema); the pack is the only place to change them (`PATCH /v1/pack` or the wolf routes). Chosen over "edit writes through to the pack" so a role has one writer. Decision 0026 point 3 is amended to "label, description, color and gates".
5. **Migration of `reads`.** A `pack.yaml` read from disk that still has `reads: [w, ...]` loads with `w` as `contributor` for each entry (owner decision, review of PR #107: preserve today's behaviour, since `reads` effectively granted write; `reader` would silently cut wolves off). An explicit role for the same workspace wins; the key is gone at the next write. hubd logs one warning per migrated wolf naming the role it got. No doctor covers `pack.yaml`, so the warning is the report. Registry imports already granted `contributor` and wrote that role, so imported packs keep it. Only the file read migrates; `PUT`/`PATCH /v1/pack` and the wolf routes refuse `reads` (400), so the key cannot come back through the API.

6. **Writes are decided by `roleCan` at the existing check points** (no route shape or storage change; owner and console tokens are never asked):
   - the contribute check (`contribute-role.ts`, used by the route, the link frames and the curator's intake) needs `write-items` on the workspace;
   - the Work proxy (`work-proxy.ts`) needs `write-items` on the item's workspace for a worker's create and for every patch, notes included. A reader, or a wolf with no role there, gets 403. The assignee gate and the approval-only rule for assign, archive and graduate are unchanged and still apply after the role check;
   - filing an approval request needs `write-items`; deciding one (approve or reject) stays owner-only by owner decision (3 Dec), matching F14's signed default (wolf token: every verb except approve, reject, gates, pack edit). A wolf token gets `request_forbidden` whatever its role; nothing consults the `approve` permission yet. Any widening comes later through the workspace gates.
   The lookup is `registry.rolesOf(wolf)`, the pack's map as last read or written.

## Not done here

- The workspace gates (`graduate`, `archive`, `reassign`: `owner` or `none`) are not consulted when deciding requests, which is owner-only. Any widening goes through the gates later (F10).
- `assign` is still approval-only for every wolf (the proxy refuses a direct assign with `request_forbidden`); direct assign by an owner-assistant waits for F7's `/hold`.
- `curate-kb` has no hub route to guard yet (the curator runs inside hubd); the librarian permission is in the table for the KB store (F8).
- The desktop `setup.test.ts` pins were changed to roles; they were not run here (the desktop runtime is not built in this checkout).
