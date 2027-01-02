import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE } from "@wolfpack/work";
import { readFileSync as read } from "node:fs";
import { WOLF_YAML_FALLBACK_WARNING, loadWorkspaceSettings, parseWorkspaceFile, WorkspaceFileError } from "./index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const KINDS = `kinds:
  - { name: epic, role: deliverable }
  - { name: chore, role: unit, parents: [epic], needsCriteria: true }
stages:
  - { name: todo, phase: open }
  - { name: doing, phase: active }
  - { name: finished, phase: done }
  - { name: dropped, phase: closed }
`;

function file(adapter: string, extra = ""): string {
  return `version: 1\nname: alpha\n${adapter}\n${KINDS}${extra}`;
}

function workspace(yaml?: string): string {
  const d = mkdtempSync(join(tmpdir(), "ws-file-"));
  dirs.push(d);
  mkdirSync(join(d, ".git"));
  if (yaml !== undefined) writeFileSync(join(d, "workspace.yaml"), yaml);
  return d;
}

describe("parseWorkspaceFile", () => {
  it("fills a missing version, kinds and stages from the standard shape, keeping explicit ones", () => {
    const f = parseWorkspaceFile("name: bare\n");
    expect(f.shape.version).toBe(1);
    expect(f.shape.kinds.map((k) => k.name)).toContain("feature");
    expect(f.shape.stages.map((s) => s.name)).toContain("in_build");
    const p = parseWorkspaceFile("name: part\nkinds:\n  - { name: epic, role: deliverable }\n  - { name: chore, role: unit, parents: [epic] }\n");
    expect(p.shape.kinds.map((k) => k.name)).toEqual(["epic", "chore"]);
    expect(p.shape.stages.map((s) => s.name)).toContain("in_build");
  });
  it("accepts adapter.config.instructions hub|repo, defaults folder to hub, rejects others (ADR 0119)", () => {
    expect(parseWorkspaceFile(file("adapter: { kind: git, config: { instructions: repo } }")).adapter.config.instructions).toBe("repo");
    expect(parseWorkspaceFile(file("adapter: { kind: folder }")).adapter.config.instructions).toBe("hub");
    expect(() => parseWorkspaceFile(file("adapter: { kind: git, config: { instructions: cloud } }"))).toThrow(/instructions must be hub or repo/);
  });

  it("reads the shape and adapter.config, leaving roles to the hub", () => {
    const f = parseWorkspaceFile(file("adapter: { kind: git, config: { worktrees: ./trees, autosquash: true, merge: merge-commit } }"));
    expect(f.adapter).toEqual({ kind: "git", config: { worktrees: "./trees", autosquash: true, merge: "merge-commit" } });
    expect(f.shape.kinds.map((k) => k.name)).toEqual(["epic", "chore"]);
    expect(f.shape.adapter.capabilities).toEqual({ isolate: true, status: true, history: true, review: false });
    expect(f.shape.gates).toEqual({ graduate: "owner", archive: "owner", reassign: "owner" });
  });
  it("reads the record caps, with a per-kind override, into the shape", () => {
    const f = parseWorkspaceFile(file("adapter: { kind: folder }", "record: { totalMax: 9000, kinds: { chore: { totalMax: 3000 } } }\n"));
    expect(f.shape.record).toEqual({ totalMax: 9000, kinds: { chore: { totalMax: 3000 } } });
    expect(parseWorkspaceFile(file("adapter: { kind: folder }")).shape.record).toBeUndefined();
    expect(() => parseWorkspaceFile(file("adapter: { kind: folder }", "record: { totalMax: 0 }\n"))).toThrow(/record.totalMax/);
  });
  it("refuses a roles block, an unknown key and a shape without a done stage", () => {
    const bad = (text: string) => {
      try {
        parseWorkspaceFile(text);
      } catch (e) {
        return (e as WorkspaceFileError).issues.join("|");
      }
      return "ok";
    };
    expect(bad(file("adapter: { kind: folder }", "roles: { ranger: owner }\n"))).toMatch(/roles are derived from pack.yaml/);
    expect(bad(file("adapter: { kind: folder }", "colour: red\n"))).toMatch(/unknown key "colour"/);
    expect(bad(file("adapter: { kind: folder }").replace("  - { name: finished, phase: done }\n", ""))).toMatch(/done phase/);
  });
});

describe("loadWorkspaceSettings", () => {
  it("a folder adapter gets no git capabilities and its own folder as cwd", () => {
    const d = workspace(file("adapter: { kind: folder }"));
    const home = "/home/w";
    const s = loadWorkspaceSettings({ workspaceDir: d, wolfHome: home });
    expect(s.capabilities).toEqual({ isolate: false, status: false, history: false, review: false });
    expect(s.cwd).toBe(join(home, "workspaces", "alpha"));
  });

  it("takes root, autosquash and merge style from workspace.yaml, ignoring wolf.yaml", () => {
    const d = workspace(file("adapter: { kind: git, config: { worktrees: /data/trees, autosquash: true, merge: merge-commit } }"));
    const s = loadWorkspaceSettings({ workspaceDir: d, wolfHome: "/home/w", wolfConfig: { workspaces: { root: "/old", autosquash: false } } });
    expect(s).toMatchObject({ source: "workspace.yaml", root: "/data/trees", autosquash: true, merge: "merge-commit", adapter: "git", warnings: [] });
  });
  it("falls back to wolf.yaml with one warning only when the file is absent", () => {
    const d = workspace();
    const s = loadWorkspaceSettings({ workspaceDir: d, wolfHome: "/home/w", wolfConfig: { workspaces: { root: "/old", autosquash: true } } });
    expect(s).toMatchObject({ source: "wolf.yaml", root: "/old", autosquash: true, merge: "rebase-ff", adapter: "git" });
    expect(s.warnings).toEqual([WOLF_YAML_FALLBACK_WARNING]);
    expect(loadWorkspaceSettings({ workspaceDir: d, wolfHome: "/home/w" }).warnings).toEqual([]);
  });
  it("reports an invalid file and does not fall back to wolf.yaml", () => {
    const d = workspace("version: 1\nname: alpha\ncolour: red\n");
    const s = loadWorkspaceSettings({ workspaceDir: d, wolfHome: "/home/w", wolfConfig: { workspaces: { root: "/old" } } });
    expect(s.source).toBe("default");
    expect(s.root).toBe("/home/w/workspaces");
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings[0]).toMatch(/is invalid/);
  });
  it("treats a folder-kind file as having no capabilities", () => {
    const s = loadWorkspaceSettings({ workspaceDir: workspace(file("adapter: { kind: folder }")), wolfHome: "/home/w" });
    expect(s.capabilities).toEqual({ isolate: false, status: false, history: false, review: false });
  });
});

describe("the wolfpack workspace file", () => {
  it("parses and reproduces today's kinds, stages, gates and worktree settings", () => {
    const f = parseWorkspaceFile(read(join(__dirname, "..", "..", "..", "workspace.yaml"), "utf8"));
    expect(f.name).toBe("wolfpack");
    expect(f.shape.kinds).toEqual(DEFAULT_WORKSPACE_SHAPE.kinds);
    expect(f.shape.stages).toEqual(DEFAULT_WORKSPACE_SHAPE.stages);
    expect(f.shape.gates).toEqual(DEFAULT_WORKSPACE_SHAPE.gates);
    expect(f.adapter.config).toMatchObject({ worktrees: "./workspaces", autosquash: false, merge: "rebase-ff" });
    expect(Object.keys(f.standards)).toEqual([
      "testing",
      "git",
      "verify-ui",
      "reading",
      "handoff",
      "ui-review-frame",
      "code-layout",
      "comments",
      "routine-brief",
      "flaky-tests",
      "writing",
    ]);
  });
});
