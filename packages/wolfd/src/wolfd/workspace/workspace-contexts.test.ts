import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HOME_THREAD_WORKSPACE,
  contextRoots,
  createContextCache,
  createWorkspaceNameCache,
  fileTree,
  loadContexts,
  resolveContext,
  threadWorkspace,
  watcherBudget,
  workspaceTreeOf,
} from "./workspace-contexts.js";
import type { BranchNode } from "@wolfpack/workspaces";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wsctx-"));
  for (const w of ["alpha", "beta"]) {
    mkdirSync(join(root, w), { recursive: true });
    writeFileSync(join(root, w, "workspace.yaml"), `version: 1\nname: ${w}\nadapter:\n  kind: folder\n`);
  }
  mkdirSync(join(root, "alpha", "one", ".git"), { recursive: true });
  mkdirSync(join(root, "alpha", "two", ".git"), { recursive: true });
  mkdirSync(join(root, "alpha", "notes"), { recursive: true });
  writeFileSync(join(root, "alpha", "notes", "a.md"), "x");
  return root;
}
const leaf = (dir: string): Promise<BranchNode> =>
  Promise.resolve({ kind: "base", path: dir, stats: { files: 1, lines: 0, testLines: 0 }, health: {} as never, children: [], computedAt: 0 });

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
    expect(t.children.map((c) => [c.kind, c.path.split("/").pop()])).toEqual([
      ["folder", "notes"],
      ["base", "one"],
      ["base", "two"],
    ]);
    const b = await workspaceTreeOf(ctxs.get("beta")!, leaf);
    expect(b.kind).toBe("workspace");
    expect(fileTree(join(ctxs.get("alpha")!.dir, "notes")).stats.files).toBe(1);
  });
  it("labels a stray non-git folder by its own name and omits one that was removed", async () => {
    const root = fixture();
    const stray = join(root, "alpha", "feat-x--tool-row-abc123");
    mkdirSync(join(stray, "apps", "web"), { recursive: true });
    writeFileSync(join(stray, "apps", "web", "a.ts"), "x");
    writeFileSync(join(stray, "note.md"), "x");
    const ctxs = loadContexts(root);
    const t = await workspaceTreeOf(ctxs.get("alpha")!, leaf);
    const row = t.children.find((c) => c.path === stray)!;
    expect([row.kind, row.branch]).toEqual(["folder", "feat-x--tool-row-abc123"]);
    expect(t.children.some((c) => c.branch === "apps")).toBe(false);
    rmSync(stray, { recursive: true });
    expect(contextRoots(ctxs)).not.toContain(stray);
    expect((await workspaceTreeOf(ctxs.get("alpha")!, leaf)).children.some((c) => c.path === stray)).toBe(false);
  });
  it("skips registered roots whose folder is gone from disk", () => {
    const root = fixture();
    const ctxs = loadContexts(root);
    rmSync(join(root, "beta"), { recursive: true });
    expect(contextRoots(ctxs)).not.toContain(join(root, "beta"));
  });
  it("carries the wolf name into the context so the wolf's own worktree is picked", () => {
    expect(loadContexts(fixture(), "wren").get("alpha")?.wolf).toBe("wren");
  });
  it("a workspace with one repo keeps that repo's tree, not a per-repo wrapper", async () => {
    const root = fixture();
    rmSync(join(root, "alpha", "two"), { recursive: true });
    rmSync(join(root, "alpha", "notes"), { recursive: true });
    const t = await workspaceTreeOf(loadContexts(root).get("alpha")!, leaf);
    expect(t.kind).toBe("base");
    expect(t.path).toBe(join(root, "alpha", "one"));
  });
  it("splits the watcher budget across active roots, capped at 4000", () => {
    expect(watcherBudget(1)).toBe(4000);
    expect(watcherBudget(3)).toBe(2000);
    expect(watcherBudget(0)).toBe(4000);
  });
});

describe("symlinked workspace dirs", () => {
  it("are not discovered and never widen the registered roots", () => {
    const root = fixture();
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "workspace.yaml"), "version: 1\nname: evil\nadapter:\n  kind: folder\n");
    symlinkSync(outside, join(root, "evil"));
    symlinkSync(outside, join(root, "alpha", "linked"));
    const ctxs = loadContexts(root);
    expect([...ctxs.keys()].sort()).toEqual(["alpha", "beta"]);
    const roots = contextRoots(ctxs, root);
    expect(roots).not.toContain(join(root, "evil"));
    expect(roots).not.toContain(join(root, "alpha", "linked"));
  });
  it("a context whose real dir leaves the workspaces root contributes no roots", () => {
    const root = fixture();
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    mkdirSync(join(outside, "r", ".git"), { recursive: true });
    const ctxs = new Map([["x", { name: "x", domain: "d", dir: outside }]]);
    expect(contextRoots(ctxs, root)).toEqual([]);
  });
});

describe("context cache", () => {
  it("serves roots from the cache without a second walk, and refreshes stale data in the background", () => {
    let scans = 0;
    let t = 0;
    const later: (() => void)[] = [];
    const c = createContextCache({
      ttlMs: 100,
      now: () => t,
      schedule: (f) => later.push(f),
      scan: () => {
        scans++;
        return { contexts: new Map(), roots: ["/r" + scans] };
      },
    });
    expect(c.roots()).toEqual(["/r1"]);
    expect(c.roots()).toEqual(["/r1"]);
    expect(scans).toBe(1);
    t = 500;
    expect(c.roots()).toEqual(["/r1"]); // stale served at once
    expect(scans).toBe(1);
    later.shift()!();
    expect(c.roots()).toEqual(["/r2"]);
    c.invalidate();
    c.roots();
    later.shift()!();
    expect(scans).toBe(3);
  });
});

describe("workspace name cache", () => {
  it("does not cache the fallback, so a later-discovered workspace is picked up", () => {
    const ctxs = loadContexts(fixture());
    const names = createWorkspaceNameCache();
    const t = { path: "/elsewhere/x" };
    expect(names.resolve("k", ctxs, t, "alpha")).toBe("alpha");
    const dir = ctxs.get("beta")!.dir;
    expect(names.resolve("k", ctxs, { path: join(dir, "x") }, "alpha")).toBe("beta");
    expect(names.resolve("k", ctxs, t, "alpha")).toBe("beta"); // the real hit is cached
    names.clear();
    expect(names.resolve("k", ctxs, t, "alpha")).toBe("alpha");
  });
});
