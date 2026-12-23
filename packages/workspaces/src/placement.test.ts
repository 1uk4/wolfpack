import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { workspacePath } from "./workspaces.js";
import { workspaceOfPath } from "./discover.js";

describe("workspacePath placement", () => {
  it("puts a worktree under the workspace folder holding the repo's main worktree", () => {
    expect(workspacePath("/r", "api", "feat/x", "/r/shop/api")).toBe("/r/shop/feat-x");
  });
  it("keeps <root>/<repo>/<slug> for a repo outside every workspace", () => {
    expect(workspacePath("/r", "api", "feat/x", "/elsewhere/api")).toBe("/r/api/feat-x");
    expect(workspacePath("/r", "api", "feat/x")).toBe("/r/api/feat-x");
  });
});

describe("workspacePath realpaths", () => {
  it("places inside the workspace when root is reached through a symlink and mainDir by its real path", () => {
    const real = realpathSync(mkdtempSync(join(tmpdir(), "wp-place-")));
    mkdirSync(join(real, "shop", "api"), { recursive: true });
    const link = `${real}-link`;
    symlinkSync(real, link);
    expect(workspacePath(link, "api", "feat/x", join(real, "shop", "api"))).toBe(join(link, "shop", "feat-x"));
  });
});

describe("workspaceOfPath", () => {
  const dirs = [
    { name: "a", dir: "/r/a" },
    { name: "b", dir: "/r/b" },
  ];
  it("picks the workspace whose dir is a prefix, not a sibling with a common prefix", () => {
    expect(workspaceOfPath(dirs, "/r/b/x/y")).toBe("b");
    expect(workspaceOfPath(dirs, "/r/ab/x")).toBeUndefined();
  });
});
