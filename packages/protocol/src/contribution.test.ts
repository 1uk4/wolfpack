import { describe, expect, it } from "vitest";
import { ContributionBodySchema, describeContributionIssues } from "./contribution.js";

const base = { from: "ranger", denTopicId: "alpha", contentHash: "h1", prevHash: null, domainHint: "demo", summary: "s", submitted: "2026-12-01 10:00" };
const update = { ...base, change: "update", targets: ["kb-demo-a1"], baseHash: "h0", diff: "@@ -1 +1 @@\n-a\n+b\n" };

const problem = (input: unknown): string => {
  const r = ContributionBodySchema.safeParse(input);
  if (r.success) throw new Error("expected a refusal");
  return describeContributionIssues(r.error);
};

describe("typed contribution body", () => {
  it("refuses an update missing diff, baseHash or targets, naming the field", () => {
    const { diff: _d, ...noDiff } = update;
    const { baseHash: _b, ...noBase } = update;
    const { targets: _t, ...noTargets } = update;
    expect(problem(noDiff)).toContain("diff:");
    expect(problem(noBase)).toContain("baseHash:");
    expect(problem(noTargets)).toContain("targets:");
  });

  it("refuses an unknown field, naming it", () => {
    expect(problem({ ...base, change: "create", body: "b", colour: "red" })).toBe("colour: unknown field");
  });

  it("maps the legacy update body to diff and keeps body equal to it", () => {
    const { diff, ...legacy } = update;
    const r = ContributionBodySchema.parse({ ...legacy, body: diff });
    expect(r.diff).toBe(diff);
    expect(r.body).toBe(diff);
  });

  it("treats empty targets on a merge as absent (the file parser emits targets: [])", () => {
    const r = ContributionBodySchema.parse({ ...base, change: "merge", body: "b", targets: [] });
    expect(r.targets).toBeUndefined();
    expect(problem({ ...base, change: "create", body: "b", targets: ["kb-demo-a1"] })).toContain("targets:");
  });

  it("accepts a create with a body and refuses one without", () => {
    expect(ContributionBodySchema.safeParse({ ...base, change: "merge", body: "b" }).success).toBe(true);
    expect(problem({ ...base, change: "create" })).toContain("body:");
  });
});
