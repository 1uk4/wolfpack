import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadWorkspaceSettings, resolveAutosquash } from "@wolfpack/workspaces";
import { afterEach, describe, expect, it } from "vitest";
import { readWorkspacesConfig } from "./run.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function yaml(text: string): string {
  const d = mkdtempSync(join(tmpdir(), "wolf-cfg-"));
  dirs.push(d);
  const f = join(d, "wolf.yaml");
  writeFileSync(f, text);
  return f;
}

describe("readWorkspacesConfig", () => {
  it("reads workspaces.autosquash: true, with or without a root", () => {
    expect(resolveAutosquash(readWorkspacesConfig(yaml("workspaces:\n  autosquash: true\n")))).toBe(true);
    const both = readWorkspacesConfig(yaml("workspaces:\n  root: /x\n  autosquash: true\n"));
    expect(both).toEqual({ workspaces: { root: "/x", autosquash: true } });
  });
  it("reads a top-level `worktree:` block next to a `workspaces:` reads list; it wins over a `workspaces:` mapping", () => {
    expect(readWorkspacesConfig(yaml("workspaces: [personal]\nworktree:\n  root: /x\n  autosquash: true\n"))).toEqual({ workspaces: { root: "/x", autosquash: true } });
    expect(readWorkspacesConfig(yaml("workspaces:\n  root: /old\nworktree:\n  root: /new\n"))).toEqual({ workspaces: { root: "/new" } });
  });
  it("reads no worktree config from a `workspaces:` list (the KB workspace list)", () => {
    expect(readWorkspacesConfig(yaml("workspaces: [personal, wolfpack]\n"))).toBeNull();
  });
  it("a wolf.yaml `worktree:` block is the fallback when there is no workspace.yaml, with one warning naming it", () => {
    const f = yaml("worktree:\n  root: /x\n  autosquash: true\n");
    const dir = mkdtempSync(join(tmpdir(), "wolf-nows-"));
    dirs.push(dir);
    const s = loadWorkspaceSettings({ workspaceDir: dir, wolfHome: "/home/w", wolfConfig: readWorkspacesConfig(f) });
    expect(s).toMatchObject({ source: "wolf.yaml", root: "/x", autosquash: true });
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings[0]).toMatch(/`worktree:`/);
  });
  it("defaults autosquash to off when absent or not true", () => {
    expect(resolveAutosquash(readWorkspacesConfig(yaml("workspaces:\n  root: /x\n")))).toBe(false);
    expect(resolveAutosquash(readWorkspacesConfig(yaml("workspaces:\n  autosquash: \"yes\"\n")))).toBe(false);
  });
});
