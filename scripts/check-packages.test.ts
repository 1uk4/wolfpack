import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkPackages } from "./check-packages.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "check-packages-"));
  dirs.push(root);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}
const good = { name: "@wolfpack/a", license: "X", private: true, type: "module", engines: { node: ">=22" }, exports: "./i.js" };

describe("check-packages", () => {
  it("passes a complete package and an app without exports", () => {
    expect(
      checkPackages(
        repo({
          "packages/a/package.json": JSON.stringify(good),
          "packages/a/README.md": "#",
          "apps/b/package.json": JSON.stringify({ ...good, exports: undefined }),
          "apps/b/README.md": "#",
        }),
      ),
    ).toEqual([]);
  });
  it("flags a wrong name, missing license, exports and README", () => {
    const errs: string[] = checkPackages(repo({ "packages/a/package.json": JSON.stringify({ ...good, name: "a", license: undefined, exports: undefined }) }));
    expect(errs).toEqual([
      "packages/a: name must start with @wolfpack/",
      "packages/a: license field missing",
      "packages/a: exports missing",
      "packages/a: README.md missing",
    ]);
  });
});
