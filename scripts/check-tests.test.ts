import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkTests } from "./check-tests.mjs";

describe("check-tests", () => {
  it("flags tests/, test/, __tests__/ and fixtures/ dirs but allows __fixtures__", () => {
    expect(
      checkTests([
        "packages/a/tests/x.test.ts",
        "packages/a/test/y.ts",
        "packages/a/src/__tests__/z.ts",
        "apps/b/fixtures/f.json",
        "packages/a/src/x.test.ts",
        "packages/a/src/__fixtures__/f.json",
        "packages/a/src/testing/helper.ts",
      ]),
    ).toEqual(["packages/a/tests/x.test.ts", "packages/a/test/y.ts", "packages/a/src/__tests__/z.ts", "apps/b/fixtures/f.json"]);
  });
});
