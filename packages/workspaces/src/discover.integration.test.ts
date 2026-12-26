import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listRepos } from "./discover.js";
import { makeTempRepo, type TempRepo } from "./temp-repo.js";

let repo: TempRepo | undefined;
afterEach(() => {
  repo?.cleanup();
  repo = undefined;
});

describe("listRepos with linked worktrees", () => {
  it("reports the main repo once and skips its linked worktrees", () => {
    repo = makeTempRepo("home");
    repo.git(["worktree", "add", "-q", "-b", "feat-a", join(repo.base, "feat-a")]);
    repo.git(["worktree", "add", "-q", "-b", "feat-b", join(repo.base, "feat-b")]);
    expect(listRepos(repo.base)).toEqual([{ name: "home", rel: "home", kind: "git" }]);
  });

  it("lists one entry for a worktree whose main repo is outside the workspace", () => {
    repo = makeTempRepo("home");
    const other = makeTempRepo("elsewhere");
    try {
      other.git(["worktree", "add", "-q", "-b", "feat-x", join(repo.base, "feat-x")]);
      expect(listRepos(repo.base)).toEqual([
        { name: "feat-x", rel: "feat-x", kind: "git" },
        { name: "home", rel: "home", kind: "git" },
      ]);
    } finally {
      other.cleanup();
    }
  });
});
