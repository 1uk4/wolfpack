import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverWorkspaces, listRepos } from "./discover.js";
import { parseWorkspaceFile } from "./workspace-file.js";

const tmp = () => mkdtempSync(join(tmpdir(), "ws-discover-"));
const yaml = (name: string, extra = "") => `version: 1\nname: ${name}\n${extra}`;
const put = (p: string, text: string) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); };

describe("workspace.yaml domain", () => {
  it("defaults to name and can be set", () => {
    expect(parseWorkspaceFile(yaml("alpha")).domain).toBe("alpha");
    expect(parseWorkspaceFile(yaml("alpha", "domain: beta\n")).domain).toBe("beta");
  });
});

describe("discoverWorkspaces", () => {
  it("finds a yaml at the child root or one level down, preferring the wolf's checkout", () => {
    const root = tmp();
    put(join(root, "alpha", "workspace.yaml"), yaml("alpha", "adapter:\n  kind: folder\n"));
    put(join(root, "beta", "zed", "workspace.yaml"), yaml("beta", "adapter:\n  kind: git\n"));
    put(join(root, "beta", "wolfx", "workspace.yaml"), yaml("beta", "adapter:\n  kind: git\n"));
    put(join(root, "gamma", "notes.txt"), "x");
    const found = discoverWorkspaces(root, "wolfx");
    expect(found.map((w) => w.name)).toEqual(["alpha", "beta"]);
    expect(found[0]).toMatchObject({ domain: "alpha", dir: join(root, "alpha"), adapterKind: "folder" });
    expect(found[0]!.homeCheckout).toBeUndefined();
    expect(found[1]).toMatchObject({ adapterKind: "git", homeCheckout: join(root, "beta", "wolfx"), yamlPath: join(root, "beta", "wolfx", "workspace.yaml") });
    expect(discoverWorkspaces(root)[1]!.homeCheckout).toBe(join(root, "beta", "wolfx")); // sorted first: "wolfx" < "zed"
  });
});

describe("listRepos", () => {
  it("lists a non-git folder as one entry; its nested folders are not separate entries", () => {
    const dir = tmp();
    put(join(dir, "a", "apps", "console", "x.txt"), "x");
    expect(listRepos(dir)).toEqual([{ name: "a", rel: "a", kind: "folder" }]);
  });
  it("keeps a group folder and the repo inside it", () => {
    const dir = tmp();
    mkdirSync(join(dir, "group", "repo1", ".git"), { recursive: true });
    expect(listRepos(dir)).toEqual([{ name: "group", rel: "group", kind: "folder" }, { name: "repo1", rel: "group/repo1", kind: "git" }]);
  });
  it("marks git repos (.git or bare), other dirs as folders, and does not descend into repos", () => {
    const dir = tmp();
    mkdirSync(join(dir, "repo-a", ".git"), { recursive: true });
    mkdirSync(join(dir, "repo-a", "inner", ".git"), { recursive: true });
    put(join(dir, "repo-b", ".git"), "gitdir: x");
    mkdirSync(join(dir, "bare.git", "objects"), { recursive: true });
    writeFileSync(join(dir, "bare.git", "HEAD"), "ref: refs/heads/main");
    mkdirSync(join(dir, "docs", "deep", "deeper"), { recursive: true });
    mkdirSync(join(dir, "grp", "repo-c", ".git"), { recursive: true });
    writeFileSync(join(dir, "file.txt"), "x");
    const r = listRepos(dir);
    expect(r).toEqual([
      { name: "bare.git", rel: "bare.git", kind: "git" },
      { name: "docs", rel: "docs", kind: "folder" },
      { name: "grp", rel: "grp", kind: "folder" },
      { name: "repo-c", rel: "grp/repo-c", kind: "git" },
      { name: "repo-a", rel: "repo-a", kind: "git" },
      { name: "repo-b", rel: "repo-b", kind: "git" },
    ].sort((a, b) => (a.rel < b.rel ? -1 : 1)));
  });
});
