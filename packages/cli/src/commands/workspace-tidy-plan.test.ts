import { describe, expect, it } from "vitest";
import { minimalWorkspaceYaml, planTidy, type TidyRepo } from "./workspace-tidy-plan.js";

const wt = (path: string, o: Partial<{ main: boolean; dirty: boolean; locked: boolean; midOp: boolean }> = {}) => ({ path, main: false, dirty: false, locked: false, midOp: false, ...o });
const base = (repos: TidyRepo[], extra = {}) => ({ root: "/r", wolf: "w", repos, running: [] as string[] | null, exists: () => false, ...extra });
const repo = (...worktrees: ReturnType<typeof wt>[]): TidyRepo => ({ commonDir: "/c", worktrees });

describe("planTidy", () => {
  it("moves a worktree to the workspace folder of its repo's main worktree", () => {
    const rows = planTidy(base([repo(wt("/r/a/app", { main: true }), wt("/r/b/feat-x"))]));
    expect(rows).toEqual([{ from: "/r/b/feat-x", to: "/r/a/feat-x", action: "move", reason: "" }]);
  });
  it("sends a repo sitting at the workspace level to <ws>/<wolf>, with its worktrees beside it", () => {
    const rows = planTidy(base([repo(wt("/r/lib", { main: true }), wt("/r/other/fix-y"))]));
    expect(rows.map((r) => [r.from, r.to, r.action])).toEqual([["/r/lib", "/r/lib/w", "move"], ["/r/other/fix-y", "/r/lib/w/fix-y", "move"]]);
  });
  it("skips running, dirty, locked, mid-operation and occupied targets, and everything when running state is unknown", () => {
    const m = wt("/r/a/app", { main: true });
    const reasons = (running: string[] | null, w: ReturnType<typeof wt>, exists = () => false) => planTidy(base([repo(m, w)], { running, exists }))[0]!.reason;
    expect(reasons(["/r/b/f"], wt("/r/b/f"))).toBe("thread running");
    expect(reasons([], wt("/r/b/f", { dirty: true }))).toBe("dirty");
    expect(reasons([], wt("/r/b/f", { locked: true }))).toBe("locked");
    expect(reasons([], wt("/r/b/f", { midOp: true }))).toBe("mid-rebase or merge");
    expect(reasons([], wt("/r/b/f"), () => true)).toBe("target exists");
    expect(reasons(null, wt("/r/b/f"))).toBe("running threads unknown");
  });
  it("leaves correctly placed worktrees out of the plan", () => {
    expect(planTidy(base([repo(wt("/r/a/app", { main: true }), wt("/r/a/f"))]))).toEqual([]);
  });
});

describe("minimalWorkspaceYaml", () => {
  it("uses the git adapter for one repo and folder otherwise", () => {
    expect(minimalWorkspaceYaml("a", "d", 1)).toBe("name: a\ndomain: d\nadapter:\n  kind: git\n");
    expect(minimalWorkspaceYaml("a", "d", 2)).toContain("kind: folder");
  });
});
