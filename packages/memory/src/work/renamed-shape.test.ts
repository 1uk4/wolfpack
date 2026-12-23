import { describe, it, expect } from "vitest";
import { KB_WORKSPACE as DEFAULT_WORKSPACE_SHAPE, type WorkItem, type WorkspaceShape } from "@wolfpack/kb-core";
import { reduce, leftRows, rightRows, initialState } from "./selector.js";
import { detectTransition } from "./stage-detection.js";

// Same roles and phases as the default shape, every kind and stage renamed.
const KIND = { initiative: "epic", feature: "story", task: "chore", idea: "thought" } as const;
const STAGE = {
  idea: "raw",
  plan: "drafted",
  feasibility: "vetted",
  approved: "cleared",
  in_build: "doing",
  blocked: "parked",
  shipped: "landed",
  live: "released",
  cancelled: "shelved",
} as const;
const renamed: WorkspaceShape = {
  ...DEFAULT_WORKSPACE_SHAPE,
  kinds: DEFAULT_WORKSPACE_SHAPE.kinds.map((k) => ({
    ...k,
    name: (KIND as Record<string, string>)[k.name] ?? k.name,
    parents: k.parents.map((p) => (KIND as Record<string, string>)[p] ?? p),
    ...(k.stages ? { stages: k.stages.map((s) => (STAGE as Record<string, string>)[s] ?? s) } : {}),
  })),
  stages: DEFAULT_WORKSPACE_SHAPE.stages.map((s) => ({ ...s, name: (STAGE as Record<string, string>)[s.name] ?? s.name })),
};

let n = 0;
const mk = (rn: boolean, kind: keyof typeof KIND, stage: keyof typeof STAGE, partOf: string | null = null, extra: Partial<WorkItem> = {}) =>
  ({
    id: `work-wp-${String(++n).padStart(7, "0")}`,
    kind: (rn ? KIND : ({} as Record<string, string>))[kind] ?? kind,
    stage: (rn ? STAGE : ({} as Record<string, string>))[stage] ?? stage,
    partOf,
    title: `${kind}-${stage}`,
    dependsOn: [],
    container: false,
    domain: "wp",
    ...extra,
  }) as unknown as WorkItem;

/** One workspace: an initiative with an in-build feature (done, open and blocked-by-nothing tasks) plus an idea. */
const build = (rn: boolean) => {
  const init = mk(rn, "initiative", "in_build");
  const feat = mk(rn, "feature", "in_build", init.id);
  const done = mk(rn, "task", "shipped", feat.id);
  const planned = mk(rn, "task", "plan", feat.id);
  const active = mk(rn, "task", "in_build", feat.id);
  const idea = mk(rn, "idea", "idea");
  return { all: [init, feat, done, planned, active, idea], init, feat, done, planned, active, idea };
};
const ids = (xs: WorkItem[], pick: WorkItem[]) => xs.map((x) => pick.indexOf(x));

describe("a renamed shape drives the selector and stage detection like the default", () => {
  it("orders rows, opens a feature and auto-binds the same way", () => {
    const d = build(false);
    const r = build(true);
    const rowsOf = (w: ReturnType<typeof build>, shape?: WorkspaceShape) =>
      leftRows(w.all, [w.init.id as string, "ideas:wp"], shape).map((x) => [w.all.indexOf(x.item), x.depth]);
    expect(rowsOf(r, renamed)).toEqual(rowsOf(d));
    expect(ids(rightRows(r.all, r.feat.id as string, renamed), r.all)).toEqual(ids(rightRows(d.all, d.feat.id as string), d.all));

    const open = (w: ReturnType<typeof build>, shape?: WorkspaceShape) => {
      const s = { ...initialState(w.all, null, shape), expanded: [w.init.id as string] };
      const at = leftRows(w.all, s.expanded, shape).findIndex((x) => x.item.id === w.feat.id);
      const out = reduce({ ...s, leftIdx: at }, "enter", w.all, null, shape);
      return {
        open: out.state.openId === w.feat.id,
        bound: out.effect?.type === "bind" ? w.all.findIndex((i) => i.id === (out.effect as { id: string }).id) : null,
      };
    };
    expect(open(r, renamed)).toEqual(open(d));
    expect(open(d).bound).toBe(4); // the in-progress task sorts first: first open, unblocked
  });

  it("suggests the same transitions for renamed stages and kinds", () => {
    const ctx = {
      bodyLength: 900,
      hasSuccessCriteria: true,
      childCount: 2,
      completedChildCount: 0,
      hasOpenQuestions: false,
      recentActivity: ["defined scope", "validated", "building"],
    };
    const cases: Array<[keyof typeof KIND, keyof typeof STAGE]> = [
      ["feature", "idea"],
      ["feature", "plan"],
      ["task", "plan"],
      ["feature", "feasibility"],
      ["feature", "approved"],
      ["feature", "in_build"],
    ];
    const back = (v: string | undefined) => Object.entries({ ...KIND, ...STAGE }).find(([, name]) => name === v)?.[0] ?? v;
    for (const [kind, stage] of cases) {
      const want = detectTransition(mk(false, kind, stage), ctx);
      const got = detectTransition(mk(true, kind, stage), ctx, renamed);
      expect(got && { ...got, from: back(got.from), to: back(got.to), prompt: got.prompt.replace(/doing/, "in_build") }).toEqual(want);
    }
    expect(detectTransition(mk(false, "task", "plan"), ctx)?.to).toBe("in_build");
  });
});
