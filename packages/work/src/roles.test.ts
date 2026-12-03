import { describe, expect, it } from "vitest";
import { roleCan, wolfWorkspaceAccess, workspaceRolesOf } from "./roles.js";

describe("the role-to-permission table (03 §1; owner-signed coarse roles)", () => {
  it("each role adds one capability on top of the one before", () => {
    expect(roleCan("reader", "read")).toBe(true);
    expect(roleCan("reader", "write-items")).toBe(false);
    expect(roleCan("contributor", "write-items")).toBe(true);
    expect(roleCan("contributor", "assign")).toBe(false);
    expect(roleCan("owner-assistant", "assign")).toBe(true);
    expect(roleCan("owner-assistant", "approve")).toBe(true);
    expect(roleCan("owner-assistant", "curate-kb")).toBe(false);
    expect(roleCan("librarian", "curate-kb")).toBe(true);
    expect(roleCan("librarian", "read")).toBe(true);
  });

  it("a wolf's access to a workspace comes only from its role there; no role is no access", () => {
    const roles = { acme: "reader", demo: "contributor" } as const;
    expect(wolfWorkspaceAccess(roles, "acme")).toEqual({ read: true, write: false });
    expect(wolfWorkspaceAccess(roles, "demo")).toEqual({ read: true, write: true });
    expect(wolfWorkspaceAccess(roles, "other")).toEqual({ read: false, write: false });
    expect(wolfWorkspaceAccess(undefined, "acme")).toEqual({ read: false, write: false });
  });

  it("inverts the per-wolf map into a workspace's wolf -> role map", () => {
    const pack = { alpha: { roles: { acme: "reader" } }, ranger: { roles: { acme: "librarian", demo: "reader" } }, howler: {} };
    expect(workspaceRolesOf(pack, "acme")).toEqual({ alpha: "reader", ranger: "librarian" });
    expect(workspaceRolesOf(pack, "none")).toEqual({});
  });
});
