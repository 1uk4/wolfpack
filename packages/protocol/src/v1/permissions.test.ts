import { describe, expect, it } from "vitest";
import { WORK_PERMISSIONS, WORK_ROUTE_PERMISSIONS, mayPerform } from "./permissions.js";

describe("work route permissions", () => {
  it("gives every work route a permission, with the gates owner-only and hold assignee-only", () => {
    expect(Object.keys(WORK_ROUTE_PERMISSIONS).sort()).toEqual(
      [
        "DELETE /v1/work/:id",
        "DELETE /v1/work/:id/hold",
        "GET /v1/loops",
        "GET /v1/work",
        "GET /v1/work/:id",
        "GET /v1/work/:id/loop/runs",
        "GET /v1/work/:id/graduation",
        "GET /v1/work/:id/graduation/observations",
        "GET /v1/work/:id/observations",
        "GET /v1/work/:id/record",
        "GET /v1/work/requests",
        "PATCH /v1/work",
        "PATCH /v1/work/:id",
        "POST /v1/work",
        "POST /v1/work/:id/graduate-direct",
        "POST /v1/work/:id/graduation",
        "POST /v1/work/:id/graduation/confirm",
        "POST /v1/work/:id/graduation/preview",
        "POST /v1/work/:id/observations",
        "POST /v1/work/:id/observations/flush",
        "POST /v1/work/:id/record",
        "POST /v1/work/:id/requests",
        "POST /v1/work/requests/:rid/approve",
        "POST /v1/work/requests/decide",
        "POST /v1/work/requests/:rid/reject",
        "PUT /v1/work/:id/hold",
      ].sort(),
    );
    for (const p of ["work.assign", "work.archive", "work.graduate"] as const) expect(WORK_PERMISSIONS[p].grant).toBe("owner");
    expect(WORK_ROUTE_PERMISSIONS["PUT /v1/work/:id/hold"].permission).toBe("work.start");
    expect(WORK_ROUTE_PERMISSIONS["DELETE /v1/work/:id/hold"].permission).toBe("work.start");
    expect(WORK_PERMISSIONS["work.start"].grant).toBe("assignee");
  });

  it("lets only the assignee start, even the owner is not enough", () => {
    expect(mayPerform("work.start", { isOwner: true })).toBe(false);
    expect(mayPerform("work.start", { isOwner: false, isAssignee: true })).toBe(true);
    expect(mayPerform("work.assign", { isOwner: false, scoped: true })).toBe(false);
    expect(mayPerform("work.assign", { isOwner: true })).toBe(true);
  });
});
