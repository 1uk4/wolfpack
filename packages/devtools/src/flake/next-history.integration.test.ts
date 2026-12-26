import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runFlake } from "./flake.js";
import type { FlakePort } from "./port.js";

let repo = "";

function git(args: string[], date?: string): string {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...(date && { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) };
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd: repo,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const day = (d: number): string => `2026-02-${String(d).padStart(2, "0")}T00:00:00Z`;
const body = (label: string): string => Array.from({ length: 40 }, (_, i) => `// ${label} line ${i}\n`).join("");

function write(file: string, text: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
}

function commit(d: number, subject: string): void {
  git(["add", "-A"]);
  git(["commit", "-m", subject], day(d));
}

function move(from: string, to: string, d: number): void {
  mkdirSync(dirname(join(repo, to)), { recursive: true });
  git(["mv", from, to]);
  commit(d, `move to ${to}`);
}

const sighting = (file: string, name: string, runId: number, d: number) =>
  JSON.stringify({
    type: "sighting",
    testId: createHash("sha256").update(`${file}\n${name}`).digest("hex").slice(0, 12),
    file,
    name,
    project: "default",
    error: "Error: x",
    runId,
    attempt: 1,
    job: "vitest",
    sha: "abc",
    branch: "topic",
    date: day(d),
    url: "u",
    status: "confirmed",
  });

function next(lines: string[], args: string[] = [], prBodies: string[] = []) {
  const out: string[] = [];
  const port: FlakePort = {
    gh: () => JSON.stringify(prBodies.map((text) => ({ body: text, isCrossRepository: false }))),
    git: (a) => git(a),
    exists: (file) => existsSync(join(repo, file)),
    readLog: () => lines.join("\n"),
    appendLog: () => {},
    now: () => new Date(day(28)),
    print: (t) => out.push(t),
    warn: () => {},
  };
  runFlake(["next", "--json", ...args], port);
  return JSON.parse(out.at(-1)!) as { base: string; test: Record<string, unknown> | null };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "flake-history-"));
  git(["init", "-q", "-b", "main"]);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("flake next against git history", () => {
  it("counts failures before and after a chain of moves as one test at its current path", () => {
    write("a.test.ts", body("moved"));
    write("gone.test.ts", body("gone"));
    commit(1, "add");
    move("a.test.ts", "sub/a.test.ts", 3);
    move("sub/a.test.ts", "sub/a-renamed.test.ts", 5);
    git(["rm", "-q", "gone.test.ts"]);
    commit(6, "delete");
    const lines = [
      sighting("gone.test.ts", "gone", 1, 2),
      sighting("gone.test.ts", "gone", 2, 2),
      sighting("gone.test.ts", "gone", 3, 2),
      sighting("a.test.ts", "waits", 4, 2),
      sighting("sub/a-renamed.test.ts", "waits", 5, 7),
    ];
    expect(next(lines).test).toMatchObject({ file: "sub/a-renamed.test.ts", movedFrom: ["a.test.ts"], sightingsTotal: 2 });
    expect(next(lines.slice(3, 4)).test).toMatchObject({ file: "sub/a-renamed.test.ts", possiblyFixed: false, commitsTotal: 0 });
    // A marker written while the file sat at an earlier path still matches.
    const earlier = createHash("sha256").update("sub/a.test.ts\nwaits").digest("hex").slice(0, 12);
    expect(next(lines, [], [`flake-id: ${earlier}`]).test).toBeNull();
  });

  it("dates a fix by when it landed on the base branch, which defaults to the upstream", () => {
    write("a.test.ts", body("flaky"));
    commit(1, "add");
    git(["checkout", "-q", "-b", "fix"]);
    write("a.test.ts", body("flaky") + "// fixed\n");
    commit(2, "fix the wait");
    git(["checkout", "-q", "main"]);
    git(["merge", "-q", "--no-ff", "-m", "merge the fix", "fix"], day(9));
    git(["remote", "add", "origin", "."]);
    git(["update-ref", "refs/remotes/origin/main", "main"]);
    git(["branch", "-q", "--set-upstream-to=origin/main"]);
    git(["reset", "-q", "--hard", "HEAD~1"]);
    const lines = [sighting("a.test.ts", "waits", 1, 5)];
    expect(next(lines)).toMatchObject({ base: "origin/main", test: { possiblyFixed: true, reason: "file changed", commits: [{ subject: "merge the fix" }] } });
    expect(next(lines, ["--base", "HEAD"])).toMatchObject({ base: "HEAD", test: { possiblyFixed: false } });
  });

  it("gives a reused path's old failures to the file that moved away, also those dated after the move", () => {
    write("a.test.ts", body("first"));
    commit(1, "add");
    move("a.test.ts", "b.test.ts", 3);
    // A run of a branch cut before the move is dated after it and still names the old path.
    const late = [sighting("a.test.ts", "waits", 2, 4)];
    expect(next(late).test).toMatchObject({ file: "b.test.ts", movedFrom: ["a.test.ts"] });
    write("a.test.ts", body("second"));
    commit(5, "reuse the path");
    expect(next([sighting("a.test.ts", "waits", 1, 2)]).test).toMatchObject({ file: "b.test.ts", possiblyFixed: false, commitsTotal: 0 });
    expect(next([sighting("a.test.ts", "waits", 3, 7)]).test).toMatchObject({ file: "a.test.ts" });
  });

  it("counts a move that also edits the file as a change to it", () => {
    write("a.test.ts", body("edited"));
    commit(1, "add");
    git(["mv", "a.test.ts", "b.test.ts"]);
    write("b.test.ts", body("edited") + "// fixed\n");
    commit(3, "move and fix");
    expect(next([sighting("a.test.ts", "waits", 1, 2)]).test).toMatchObject({ file: "b.test.ts", possiblyFixed: true, reason: "file changed" });
  });

  it("does not offer a file the base moved or deleted just because a stale checkout still has it", () => {
    write("a.test.ts", body("moved"));
    write("gone.test.ts", body("gone"));
    commit(1, "add");
    git(["checkout", "-q", "-b", "stale"]);
    git(["checkout", "-q", "main"]);
    move("a.test.ts", "b.test.ts", 3);
    git(["rm", "-q", "gone.test.ts"]);
    commit(4, "delete");
    git(["checkout", "-q", "stale"]);
    const lines = [sighting("a.test.ts", "waits", 1, 2), sighting("gone.test.ts", "gone", 2, 2)];
    expect(next(lines, ["--base", "main"]).test).toBeNull();
  });
});
