import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { runCmd, type RunDeps } from "./run.js";

let tmp: string;
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

it("a real git worktree of an approved repo is not gated when commands.yaml is unchanged", async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "wp-run-int-")));
  const repo = join(tmp, "repo"),
    wt = join(tmp, "wt"),
    state = join(tmp, "state");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, stdio: "ignore" });
  mkdirSync(join(repo, ".wolfpack"), { recursive: true });
  writeFileSync(join(repo, ".wolfpack", "commands.yaml"), 'commands:\n  hello:\n    run: [node, -e, "1"]\n');
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "x");
  git(repo, "worktree", "add", "-q", "--detach", wt);

  let spawned = 0;
  const gated: string[] = [];
  const deps = (cwd: string, env: Record<string, string>): RunDeps => ({
    cwd,
    env: { XDG_STATE_HOME: state, ...env },
    home: tmp,
    tty: true,
    out: () => {},
    confirm: async () => true,
    spawn: async () => {
      spawned++;
      return 0;
    },
    gate: async (i) => {
      gated.push(i.file);
    },
  });
  const o = { args: [] as string[], json: false, yes: false };
  await runCmd(deps(repo, {}), { ...o, name: "hello" });
  await runCmd(deps(wt, { WOLFPACK_AGENT_RUN: "1" }), { ...o, name: "hello" });
  expect(spawned).toBe(2);
  expect(gated).toEqual([]);
});
