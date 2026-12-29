import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkImports, PACKAGE_LAYERS, scanImports } from "./check-imports.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "check-imports-"));
  dirs.push(root);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}
const layers = [["low"], ["mid", "mid2"], ["high"]];
const run = (files: Record<string, string>) => checkImports(repo(files), layers) as { from: string; to: string; file: string }[];

describe("check-imports", () => {
  it("accepts imports that point down", () => {
    expect(run({ "packages/high/src/a.ts": `import { x } from "@wolfpack/low";\nimport "@wolfpack/mid/sub";\n` })).toEqual([]);
  });
  it("reports an import that points up, with the file", () => {
    expect(run({ "packages/low/src/a.ts": `import { x } from "@wolfpack/high";\n` })).toEqual([{ from: "low", to: "high", file: "packages/low/src/a.ts" }]);
  });
  it("reports an import between packages of the same layer", () => {
    expect(run({ "packages/mid/src/a.ts": `export * from "@wolfpack/mid2";\n` })).toEqual([{ from: "mid", to: "mid2", file: "packages/mid/src/a.ts" }]);
  });
  it("reports a dynamic import() and a require() that point up", () => {
    expect(run({ "packages/low/src/a.ts": `const m = await import("@wolfpack/high");\nconst n = require ("@wolfpack/mid");\n` }).map((v) => v.to)).toEqual([
      "high",
      "mid",
    ]);
  });
  it("puts the daemons in one peer tier, so neither may import the other", () => {
    const peers = PACKAGE_LAYERS.find((g: string[]) => g.includes("hubd"));
    expect(peers).toEqual(expect.arrayContaining(["hubd", "wolfd", "workerd"]));
  });
  it("reads declaration files and __fixtures__ folders too", () => {
    const found = run({ "packages/low/src/a.d.ts": `export * from "@wolfpack/high";\n`, "packages/low/src/__fixtures__/b.ts": `import "@wolfpack/high";\n` });
    expect(found.map((v) => v.file).sort()).toEqual(["packages/low/src/__fixtures__/b.ts", "packages/low/src/a.d.ts"]);
  });
  it("ignores unlisted packages", () => {
    expect(run({ "packages/low/src/b.ts": `import "@wolfpack/other";\n` })).toEqual([]);
  });
  it("lets tests and testing/ helpers import a devDependency, reported as test-only", () => {
    const root = repo({
      "packages/low/package.json": JSON.stringify({ devDependencies: { "@wolfpack/high": "*" } }),
      "packages/low/src/a.test.ts": `import "@wolfpack/high";\n`,
      "packages/low/src/testing/rig.ts": `import { h } from "@wolfpack/high";\n`,
      "packages/low/src/testing/other.ts": `import { m } from "@wolfpack/mid";\n`,
    });
    const { violations, testOnly } = scanImports(root, layers);
    expect(testOnly.map((x: { file: string }) => x.file).sort()).toEqual(["packages/low/src/a.test.ts", "packages/low/src/testing/rig.ts"]);
    expect(violations).toEqual([{ from: "low", to: "mid", file: "packages/low/src/testing/other.ts" }]);
  });
});
