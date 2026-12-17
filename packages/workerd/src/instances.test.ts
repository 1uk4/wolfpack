import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { instancesOf } from "./instances.js";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "wd-inst-")); dirs.push(d); return d; };
const wolf = (root: string, domains: string[]) => ({ identity: { name: "alpha", domains }, capability: { workspace: root } });

it("reports one row per subscribed workspace at the wolf root, with manifestRef only when the root has a workspace manifest in a git repo", async () => {
  const withManifest = tmp();
  const plain = tmp();
  execFileSync("git", ["init", "-q"], { cwd: withManifest });
  execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], { cwd: withManifest });
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: withManifest }).toString().trim();
  mkdirSync(join(withManifest, ".wolfpack"));
  writeFileSync(join(withManifest, ".wolfpack/workspace.yaml"), "name: x\n");
  expect(await instancesOf([wolf(withManifest, ["wp", "sj"]), wolf(plain, ["wp"])])).toEqual([
    { workspace: "wp", wolf: "alpha", path: withManifest, manifestRef: `.wolfpack/workspace.yaml@${sha}` },
    { workspace: "sj", wolf: "alpha", path: withManifest, manifestRef: `.wolfpack/workspace.yaml@${sha}` },
    { workspace: "wp", wolf: "alpha", path: plain },
  ]);
});
