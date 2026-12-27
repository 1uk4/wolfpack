/**
 * The paths a worktree child's fence refuses: host paths follow WOLFPACK_WOLVES_DIR and WOLFPACK_HOME, and the child's list
 * (used at spawn and on re-attach) holds them, the main checkout and sibling worktrees but never the child's own worktree.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { childOffLimits, hostOffLimits } from "./child-paths.js";

let base: string;
const saved = { wolves: process.env.WOLFPACK_WOLVES_DIR, home: process.env.WOLFPACK_HOME };
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "child-paths-")));
  process.env.WOLFPACK_WOLVES_DIR = join(base, "wolves");
  process.env.WOLFPACK_HOME = join(base, "pack");
});
afterEach(() => {
  for (const [k, v] of [
    ["WOLFPACK_WOLVES_DIR", saved.wolves],
    ["WOLFPACK_HOME", saved.home],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(base, { recursive: true, force: true });
});

it("host off-limits are the runtime folder and the pack secrets under the env-configured dirs", () => {
  expect(hostOffLimits()).toEqual([join(base, "wolves", "runtime"), join(base, "pack", ".env"), join(base, "pack", "keys")]);
});

it("a child's off-limits list holds the main checkout, feature worktree, sibling worktrees and host paths, not its own worktree", () => {
  const main = join(base, "repo");
  const own = join(base, "ws", "own");
  const sibling = join(base, "ws", "sibling");
  const feature = join(base, "ws", "feature");
  mkdirSync(join(main, ".git", "worktrees"), { recursive: true });
  for (const d of [own, sibling, feature]) mkdirSync(d, { recursive: true });
  writeFileSync(join(sibling, ".git"), `gitdir: ${join(main, ".git", "worktrees", "sibling")}\n`);
  const list = childOffLimits({ path: own, repo: { mainDir: main, toplevel: main } }, [feature]);
  expect(list.sort()).toEqual([main, feature, sibling, join(base, "wolves", "runtime"), join(base, "pack", ".env"), join(base, "pack", "keys")].sort());
  expect(list).not.toContain(own);
});
