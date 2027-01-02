import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCollect } from "./collect.js";
import { runFinish } from "./finish.js";
import { testId } from "./parse.js";
import { writeProof } from "./proof.js";
import { runStart, type StartPort } from "./start.js";
import { contentHash, type Git } from "./state.js";

const FILE = "alpha.test.ts";
const id = testId(FILE, "adds");
let root = "";
let repo = "";
let clock = "";

const git: Git = (args, env) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flake-start-git-"));
  const origin = join(root, "origin.git");
  repo = join(root, "main");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "--bare", "-b", "trunk", origin]);
  git(["init", "-q", "-b", "trunk"]);
  writeFileSync(join(repo, FILE), "one\n");
  writeFileSync(join(repo, ".gitignore"), "ignored/\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "base"]);
  git(["remote", "add", "origin", origin]);
  git(["push", "-qu", "origin", "trunk"]);
  writeFileSync(join(repo, "scratch"), "a dirty main checkout does not matter\n");
  clock = "2026-03-03T10:00:00Z";
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const line = JSON.stringify({
  ...{ type: "sighting", testId: id, file: FILE, name: "adds", project: "slow", error: "x", runId: 1, attempt: 1 },
  ...{ job: "j", sha: "a", branch: "b", date: "2026-03-01T00:00:00Z", url: "u", status: "confirmed" },
});

function port(gh: StartPort["gh"] = () => "[]"): StartPort {
  return {
    home: join(root, "flakes"),
    self: { pid: 100, pidStart: "me" },
    processStart: () => undefined,
    packageBuild: () => ({ cmd: "build", args: [] }),
    buildSteps: () => [],
    step: async () => "ok",
    gh,
    git,
    readLog: () => `${line}\n`,
    appendLog: () => {},
    now: () => new Date(clock),
    print: () => {},
    warn: () => {},
  };
}

const start = (...argv: string[]): Promise<void> => runStart([id, ...argv], port());

const worktree = (): string => join(root, "flakes", "runs", id, "worktree");
const inTree = (args: string[]): string => git(["-C", worktree(), ...args]).trim();
const later = (): void => void (clock = "2026-03-03T12:00:00Z");

describe("ci flake start on a real repository", () => {
  it("adds a worktree on flake/<id> at the base, without an upstream", async () => {
    await start();
    expect(inTree(["rev-parse", "--abbrev-ref", "HEAD"])).toBe(`flake/${id}`);
    expect(inTree(["rev-parse", "HEAD"])).toBe(git(["rev-parse", "origin/trunk"]).trim());
    expect(() => inTree(["rev-parse", "@{upstream}"])).toThrow();
  });

  it("records the branch it started from only for a remote-tracking base", async () => {
    const recorded = (): unknown => (JSON.parse(readFileSync(join(root, "flakes", "runs", id, "state.json"), "utf8")) as { baseBranch?: string }).baseBranch;
    await start();
    expect(recorded()).toBe("trunk");
    later();
    await start("--base", git(["rev-parse", "origin/trunk"]).trim());
    expect(recorded()).toBeUndefined();
  });

  it("removes a clean expired run and starts again, ignored files notwithstanding", async () => {
    await start();
    mkdirSync(join(worktree(), "ignored"));
    writeFileSync(join(worktree(), "ignored", "out"), "build output");
    later();
    await start();
    expect(existsSync(join(worktree(), "ignored"))).toBe(false);
    expect(existsSync(join(worktree(), FILE))).toBe(true);
  });

  it.each([
    ["uncommitted", false],
    ["unpushed", true],
  ])("leaves an expired run with %s work untouched", async (_what, commit) => {
    await start();
    writeFileSync(join(worktree(), "fix.ts"), "work\n");
    if (commit) {
      inTree(["add", "-A"]);
      inTree(["commit", "-qm", "fix"]);
    }
    const head = inTree(["rev-parse", "HEAD"]);
    later();
    await expect(start()).rejects.toMatchObject({ exitCode: 6 });
    expect(readFileSync(join(worktree(), "fix.ts"), "utf8")).toBe("work\n");
    expect(inTree(["rev-parse", "HEAD"])).toBe(head);
  });

  it("keeps a collected run until it is finished", async () => {
    await start();
    writeFileSync(join(worktree(), "fix.ts"), "work\n");
    inTree(["add", "-A"]);
    inTree(["commit", "-qm", "fix"]);
    inTree(["push", "-q", "origin", `flake/${id}`]);
    const dir = join(root, "flakes", "runs", id);
    const { baseSha } = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { baseSha: string };
    writeProof(dir, { id, baseSha, tree: contentHash(git, worktree()), flags: [] } as unknown as Parameters<typeof writeProof>[1]);
    const body = join(root, "body.md");
    writeFileSync(body, "Fix.\n");

    const prs: { headRefName: string }[] = [];
    const github = port((args) => {
      const of = (flag: string) => args[args.indexOf(flag) + 1]!;
      if (args[1] === "create") {
        const pr = { url: "https://example.test/pr/1", body: of("--body"), headRefName: of("--head"), baseRefName: of("--base"), state: "OPEN" };
        prs.push({ ...pr, isCrossRepository: false } as (typeof prs)[number]);
        return pr.url;
      }
      const head = args.includes("--head") ? of("--head") : undefined;
      const found = prs.filter((p) => !head || p.headRefName === head);
      return JSON.stringify(found.map((p) => ({ ...p, headRefOid: git(["ls-remote", "origin", `refs/heads/${p.headRefName}`]).split("\t")[0] })));
    });
    const collect = () => runCollect([id, "--body", body], github);
    await collect();
    later();
    await expect(start()).rejects.toMatchObject({ exitCode: 6, message: expect.stringContaining(`ci flake collect ${id} --body <file>\` again`) });
    expect(existsSync(join(worktree(), "fix.ts"))).toBe(true);
    await collect();
    await runFinish([id, "--outcome", "fixed"], github);
    await start();
    expect(existsSync(join(worktree(), "fix.ts"))).toBe(false);
  });

  it("hashes worktree content, untracked files included, without touching the index", async () => {
    await start();
    const clean = contentHash(git, worktree());
    expect(clean).toBe(inTree(["rev-parse", "HEAD^{tree}"]));
    writeFileSync(join(worktree(), "new.ts"), "x\n");
    expect(contentHash(git, worktree())).not.toBe(clean);
    expect(inTree(["status", "--porcelain"])).toBe("?? new.ts");
  });
});
