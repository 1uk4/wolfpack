import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempRepo, type TempRepo } from "../temp-repo.js";
import { createChangeTracker } from "./index.js";

let t: TempRepo | undefined;
const dens: string[] = [];
afterEach(() => {
  t?.cleanup();
  t = undefined;
  for (const d of dens.splice(0)) rmSync(d, { recursive: true, force: true });
});
const den = () => {
  const d = mkdtempSync(join(tmpdir(), "chg-den-"));
  dens.push(d);
  return d;
};

describe("git adapter", () => {
  it("summarises committed, modified and untracked files against the base and reads work ids from commits", async () => {
    t = makeTempRepo("demo");
    t.commitFile("keep.txt", "a\nb\n");
    t.git(["checkout", "-q", "-b", "feat/x"]);
    t.commitFile("keep.txt", "a\nb\nc\n", "edit keep (work-wolfpack-AbC1234)");
    t.commitFile("gone.txt", "1\n", "add gone\n\nWork: work-demo-Zz9");
    writeFileSync(join(t.dir, "fresh.txt"), "x\ny\n");
    const tr = createChangeTracker({ denDir: den() });
    const set = tr.openSet({ threadId: "t", root: t.dir, baseRef: "main", workIds: ["work-wolfpack-Own0001"] });
    const d = await tr.baseDiff(set.id);
    expect(d.files).toEqual([
      { path: "fresh.txt", status: "A", added: 2, removed: 0, binary: false, source: "git" },
      { path: "gone.txt", status: "A", added: 1, removed: 0, binary: false, source: "git" },
      { path: "keep.txt", status: "M", added: 1, removed: 0, binary: false, source: "git" },
    ]);
    expect(d.baseRef).toBe("main"); // no remote, no upstream: the local ref is kept
    expect(tr.getSet(set.id)!.workIds.sort()).toEqual(["work-demo-Zz9", "work-wolfpack-AbC1234", "work-wolfpack-Own0001"]);
  });

  it("diffs against origin/<base> when the local base branch is stale, and reports that ref", async () => {
    t = makeTempRepo("demo");
    t.commitFile("keep.txt", "a\n");
    t.git(["checkout", "-q", "-b", "feat/x"]);
    // main moves on (a merged feature) but only origin/main knows: the local main ref stays stale.
    t.git(["checkout", "-q", "main"]);
    t.commitFile("merged.txt", "m1\nm2\nm3\n", "merged elsewhere");
    t.git(["update-ref", "refs/remotes/origin/main", "main"]);
    t.git(["reset", "-q", "--hard", "HEAD~1"]);
    t.git(["checkout", "-q", "-B", "feat/x", "origin/main"]);
    t.commitFile("mine.txt", "x\n", "mine");
    const tr = createChangeTracker({ denDir: den() });
    const set = tr.openSet({ threadId: "t", root: t.dir, baseRef: "main" });
    const d = await tr.baseDiff(set.id);
    expect(d.files.map((f) => f.path)).toEqual(["mine.txt"]);
    expect(d.baseRef).toBe("origin/main");
    expect(tr.getSet(set.id)!.baseRef).toBe("origin/main");
  });
});
