import { describe, expect, it } from "vitest";
import { checkRules, type Evidence } from "./rules.js";

type Files = Record<string, string>;

/** git, as far as the rules ask it: the changed files of two trees and their contents. */
function check(base: Files, fixed: Files, evidence: Evidence = { timedOut: false }) {
  const paths = [...new Set([...Object.keys(base), ...Object.keys(fixed)])].filter((p) => base[p] !== fixed[p]);
  const git = (args: string[]): string => {
    if (args[2] === "diff-tree") return paths.map((p) => `${!(p in base) ? "A" : !(p in fixed) ? "D" : "M"}\0${p}\0`).join("");
    const [rev, path] = args[3]!.split(":") as [string, string];
    return (rev === "base" ? base : fixed)[path]!;
  };
  return checkRules(git, "/w", "base", "tree", evidence);
}

const TEST = `import { expect, it, vi } from "vitest";
import { start } from "./app.js";

it("starts", async () => {
  const app = start();
  await new Promise((r) => setTimeout(r, 10));
  expect(app.state).toBe("up");
}, 5000);

it.each([1, 2])("counts %i", (n) => {
  expect(n).toBeGreaterThan(0);
});
`;
const edit = (from: string, to: string): string => {
  expect(TEST).toContain(from);
  return TEST.replace(from, to);
};
const rejects = (fixed: string, evidence?: Evidence): string[] => check({ "a.test.ts": TEST }, { "a.test.ts": fixed }, evidence).violations;

describe("checkRules", () => {
  it("passes a legitimate fix: waiting for the assertion, one more assertion, reformatting", () => {
    const fixed = edit(
      '  expect(app.state).toBe("up");\n',
      "  // wait for it\n  await vi.waitFor(() =>\n    expect(app.state)\n      .toBe('up'),\n  );\n  expect(app.errors).toEqual([]);\n",
    );
    expect(check({ "a.test.ts": TEST, "notes.md": "a" }, { "a.test.ts": fixed, "notes.md": "b" })).toEqual({
      violations: [],
      changed: ["a.test.ts", "notes.md"],
      unchecked: ["notes.md"],
    });
  });

  it("rejects a removed, changed or conditional assertion", () => {
    const line = 'expect(app.state).toBe("up");';
    for (const to of ["", 'expect(app.state).not.toBe("down");', `if (app) ${line}`, `try { ${line} } catch {}`])
      expect(rejects(edit(line, to))).toEqual([expect.stringMatching(/a\.test\.ts: assertion removed or changed in starts: expect\(app\.state\)/)]);
    const awaited = { "a.test.ts": 'it("x", async () => { await expect(p()).rejects.toThrow(); });' };
    const dropped = { "a.test.ts": 'it("x", async () => { expect(p()).rejects.toThrow(); });' };
    expect(check(awaited, dropped).violations).toHaveLength(1);
    expect(check(dropped, awaited).violations).toEqual([]);
  });

  it("rejects a deleted test, a dropped table row, a deleted test file and an early return", () => {
    expect(rejects(edit('it("starts"', 'it("boots"'))).toContainEqual(expect.stringContaining("test deleted"));
    expect(rejects(edit("[1, 2]", "[1]"))).toEqual([expect.stringContaining("table changed")]);
    expect(check({ "a.test.ts": TEST }, {}).violations).toEqual(["a.test.ts: test file deleted"]);
    expect(rejects(edit("const app = start();", "const app = start();\n  if (!app) return;"))).toEqual([expect.stringContaining("early return")]);
  });

  it("rejects an added skip or retry", () => {
    for (const to of ['it.skip("starts"', 'it.skipIf(true)("starts"'])
      expect(rejects(edit('it("starts"', to))).toEqual([expect.stringContaining("skip or retry")]);
    expect(rejects(edit("}, 5000);", "}, { retry: 2, timeout: 5000 });"))).toContainEqual(expect.stringContaining("retry: 2"));
    expect(rejects(edit("async () => {", "async (ctx) => {\n  ctx.skip();"))).toEqual([expect.stringContaining("ctx.skip")]);
  });

  it("rejects a new sleep and a new environment read, but not a sleep moved to a helper file", () => {
    expect(rejects(edit("expect(app.state)", "await sleep(500);\n  expect(app.state)"))).toEqual([expect.stringContaining("sleep added")]);
    const env = check({ "app.ts": "export const n = 1;" }, { "app.ts": "export const n = process.env.CI ? 2 : 1;" });
    expect(env.violations).toEqual([expect.stringMatching(/app\.ts: environment check added.*process\.env\.CI/)]);
    const moved = check(
      { "a.ts": "export const wait = () => new Promise((r) => setTimeout(r, 10));", "b.ts": "" },
      { "a.ts": "", "b.ts": "export const wait = () => new Promise((r) => setTimeout(r, 10));" },
    );
    expect(moved.violations).toEqual([]);
  });

  it("rejects a raised timeout unless there is evidence and a timeout was seen", () => {
    const fixed = edit("}, 5000);", "}, 9000);");
    const rejected = [expect.stringContaining("timeout raised")];
    expect(rejects(fixed)).toEqual(rejected);
    expect(rejects(fixed, { text: "CI timed out", timedOut: false })).toEqual(rejected);
    expect(rejects(fixed, { timedOut: true })).toEqual(rejected);
    expect(rejects(fixed, { text: "CI timed out at 5 s", timedOut: true })).toEqual([]);
    expect(rejects(edit("}, 5000);", "}, 4000);"))).toEqual([]);
    expect(rejects(edit('expect(app.state).toBe("up");', 'await vi.waitFor(() => expect(app.state).toBe("up"), { timeout: 9000 });'))).toEqual(rejected);
  });

  it("rejects changed test configuration and package scripts, not other package.json edits", () => {
    for (const file of ["vitest.config.ts", ".github/workflows/ci.yml", "turbo.json", "packages/devtools/src/ci/flake/rules.ts"])
      expect(check({ [file]: "a" }, { [file]: "b" }).violations).toEqual([expect.stringContaining(file)]);
    const manifest = (test: string, version: string) => ({ "package.json": JSON.stringify({ version, scripts: { test } }) });
    expect(check(manifest("vitest", "1"), manifest("true", "1")).violations).toHaveLength(1);
    expect(check(manifest("vitest", "1"), manifest("vitest", "2")).violations).toEqual([]);
  });
});
