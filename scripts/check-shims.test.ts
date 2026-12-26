import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkShims } from "./check-shims.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "check-shims-"));
  dirs.push(root);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}
const pkg = JSON.stringify({ exports: { ".": "./dist/main.js" } });

describe("check-shims", () => {
  it("reports a file that only re-exports", () => {
    const root = repo({
      "packages/a/package.json": pkg,
      "packages/a/src/old.ts": `export * from "./new.js";\nexport { x } from "./y.js";\n`,
      "packages/a/src/new.ts": "export const z = 1;\n",
    });
    expect(checkShims(root)).toEqual(["packages/a/src/old.ts"]);
  });
  it("allows folder index barrels and files named in package.json exports", () => {
    const root = repo({
      "packages/a/package.json": pkg,
      "packages/a/src/main.ts": `export * from "./new.js";\n`,
      "packages/a/src/sub/index.ts": `export * from "./z.js";\n`,
      "packages/a/src/sub/z.ts": "export const z = 1;\n",
    });
    expect(checkShims(root)).toEqual([]);
  });
  it("ignores files that re-export and also define something, and test files", () => {
    const root = repo({
      "packages/a/package.json": pkg,
      "packages/a/src/mix.ts": `export * from "./n.js";\nexport const k = 1;\n`,
      "packages/a/src/t.test.ts": `export * from "./n.js";\n`,
    });
    expect(checkShims(root)).toEqual([]);
  });
});
