import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flakeRepo } from "./__fixtures__/flake-world.js";
import { runFinish } from "./finish.js";
import { writeProof } from "./proof.js";
import type { StartPort } from "./start.js";
import { contentHash } from "./state.js";

let fx: ReturnType<typeof flakeRepo>;
beforeEach(() => void (fx = flakeRepo()));
afterEach(() => fx.remove());

/** A ready run with its own worktree on flake/<id>, an in-memory log and a fake `gh` listing `prs`. */
function world() {
  const w = fx.world();
  const branch = `flake/${w.id}`;
  const tree = join(w.dir, "worktree");
  fx.git(["worktree", "add", "-q", "-b", branch, tree]);
  const state = JSON.parse(readFileSync(join(w.dir, "state.json"), "utf8")) as { baseSha: string };
  writeFileSync(join(w.dir, "state.json"), JSON.stringify({ ...state, worktree: tree, branch, baseBranch: "wolf/x" }));
  let log = "";
  const prs: object[] = [];
  const port: StartPort = { ...w.port, gh: () => JSON.stringify(prs), readLog: () => log, appendLog: (_, text) => void (log += text) };
  const at = (args: string[]) => fx.git(["-C", tree, ...args]).trim();
  const write = (file: string, text: string) => writeFileSync(join(tree, file), text);
  const openPr = (head = at(["rev-parse", "HEAD"]), more: { isDraft?: boolean; text?: string; baseRefName?: string } = {}) => {
    const body = `Fix.\n\nflake-id: ${w.id}\n${more.text ?? ""}`;
    prs.splice(0, prs.length, {
      url: "https://example.test/pr/1",
      body,
      headRefOid: head,
      baseRefName: more.baseRefName ?? "wolf/x",
      isDraft: more.isDraft ?? false,
      isCrossRepository: false,
    });
  };
  /** Commits a fix and records the proof `prove` would have written for it. */
  const proven = (flags: string[] = []) => {
    write("lib.mjs", "export async function load(box) {\n  box.value = 'ready';\n}\n");
    at(["commit", "-qam", "fix"]);
    const proof = { id: w.id, baseSha: state.baseSha, tree: contentHash(fx.git, tree), flags };
    writeProof(w.dir, proof as Parameters<typeof writeProof>[1]);
  };
  const finish = (outcome: string) => runFinish([w.id, "--outcome", outcome], port);
  const attempts = () =>
    log
      .split("\n")
      .filter(Boolean)
      .map((l) => (JSON.parse(l) as { outcome: string }).outcome);
  const kept = () => existsSync(tree) && fx.git(["branch", "--list", branch]).trim() !== "";
  const gone = () => !existsSync(tree) && fx.git(["branch", "--list", branch]).trim() === "";
  return { ...w, port, branch, tree, base: state.baseSha, at, write, openPr, proven, finish, attempts, kept, gone };
}

describe("ci flake finish", () => {
  it("removes a proven, pushed fix's worktree and branch and logs one attempt, however often it is rerun", async () => {
    const w = world();
    w.proven();
    w.openPr();
    await w.finish("fixed");
    await w.finish("fixed");
    expect(w.gone()).toBe(true);
    expect(w.attempts()).toEqual(["fixed"]);
    expect(w.out.at(-1)).toContain("https://example.test/pr/1");
    await expect(w.finish("parked")).rejects.toMatchObject({ exitCode: 2 });
  });

  it("keeps everything when the worktree was edited after prove, or the PR is behind it", async () => {
    const w = world();
    w.proven();
    w.openPr(w.base);
    await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 6 });
    w.write("late.txt", "after the proof\n");
    await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 4 });
    expect(w.kept()).toBe(true);
    expect(w.attempts()).toEqual([]);
  });

  it("finishes a flagged fix only as a draft PR that lists every flag", async () => {
    const w = world();
    const flags = ["a.test.ts: sleep added in s > `a`: sleep(5)", "a.test.ts: timeout raised in s > a: 9000 (evidence: CI timed out)"];
    w.proven(flags);
    const open = (isDraft: boolean, text: string) => w.openPr(undefined, { isDraft, text });
    open(false, flags.join("\n"));
    await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining("not a draft") });
    open(true, flags[0]!);
    await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining(flags[1]!) });
    expect(w.kept()).toBe(true);
    expect(w.attempts()).toEqual([]);
    // Hidden from whoever reads the PR.
    open(true, `${flags[0]}\n<!-- ${flags[1]} -->`);
    await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 4, message: expect.stringContaining(flags[1]!) });
    open(true, `${flags[0]}\n<!--\n${flags[1]}`);
    await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 4 });
    // Line breaks and spacing of the description do not matter.
    open(true, `~~~~text\r\n${flags.join("\r\n").replaceAll(" in ", "\r\n  in ")}\r\n~~~~`);
    await w.finish("fixed");
    expect(w.gone()).toBe(true);
  });

  it("takes a fix only with a PR into the branch the run started from, never stable", async () => {
    const w = world();
    w.proven();
    const file = join(w.dir, "state.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as object;
    const refused = async (baseBranch: string | undefined, baseRefName: string, why: string) => {
      writeFileSync(file, JSON.stringify({ ...state, baseBranch }));
      w.openPr(undefined, { baseRefName });
      await expect(w.finish("fixed")).rejects.toMatchObject({ exitCode: 1, message: expect.stringContaining(why) });
    };
    await refused("wolf/x", "wolf/y", "into wolf/y, not wolf/x");
    await refused(undefined, "wolf/x", "no branch");
    await refused("stable", "stable", "stable");
    expect(w.kept()).toBe(true);
    expect(w.attempts()).toEqual([]);
  });

  it("saves a failed fix, untracked files included, as a patch that applies to the base", async () => {
    const w = world();
    w.write("lib.mjs", "// half a fix\n");
    w.write("new.txt", "untracked\n");
    const want = contentHash(fx.git, w.tree);
    await w.finish("failed");
    expect(w.gone()).toBe(true);
    expect(w.attempts()).toEqual(["failed"]);
    const patches = join(w.port.home, "patches");
    fx.git(["apply", "--index", join(patches, readdirSync(patches)[0]!)]);
    expect(fx.git(["write-tree"]).trim()).toBe(want);
  });

  it("keeps the branch's commits in a bundle, even when the worktree took them back or is gone", async () => {
    for (const gone of [false, true]) {
      const w = world();
      w.write("lib.mjs", "// the fix\n");
      w.at(["commit", "-qam", "fix"]);
      const head = w.at(["rev-parse", "HEAD"]);
      w.at(["revert", "--no-commit", "HEAD"]);
      if (gone) fx.git(["worktree", "remove", "--force", w.tree]);
      await w.finish("failed");
      expect(w.gone()).toBe(true);
      const bundle = /^commits: (.+)$/m.exec(w.out.at(-1)!)![1]!;
      fx.git(["reflog", "expire", "--expire=now", "--all"]);
      fx.git(["gc", "-q", "--prune=now"]);
      fx.git(["bundle", "unbundle", bundle]);
      expect(fx.git(["log", "-1", "--format=%s", head]).trim()).toBe("fix");
      fx.remove();
      fx = flakeRepo();
    }
  });

  it("keeps everything when the commits cannot be saved", async () => {
    const w = world();
    w.write("lib.mjs", "// the fix\n");
    w.at(["commit", "-qam", "fix"]);
    const git = w.port.git;
    w.port.git = (args, env) => (args[0] === "bundle" ? "" : git(args, env));
    await expect(w.finish("failed")).rejects.toMatchObject({ exitCode: 6 });
    expect(w.kept()).toBe(true);
    expect(w.attempts()).toEqual([]);
  });

  it("removes a branch left by a partial finish only while it is at the saved commit", async () => {
    const w = world();
    w.write("lib.mjs", "// the fix\n");
    w.at(["commit", "-qam", "fix"]);
    w.write("lib.mjs", "// an experiment on top\n");
    const git = w.port.git;
    w.port.git = (args, env) => {
      if (args[0] === "branch" && args[1] === "-D") throw new Error("disk trouble");
      return git(args, env);
    };
    await expect(w.finish("failed")).rejects.toThrow("disk trouble");
    w.port.git = git;
    const head = fx.git(["rev-parse", w.branch]).trim();
    // Same content, one commit more: not in the bundle.
    const more = fx.git(["commit-tree", `${head}^{tree}`, "-p", head, "-m", "more"]).trim();
    fx.git(["update-ref", `refs/heads/${w.branch}`, more]);
    await expect(w.finish("failed")).rejects.toMatchObject({ exitCode: 6 });
    fx.git(["update-ref", `refs/heads/${w.branch}`, head]);
    await w.finish("failed");
    expect(w.gone()).toBe(true);
  });

  it("parks nothing that has an open PR", async () => {
    const w = world();
    w.openPr();
    await expect(w.finish("parked")).rejects.toMatchObject({ exitCode: 5 });
    expect(w.kept()).toBe(true);
  });

  it("does not remove work added after a finish that stopped before removing", async () => {
    const w = world();
    w.write("lib.mjs", "// half a fix\n");
    const git = w.port.git;
    w.port.git = (args, env) => {
      if (args[0] === "worktree") throw new Error("disk trouble");
      return git(args, env);
    };
    await expect(w.finish("failed")).rejects.toThrow("disk trouble");
    w.port.git = git;
    w.write("lib.mjs", "// more work, in no patch\n");
    await expect(w.finish("failed")).rejects.toMatchObject({ exitCode: 6 });
    expect(w.kept()).toBe(true);
    w.write("lib.mjs", "// half a fix\n");
    await w.finish("failed");
    expect(w.gone()).toBe(true);
    expect(w.attempts()).toEqual(["failed"]);
  });

  it("refuses while start is still setting up, and from inside the worktree", async () => {
    const w = world();
    const file = join(w.dir, "state.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as object;
    writeFileSync(file, JSON.stringify({ ...state, status: "starting", ...w.port.self }));
    await expect(w.finish("parked")).rejects.toMatchObject({ exitCode: 75 });
    writeFileSync(file, JSON.stringify(state));
    const git = w.port.git;
    w.port.git = (args, env) => (args.join(" ") === "rev-parse --show-toplevel" ? `${w.tree}\n` : git(args, env));
    await expect(w.finish("parked")).rejects.toMatchObject({ exitCode: 2 });
    expect(w.kept()).toBe(true);
  });
});
