import { execFileSync, spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("default-project process guard", () => {
  it("lets read-only git run", () => {
    const out = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf-8" }).trim();
    expect(out.length).toBeGreaterThan(0);
  });

  it("blocks writing git, other programs and async spawn", () => {
    expect(() => execFileSync("git", ["commit"])).toThrow(/may not start processes/);
    expect(() => execFileSync("git", ["-C", "/tmp", "status"])).toThrow(/may not start processes/);
    expect(() => execFileSync("git", ["diff", "--output=/tmp/x.patch"])).toThrow(/may not start processes/);
    expect(() => execFileSync("node", ["-v"])).toThrow(/may not start processes/);
    expect(() => spawn("git", ["status"])).toThrow(/may not start processes/);
  });
});
