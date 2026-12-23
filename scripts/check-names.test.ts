import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkNames } from "./check-names.mjs";

describe("check-names", () => {
  it("flags non-kebab segments and passes the exempt names", () => {
    const bad = checkNames([
      "packages/a/src/fooBar.ts",
      "packages/a/Some_Dir/x.ts",
      "packages/a/src/foo-bar.test.ts",
      "README.md",
      "deploy/Dockerfile.base",
      "deploy/wolfd@.service",
      "licenses/Foo.MIT.txt",
      "packages/a/src/__fixtures__/Weird_Name.json",
      ".github/workflows/CI.yml",
      "apps/desktop/electron/tray/trayTemplate@2x.png",
    ]);
    expect(bad.map((b: { file: string }) => b.file)).toEqual(["packages/a/src/fooBar.ts", "packages/a/Some_Dir/x.ts"]);
  });
});
