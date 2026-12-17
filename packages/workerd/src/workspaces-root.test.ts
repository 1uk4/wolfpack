import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { workspacesRootOf } from "./run.js";

it("survives a config that cannot be read or parsed: no throw, and the default root for a broken file", () => {
  const dir = mkdtempSync(join(tmpdir(), "wd-cfg-"));
  expect(workspacesRootOf(join(dir, "missing.yaml"))).toBeUndefined();
  const bad = join(dir, "bad.yaml");
  writeFileSync(bad, "worktree: [unclosed\n  : :");
  expect(workspacesRootOf(bad)).toBe(join(dir, "workspaces"));
});
