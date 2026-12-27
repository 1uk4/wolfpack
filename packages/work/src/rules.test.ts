import { describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE, type WorkspaceShape } from "./shape.js";
import {
  dependencyError,
  followsIntoActive,
  isBindableKind,
  placementError,
  readyToGraduate,
  isInbox,
  shipDecision,
  startPlan,
  transitionError,
  type RuleItem,
} from "./rules.js";

/** The default shape with every kind and stage renamed: code must behave the same (names are data). */
const RENAMED: WorkspaceShape = {
  ...DEFAULT_WORKSPACE_SHAPE,
  kinds: [
    { name: "program", role: "container", parents: [], needsCriteria: false },
    { name: "project", role: "deliverable", parents: ["program"], needsCriteria: false },
    { name: "job", role: "unit", parents: ["project", "program"], needsCriteria: true },
    { name: "chore", role: "unit", parents: ["project", "program"], needsCriteria: false },
    { name: "memo", role: "note", parents: [], needsCriteria: false, stages: ["spark", "dropped"] },
  ],
  stages: [
    { name: "spark", phase: "open" },
    { name: "sketch", phase: "open" },
    { name: "vetted", phase: "ready" },
    { name: "doing", phase: "active" },
    { name: "parked", phase: "waiting" },
    { name: "finished", phase: "done" },
    { name: "dropped", phase: "closed" },
  ],
};

const NESTED: WorkspaceShape = {
  ...DEFAULT_WORKSPACE_SHAPE,
  kinds: DEFAULT_WORKSPACE_SHAPE.kinds.map((k) => (k.name === "feature" ? { ...k, parents: ["initiative", "feature"] } : k)),
};

const item = (id: string, kind: string, stage: string, over: Partial<RuleItem> = {}): RuleItem => ({
  id,
  kind,
  stage,
  partOf: null,
  ...over,
});

describe("isInbox (F7-10)", () => {
  it("is every parentless item that is not a container, whatever its kind or stage, and nothing under a parent", () => {
    expect(isInbox(item("a", "task", "plan"))).toBe(true);
    expect(isInbox(item("b", "idea", "idea"))).toBe(true);
    expect(isInbox(item("c", "idea", "cancelled"))).toBe(true); // a cancelled idea stays in the Inbox until it is archived
    expect(isInbox(item("d", "feature", "shipped"))).toBe(true);
    expect(isInbox(item("e", "task", "plan", { partOf: "f" }))).toBe(false);
    expect(isInbox(item("g", "initiative", "plan", { container: true }))).toBe(false);
    expect(isInbox(item("h", "task", "plan", { archived: true }))).toBe(false); // archived items are hidden from boards
  });
});

describe("transitionError", () => {
  it("refuses a stage the workspace does not have, and a stage the kind does not allow", () => {
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "issue", "plan"), "nowhere")?.code).toBe("unknown_stage");
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "idea", "idea"), "in_build")?.code).toBe("stage_not_allowed");
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "idea", "idea"), "cancelled")).toBeNull();
  });

  it("requires criteria for a needsCriteria kind from the ready phase on, by phase and not by stage name", () => {
    for (const [shape, kind, ready, active, done, open, closed] of [
      [DEFAULT_WORKSPACE_SHAPE, "task", "approved", "in_build", "shipped", "plan", "cancelled"],
      [RENAMED, "job", "vetted", "doing", "finished", "sketch", "dropped"],
    ] as const) {
      const bare = item("a", kind, open);
      expect(transitionError(shape, bare, ready)?.code).toBe("needs_criteria");
      expect(transitionError(shape, bare, active)?.code).toBe("needs_criteria");
      expect(transitionError(shape, bare, done)?.code).toBe("needs_criteria");
      expect(transitionError(shape, bare, closed)).toBeNull();
      expect(transitionError(shape, { ...bare, successCriteria: "works" }, ready)).toBeNull();
    }
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "issue", "plan"), "approved")).toBeNull();
  });

  it("refuses a container entering a done or closed stage", () => {
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "initiative", "plan"), "shipped")?.code).toBe("container_complete");
    expect(transitionError(RENAMED, item("a", "program", "sketch"), "dropped")?.code).toBe("container_complete");
    expect(transitionError(RENAMED, item("a", "program", "sketch"), "doing")).toBeNull();
    // the Inbox is a deliverable-kind item flagged as a container
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "feature", "plan", { container: true }), "shipped")?.code).toBe("container_complete");
  });

  it("lets waiting exit only to the prior stage, by the owner or the assignee", () => {
    const parked = item("a", "issue", "blocked", { assignee: "ranger" });
    const ctx = (actor: { id: string; owner: boolean } | undefined) => ({ priorStage: "in_build", actor });
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, parked, "plan", ctx({ id: "ranger", owner: false }))?.code).toBe("waiting_exit");
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, parked, "in_build", ctx({ id: "howler", owner: false }))?.code).toBe("waiting_exit_actor");
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, parked, "in_build", ctx({ id: "ranger", owner: false }))).toBeNull();
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, parked, "in_build", ctx({ id: "alpha", owner: true }))).toBeNull();
    // entering waiting by hand is always allowed
    expect(transitionError(DEFAULT_WORKSPACE_SHAPE, item("a", "issue", "in_build"), "blocked")).toBeNull();
  });
});

describe("placementError", () => {
  const tree = [item("i", "initiative", "plan"), item("f", "feature", "plan", { partOf: "i" })];
  it("places by the kind's parents list and lets a unit sit with no parent (the Inbox)", () => {
    expect(placementError(DEFAULT_WORKSPACE_SHAPE, { kind: "task" }, tree[1])).toBeNull();
    expect(placementError(DEFAULT_WORKSPACE_SHAPE, { kind: "task" }, tree[0])).toBeNull();
    expect(placementError(DEFAULT_WORKSPACE_SHAPE, { kind: "task" }, null)).toBeNull();
    expect(placementError(DEFAULT_WORKSPACE_SHAPE, { kind: "feature" }, tree[1])).toMatch(/can only sit under an initiative/);
    expect(placementError(DEFAULT_WORKSPACE_SHAPE, { kind: "initiative" }, tree[0])).toMatch(/cannot have a parent/);
  });
  it("behaves the same in a workspace with every kind renamed", () => {
    const r = [item("i", "program", "sketch"), item("f", "project", "sketch", { partOf: "i" })];
    expect(placementError(RENAMED, { kind: "job" }, r[1])).toBeNull();
    expect(placementError(RENAMED, { kind: "job" }, r[0])).toBeNull();
    expect(placementError(RENAMED, { kind: "job" }, null)).toBeNull();
    expect(placementError(RENAMED, { kind: "project" }, r[1])).toMatch(/can only sit under a program/);
    expect(isBindableKind(RENAMED, "chore")).toBe(true);
    expect(isBindableKind(RENAMED, "project")).toBe(false);
  });
  it("refuses a deliverable nested deeper than the workspace allows", () => {
    const all = [item("i", "initiative", "plan"), item("f1", "feature", "plan", { partOf: "i" }), item("f2", "feature", "plan", { partOf: "f1" })];
    const lookup = (id: string) => all.find((a) => a.id === id);
    expect(placementError(NESTED, { kind: "feature" }, all[1], lookup)).toBeNull();
    expect(placementError(NESTED, { kind: "feature" }, all[2], lookup)).toMatch(/nest/);
  });
});

describe("dependencyError", () => {
  const all = [
    item("i", "initiative", "plan"),
    item("f1", "feature", "plan", { partOf: "i" }),
    item("f2", "feature", "plan", { partOf: "i" }),
    item("t1", "task", "plan", { partOf: "f1" }),
    item("t2", "task", "plan", { partOf: "f1" }),
    item("t3", "task", "plan", { partOf: "f2" }),
    item("u1", "task", "plan", { partOf: "i" }),
    item("u2", "task", "plan", { partOf: "i" }),
  ];
  const get = (id: string) => all.find((a) => a.id === id)!;
  it("lets items depend on peers that share the nearest deliverable (or container, for loose units)", () => {
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("t1"), get("t2"), all)).toBeNull();
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("t1"), get("t3"), all)).toMatch(/same feature/);
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("u1"), get("u2"), all)).toBeNull();
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("u1"), get("t1"), all)).not.toBeNull();
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("f1"), get("f2"), all)).toBeNull();
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("f1"), get("t1"), all)).toMatch(/only depend on another feature/);
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, get("i"), get("f1"), all)).toMatch(/cannot have dependencies/);
  });
  it("refuses a cycle", () => {
    const cyc = all.map((a) => (a.id === "t1" ? { ...a, dependsOn: ["t2"] } : a));
    expect(dependencyError(DEFAULT_WORKSPACE_SHAPE, cyc[4], cyc[3], cyc)).toMatch(/cycle/);
  });
});

describe("roll-up and graduation", () => {
  it("ships a deliverable when it has a child and every child is done or cancelled, and re-opens it when a child is open", () => {
    for (const [shape, f, k, done, closed, open, shipped, active] of [
      [DEFAULT_WORKSPACE_SHAPE, "feature", "task", "shipped", "cancelled", "plan", "shipped", "in_build"],
      [RENAMED, "project", "job", "finished", "dropped", "sketch", "finished", "doing"],
    ] as const) {
      const feature = item("f", f, open);
      const kid = (stage: string, id = "k") => item(id, k, stage, { partOf: "f" });
      expect(shipDecision(shape, feature, [])).toBeNull();
      expect(shipDecision(shape, feature, [kid(done), kid(closed, "k2")])?.to).toBe(shipped);
      expect(shipDecision(shape, feature, [kid(done), kid(open, "k2")])).toBeNull();
      expect(shipDecision(shape, item("f", f, shipped), [kid(done), kid(open, "k2")])?.to).toBe(active);
    }
  });
  it("rolls up across two deliverable levels: a nested deliverable's ship counts as done for its parent", () => {
    const top = item("f1", "feature", "in_build");
    const mid = item("f2", "feature", "shipped", { partOf: "f1" });
    expect(shipDecision(NESTED, top, [mid])?.to).toBe("shipped");
  });
  it("leaves containers and graduated items alone", () => {
    const kid = item("k", "task", "shipped", { partOf: "f" });
    expect(shipDecision(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "plan", { container: true }), [kid])).toBeNull();
    expect(shipDecision(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "plan", { graduated: "x" }), [kid])).toBeNull();
  });
  it("graduates an initiative when every child deliverable graduated, or, with only loose units, when they are all complete", () => {
    const init = item("i", "initiative", "plan");
    const f = (g?: string) => item("f", "feature", "shipped", { partOf: "i", graduated: g });
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, init, [init, f("x")])).toBe(true);
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, init, [init, f()])).toBe(false);
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, init, [init])).toBe(false);
    const loose = (stage: string, id: string) => item(id, "task", stage, { partOf: "i" });
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, init, [init, loose("shipped", "a"), loose("cancelled", "b")])).toBe(true);
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, init, [init, loose("shipped", "a"), loose("plan", "b")])).toBe(false);
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, { ...init, standing: true }, [init, f("x")])).toBe(false);
  });
  it("graduates a loose finished unit, never a unit inside a deliverable, and reads roles in a renamed workspace", () => {
    const feat = item("f", "feature", "plan");
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, item("t", "task", "shipped"), [])).toBe(true);
    expect(readyToGraduate(DEFAULT_WORKSPACE_SHAPE, item("t", "task", "shipped", { partOf: "f" }), [feat])).toBe(false);
    expect(readyToGraduate(RENAMED, item("t", "chore", "finished"), [])).toBe(true);
    const p = item("p", "project", "doing");
    expect(readyToGraduate(RENAMED, p, [p, item("j", "job", "finished", { partOf: "p" })])).toBe(true);
  });
});

describe("startPlan", () => {
  const feat = item("f", "feature", "plan");
  const t = (stage: string, over: Partial<RuleItem> = {}) => item("t", "task", stage, { partOf: "f", assignee: "ranger", successCriteria: "works", ...over });

  it("starts a ready unit its assignee holds by moving it to the active phase, and is a no-op once active", () => {
    expect(startPlan(DEFAULT_WORKSPACE_SHAPE, t("approved"), feat, "ranger")).toEqual({ ok: true, to: "in_build", assign: false });
    expect(startPlan(DEFAULT_WORKSPACE_SHAPE, t("in_build"), feat, "ranger")).toEqual({ ok: true, to: null, assign: false });
    expect(
      startPlan(RENAMED, item("j", "job", "vetted", { partOf: "p", assignee: "ranger", successCriteria: "x" }), item("p", "project", "sketch"), "ranger"),
    ).toEqual({ ok: true, to: "doing", assign: false });
  });

  it("refuses a non-unit, a unit outside the ready or active phase and a unit without criteria; a parentless unit may start (the Inbox is parentless items, F7-4)", () => {
    const code = (r: ReturnType<typeof startPlan>) => (r.ok ? "ok" : r.code);
    expect(code(startPlan(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "approved", { assignee: "ranger" }), null, "ranger"))).toBe("not_startable");
    expect(code(startPlan(DEFAULT_WORKSPACE_SHAPE, t("plan"), feat, "ranger"))).toBe("not_ready");
    expect(code(startPlan(DEFAULT_WORKSPACE_SHAPE, t("shipped"), feat, "ranger"))).toBe("not_ready");
    expect(code(startPlan(DEFAULT_WORKSPACE_SHAPE, t("approved", { partOf: null }), null, "ranger"))).toBe("ok");
    expect(code(startPlan(DEFAULT_WORKSPACE_SHAPE, t("approved", { successCriteria: null }), feat, "ranger"))).toBe("needs_criteria");
  });

  it("applies the reassign gate: another wolf's item needs the owner unless the gate is none", () => {
    const other = t("approved", { assignee: "howler" });
    expect(startPlan(DEFAULT_WORKSPACE_SHAPE, other, feat, "ranger")).toMatchObject({ ok: false, code: "assign_gate" });
    const open: WorkspaceShape = { ...DEFAULT_WORKSPACE_SHAPE, gates: { ...DEFAULT_WORKSPACE_SHAPE.gates, reassign: "none" } };
    expect(startPlan(open, other, feat, "ranger")).toEqual({ ok: true, to: "in_build", assign: true });
  });

  it("lets a wolf start an unassigned item under the owner gate: no reassign happens, it is assigned to the starter", () => {
    expect(startPlan(DEFAULT_WORKSPACE_SHAPE, t("approved", { assignee: "" }), feat, "ranger")).toEqual({ ok: true, to: "in_build", assign: true });
  });
});

describe("followsIntoActive", () => {
  it("moves an ancestor that is still before the active phase into the active phase, by phase", () => {
    expect(followsIntoActive(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "approved"))).toBe("in_build");
    expect(followsIntoActive(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "in_build"))).toBeNull();
    expect(followsIntoActive(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "shipped"))).toBeNull();
    expect(followsIntoActive(DEFAULT_WORKSPACE_SHAPE, item("f", "feature", "plan", { container: true }))).toBeNull();
    expect(followsIntoActive(RENAMED, item("p", "project", "sketch"))).toBe("doing");
  });
});
