// wolfpack-test: no-cache
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planChecks } from "./check.js";

const ciYml = readFileSync(new URL("../../../../.github/workflows/ci.yml", import.meta.url), "utf8");

describe("ci check: what runs, read from ci.yml", () => {
  it("covers the repo's checks and typecheck jobs, with only the UI guard and the writing check warn-only", () => {
    const checks = planChecks(ciYml);
    const commands = checks.map((c) => c.run.trim());
    expect(commands).toEqual(
      expect.arrayContaining(["pnpm check:knip", "pnpm check:sizes", "pnpm lint", "pnpm exec tsc --build", "pnpm typecheck:extensions"]),
    );
    expect(commands.join("\n")).not.toMatch(/mapfile|process\.env\.A|steps\./);
    expect(checks.filter((c) => c.warnOnly).map((c) => c.run)).toEqual([
      "pnpm --filter @wolfpack/console check:ui",
      expect.stringContaining("scripts/check-writing.mjs"),
    ]);
  });

  it("refuses a step it cannot reproduce, instead of running it wrongly or dropping it", () => {
    const yml = `jobs:\n  checks:\n    steps:\n      - name: only on linux\n        if: runner.os == 'Linux'\n        run: "true"\n  typecheck:\n    steps: []\n`;
    expect(() => planChecks(yml)).toThrow(/only on linux/);
  });

  /** ci.yml text with these steps in the checks job; `job` adds keys to that job. */
  const yml = (steps: object[], job: object = {}): string => JSON.stringify({ jobs: { checks: { ...job, steps }, typecheck: { steps: [] } } });

  it("keeps a real check that runs under always()", () => {
    const checks = planChecks(yml([{ name: "late", if: "always() && env.ANY == 'true'", run: "pnpm late" }]));
    expect(checks.map((c) => c.run)).toEqual(["pnpm late"]);
  });

  it("counts an outcome the gate reads in its script, so the gated step still blocks", () => {
    const checks = planChecks(
      yml([
        { name: "lint", id: "lint", "continue-on-error": true, run: "pnpm lint" },
        { name: "gate", if: "always() && env.ANY == 'true'", run: 'test "${{ steps.lint.outcome }}" = success' },
      ]),
    );
    expect(checks.map((c) => [c.run, c.warnOnly])).toEqual([["pnpm lint", false]]);
  });

  it("refuses an affected-list script that does more than the known form", () => {
    const known = `mapfile -t P < <(node -p 'JSON.parse(process.env.A).tsProjects.join("\\n")')\nif [ \${#P[@]} -gt 0 ]; then pnpm exec tsc --build "\${P[@]}"; else echo "no TS projects affected"; fi\n`;
    expect(planChecks(yml([{ name: "tsc", run: known }])).map((c) => c.run)).toEqual(["pnpm exec tsc --build"]);
    expect(() => planChecks(yml([{ name: "tsc and more", run: `${known}pnpm check:more\n` }]))).toThrow(/tsc and more/);
  });

  it("refuses an action or a working directory it would otherwise ignore", () => {
    expect(() => planChecks(yml([{ uses: "someone/scan@v1" }]))).toThrow(/someone\/scan/);
    expect(() => planChecks(yml([], { defaults: { run: { "working-directory": "apps" } } }))).toThrow(/defaults/);
  });
});
