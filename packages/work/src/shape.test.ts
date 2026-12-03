import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKSPACE_SHAPE,
  ShapeError,
  StaleRevisionError,
  assertValidShape,
  mergeShapePush,
  recordLimits,
  validateShape,
  type PushedShape,
  type WorkspaceShape,
} from "./index.js";

const codes = (s: WorkspaceShape) => validateShape(s).map((i) => i.code);

// A renamed-kinds workspace: same roles and phases, other names.
const custom: WorkspaceShape = {
  version: 1,
  revision: 3,
  kinds: [
    { name: "program", role: "container", parents: [], needsCriteria: false },
    { name: "release", role: "deliverable", parents: ["program"], needsCriteria: false },
    { name: "chore", role: "unit", parents: ["release"], needsCriteria: true },
  ],
  stages: [
    { name: "todo", phase: "open" },
    { name: "finished", phase: "done" },
    { name: "dropped", phase: "closed" },
  ],
  placement: { maxDeliverableDepth: 2 },
  gates: { graduate: "owner", archive: "owner", reassign: "owner" },
  adapter: { kind: "folder", capabilities: { isolate: false, status: false, history: false, review: false } },
  roles: { ranger: "contributor" },
};

describe("workspace shape validation", () => {
  it("accepts the default wolfpack shape and a renamed one", () => {
    expect(validateShape(DEFAULT_WORKSPACE_SHAPE)).toEqual([]);
    expect(validateShape(custom)).toEqual([]);
  });

  it("rejects a shape with no unit kind", () => {
    expect(codes({ ...custom, kinds: custom.kinds.filter((k) => k.role !== "unit") })).toEqual(["no_unit_kind"]);
  });

  it("rejects a shape with no done-phase stage", () => {
    expect(codes({ ...custom, stages: custom.stages.filter((s) => s.phase !== "done") })).toEqual(["no_done_stage"]);
  });

  it("rejects a shape with no closed-phase stage, with a typed error", () => {
    const bad = { ...custom, stages: custom.stages.filter((s) => s.phase !== "closed") };
    expect(codes(bad)).toEqual(["no_closed_stage"]);
    expect(() => assertValidShape(bad)).toThrow(ShapeError);
  });

  it("rejects duplicate names, unknown parents and unknown kind stages", () => {
    const bad: WorkspaceShape = {
      ...custom,
      kinds: [...custom.kinds, { name: "chore", role: "unit", parents: ["ghost"], needsCriteria: false, stages: ["nowhere"] }],
    };
    expect(codes(bad).sort()).toEqual(["duplicate_kind", "unknown_kind_stage", "unknown_parent"]);
  });

  it("rejects a nesting depth below 1", () => {
    expect(codes({ ...custom, placement: { maxDeliverableDepth: 0 } })).toEqual(["bad_depth"]);
  });
});

describe("mergeShapePush", () => {
  const file: PushedShape = {
    ...custom,
    gates: { graduate: "none", archive: "none", reassign: "none" },
    stages: [...custom.stages, { name: "parked", phase: "waiting" }],
    adapter: { kind: "git", capabilities: { isolate: true, status: true, history: true, review: false } },
  };
  const hub = { ...custom, gates: { graduate: "owner", archive: "none", reassign: "owner" } } as WorkspaceShape;

  it("keeps the hub's gates and roles and takes everything else from the file, at revision + 1", () => {
    const merged = mergeShapePush(hub, file, 3);
    expect(merged.revision).toBe(4);
    expect(merged.gates).toEqual({ graduate: "owner", archive: "none", reassign: "owner" });
    expect(merged.roles).toEqual({ ranger: "contributor" });
    expect(merged.stages.map((s) => s.name)).toEqual(["todo", "finished", "dropped", "parked"]);
    expect(merged.adapter.kind).toBe("git");
  });

  it("refuses a push based on a stale revision", () => {
    expect(() => mergeShapePush(hub, file, 2)).toThrow(StaleRevisionError);
  });

  it("refuses a push that makes the shape invalid", () => {
    expect(() => mergeShapePush(hub, { ...file, stages: [{ name: "todo", phase: "open" }] }, 3)).toThrow(ShapeError);
  });
});

describe("recordLimits", () => {
  const withRecord = (record: WorkspaceShape["record"]): WorkspaceShape => ({ ...DEFAULT_WORKSPACE_SHAPE, record });

  it("defaults to 240/20/6000 for a unit and 4000 total for a deliverable", () => {
    expect(recordLimits(DEFAULT_WORKSPACE_SHAPE, "task")).toEqual({ lineMax: 240, linesPerCall: 20, totalMax: 6000 });
    expect(recordLimits(DEFAULT_WORKSPACE_SHAPE, "feature")).toEqual({ lineMax: 240, linesPerCall: 20, totalMax: 4000 });
  });

  it("a workspace setting beats the role default and a per-kind override beats the workspace setting", () => {
    const shape = withRecord({ totalMax: 9000, linesPerCall: 5, kinds: { feature: { totalMax: 2500 } } });
    expect(recordLimits(shape, "task")).toEqual({ lineMax: 240, linesPerCall: 5, totalMax: 9000 });
    expect(recordLimits(shape, "feature")).toEqual({ lineMax: 240, linesPerCall: 5, totalMax: 2500 });
  });

  it("rejects a record limit that is not a positive integer or names an unknown kind", () => {
    expect(codes(withRecord({ totalMax: 0 }))).toContain("bad_record_limit");
    expect(codes(withRecord({ kinds: { ghost: { totalMax: 100 } } }))).toContain("bad_record_limit");
    expect(codes(withRecord({ totalMax: 8000, kinds: { task: { lineMax: 100 } } }))).toEqual([]);
  });

  it("keeps the file's record limits on a push (they are not hub-owned)", () => {
    const base = { ...DEFAULT_WORKSPACE_SHAPE, revision: 3, record: { totalMax: 7000 } };
    const { revision: _r, roles: _ro, ...file } = { ...DEFAULT_WORKSPACE_SHAPE, record: { totalMax: 8000 } };
    expect(mergeShapePush(base, file, 3).record).toEqual({ totalMax: 8000 });
  });
});
