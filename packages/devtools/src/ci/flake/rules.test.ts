import { describe, expect, it } from "vitest";
import { checkRules, type Evidence } from "./rules.js";

type Files = Record<string, string>;

/** git, as far as the rules ask it: the changed files of two trees and their contents. */
function check(base: Files, fixed: Files, evidence: Evidence = { timedOut: false, file: "a.test.ts", name: "starts" }) {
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
const rejects = (fixed: string, evidence: Evidence = { timedOut: false, file: "a.test.ts", name: "starts" }): string[] =>
  check({ "a.test.ts": TEST }, { "a.test.ts": fixed }, evidence).violations;

describe("checkRules", () => {
  it("passes a legitimate fix: waiting for the assertion, one more assertion, reformatting", () => {
    const fixed = edit(
      '  expect(app.state).toBe("up");\n',
      "  // wait for it\n  await vi.waitFor(() =>\n    expect(app.state)\n      .toBe('up'),\n  );\n  expect(app.errors).toEqual([]);\n",
    );
    expect(check({ "a.test.ts": TEST, "notes.md": "a" }, { "a.test.ts": fixed, "notes.md": "b" })).toEqual({
      violations: [],
      flags: [],
      changed: ["a.test.ts", "notes.md"],
      unchecked: ["notes.md"],
    });
  });

  it("rejects a removed, changed or conditional assertion", () => {
    const line = 'expect(app.state).toBe("up");';
    for (const to of ["", `if (app) ${line}`, `try { ${line} } catch {}`])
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

  it("rejects a new environment read, and passes a sleep moved to a helper file", () => {
    const env = check({ "app.ts": "export const n = 1;" }, { "app.ts": "export const n = process.env.CI ? 2 : 1;" });
    expect(env.violations).toEqual([expect.stringMatching(/app\.ts: environment check added.*process\.env\.CI/)]);
    const moved = check(
      { "a.ts": "export const wait = () => new Promise((r) => setTimeout(r, 10));", "b.ts": "" },
      { "a.ts": "", "b.ts": "export const wait = () => new Promise((r) => setTimeout(r, 10));" },
    );
    expect(moved).toMatchObject({ violations: [], flags: [] });
  });

  it("rejects a raised timeout unless there is evidence and a timeout was seen", () => {
    const target = { file: "a.test.ts", name: "starts" };
    const fixed = edit("}, 5000);", "}, 9000);");
    const rejected = [expect.stringContaining("timeout raised")];
    expect(rejects(fixed)).toEqual(rejected);
    expect(rejects(fixed, { ...target, text: "CI timed out", timedOut: false })).toEqual(rejected);
    expect(rejects(fixed, { ...target, timedOut: true })).toEqual(rejected);
    const accepted = check({ "a.test.ts": TEST }, { "a.test.ts": fixed }, { ...target, text: "CI timed out at 5 s", timedOut: true });
    expect(accepted).toMatchObject({ violations: [], flags: ["a.test.ts: timeout raised in starts: 9000 (evidence: CI timed out at 5 s)"] });
    expect(rejects(edit("}, 5000);", "}, 4000);"))).toEqual([]);
    // A new waitFor sets its own limit; raising the one an existing wait has does not pass.
    const waiting = (ms: number) => ({ "a.test.ts": `it("starts", async () => { await vi.waitFor(() => expect(up()).toBe(1), { timeout: ${ms} }); });` });
    expect(check(waiting(1000), waiting(9000), { ...target, timedOut: false }).violations).toEqual(rejected);
  });

  it("lets a wait set its own limit only when it is new and its owner lost none", () => {
    const file = (...waits: [string, number][]) => ({
      "a.test.ts": `it("starts", async () => { ${waits.map(([c, ms]) => `await vi.waitFor(() => expect(${c}).toBe(1), { timeout: ${ms} });`).join(" ")} });`,
    });
    const run = (base: [string, number][], fixed: [string, number][]) => check(file(...base), file(...fixed));
    const rejected = [expect.stringContaining("timeout raised")];
    expect(run([["up()", 1000]], [["app.up()", 100000]]).violations).toEqual(rejected);
    expect(
      run(
        [["up()", 1000]],
        [
          ["up()", 1000],
          ["ready()", 5000],
        ],
      ),
    ).toMatchObject({ violations: [], flags: [] });
  });

  it.each<[string, string, string]>([
    ["a raise hidden by an identical wait", "await vi.waitFor(up, { timeout: 1000 });", "await vi.waitFor(up, { timeout: 100000 }); await vi.waitFor(up);"],
    [
      "a raise on a rewritten wait beside a dummy one",
      "await vi.waitFor(up, { timeout: 1000 });",
      "await vi.waitFor(ready, { timeout: 100000 }); await vi.waitFor(() => 1);",
    ],
    [
      "two waits trading limits",
      "await vi.waitFor(up, { timeout: 5000 }); await vi.waitFor(ready, { timeout: 1000 });",
      "await vi.waitFor(up, { timeout: 1000 }); await vi.waitFor(ready, { timeout: 5000 });",
    ],
    ["a limit on an added wait where another was rewritten", "await vi.waitFor(up);", "await vi.waitFor(ready); await vi.waitFor(more, { timeout: 100 });"],
  ])("rejects %s", (_, base, fixed) => {
    const test = (code: string) => ({ "a.test.ts": `it("starts", async () => { ${code} });` });
    expect(check(test(base), test(fixed)).violations).toEqual([expect.stringContaining("timeout raised")]);
  });

  it("flags a new variable that shadows one of an enclosing scope in a test file", () => {
    const test = (inner: string) => ({ "a.test.ts": `const want = load();\nit("starts", async () => { ${inner}expect(app()).toBe(want); });` });
    expect(check(test(""), test("const want = app(); "))).toMatchObject({ violations: [], flags: [expect.stringContaining("shadows")] });
    expect(check(test("const want = app(); "), test("const want = app(); const other = 1 + up(); ")).flags).toEqual([]);
  });

  it("rejects changed test configuration and package scripts, not other package.json edits", () => {
    for (const file of ["vitest.config.ts", ".github/workflows/ci.yml", "turbo.json", "packages/devtools/src/ci/flake/rules.ts"])
      expect(check({ [file]: "a" }, { [file]: "b" }).violations).toEqual([expect.stringContaining(file)]);
    const manifest = (test: string, version: string) => ({ "package.json": JSON.stringify({ version, scripts: { test } }) });
    expect(check(manifest("vitest", "1"), manifest("true", "1")).violations).toHaveLength(1);
    expect(check(manifest("vitest", "1"), manifest("vitest", "2")).violations).toEqual([]);
  });

  const BASE = `import { expect, it, test } from "vitest";
const T = 1000;
const ROWS = [1, 2];
const t2 = test.extend({});
function checkAll(v: number) {
  expect(v).toBe(1);
}
const verify = async () => expect(await load()).toBe(1);

describe("s", () => {
  it("a", async () => {
    expect(load()).toBe(1);
    checkAll(load());
    await verify();
  }, T);
  t2("b", () => expect(ROWS).toHaveLength(2));
});
`;
  const change = (from: string, to: string): string => {
    expect(BASE).toContain(from);
    return BASE.replace(from, to);
  };
  const one = "    expect(load()).toBe(1);\n";

  it.each<[string, string, string, string]>([
    ["an assertion in a never-called function", one, "function no() { expect(load()).toBe(1); }\n", "assertion removed"],
    ["an assertion in a never-called arrow", one, "const no = () => expect(load()).toBe(1);\n", "assertion removed"],
    ["an assertion in an event callback", one, 'bus.on("x", () => expect(load()).toBe(1));\n', "assertion removed"],
    ["an un-awaited waitFor", one, "vi.waitFor(() => expect(load()).toBe(1));\n", "assertion removed"],
    ["a swallowed waitFor", one, "await vi.waitFor(() => expect(load()).toBe(1)).catch(() => {});\n", "assertion removed"],
    ["a suite behind a condition", 'describe("s"', 'if (process.platform === "linux") describe("s"', "made conditional"],
    ["a test behind a condition", 't2("b"', 'if (0) t2("b"', "made conditional"],
    [
      "a test in a never-called function",
      '  t2("b", () => expect(ROWS).toHaveLength(2));',
      '  function no() { t2("b", () => expect(ROWS).toHaveLength(2)); }',
      "made conditional",
    ],
    ["a skip through test.extend", 't2("b"', 't2.skip("b"', "skip or retry"],
    ["a deleted extended test", '  t2("b", () => expect(ROWS).toHaveLength(2));\n', "", "test deleted"],
    ["options in a variable", "}, T);", '}, T);\n  const o = { retry: 3 };\n  it("c", o, () => {});', "options"],
    ["spread options on a suite", 'describe("s", () => {', 'describe("s", { ...base }, () => {', "options"],
    ["a removed helper call", "    checkAll(load());\n", "", "assertion removed"],
    ["a dropped helper await", "await verify()", "verify()", "assertion removed"],
    ["a wrapped helper call", "checkAll(load());", "try { checkAll(load()); } catch {}", "assertion removed"],
    ["a dropped row of a table variable", "[1, 2];", "[1];", "literal"],
    ["a raised timeout constant", "T = 1000", "T = 100000", "literal"],
    ["an assertion replaced by one without a matcher", one, "expect(load());\n", "assertion removed"],
    ["an assertion replaced by an expected count", one, "expect.assertions(0);\n", "assertion removed"],
    ["an assertion replaced by an unheard async one", one, "expect(load()).resolves.toBe(1);\n", "assertion removed"],
    ["an assertion replaced by one behind a condition", one, "if (up) expect(load()).toBe(2);\n", "assertion removed"],
    ["a condition around an assertion, hidden by a new one", one, "if (up) expect(load()).toBe(1);\nexpect(1).toBe(1);\n", "assertion removed"],
    ["a changed assertion moved behind a condition, hidden by a new one", one, "if (up) expect(load()).toBe(2);\nexpect(1).toBe(1);\n", "assertion removed"],
    [
      "an assertion moved to an uncalled helper, hidden by a new one",
      `${one}    checkAll(load());\n    await verify();\n  }, T);\n`,
      "expect(1).toBe(1);\ncheckAll(load());\nawait verify();\n}, T);\nfunction no() { expect(load()).toBe(1); }\n",
      "assertion removed",
    ],
  ])("rejects %s", (_, from, to, why) => {
    expect(rejects2(change(from, to))).toContainEqual(expect.stringContaining(why));
  });

  const rejects2 = (fixed: string): string[] => check({ "a.test.ts": BASE }, { "a.test.ts": fixed }).violations;

  it.each<[string, Files, Files]>([
    ["an assertion moved into try/finally", { "a.test.ts": BASE }, { "a.test.ts": change(one, "try { expect(load()).toBe(1); } finally { close(); }\n") }],
    ["a timeout on a new waitFor", { "a.test.ts": BASE }, { "a.test.ts": change(one, "await vi.waitFor(() => expect(load()).toBe(1), { timeout: 5000 });\n") }],
    ["process.env spread into a child", { "a.ts": "spawn(c);" }, { "a.ts": "spawn(c, { env: { ...process.env, TMPDIR: d } });" }],
    ["an env write in a fixture", { "__fixtures__/w.ts": "" }, { "__fixtures__/w.ts": "process.env.HOME = dir;" }],
    ["a changed variable that is not literal", { "a.test.ts": "const a = make(1); const seen: string[] = [];" }, { "a.test.ts": "const a = make(2);" }],
  ])("accepts %s", (_, base, fixed) => {
    expect(check(base, fixed).violations).toEqual([]);
  });

  it.each<[string, string, string, string]>([
    ["a sleep", one, `await scheduler.wait(500);\n${one}`, "sleep added in s > a: scheduler.wait(500)"],
    [
      "a changed matcher",
      one,
      "expect(load()).toBeDefined();\n",
      "assertion removed or changed in s > a: expect(load()).toBe(1) -> expect(load()).toBeDefined()",
    ],
    ["a changed expected value", one, "expect(load()).toBe(2);\n", "expect(load()).toBe(1) -> expect(load()).toBe(2)"],
    ["a loosened asymmetric matcher", one, "expect(load()).toEqual(expect.any(Number));\n", "-> expect(load()).toEqual(expect.any(Number))"],
    ["a change to an awaited waitFor", one, "await vi.waitFor(() => expect(load()).toBe(2));\n", "-> expect(load()).toBe(2)"],
  ])("flags %s, without rejecting it", (_, from, to, flag) => {
    const { violations, flags } = check({ "a.test.ts": BASE }, { "a.test.ts": change(from, to) });
    expect({ violations, flags }).toEqual({ violations: [], flags: [expect.stringContaining(flag)] });
  });

  it("counts destructured env reads and vite config", () => {
    for (const fixed of ["if (env.VITEST) skip();", "const { VITEST } = env;"])
      expect(check({ "a.ts": "" }, { "a.ts": fixed }).violations).toEqual([expect.stringContaining("environment check")]);
    expect(check({ "a/vite.config.ts": "a" }, { "a/vite.config.ts": "b" }).violations).toHaveLength(1);
  });

  it("allows an evidenced raise only on the target test and the hooks of its file", () => {
    const file = (a: number, b: number, hook: number) => `beforeAll(f, ${hook});\nit("a", f, ${a});\nit("b", f, ${b});\n`;
    const evidence = { text: "timed out", timedOut: true, file: "a.test.ts", name: "a" };
    const raise = (path: string, a: number, b: number, hook: number) => check({ [path]: file(1, 1, 1) }, { [path]: file(a, b, hook) }, evidence).violations;
    expect(raise("a.test.ts", 2, 1, 2)).toEqual([]);
    expect(raise("a.test.ts", 1, 2, 1)).toHaveLength(1);
    expect(raise("other.test.ts", 2, 1, 2)).toHaveLength(2);
  });
});
