/**
 * Off-limits paths of a worktree fence: a sibling worktree under the same workspaces folder (and the wolf's runtime folder)
 * can be neither read nor written from the worktree, while the worktree's own files can. Seam: the exported fence functions.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bashViolation, fenceReadTool, fenceRoot, fenceViolation, readViolation, unfenceRoot } from "./fence.js";

let base: string;
let a: string;
let b: string;
let runtime: string;
let pack: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "fence-off-")));
  a = join(base, "workspaces", "feat-a");
  b = join(base, "workspaces", "feat-b");
  runtime = join(base, "runtime");
  pack = join(base, "pack");
  mkdirSync(join(pack, "keys"), { recursive: true });
  writeFileSync(join(pack, ".env"), "K=1");
  writeFileSync(join(pack, "keys", "k"), "K");
  writeFileSync(join(pack, "config.yaml"), "a: 1");
  for (const d of [a, b, runtime]) mkdirSync(d, { recursive: true });
  writeFileSync(join(a, "own.ts"), "x");
  writeFileSync(join(b, "other.ts"), "y");
  writeFileSync(join(runtime, "wolfd.js"), "z");
  fenceRoot(a, [b, runtime, join(pack, ".env"), join(pack, "keys")]);
});
afterEach(() => {
  unfenceRoot(a);
  rmSync(base, { recursive: true, force: true });
});

it("a worktree can read and write its own files but not a sibling worktree, the runtime folder or the pack secrets", () => {
  expect(readViolation(a, "own.ts")).toBeUndefined();
  expect(fenceViolation(a, "own.ts")).toBeUndefined();
  for (const p of [join(b, "other.ts"), "../feat-b/other.ts", join(runtime, "wolfd.js"), join(pack, ".env"), join(pack, "keys", "k")]) {
    expect(readViolation(a, p), `read ${p}`).toMatch(/^Refused: .*off-limits/);
    expect(fenceViolation(a, p), `write ${p}`).toMatch(/^Refused:/);
  }
  expect(bashViolation(a, `cat ${join(b, "other.ts")}`)).toMatch(/^Refused:/);
  expect(bashViolation(a, `ls ${runtime}`)).toMatch(/^Refused:/);
  expect(bashViolation(a, `cat ${join(pack, ".env")}`)).toMatch(/^Refused:/);
  expect(bashViolation(a, `ls ${join(pack, "keys")}`)).toMatch(/^Refused:/);
  // the rest of the pack dir stays readable
  expect(readViolation(a, join(pack, "config.yaml"))).toBeUndefined();
  expect(bashViolation(a, `cat ${join(pack, "config.yaml")}`)).toBeUndefined();
  expect(bashViolation(a, "cat own.ts")).toBeUndefined();
});

it("never refuses a worktree's own files, even when an off-limits entry is an ancestor of its root", () => {
  const outer = join(base, "runtime-like");
  const nested = join(outer, "wt");
  const other = join(outer, "wt-other");
  for (const d of [nested, other]) mkdirSync(d, { recursive: true });
  writeFileSync(join(nested, "mine.ts"), "m");
  writeFileSync(join(other, "theirs.ts"), "t");
  fenceRoot(nested, [outer, other]);
  try {
    expect(readViolation(nested, "mine.ts")).toBeUndefined();
    expect(readViolation(nested, join(nested, "mine.ts"))).toBeUndefined();
    expect(readViolation(nested, join(other, "theirs.ts"))).toMatch(/^Refused:/);
    expect(readViolation(nested, join(outer, "x"))).toMatch(/^Refused:/);
  } finally {
    unfenceRoot(nested);
  }
});

const fakeTool = (name: string) =>
  fenceReadTool({ name, execute: () => "ran" } as never) as unknown as { execute: (args: object, api: object, ctx: unknown) => unknown };

it("a recursive grep or find started above an off-limits entry is refused; listing or reading the folder itself is not", () => {
  const api = { env: { cwd: a } };
  for (const tool of ["grep", "find"]) {
    for (const p of ["..", join(base, "workspaces"), pack, join(base, "workspaces", "*", "src")]) {
      expect(() => fakeTool(tool).execute({ path: p, pattern: "x" }, api, {}), `${tool} ${p}`).toThrow(/^Refused:/);
    }
    expect(fakeTool(tool).execute({ path: ".", pattern: "x" }, api, {})).toBe("ran");
    expect(fakeTool(tool).execute({ pattern: "x" }, api, {})).toBe("ran");
  }
  expect(fakeTool("ls").execute({ path: ".." }, api, {})).toBe("ran");
});

it("compares paths case-insensitively when the fence is created for a case-folding platform", () => {
  // (an entry that does not exist yet keeps its spelling, so only the comparison can match it)
  const ghost = join(base, "Ghost-Runtime");
  const lower = join(base, "ghost-runtime", "x.js");
  fenceRoot(a, [ghost], { caseFold: true });
  expect(readViolation(a, lower)).toMatch(/^Refused:/);
  expect(bashViolation(a, `cat ${lower}`)).toMatch(/^Refused:/);
  fenceRoot(a, [ghost], { caseFold: false });
  expect(readViolation(a, lower)).toBeUndefined();
  expect(bashViolation(a, `cat ${lower}`)).toBeUndefined();
});

it("bash refuses a path that reaches an off-limits entry through a symlink", () => {
  symlinkSync(b, join(a, "link"));
  expect(bashViolation(a, `cat ${join(a, "link", "other.ts")}`)).toMatch(/^Refused:/);
});

it("bash refuses a sibling whose name starts with the worktree's own name, and relative or symlinked paths into a sibling", () => {
  const sib = join(base, "workspaces", "feat-a-2");
  mkdirSync(sib, { recursive: true });
  writeFileSync(join(sib, "x"), "s");
  fenceRoot(a, [b, sib]);
  expect(bashViolation(a, `cat ${join(sib, "x")}`)).toMatch(/^Refused:/);
  expect(bashViolation(a, `cat ${join(a, "own.ts")}`)).toBeUndefined();
  expect(bashViolation(a, `cat "${join(a, "own.ts")}"`)).toBeUndefined();
  expect(bashViolation(a, "cat ../feat-b/other.ts")).toMatch(/^Refused:/);
  expect(bashViolation(a, "echo $(cat ../feat-b/other.ts)")).toMatch(/^Refused:/);
  symlinkSync(b, join(a, "link2"));
  expect(bashViolation(a, "cat link2/other.ts")).toMatch(/^Refused:/);
  expect(bashViolation(a, "cat src/own.ts ./own.ts")).toBeUndefined();
});
