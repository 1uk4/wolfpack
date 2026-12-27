import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkLayout } from "./check-layout.mjs";

const read = (f: string) => (f === "scripts/big.mjs" ? "x\n".repeat(151) : "x\n");
describe("check-layout", () => {
  it("passes a conforming tree", () => {
    expect(
      checkLayout(
        [
          "README.md",
          ".github/a.yml",
          "apps/console/a.ts",
          "packages/a/b.ts",
          "scripts/stack.mjs",
          "docs/architecture/decisions/0001-a.md",
          "docs/architecture/decisions/0002-b.md",
        ],
        read,
      ),
    ).toEqual([]);
  });
  it("flags a stray top-level dir, a non-app in apps/, banned and oversize scripts, and bad decision numbers", () => {
    const errs: string[] = checkLayout(
      [
        "extensions/a/b.ts",
        "apps/tool/a.ts",
        "scripts/gen-x.mjs",
        "scripts/big.mjs",
        "docs/architecture/decisions/0001-a.md",
        "docs/architecture/decisions/0001-b.md",
        "docs/other/decisions/0003-c.md",
      ],
      read,
    );
    expect(errs.map((e) => e.split(":")[0].split(" is not")[0].split(": ")[0])).toEqual([
      'top-level dir "extensions"',
      "apps/tool",
      "scripts/gen-x.mjs",
      "scripts/big.mjs",
      "docs/architecture/decisions/0001-b.md",
      "docs/other/decisions/0003-c.md",
    ]);
    expect(errs).toHaveLength(6);
  });
});
