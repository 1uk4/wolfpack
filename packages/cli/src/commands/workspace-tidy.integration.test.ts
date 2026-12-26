import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tidyCmd } from "./workspace-tidy.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" });
let root: string;
let lines: string[];
const deps = (apply: boolean) => ({ root, wolf: "w", apply, running: [] as string[], confirm: async () => true, out: (s: string) => void lines.push(s) });

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wp-tidy-")));
  lines = [];
  fs.mkdirSync(path.join(root, "alpha", "app"), { recursive: true });
  fs.mkdirSync(path.join(root, "beta"));
  const app = path.join(root, "alpha", "app");
  git(app, "init", "-q", "-b", "main");
  git(app, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i");
  git(app, "worktree", "add", "-q", "-b", "f1", path.join(root, "beta", "feat-1"));
  git(app, "worktree", "add", "-q", "-b", "f2", path.join(root, "beta", "feat-2"));
  fs.writeFileSync(path.join(root, "beta", "feat-2", "x.txt"), "dirty");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("workspace tidy", () => {
  it("dry run moves nothing; apply moves a stray worktree beside its repo and skips a dirty one", async () => {
    await tidyCmd(deps(false));
    expect(fs.existsSync(path.join(root, "beta", "feat-1"))).toBe(true);
    await tidyCmd(deps(true));
    expect(fs.existsSync(path.join(root, "alpha", "feat-1", ".git"))).toBe(true);
    expect(fs.existsSync(path.join(root, "beta", "feat-1"))).toBe(false);
    expect(fs.existsSync(path.join(root, "beta", "feat-2", "x.txt"))).toBe(true);
    expect(git(path.join(root, "alpha", "app"), "worktree", "list")).toContain(path.join(root, "alpha", "feat-1"));
    expect(lines.join("\n")).toContain("(dirty)");
  });
  it("re-checks before each move: a worktree that turned dirty after planning stays put", async () => {
    git(path.join(root, "alpha", "app"), "worktree", "add", "-q", "-b", "f3", path.join(root, "beta", "feat-3"));
    const d = {
      ...deps(true),
      confirm: async () => {
        fs.writeFileSync(path.join(root, "beta", "feat-1", "late.txt"), "x");
        return true;
      },
    };
    await tidyCmd(d);
    expect(fs.existsSync(path.join(root, "beta", "feat-1", "late.txt"))).toBe(true);
    expect(fs.existsSync(path.join(root, "alpha", "feat-3", ".git"))).toBe(true);
    expect(lines.join("\n")).toContain("skipped " + path.join(root, "beta", "feat-1") + ": dirty");
  });
});
