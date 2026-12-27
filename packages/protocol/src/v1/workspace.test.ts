import { describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE } from "@wolfpack/work";
import { WorkspaceShapePushSchema, WorkspaceShapeSchema } from "./workspace.js";

describe("workspace shape wire schema", () => {
  it("round-trips the default shape", () => {
    expect(WorkspaceShapeSchema.parse(DEFAULT_WORKSPACE_SHAPE)).toEqual(DEFAULT_WORKSPACE_SHAPE);
  });

  it("refuses a path, a branch name or any extra key", () => {
    expect(
      WorkspaceShapeSchema.safeParse({ ...DEFAULT_WORKSPACE_SHAPE, adapter: { ...DEFAULT_WORKSPACE_SHAPE.adapter, config: { root: "/x" } } }).success,
    ).toBe(false);
    expect(WorkspaceShapeSchema.safeParse({ ...DEFAULT_WORKSPACE_SHAPE, standards: {} }).success).toBe(false);
  });

  it("refuses a shape with no done-phase stage", () => {
    const stages = DEFAULT_WORKSPACE_SHAPE.stages.filter((s) => s.phase !== "done");
    expect(WorkspaceShapeSchema.safeParse({ ...DEFAULT_WORKSPACE_SHAPE, stages }).success).toBe(false);
  });

  it("takes no roles on a push and needs the based-on revision", () => {
    const { revision: _r, roles: _o, ...file } = DEFAULT_WORKSPACE_SHAPE;
    expect(WorkspaceShapePushSchema.safeParse({ ...file, basedOnRevision: 1 }).success).toBe(true);
    expect(WorkspaceShapePushSchema.safeParse({ ...file, basedOnRevision: 1, roles: { ranger: "reader" } }).success).toBe(false);
    expect(WorkspaceShapePushSchema.safeParse(file).success).toBe(false);
  });
});
