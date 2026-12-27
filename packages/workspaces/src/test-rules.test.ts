import { describe, expect, it } from "vitest";
import { parseWorkspaceFile } from "./workspace-file.js";

const base =
  "version: 1\nname: py\nadapter: { kind: git, config: {} }\nkinds: [{ name: task, role: unit }]\nstages: [{ name: open, phase: open }, { name: done, phase: done }, { name: gone, phase: closed }]\n";

describe("workspace.yaml tests block", () => {
  it("reads run and direct", () => {
    const f = parseWorkspaceFile(`${base}tests:\n  run: make test FILES=<files>\n  direct: [pytest, "python -m pytest"]\n`);
    expect(f.testRules).toEqual({ run: "make test FILES=<files>", direct: ["pytest", "python -m pytest"] });
    expect(f.testRuleWarnings).toEqual([]);
  });

  it("has no rules when the block is absent", () => {
    const f = parseWorkspaceFile(base);
    expect(f.testRules).toBeUndefined();
    expect(f.testRuleWarnings).toEqual([]);
  });

  it("warns and drops a bad block instead of rejecting the file", () => {
    const f = parseWorkspaceFile(`${base}tests:\n  direct: pytest\n`);
    expect(f.testRules).toBeUndefined();
    expect(f.testRuleWarnings).toEqual(["tests.run must be a non-empty command", "tests.direct must be a list of command patterns"]);
  });
});
