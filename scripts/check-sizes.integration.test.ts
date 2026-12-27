import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkSizes } from "./check-sizes.mjs";

const root = mkdtempSync(join(tmpdir(), "check-sizes-git-"));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("skips what git ignores, but counts tracked files in an ignored folder and new files not yet added", () => {
  const write = (path: string, lines: number): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), "x\n".repeat(lines));
  };
  write("apps/c/out/big.js", 1001);
  write("apps/c/src/new.ts", 1001);
  for (let i = 0; i < 26; i++) {
    write(`apps/c/out/chunks/f${i}.js`, 1);
    write(`packages/a/out/f${i}.ts`, 1);
  }
  writeFileSync(join(root, ".gitignore"), "out/\n");
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-f", "packages"], { cwd: root });

  const r = checkSizes(root);
  expect(r.errors).toEqual([{ file: "apps/c/src/new.ts", lines: 1001 }]);
  expect(r.folders).toEqual([{ dir: "packages/a/out", files: 26 }]);
});

it("counts every file of a copy that sits in an ignored folder of another git repo", () => {
  const copy = join(root, "ignored/copy");
  mkdirSync(join(copy, "packages/a/src"), { recursive: true });
  writeFileSync(join(copy, "packages/a/src/big.ts"), "x\n".repeat(1001));
  writeFileSync(join(root, ".gitignore"), "ignored/\n");
  execFileSync("git", ["init", "-q"], { cwd: root });

  expect(checkSizes(copy).errors).toEqual([{ file: "packages/a/src/big.ts", lines: 1001 }]);
});
