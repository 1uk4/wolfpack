import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkSizes } from "./check-sizes.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "check-sizes-"));
  dirs.push(root);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}
const body = (n: number) => "x\n".repeat(n);

describe("check-sizes", () => {
  it("fails files over 1000 lines, warns over 500, and ignores test files", () => {
    const r = checkSizes(
      repo({
        "packages/a/src/big.ts": body(1001),
        "packages/a/src/mid.ts": body(501),
        "packages/a/src/ok.ts": body(1000 - 500),
        "packages/a/src/big.test.ts": body(2000),
      }),
    );
    expect(r.errors).toEqual([{ file: "packages/a/src/big.ts", lines: 1001 }]);
    expect(r.warnings).toEqual([{ file: "packages/a/src/mid.ts", lines: 501 }]);
  });
  it("lists a folder with more than 25 source files and does not count tests", () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 26; i++) files[`packages/a/src/f${i}.ts`] = "x\n";
    for (let i = 0; i < 10; i++) files[`packages/b/src/f${i}.ts`] = "x\n";
    for (let i = 0; i < 30; i++) files[`packages/b/src/f${i}.test.ts`] = "x\n";
    expect(checkSizes(repo(files)).folders).toEqual([{ dir: "packages/a/src", files: 26 }]);
  });
  it("covers apps/ and scripts/, and lets a baselined file stay but not grow", () => {
    const root = repo({ "apps/c/src/a.ts": body(1001), "scripts/b.mjs": body(1001), "packages/p/src/old.ts": body(1100) });
    const r = checkSizes(root, { files: { "packages/p/src/old.ts": { lines: 1100, reason: "x" } } });
    expect(r.errors.map((e: { file: string }) => e.file).sort()).toEqual(["apps/c/src/a.ts", "scripts/b.mjs"]);
    expect(checkSizes(root, { files: { "packages/p/src/old.ts": { lines: 1050, reason: "x" } } }).errors).toHaveLength(3);
  });
});
