import { describe, expect, it } from "vitest";
import { WorkspaceCleanupPlanBodySchema, WorkspaceRebuildBodySchema } from "./workspace-api.js";

describe("workspace op bodies", () => {
  it("reject a `repo` key: wolfd reads repo from the query, so a body repo is never honoured", () => {
    expect(WorkspaceCleanupPlanBodySchema.safeParse({ root: "/r", repo: "sub" }).success).toBe(false);
    expect(WorkspaceRebuildBodySchema.safeParse({ root: "/r", digest: "d", repo: "sub" }).success).toBe(false);
    expect(WorkspaceCleanupPlanBodySchema.safeParse({ root: "/r" }).success).toBe(true);
  });
});
