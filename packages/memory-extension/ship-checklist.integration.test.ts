/** touchesConsole's git rule, against real temp repos: a wolf/<name> base branch and a feature branch cut from it. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { touchesConsole } from "./ship-checklist.js";

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
const commitFile = (path: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), "x\n");
  git("add", path);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", path);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ship-checklist-"));
  git("init", "-q", "-b", "wolf/howler");
  commitFile("README.md");
  git("checkout", "-q", "-b", "feat/x");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("touchesConsole (git rule)", () => {
  it("is true when the branch changed apps/console since the wolf branch", async () => {
    commitFile("apps/console/page.tsx");
    expect(await touchesConsole(dir, "howler", ["Hub retry backoff"])).toBe(true);
  });

  it("is false when the branch changed only other paths", async () => {
    commitFile("packages/hub/retry.ts");
    expect(await touchesConsole(dir, "howler", ["Hub retry backoff"])).toBe(false);
  });

  it("is false outside a git repo", async () => {
    const plain = mkdtempSync(join(tmpdir(), "ship-checklist-plain-"));
    try {
      expect(await touchesConsole(plain, "howler", ["Hub retry backoff"])).toBe(false);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("is true for a console title without touching git", async () => {
    expect(await touchesConsole("/nonexistent-dir", "howler", ["Console composer overflow"])).toBe(true);
  });
});
