import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { instancesOf } from "./instances.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = (name = "wd-inst-") => {
  const d = mkdtempSync(join(tmpdir(), name));
  dirs.push(d);
  return d;
};
const wolf = (name: string, root: string, domains: string[]) => ({ identity: { name, domains }, capability: { workspace: root } });
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=t", ...a], { cwd })
    .toString()
    .trim();

it("reports one row per wolf at its checkout: the manifest's name and a manifestRef that follows new commits; two wolves on one root share a lookup, and a folder without a manifest is named by its folder", async () => {
  const repo = tmp();
  git(repo, "init", "-q");
  git(repo, "commit", "-q", "--allow-empty", "-m", "i");
  mkdirSync(join(repo, ".wolfpack"));
  writeFileSync(join(repo, ".wolfpack/workspace.yaml"), "name: wolfpack\nadapter: git\n");
  const sha1 = git(repo, "rev-parse", "HEAD");
  const plain = join(tmp(), "scratch");
  mkdirSync(plain);
  const wolves = [wolf("alpha", repo, ["wolfpack", "sj"]), wolf("beta", repo, []), wolf("alpha", repo, ["wolfpack"]), wolf("gamma", plain, [])];
  expect(await instancesOf(wolves)).toEqual([
    { workspace: "wolfpack", wolf: "alpha", path: repo, manifestRef: `.wolfpack/workspace.yaml@${sha1}`, domain: "wolfpack" },
    { workspace: "wolfpack", wolf: "beta", path: repo, manifestRef: `.wolfpack/workspace.yaml@${sha1}` },
    { workspace: "scratch", wolf: "gamma", path: plain },
  ]); // the duplicate (alpha, wolfpack) row is dropped
  git(repo, "commit", "-q", "--allow-empty", "-m", "second");
  const sha2 = git(repo, "rev-parse", "HEAD");
  expect((await instancesOf([wolf("alpha", repo, [])]))[0]!.manifestRef).toBe(`.wolfpack/workspace.yaml@${sha2}`);
});

it("reads a worktree's HEAD from its gitdir and a packed branch ref from the common dir, without needing git to answer", async () => {
  const main = tmp();
  git(main, "init", "-q", "-b", "main");
  git(main, "commit", "-q", "--allow-empty", "-m", "i");
  const wt = join(tmp(), "wt");
  git(main, "worktree", "add", "-q", "-b", "feat/x", wt);
  mkdirSync(join(wt, ".wolfpack"));
  writeFileSync(join(wt, ".wolfpack/workspace.yaml"), "name: wtspace\n");
  git(wt, "commit", "-q", "--allow-empty", "-m", "on feat");
  git(main, "pack-refs", "--all"); // feat/x is now only in the common dir's packed-refs
  const sha = git(wt, "rev-parse", "HEAD");
  // Hide git from PATH: only the file reading can produce the sha.
  const path = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    expect(await instancesOf([wolf("alpha", wt, [])])).toEqual([
      { workspace: "wtspace", wolf: "alpha", path: wt, manifestRef: `.wolfpack/workspace.yaml@${sha}` },
    ]);
  } finally {
    process.env.PATH = path;
  }
});

it("reports only the main repo in a workspace's repos, never its linked worktrees", async () => {
  const root = tmp("wd-wt-");
  const home = join(root, "proj", "home");
  mkdirSync(home, { recursive: true });
  git(home, "init", "-q");
  writeFileSync(join(home, "workspace.yaml"), "version: 1\nname: proj\nadapter:\n  kind: git\n");
  git(home, "add", "workspace.yaml");
  git(home, "commit", "-q", "-m", "i");
  git(home, "worktree", "add", "-q", "-b", "feat-a", join(root, "proj", "feat-a"));
  git(home, "worktree", "add", "-q", "-b", "feat-b", join(root, "proj", "feat-b"));
  const rows = await instancesOf([{ identity: { name: "wolfa", domains: [] }, capability: { workspace: home }, workspacesRoot: root }]);
  expect(rows.map((r) => r.repos)).toEqual([[{ name: "home", rel: "home", kind: "git" }]]);
});

it("drops a removed workspace folder and its removed repos on the next report, not after the cache expires", async () => {
  const root = tmp();
  for (const w of ["alpha", "beta"]) {
    mkdirSync(join(root, w, "one", ".git"), { recursive: true });
    mkdirSync(join(root, w, "two", ".git"), { recursive: true });
    writeFileSync(join(root, w, "workspace.yaml"), `version: 1\nname: ${w}\nadapter:\n  kind: folder\n`);
  }
  const wolves = [{ ...wolf("wren", root, []), workspacesRoot: root }];
  const first = await instancesOf(wolves);
  expect(first.map((r) => r.workspace)).toEqual(["alpha", "beta"]);
  rmSync(join(root, "alpha", "two"), { recursive: true });
  rmSync(join(root, "beta"), { recursive: true });
  const next = await instancesOf(wolves);
  expect(next.map((r) => r.workspace)).toEqual(["alpha"]);
  expect(next[0]!.repos?.map((r) => r.rel)).toEqual(["one"]);
});
