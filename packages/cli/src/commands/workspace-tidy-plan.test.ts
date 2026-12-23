import { describe, expect, it } from "vitest";
import { minimalWorkspaceYaml, planTidy, planWorkspaceDirs, type TidyRepo } from "./workspace-tidy-plan.js";

const wt = (path: string, o: Partial<{ main: boolean; dirty: boolean; locked: boolean; midOp: boolean }> = {}) => ({
  path,
  main: false,
  dirty: false,
  locked: false,
  midOp: false,
  ...o,
});
const base = (repos: TidyRepo[], extra = {}) => ({ root: "/r", wolf: "w", repos, running: [] as string[] | null, exists: () => false, ...extra });
const repo = (...worktrees: ReturnType<typeof wt>[]): TidyRepo => ({ commonDir: "/c", worktrees });

describe("planTidy running state", () => {
  it("skips a main worktree at the workspace level when running threads are unknown", () => {
    const rows = planTidy(base([repo(wt("/r/lib", { main: true }))], { running: null }));
    expect(rows).toEqual([{ from: "/r/lib", to: "/r/lib/w", action: "skip", reason: "running threads unknown", main: true }]);
  });
  it("skips a worktree when a running thread sits inside it, but not one in a sibling with a common prefix", () => {
    const m = wt("/r/a/app", { main: true });
    expect(planTidy(base([repo(m, wt("/r/b/f"))], { running: ["/r/b/f/packages/x"] }))[0]!.reason).toBe("thread running");
    expect(planTidy(base([repo(m, wt("/r/b/f"))], { running: ["/r/b/f2"] }))[0]!.action).toBe("move");
  });
  it("accepts a workspace folder named with leading dots in its name", () => {
    const rows = planTidy(base([repo(wt("/r/..foo/app", { main: true }), wt("/r/b/f"))]));
    expect(rows[0]!.to).toBe("/r/..foo/f");
  });
});

describe("planTidy", () => {
  it("moves a worktree to the workspace folder of its repo's main worktree", () => {
    const rows = planTidy(base([repo(wt("/r/a/app", { main: true }), wt("/r/b/feat-x"))]));
    expect(rows).toEqual([{ from: "/r/b/feat-x", to: "/r/a/feat-x", action: "move", reason: "" }]);
  });
  it("sends a repo sitting at the workspace level to <ws>/<wolf>, with its worktrees beside it", () => {
    const rows = planTidy(base([repo(wt("/r/lib", { main: true }), wt("/r/other/fix-y"))]));
    expect(rows.map((r) => [r.from, r.to, r.action])).toEqual([
      ["/r/lib", "/r/lib/w", "move"],
      ["/r/other/fix-y", "/r/lib/w/fix-y", "move"],
    ]);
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

describe("planWorkspaceDirs", () => {
  const mainOf = (p: string): TidyRepo => ({ commonDir: p, worktrees: [wt(p, { main: true })] });
  const dirs = (paths: Record<string, string[]>) => Object.entries(paths).map(([path, children]) => ({ path, children }));
  const run = (repos: TidyRepo[], d: Record<string, string[]>, yamls: string[], rows: Parameters<typeof planWorkspaceDirs>[0]["rows"] = []) =>
    planWorkspaceDirs({ root: "/r", wolf: "w", repos, rows, dirs: dirs(d), hasYaml: (p) => yamls.includes(p) });

  it("finds workspace.yaml at the root, in <ws>/<wolf>, or in a direct child checkout, and offers one otherwise", () => {
    const repos = [mainOf("/r/a/w"), mainOf("/r/b/x"), mainOf("/r/c/y"), mainOf("/r/d/z")];
    const d = { "/r/a": ["/r/a/w"], "/r/b": ["/r/b/x"], "/r/c": ["/r/c/y"], "/r/d": ["/r/d/z"] };
    const out = run(repos, d, ["/r/a/w/workspace.yaml", "/r/b/x/workspace.yaml", "/r/c/workspace.yaml"]);
    expect(out.map((o) => o.dir)).toEqual(["/r/d"]);
  });
  it("uses git for one repo and folder for several", () => {
    const repos = [mainOf("/r/a/p"), mainOf("/r/b/p"), mainOf("/r/b/q")];
    const out = run(repos, { "/r/a": ["/r/a/p"], "/r/b": ["/r/b/p", "/r/b/q"] }, []);
    expect(out.map((o) => [o.dir, o.yaml])).toEqual([
      ["/r/a", expect.stringContaining("kind: git")],
      ["/r/b", expect.stringContaining("kind: folder")],
    ]);
  });
  it("offers removal, not a workspace.yaml, for a dir holding only worktrees that all move out", () => {
    const repos = [mainOf("/r/a/p")];
    const rows = [{ from: "/r/s/f1", to: "/r/a/f1", action: "move" as const, reason: "" }];
    const out = run(repos, { "/r/a": ["/r/a/p"], "/r/s": ["/r/s/f1"] }, [], rows);
    expect(out.find((o) => o.dir === "/r/s")).toEqual({ dir: "/r/s", action: "remove" });
  });
});
