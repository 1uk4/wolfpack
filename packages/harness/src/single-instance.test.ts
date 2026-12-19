import { realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// engine and harness both import pi-durable, pi-ai and zod. If pnpm installs one peer variant per zod major,
// wolfd and the turn engine load two module instances of each (two registries, two class identities).
const root = join(import.meta.dirname, "..", "..");
const from = (pkg: string, dep: string) =>
  realpathSync(join(root, pkg, "node_modules", dep));

describe("engine and harness share one instance of the pi packages", () => {
  for (const dep of ["@earendil-works/pi-durable", "@earendil-works/pi-ai"]) {
    it(`${dep} links the same install from both`, () => {
      expect(from("engine", dep)).toBe(from("harness", dep));
    });
  }

  it("zod links the same install from both", () => {
    expect(from("engine", "zod")).toBe(from("harness", "zod"));
  });
});
