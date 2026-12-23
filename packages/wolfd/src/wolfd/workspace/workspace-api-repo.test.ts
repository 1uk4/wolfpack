import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkspaceApiState, resolveRepoParam, threadChangeList, viewValidated, type WorkspaceApiDeps } from "./workspace-api.js";

const sets = [
  { id: "s1", threadId: "t", root: "/w/alpha/one", files: [], workIds: [], updatedAt: 0, version: 1 },
  { id: "s2", threadId: "t", root: "/w/beta", files: [], workIds: [], updatedAt: 0, version: 1 },
];
const deps = (roots: string[]): WorkspaceApiDeps => ({
  changes: { listSets: () => sets } as never,
  branches: undefined,
  roots: () => roots,
  ownsThread: () => true,
  state: createWorkspaceApiState(),
});

describe("repo param", () => {
  it("resolves against the workspace dir and requires a registered root", async () => {
    const ws = mkdtempSync(join(tmpdir(), "repo-"));
    mkdirSync(join(ws, "one"));
    mkdirSync(join(ws, "plain"));
    const d = deps([ws, join(ws, "one")]);
    expect(await resolveRepoParam(d, ws, "one")).toBe(join(realpathSync(ws), "one"));
    expect(await resolveRepoParam(d, ws, undefined)).toBe(ws);
    await expect(resolveRepoParam(d, ws, "plain")).rejects.toThrow(/registered/);
  });
  it("rejects a path that escapes the workspace", async () => {
    const ws = mkdtempSync(join(tmpdir(), "repo-"));
    const d = deps([ws, join(ws, "..")]);
    await expect(resolveRepoParam(d, ws, "../..")).rejects.toThrow(/relative/);
    await expect(resolveRepoParam(d, ws, "/etc")).rejects.toThrow(/relative/);
  });
});

describe("repo param symlinks", () => {
  it("rejects a repo rel that is a symlink pointing outside the workspace", async () => {
    const ws = mkdtempSync(join(tmpdir(), "repo-"));
    const out = mkdtempSync(join(tmpdir(), "out-"));
    symlinkSync(out, join(ws, "link"));
    await expect(resolveRepoParam(deps([ws, join(ws, "link")]), ws, "link")).rejects.toThrow(/outside/);
  });
  it("returns the real path of an inside repo", async () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "repo-")));
    mkdirSync(join(ws, "one"));
    expect(await resolveRepoParam(deps([ws, join(ws, "one")]), ws, "one")).toBe(join(ws, "one"));
  });
});

describe("viewValidated", () => {
  it("does not start a watcher for an unregistered root, and passes the real path for a registered one", async () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), "repo-")));
    const other = mkdtempSync(join(tmpdir(), "other-"));
    const seen: string[] = [];
    await expect(viewValidated(deps([ws]), other, (r) => seen.push(r))).rejects.toThrow(/registered/);
    expect(seen).toEqual([]);
    expect(await viewValidated(deps([ws]), ws, (r) => seen.push(r))).toBe(ws);
    expect(seen).toEqual([ws]);
  });
});

describe("thread changes per workspace", () => {
  it("returns only the sets under the named workspace dir", () => {
    expect(threadChangeList(deps([]), "t", "/w/alpha").sets.map((s) => s.id)).toEqual(["s1"]);
    expect(threadChangeList(deps([]), "t").sets.map((s) => s.id)).toEqual(["s1", "s2"]);
  });
});
