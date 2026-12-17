import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOME_THREAD_WORKSPACE, contextRoots, fileTree, loadContexts, resolveContext, threadWorkspace, watcherBudget, workspaceTreeOf } from "./workspace-contexts.js";
import type { BranchNode } from "./branches/index.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wsctx-"));
  for (const w of ["alpha", "beta"]) { mkdirSync(join(root, w), { recursive: true }); writeFileSync(join(root, w, "workspace.yaml"), `version: 1\nname: ${w}\nadapter:\n  kind: folder\n`); }
  mkdirSync(join(root, "alpha", "one", ".git"), { recursive: true });
  mkdirSync(join(root, "alpha", "two", ".git"), { recursive: true });
  mkdirSync(join(root, "alpha", "notes"), { recursive: true });
  writeFileSync(join(root, "alpha", "notes", "a.md"), "x");
  return root;
}
const leaf = (dir: string): Promise<BranchNode> => Promise.resolve({ kind: "base", path: dir, stats: { files: 1, lines: 0, testLines: 0 }, health: {} as never, children: [], computedAt: 0 });

describe("workspace contexts", () => {
  it("falls back to the default for an unknown name and allows a second workspace's repos as roots", () => {
    const root = fixture();
    const ctxs = loadContexts(root);
    const def = ctxs.get("alpha");
    expect(resolveContext(ctxs, "nope", def)?.name).toBe("alpha");
    expect(resolveContext(ctxs, "beta", def)?.name).toBe("beta");
    const roots = contextRoots(ctxs);
    expect(roots).toContain(join(root, "beta"));
    expect(roots).toContain(join(root, "alpha", "one"));
    expect(roots).not.toContain(join(root, "alpha", "notes"));
  });
  it("maps threads to workspaces; the home thread is '*'", () => {
    const ctxs = loadContexts(fixture());
    const dir = ctxs.get("beta")!.dir;
    expect(threadWorkspace(ctxs, { home: true }, "alpha")).toBe(HOME_THREAD_WORKSPACE);
    expect(threadWorkspace(ctxs, { path: join(dir, "x") }, "alpha")).toBe("beta");
    expect(threadWorkspace(ctxs, { path: "/elsewhere", mainDir: () => join(dir, "m") }, "alpha")).toBe("beta");
    expect(threadWorkspace(ctxs, { path: "/elsewhere" }, "alpha")).toBe("alpha");
  });
  it("builds a root named after a multi-repo workspace with folder nodes, and never throws on non-git dirs", async () => {
    const ctxs = loadContexts(fixture());
    const t = await workspaceTreeOf(ctxs.get("alpha")!, leaf);
    expect(t.branch).toBe("alpha");
    expect(t.children.map((c) => [c.kind, c.path.split("/").pop()])).toEqual([["folder", "notes"], ["base", "one"], ["base", "two"]]);
    const b = await workspaceTreeOf(ctxs.get("beta")!, leaf);
    expect(b.kind).toBe("workspace");
    expect(fileTree(join(ctxs.get("alpha")!.dir, "notes")).stats.files).toBe(1);
  });
  it("splits the watcher budget across active roots, capped at 4000", () => {
    expect(watcherBudget(1)).toBe(4000);
    expect(watcherBudget(3)).toBe(2000);
    expect(watcherBudget(0)).toBe(4000);
  });
});
