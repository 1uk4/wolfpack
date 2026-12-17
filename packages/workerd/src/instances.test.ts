import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { instancesOf } from "./instances.js";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = (name = "wd-inst-") => { const d = mkdtempSync(join(tmpdir(), name)); dirs.push(d); return d; };
const wolf = (name: string, root: string, domains: string[]) => ({ identity: { name, domains }, capability: { workspace: root } });
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=t", ...a], { cwd }).toString().trim();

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
