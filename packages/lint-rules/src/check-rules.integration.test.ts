// The parts of check:rules that run Oxlint itself.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { coverageProblems, runExamples } from "./check-rules.mjs";
// @ts-expect-error plain .mjs
import plugin from "./index.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const oxlint = join(dirname(createRequire(import.meta.url).resolve("oxlint/package.json")), "bin/oxlint");
const SOURCE = ["packages/a/src/x.ts", "packages/a/src/y.ts"];

/** Coverage problems of a two-file repo whose lint setup the arguments change. */
function coverage({ cfg = {}, args = "", files = {} }: Record<string, any> = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), "check-rules-"));
  dirs.push(root);
  const config = {
    jsPlugins: [fileURLToPath(new URL("./index.mjs", import.meta.url))],
    rules: { "wp/boundaries": "error" },
    ...cfg,
  };
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ scripts: { lint: `node "${oxlint}" ${args}` } }),
    "pnpm-workspace.yaml": "",
    ".oxlintrc.json": JSON.stringify(config),
    ...Object.fromEntries(SOURCE.map((f) => [f, "export const x = 1;\n"])),
    ...files,
  };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  // Only the rule the config above sets: any other rule whose scope covers these files would be reported as missing.
  return coverageProblems(root, { boundaries: plugin.rules.boundaries }, SOURCE);
}

const uncovered = [expect.stringMatching(/wp\/boundaries.*packages\/a\/src\/y\.ts/)];
const override = (level: string) => ({ overrides: [{ files: ["**/y.ts"], rules: { "wp/boundaries": level } }] });

describe("check:rules with Oxlint", () => {
  it("accepts a lint script that runs every wp rule as an error on every file in scope", () => {
    expect(coverage()).toEqual([]);
  });
  it("reports a file the lint script skips or does not fail on, however that was arranged", () => {
    expect(coverage({ cfg: { ignorePatterns: ["**/y.ts"] } })).toEqual(uncovered);
    expect(coverage({ files: { "packages/a/.gitignore": "y.ts\n" } })).toEqual(uncovered);
    expect(coverage({ cfg: override("off") })).toEqual(uncovered);
    expect(coverage({ cfg: override("warn") })).toEqual(uncovered);
    expect(coverage({ files: { "packages/a/.oxlintrc.json": "{}" } })).toEqual([expect.stringContaining("2 file(s)")]);
    expect(coverage({ args: "--ignore-pattern=y.ts" })).toEqual(uncovered);
  });
  it("reports a good example that is flagged and a bad example that is not", () => {
    const file = "packages/a/src/x.ts";
    const examples = {
      good: [{ file, code: 'import "@wolfpack/client/mock";\n' }],
      bad: [{ file, code: 'import "zod";\n' }],
    };
    expect(runExamples({ boundaries: { entries: [{ id: "client-mock", examples }] } })).toEqual([
      expect.stringMatching(/good example.*is reported/),
      expect.stringMatching(/bad example.*is not reported/),
    ]);
  });
  it("reports a bad example that is flagged more than once", () => {
    const examples = { bad: [{ file: "packages/a/src/x.ts", code: 'import "@wolfpack/client/mock";\nimport "@wolfpack/client/mock";\n' }] };
    expect(runExamples({ boundaries: { entries: [{ id: "client-mock", examples }] } })).toEqual([expect.stringMatching(/bad example.*is reported 2 times/)]);
  });
});
