/**
 * Permissions of the work routes (design 06 §1 "Auth", 02 §9 decisions 1 and 5, 03 §1). Pure data, shared with F6
 * (which writes the role-to-permission table) and F5 (token scopes). Additive: nothing enforces it until F7/F18.
 *
 * Who may hold a permission is described by a `grant`:
 * - `scoped`: any token that may reach the workspace (role refinement is F6's table);
 * - `owner`: owner scope only (the gates: assign, archive, graduate; everyone else files a request);
 * - `assignee`: only the item's assignee (start and release on /hold).
 */

export const WORK_PERMISSIONS = {
  "work.read": { grant: "scoped" },
  "work.create": { grant: "scoped" },
  "work.update": { grant: "scoped" },
  "work.record": { grant: "scoped" },
  /** File a request for a gated change. Anyone who can update may ask. */
  "work.request": { grant: "scoped" },
  "work.start": { grant: "assignee" },
  // The gates (owner-only, 02 §9.5). Assign, archive and graduate by anyone else become a request.
  "work.assign": { grant: "owner" },
  "work.archive": { grant: "owner" },
  "work.graduate": { grant: "owner" },
  "work.delete": { grant: "owner" },
  "work.decide-request": { grant: "owner" },
} as const satisfies Record<string, { grant: "scoped" | "owner" | "assignee" }>;

export type WorkPermission = keyof typeof WORK_PERMISSIONS;
export type PermissionGrant = (typeof WORK_PERMISSIONS)[WorkPermission]["grant"];

/** Route key is `METHOD path` exactly as in the route table. `fieldGated` entries additionally need the gate when the op touches that field. */
export interface WorkRoutePermission {
  permission: WorkPermission;
  /** Field ops that raise the requirement to another permission (PATCH touching assignee needs work.assign, archive needs work.archive). */
  fieldGates?: Readonly<Record<string, WorkPermission>>;
}

export const WORK_ROUTE_PERMISSIONS = {
  "GET /v1/work": { permission: "work.read" },
  "GET /v1/loops": { permission: "work.read" },
  "GET /v1/work/:id/loop/runs": { permission: "work.read" },
  "POST /v1/work": { permission: "work.create" },
  "PATCH /v1/work": { permission: "work.update", fieldGates: { assignee: "work.assign", archived: "work.archive" } },
  "GET /v1/work/:id": { permission: "work.read" },
  "PATCH /v1/work/:id": { permission: "work.update", fieldGates: { assignee: "work.assign", archived: "work.archive" } },
  "DELETE /v1/work/:id": { permission: "work.delete" },
  "GET /v1/work/:id/record": { permission: "work.read" },
  "POST /v1/work/:id/record": { permission: "work.record" },
  "GET /v1/work/:id/observations": { permission: "work.read" },
  "POST /v1/work/:id/observations": { permission: "work.record" },
  "POST /v1/work/:id/observations/flush": { permission: "work.graduate" },
  "PUT /v1/work/:id/hold": { permission: "work.start" },
  "DELETE /v1/work/:id/hold": { permission: "work.start" },
  "POST /v1/work/:id/graduation": { permission: "work.graduate" },
  "POST /v1/work/:id/graduation/preview": { permission: "work.request" },
  "GET /v1/work/:id/graduation/observations": { permission: "work.read" },
  "GET /v1/work/:id/graduation": { permission: "work.read" },
  "POST /v1/work/:id/graduation/confirm": { permission: "work.request" }, // the owner graduates now; an assignee wolf files the approval (the handler decides)
  "POST /v1/work/:id/graduate-direct": { permission: "work.graduate" },
  "POST /v1/work/:id/requests": { permission: "work.request" },
  "GET /v1/work/requests": { permission: "work.read" },
  "POST /v1/work/requests/decide": { permission: "work.decide-request" },
  "POST /v1/work/requests/:rid/approve": { permission: "work.decide-request" },
  "POST /v1/work/requests/:rid/reject": { permission: "work.decide-request" },
} as const satisfies Record<string, WorkRoutePermission>;

export type WorkRouteKey = keyof typeof WORK_ROUTE_PERMISSIONS;

/**
 * OPEN (F5): which token scope the phone console carries, owner or device, so the owner can approve from a phone
 * (06 §8 open list, 14-plan F1b and F5). Not decided: do not read this as a default. Until F5 answers, nothing may
 * assume either value; callers that need it must treat `undefined` as "unanswered".
 */
export const PHONE_CONSOLE_SCOPE: "owner" | "device" | undefined = undefined;

/** The pure check F7 uses. `isOwner` = owner scope; `isAssignee` = token acts for the item's assignee. */
export function mayPerform(permission: WorkPermission, who: { isOwner: boolean; isAssignee?: boolean; scoped?: boolean }): boolean {
  switch (WORK_PERMISSIONS[permission].grant) {
    case "owner":
      return who.isOwner;
    case "assignee":
      return who.isAssignee === true;
    case "scoped":
      return who.isOwner || who.scoped === true;
  }
}
