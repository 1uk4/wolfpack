import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flakeRepo } from "./__fixtures__/flake-world.js";
import { runCollect } from "./collect.js";
import { runFinish } from "./finish.js";
import { writeProof } from "./proof.js";
import type { StartPort } from "./start.js";
import { contentHash } from "./state.js";

let fx: ReturnType<typeof flakeRepo>;
beforeEach(() => void (fx = flakeRepo()));
afterEach(() => fx.remove());

interface Pr {
  url: string;
  body: string;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  isDraft: boolean;
  state: "OPEN" | "MERGED" | "CLOSED";
}

function world() {
  const w = fx.world();
  const origin = join(fx.root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", origin]);
  fx.git(["remote", "add", "origin", origin]);
  fx.git(["push", "-q", "origin", "trunk:refs/heads/wolf/x"]);
  const template = JSON.parse(readFileSync(join(w.dir, "state.json"), "utf8")) as { baseSha: string };
  const remoteHead = (branch: string) => fx.git(["--git-dir", origin, "rev-parse", `refs/heads/${branch}`]).trim();

  const prs: Pr[] = [];
  const down = new Set<string>();
  const gh = (args: string[]): string => {
    const of = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1]! : undefined);
    const verb = args.slice(0, 2).join(" ");
    if (down.has(verb)) throw new Error("GitHub is down");
    if (verb === "pr list") {
      const state = of("--state") ?? "open";
      const found = prs.filter(
        (p) =>
          p.headRefName === (of("--head") ?? p.headRefName) &&
          p.baseRefName === (of("--base") ?? p.baseRefName) &&
          (state === "all" || p.state === state.toUpperCase()),
      );
      const oid = (branch: string) => (branches().includes(branch) ? remoteHead(branch) : "");
      return JSON.stringify(found.map((p) => ({ ...p, headRefOid: oid(p.headRefName) })));
    }
    if (verb === "pr create") {
      const url = `https://example.test/pr/${prs.length + 1}`;
      prs.push({ url, body: of("--body")!, headRefName: of("--head")!, baseRefName: of("--base")!, isCrossRepository: false, isDraft: false, state: "OPEN" });
      return `${url}\n`;
    }
    if (verb === "pr edit") {
      prs.find((p) => p.url === args[2])!.body = of("--body")!;
      return "";
    }
    throw new Error(`unexpected: ${args.join(" ")}`);
  };
  let log = "";
  const port: StartPort = { ...w.port, gh, readLog: () => log, appendLog: (_, text) => void (log += text) };

  function run(id: string, file: string, flags: string[] = []) {
    const dir = join(w.port.home, "runs", id);
    const tree = join(dir, "worktree");
    const branch = `flake/${id}`;
    mkdirSync(dir, { recursive: true });
    fx.git(["worktree", "add", "-q", "-b", branch, tree, template.baseSha]);
    writeFileSync(join(dir, "state.json"), JSON.stringify({ ...template, id, worktree: tree, branch, base: "origin/wolf/x", baseBranch: "wolf/x" }));
    const at = (args: string[]) => fx.git(["-C", tree, ...args]).trim();
    const prove = () => {
      at(["push", "-q", "origin", branch]);
      const proof = { id, baseSha: template.baseSha, tree: contentHash(fx.git, tree), flags };
      writeProof(dir, proof as unknown as Parameters<typeof writeProof>[1]);
    };
    writeFileSync(join(tree, file), `// fixed by ${id}\n`);
    at(["add", "-A"]);
    at(["commit", "-qm", `fix ${id}`]);
    prove();
    const body = join(fx.root, `${id}.md`);
    writeFileSync(body, `Fix of ${id}.\n\nflake-id: ${id}\n`);
    const state = () => JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as { collected?: { branch: string; sha: string } };
    return {
      ...{ id, tree, at, prove, body, state },
      collect: () => runCollect([id, "--body", body], port),
      finish: (outcome: string) => runFinish([id, "--outcome", outcome], port),
    };
  }
  const worktrees = () => fx.git(["worktree", "list"]).trim().split("\n").length;
  const branches = () => fx.git(["--git-dir", origin, "branch", "--list", "--format=%(refname:short)", "flake/collected-*"]).trim().split("\n").filter(Boolean);
  const ids = (text: string) => [...text.matchAll(/flake-id: (\w+)/g)].map((m) => m[1]);
  const land = (branch: string) => {
    const head = remoteHead(branch);
    const more = fx
      .git(["--git-dir", origin, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit-tree", `${head}^{tree}`, "-p", head, "-m", "more"])
      .trim();
    fx.git(["--git-dir", origin, "update-ref", `refs/heads/${branch}`, more]);
    return more;
  };
  const drop = (branch: string) => fx.git(["--git-dir", origin, "update-ref", "-d", `refs/heads/${branch}`]);
  const commits = (branch: string) => Number(fx.git(["--git-dir", origin, "rev-list", "--count", `wolf/x..${branch}`]));
  return { ...w, port, origin, prs, down, run, worktrees, branches, remoteHead, ids, land, drop, commits };
}

const A = "aaaaaaaaaaaa";
const B = "bbbbbbbbbbbb";

describe("ci flake collect", () => {
  it("puts two proven fixes into one pull request, and both finish as fixed only while it holds them", async () => {
    const w = world();
    const a = w.run(A, "a.txt");
    const b = w.run(B, "b.txt");
    await a.collect();
    await b.collect();
    expect(w.prs).toHaveLength(1);
    const pr = w.prs[0]!;
    expect(pr.headRefName).toMatch(/^flake\/collected-\d{4}-\d{2}-\d{2}$/);
    expect(pr.baseRefName).toBe("wolf/x");
    expect(w.ids(pr.body)).toEqual([A, B]);
    expect(fx.git(["--git-dir", w.origin, "show", `${pr.headRefName}:a.txt`])).toBe(`// fixed by ${A}\n`);
    expect(fx.git(["--git-dir", w.origin, "show", `${pr.headRefName}:b.txt`])).toBe(`// fixed by ${B}\n`);
    for (const outcome of ["failed", "parked"]) await expect(a.finish(outcome)).rejects.toMatchObject({ exitCode: 5 });

    const head = w.remoteHead(pr.headRefName);
    const body = pr.body;
    fx.git(["--git-dir", w.origin, "update-ref", `refs/heads/${pr.headRefName}`, "refs/heads/wolf/x"]);
    await expect(b.finish("fixed")).rejects.toMatchObject({ exitCode: 1 });
    fx.git(["--git-dir", w.origin, "update-ref", `refs/heads/${pr.headRefName}`, head]);
    pr.body = body.replace(`flake-id: ${B}`, "");
    await expect(b.finish("fixed")).rejects.toMatchObject({ exitCode: 1 });
    pr.body = body;

    await a.finish("fixed");
    await b.finish("fixed");
    expect([existsSync(a.tree), existsSync(b.tree)]).toEqual([false, false]);
    expect(w.out.at(-1)).toContain(pr.url);
  });

  it("refuses what keeps its own pull request: a flagged proof, a merge commit, a body naming another flake", async () => {
    const w = world();
    await expect(w.run(A, "a.txt", ["a.test.ts: sleep added"]).collect()).rejects.toMatchObject({ exitCode: 4 });

    const merged = w.run(B, "b.txt");
    const side = merged.at(["commit-tree", "HEAD~1^{tree}", "-p", "HEAD~1", "-m", "side"]);
    merged.at(["merge", "-q", "--no-ff", "-m", "merge", side]);
    merged.prove();
    await expect(merged.collect()).rejects.toThrow("merge commit");

    const other = w.run("cccccccccccc", "c.txt");
    writeFileSync(other.body, `flake-id: cccccccccccc\nflake-id: ${A}\n`);
    await expect(other.collect()).rejects.toMatchObject({ exitCode: 2 });

    expect(w.branches()).toEqual([]);
    expect(w.prs).toEqual([]);
  });

  it("leaves everything as it was when the fix conflicts or the pull request's branch has moved", async () => {
    const w = world();
    await w.run(A, "same.txt").collect();
    const [branch] = w.branches();
    const head = w.remoteHead(branch!);
    const b = w.run(B, "same.txt");
    const before = w.worktrees();
    await expect(b.collect()).rejects.toThrow(/conflict.*own pull request/s);

    const moved = fx
      .git(["--git-dir", w.origin, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit-tree", `${head}^{tree}`, "-p", head, "-m", "more"])
      .trim();
    const git = w.port.git;
    w.port.git = (args, env) => (args[0] === "ls-remote" && args.at(-1) === `refs/heads/${branch}` ? `${moved}\trefs/heads/${branch}\n` : git(args, env));
    await expect(b.collect()).rejects.toThrow(/moved.*own pull request/s);

    expect(w.remoteHead(branch!)).toBe(head);
    expect(w.worktrees()).toBe(before);
    expect(b.state().collected).toBeUndefined();
    expect(w.ids(w.prs[0]!.body)).toEqual([A]);
  });

  it("adds no second commit or line when run again, also after creating or editing the pull request failed", async () => {
    const w = world();
    const a = w.run(A, "a.txt");
    w.down.add("pr create");
    await expect(a.collect()).rejects.toThrow("GitHub is down");
    const first = a.state().collected!;
    w.down.clear();
    await a.collect();
    await a.collect();
    expect(w.remoteHead(first.branch)).toBe(first.sha);

    const b = w.run(B, "b.txt");
    w.down.add("pr edit");
    await expect(b.collect()).rejects.toThrow("GitHub is down");
    const second = b.state().collected!;
    w.down.clear();
    await b.collect();
    await b.collect();
    expect(w.remoteHead(second.branch)).toBe(second.sha);
    expect(w.prs).toHaveLength(1);
    expect(w.ids(w.prs[0]!.body)).toEqual([A, B]);

    writeFileSync(join(b.tree, "b.txt"), "// another try\n");
    b.at(["commit", "-qam", "again"]);
    b.prove();
    await expect(b.collect()).rejects.toThrow(/earlier commit is still in https:\/\/example\.test\/pr\/1/);
  });

  it("sends a run whose pull request was left incomplete back to collect", async () => {
    const w = world();
    const a = w.run(A, "a.txt");
    w.down.add("pr create");
    await expect(a.collect()).rejects.toThrow("GitHub is down");
    await expect(a.finish("fixed")).rejects.toThrow(`ci flake collect ${A} --body <file>\` again`);
    w.down.clear();
    await a.collect();
    const b = w.run(B, "b.txt");
    w.down.add("pr edit");
    await expect(b.collect()).rejects.toThrow("GitHub is down");
    const again = `ci flake collect ${B} --body <file>\` again`;
    for (const outcome of ["fixed", "failed", "parked"]) await expect(b.finish(outcome)).rejects.toThrow(again);
    w.down.clear();
    await b.collect();
    await b.finish("fixed");
    expect(existsSync(b.tree)).toBe(false);
  });

  it("adds nothing twice after a push that reported an error, and starts afresh after one that did not land", async () => {
    const w = world();
    const git = w.port.git;
    const push = (lands: boolean) => {
      w.port.git = (args, env) => {
        if (!args.includes("push")) return git(args, env);
        if (lands) git(args, env);
        throw new Error("connection lost");
      };
    };
    const a = w.run(A, "a.txt");
    push(false);
    await expect(a.collect()).rejects.toThrow("connection lost");
    w.port.git = git;
    await a.collect();
    const [branch] = w.branches();
    expect(w.commits(branch!)).toBe(1);

    const b = w.run(B, "b.txt");
    push(true);
    await expect(b.collect()).rejects.toThrow(`ci flake collect ${B} --body <file>\` again`);
    w.port.git = git;
    await b.collect();
    expect(w.commits(branch!)).toBe(2);
    expect(w.ids(w.prs[0]!.body)).toEqual([A, B]);
    await b.finish("fixed");
    expect(existsSync(b.tree)).toBe(false);
  });

  it("takes a fix whose shared pull request was merged, with its branch kept or deleted", async () => {
    const w = world();
    const a = w.run(A, "a.txt");
    const b = w.run(B, "b.txt");
    await a.collect();
    await b.collect();
    const pr = w.prs[0]!;
    fx.git(["--git-dir", w.origin, "update-ref", "refs/heads/wolf/x", `refs/heads/${pr.headRefName}`]);
    pr.state = "MERGED";

    for (const outcome of ["failed", "parked"])
      await expect(a.finish(outcome)).rejects.toMatchObject({ exitCode: 5, message: expect.stringContaining("finish as fixed") });
    await a.collect();
    expect(w.out.at(-1)).toContain("already merged");
    await a.finish("fixed");

    w.drop(pr.headRefName);
    pr.body = pr.body.replace(`flake-id: ${B}`, "");
    await b.collect();
    expect(w.out.at(-1)).toContain("already merged");
    await b.finish("fixed");
    expect([existsSync(a.tree), existsSync(b.tree)]).toEqual([false, false]);
    expect(w.branches()).toEqual([]);
    expect(w.prs).toHaveLength(1);
  });

  it("leaves a shared pull request closed without a merge alone, and gives the next flake a new branch", async () => {
    const w = world();
    const a = w.run(A, "a.txt");
    await a.collect();
    const pr = w.prs[0]!;
    const head = w.remoteHead(pr.headRefName);
    pr.state = "CLOSED";
    const closed = /closed without merging: finish as failed/;
    await expect(a.collect()).rejects.toThrow(closed);
    await expect(a.finish("fixed")).rejects.toThrow(closed);
    expect(w.remoteHead(pr.headRefName)).toBe(head);
    expect(w.prs).toHaveLength(1);

    await w.run(B, "b.txt").collect();
    expect(w.prs[1]!.headRefName).toBe(`${pr.headRefName}-2`);
    w.drop(pr.headRefName);
    await expect(a.collect()).rejects.toThrow(closed);
    await a.finish("failed");
    expect(existsSync(a.tree)).toBe(false);
  });

  it("does not overwrite a commit that landed on the shared branch during collect", async () => {
    const w = world();
    await w.run(A, "a.txt").collect();
    const [branch] = w.branches();
    const git = w.port.git;
    let landed = "";
    w.port.git = (args, env) => {
      if (args.includes("push")) landed = w.land(branch!);
      return git(args, env);
    };
    await expect(w.run(B, "b.txt").collect()).rejects.toThrow(/could not push/);
    expect(landed).not.toBe("");
    expect(w.remoteHead(branch!)).toBe(landed);
  });
});
