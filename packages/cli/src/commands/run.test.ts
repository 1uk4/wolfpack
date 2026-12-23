import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliError } from "../cli/errors.js";
import { runCmd, type RunDeps } from "./run.js";

let repo: string;
let state: string;
let out: string[];
let spawned: { argv: string[]; cwd: string }[];
let asked: string[];
let gated: string[];
let answer: boolean;

const YAML = `commands:
  hello:
    description: say hello
    run: [node, -e, "1"]
  other:
    description: second one
    run: echo two words
`;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "wp-run-"));
  state = join(repo, "state");
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, ".wolfpack"));
  writeFileSync(join(repo, ".wolfpack", "commands.yaml"), YAML);
  mkdirSync(join(repo, "sub"));
  out = [];
  spawned = [];
  asked = [];
  gated = [];
  answer = true;
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const deps = (env: Record<string, string> = {}, tty = true): RunDeps => ({
  cwd: join(repo, "sub"),
  env: { XDG_STATE_HOME: state, ...env },
  home: repo,
  tty,
  out: (s) => out.push(s),
  confirm: async (q) => {
    asked.push(q);
    return answer;
  },
  spawn: async (argv, o) => {
    spawned.push({ argv, cwd: o.cwd });
    return 0;
  },
  gate: async (info) => {
    gated.push(info.file);
  },
});
const opts = { args: [] as string[], json: false, yes: false };

describe("wolfpack run", () => {
  it("asks the owner once, stores the file hash, runs without a shell, and asks again when the file changes", async () => {
    await runCmd(deps(), { ...opts, name: "hello", args: ["--flag"] });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("hello");
    expect(asked[0]).toContain("other");
    expect(spawned).toEqual([{ argv: ["node", "-e", "1", "--flag"], cwd: repo }]);
    const trust = JSON.parse(readFileSync(join(state, "wolfpack", "trust.json"), "utf8"));
    expect(Object.keys(trust.approved)).toEqual([join(repo, ".wolfpack", "commands.yaml")]);

    await runCmd(deps(), { ...opts, name: "other" });
    expect(asked).toHaveLength(1); // approved: no second prompt
    expect(spawned[1]!.argv).toEqual(["echo", "two", "words"]);

    writeFileSync(join(repo, ".wolfpack", "commands.yaml"), YAML + "  third:\n    run: [echo]\n");
    await runCmd(deps(), { ...opts, name: "third" });
    expect(asked).toHaveLength(2);
  });

  it("does not run when the owner declines, and refuses a prompt under --json without -y", async () => {
    answer = false;
    await expect(runCmd(deps(), { ...opts, name: "hello" })).rejects.toMatchObject({ code: "failed" });
    expect(spawned).toEqual([]);
    await expect(runCmd(deps(), { ...opts, name: "hello", json: true })).rejects.toMatchObject({ code: "usage" });
    await runCmd(deps(), { ...opts, name: "hello", json: true, yes: true });
    expect(spawned).toHaveLength(1);
  });

  it("--list shows names and descriptions without approval", async () => {
    await runCmd(deps(), { ...opts, list: true });
    expect(out.join("\n")).toContain("hello");
    expect(out.join("\n")).toContain("say hello");
    expect(asked).toEqual([]);
    expect(spawned).toEqual([]);
  });

  it("in a wolf, an unapproved file raises the gate and exits 7 without spawning; an approved one runs", async () => {
    const wolf = { WOLFPACK_AGENT_RUN: "1" };
    const err = await runCmd(deps(wolf), { ...opts, name: "hello" }).catch((e) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(7);
    expect(gated).toEqual([join(repo, ".wolfpack", "commands.yaml")]);
    expect(asked).toEqual([]);
    expect(spawned).toEqual([]);

    await runCmd(deps(), { ...opts, name: "hello" }); // the owner approves
    spawned = [];
    await runCmd(deps(wolf), { ...opts, name: "hello" });
    expect(spawned).toHaveLength(1);
  });

  it("prints a hint for the build-tool names that left the product binary and exits 2", async () => {
    const { parse } = await import("../cli/parse.js");
    const { toExit } = await import("../cli/errors.js");
    for (const name of ["test", "pr", "release", "preview", "stack", "sandbox"]) {
      const p = parse([name, "run"]);
      if (p.kind !== "run") throw new Error("expected a runnable command");
      const err = await p.command.run({ ctx: { json: false, yes: false }, args: [], flags: {}, rest: p.rest }).catch((e) => e);
      expect(toExit(err)).toEqual({ code: "usage", message: `"wolfpack ${name}" moved; use "wolfpack run ${name}" (flags go after --)`, exitCode: 2 });
    }
  });

  it("reports an unknown name as not found", async () => {
    await expect(runCmd(deps(), { ...opts, name: "nope" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("ignores a commands file planted above the repo, above HOME, or in a parent when not in a repo", async () => {
    rmSync(join(repo, ".wolfpack"), { recursive: true });
    rmSync(join(repo, ".git"), { recursive: true }); // no repo anywhere: only cwd counts
    mkdirSync(join(repo, "home", "proj", "sub"), { recursive: true });
    mkdirSync(join(repo, ".wolfpack"));
    writeFileSync(join(repo, ".wolfpack", "commands.yaml"), YAML); // above HOME
    mkdirSync(join(repo, "home", "proj", ".wolfpack"));
    writeFileSync(join(repo, "home", "proj", ".wolfpack", "commands.yaml"), YAML); // parent, but cwd is not in a repo
    const d = { ...deps(), home: join(repo, "home"), cwd: join(repo, "home", "proj", "sub") };
    await expect(runCmd(d, { ...opts, list: true })).rejects.toMatchObject({ code: "not_found" });
    // in the cwd itself it counts
    mkdirSync(join(d.cwd, ".wolfpack"));
    writeFileSync(join(d.cwd, ".wolfpack", "commands.yaml"), YAML);
    await runCmd(d, { ...opts, list: true });
    expect(out.join("\n")).toContain("hello");
  });

  it("finds the commands file from a subdirectory of a repo that lives outside HOME, and ignores one planted above the repo root", async () => {
    const elsewhere = join(repo, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(repo, "outer", "proj", ".wolfpack"), { recursive: true });
    mkdirSync(join(repo, "outer", "proj", ".git"));
    mkdirSync(join(repo, "outer", "proj", "a", "b"), { recursive: true });
    writeFileSync(join(repo, "outer", "proj", ".wolfpack", "commands.yaml"), YAML);
    const d = { ...deps(), home: elsewhere, cwd: join(repo, "outer", "proj", "a", "b") };
    await runCmd(d, { ...opts, list: true });
    expect(out.join("\n")).toContain("hello");
    // repo/.wolfpack (from beforeEach) sits above the repo root and must not be used once the repo has none
    rmSync(join(repo, "outer", "proj", ".wolfpack"), { recursive: true });
    await expect(runCmd(d, { ...opts, list: true })).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a commands file owned by another user", async () => {
    const d = { ...deps(), uid: (process.getuid?.() ?? 0) + 1 };
    await expect(runCmd(d, { ...opts, list: true })).rejects.toThrow(/not owned/);
  });

  it("errors on a corrupt trust file instead of resetting it, and shows an entry's cwd in the prompt", async () => {
    writeFileSync(join(repo, ".wolfpack", "commands.yaml"), "commands:\n  build:\n    run: [make]\n    cwd: sub\n");
    mkdirSync(join(state, "wolfpack"), { recursive: true });
    writeFileSync(join(state, "wolfpack", "trust.json"), "{nope");
    await expect(runCmd(deps(), { ...opts, name: "build" })).rejects.toThrow(/trust\.json/);
    rmSync(join(state, "wolfpack", "trust.json"));
    await runCmd(deps(), { ...opts, name: "build" });
    expect(asked[0]).toContain("build: make (cwd: sub)");
    expect(statSync(join(state, "wolfpack")).mode & 0o777).toBe(0o700);
  });

  describe("trust follows content within one repository", () => {
    const wolf = { WOLFPACK_AGENT_RUN: "1" };
    const mkTree = (yaml: string): string => {
      const dir = mkdtempSync(join(tmpdir(), "wp-run-wt-"));
      mkdirSync(join(dir, ".git"));
      mkdirSync(join(dir, ".wolfpack"));
      writeFileSync(join(dir, ".wolfpack", "commands.yaml"), yaml);
      return dir;
    };
    // `repo` and the first tree share a git common dir; `other` has its own.
    const depsAt = (dir: string, common: Record<string, string>): RunDeps => ({
      ...deps(wolf),
      cwd: dir,
      repoId: (file) => Object.entries(common).find(([root]) => file.startsWith(root))?.[1],
    });
    const trees: string[] = [];
    afterEach(() => {
      for (const t of trees.splice(0)) rmSync(t, { recursive: true, force: true });
    });

    it("passes a same-repo worktree with identical content, without storing a new entry", async () => {
      await runCmd(deps(), { ...opts, name: "hello" }); // owner approves the original
      const wt = mkTree(YAML);
      trees.push(wt);
      await runCmd(depsAt(wt, { [repo]: "/g/a", [wt]: "/g/a" }), { ...opts, name: "hello" });
      expect(spawned).toHaveLength(2);
      const trust = JSON.parse(readFileSync(join(state, "wolfpack", "trust.json"), "utf8"));
      expect(Object.keys(trust.approved)).toEqual([join(repo, ".wolfpack", "commands.yaml")]);
    });

    it("gates a same-repo worktree whose file changed", async () => {
      await runCmd(deps(), { ...opts, name: "hello" });
      const wt = mkTree(YAML + "  extra:\n    run: echo x\n");
      trees.push(wt);
      const err = await runCmd(depsAt(wt, { [repo]: "/g/a", [wt]: "/g/a" }), { ...opts, name: "hello" }).catch((e) => e);
      expect(err.exitCode).toBe(7);
    });

    it("gates a different repository with the same content", async () => {
      await runCmd(deps(), { ...opts, name: "hello" });
      const wt = mkTree(YAML);
      trees.push(wt);
      const err = await runCmd(depsAt(wt, { [repo]: "/g/a", [wt]: "/g/b" }), { ...opts, name: "hello" }).catch((e) => e);
      expect(err.exitCode).toBe(7);
    });
  });
});
