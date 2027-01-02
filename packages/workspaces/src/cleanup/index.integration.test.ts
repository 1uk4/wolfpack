import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "../temp-repo.js";
import { createBranchIndex, type Owner } from "../branches/index.js";
import { applyCleanup, planCleanup } from "./index.js";

let repo: TempRepo;
beforeEach(() => {
  repo = makeTempRepo("demo");
});
afterEach(() => repo.cleanup());

const wt = (branch: string) => {
  const p = join(repo.root, branch.replace("/", "-"));
  repo.git(["worktree", "add", "-q", "-b", branch, p]);
  return p;
};
const mk = (owners: Owner[] = []) => createBranchIndex({ owners: () => owners, graceMs: 0 });
const action = (plan: Awaited<ReturnType<typeof planCleanup>>, path: string) => plan.items.find((i) => i.path === path)?.action;
const branches = () => repo.git(["branch", "--list", "feat/*"]);

describe("cleanup", () => {
  it("plans a merged orphan as removable, unmerged and dirty as report-only, and never offers live owners or the base", async () => {
    const merged = wt("feat/merged"),
      unmerged = wt("feat/unmerged"),
      dirty = wt("feat/dirty"),
      live = wt("feat/live");
    repo.commitFile("u.txt", "u\n", "u", unmerged);
    writeFileSync(join(dirty, "wip.txt"), "x\n");
    const idx = mk([{ path: live, threadId: "t", kind: "thread", live: true }]);
    const plan = await planCleanup(idx, repo.dir);
    expect(action(plan, merged)).toBe("remove-worktree+branch");
    expect(action(plan, unmerged)).toBe("report-only");
    expect(action(plan, dirty)).toBe("report-only");
    expect(action(plan, live)).toBe("report-only");
    expect(plan.items.some((i) => i.path === repo.dir)).toBe(false);
    idx.close();
  });

  it("removes the worktree and the branch", async () => {
    const p = wt("feat/merged");
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    const res = await applyCleanup(idx, repo.dir, plan.token, [p]);
    expect(res).toMatchObject([{ path: p, ok: true, removedWorktree: true, removedBranch: true }]);
    expect(existsSync(p)).toBe(false);
    expect(branches()).not.toContain("feat/merged");
    idx.close();
  });

  it("refuses an expired token", async () => {
    const p = wt("feat/merged");
    let t = 1000;
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir, { now: () => t });
    t += 61_000;
    const res = await applyCleanup(idx, repo.dir, plan.token, [p], { now: () => t });
    expect(res[0]).toMatchObject({ ok: false, reason: "plan token expired" });
    expect(existsSync(p)).toBe(true);
    idx.close();
  });

  it("refuses a worktree dirtied between plan and apply", async () => {
    const p = wt("feat/merged");
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    writeFileSync(join(p, "late.txt"), "x\n");
    const res = await applyCleanup(idx, repo.dir, plan.token, [p]);
    expect(res[0].ok).toBe(false);
    expect(existsSync(p)).toBe(true);
    expect(branches()).toContain("feat/merged");
    idx.close();
  });

  it("removes a sub-agent branch merged into its feature branch but not into home", async () => {
    const thread = wt("feat/t"),
      kid = wt("feat/t--kid");
    repo.commitFile("k.txt", "k\n", "k", kid);
    repo.git(["merge", "--no-ff", "-q", "-m", "merge kid", "feat/t--kid"], thread);
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    expect(action(plan, kid)).toBe("remove-worktree+branch");
    expect(action(plan, thread)).toBe("report-only");
    const res = await applyCleanup(idx, repo.dir, plan.token, [kid]);
    expect(res).toMatchObject([{ path: kid, ok: true, outcome: "removed", removedBranch: true }]);
    expect(branches()).not.toContain("feat/t--kid");
    expect(branches()).toContain("feat/t");
    idx.close();
  });

  it("only reports a squash-merged branch, with the reason", async () => {
    const p = wt("feat/squash");
    repo.commitFile("s.txt", "s\n", "s", p);
    repo.git(["merge", "--squash", "feat/squash"]);
    repo.git(["commit", "-q", "-m", "squash s"]);
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    expect(action(plan, p)).toBe("report-only");
    const reasons = plan.items.find((i) => i.path === p)!.reasons.join("; ");
    expect(reasons).toContain("its commits are not in main");
    expect(reasons).not.toContain("safe to delete");
    const res = await applyCleanup(idx, repo.dir, plan.token, [p]);
    expect(res[0].ok).toBe(false);
    expect(existsSync(p)).toBe(true);
    expect(branches()).toContain("feat/squash");
    idx.close();
  });

  it("never offers a branch with unmerged commits, even one already merged into home but not into its feature branch", async () => {
    const thread = wt("feat/t"),
      kid = wt("feat/t--kid");
    repo.commitFile("k.txt", "k\n", "k", kid);
    repo.git(["merge", "--no-ff", "-q", "-m", "merge kid", "feat/t--kid"]);
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    expect(action(plan, kid)).toBe("report-only");
    const res = await applyCleanup(idx, repo.dir, plan.token, [kid]);
    expect(res[0].ok).toBe(false);
    expect(branches()).toContain("feat/t--kid");
    idx.close();
  });

  it("refuses at apply when the base no longer holds the planned commits, only their content", async () => {
    const p = wt("feat/moved");
    repo.commitFile("m.txt", "m\n", "m", p);
    const before = repo.git(["rev-parse", "main"]);
    repo.git(["merge", "--no-ff", "-q", "-m", "merge moved", "feat/moved"]);
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    expect(action(plan, p)).toBe("remove-worktree+branch");
    repo.git(["reset", "-q", "--hard", before]);
    repo.git(["merge", "--squash", "feat/moved"]);
    repo.git(["commit", "-q", "-m", "squash m"]);
    const res = await applyCleanup(idx, repo.dir, plan.token, [p]);
    expect(res[0]).toMatchObject({ ok: false, reason: expect.stringContaining("not force-deleting") });
    expect(existsSync(p)).toBe(true);
    expect(branches()).toContain("feat/moved");
    idx.close();
  });

  it("refuses a detached worktree", async () => {
    const p = wt("feat/merged");
    repo.git(["checkout", "-q", "--detach"], p);
    const idx = mk();
    const plan = await planCleanup(idx, repo.dir);
    expect(action(plan, p)).toBe("report-only");
    const res = await applyCleanup(idx, repo.dir, plan.token, [p]);
    expect(res[0]).toMatchObject({ ok: false, outcome: "refused", reason: "detached HEAD" });
    expect(existsSync(p)).toBe(true);
    idx.close();
  });
});
