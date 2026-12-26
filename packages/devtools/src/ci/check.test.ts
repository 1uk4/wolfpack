// wolfpack-test: no-cache
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planChecks } from "./check.js";

const ciYml = readFileSync(new URL("../../../../.github/workflows/ci.yml", import.meta.url), "utf8");

describe("ci check: what runs, read from ci.yml", () => {
  it("covers the repo's checks and typecheck jobs, with only the UI guard warn-only", () => {
    const checks = planChecks(ciYml);
    const commands = checks.map((c) => c.run.trim());
    expect(commands).toEqual(
      expect.arrayContaining(["pnpm check:knip", "pnpm check:sizes", "pnpm lint", "pnpm exec tsc --build", "pnpm typecheck:extensions"]),
    );
    expect(commands.join("\n")).not.toMatch(/mapfile|process\.env\.A|steps\./);
    expect(checks.filter((c) => c.warnOnly).map((c) => c.run)).toEqual(["pnpm --filter @wolfpack/console check:ui"]);
  });

  it("refuses a step it cannot reproduce, instead of running it wrongly or dropping it", () => {
    const yml = `jobs:\n  checks:\n    steps:\n      - name: only on linux\n        if: runner.os == 'Linux'\n        run: "true"\n  typecheck:\n    steps: []\n`;
    expect(() => planChecks(yml)).toThrow(/only on linux/);
  });
});
