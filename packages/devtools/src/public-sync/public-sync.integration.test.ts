// wolfpack-test: no-cache
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = resolve(__dirname, "public-sync.mjs");
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=Maint", "-c", "user.email=m@x.test", ...a], { cwd, encoding: "utf8" }).trim();
const sync = (cwd: string, ...a: string[]) => {
  try {
    const out = execFileSync("node", [script, ...a], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_AUTHOR_NAME: "Maint", GIT_AUTHOR_EMAIL: "m@x.test", GIT_COMMITTER_NAME: "Maint", GIT_COMMITTER_EMAIL: "m@x.test" },
    });
    return { code: 0, out };
  } catch (e: any) {
    return { code: e.status as number, out: String(e.stdout) + String(e.stderr) };
  }
};
const exp = (cwd: string, ...a: string[]) => sync(cwd, "export", ...a, "--use-git-identity");
function put(d: string, files: Record<string, string>) {
  for (const [f, c] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), c);
  }
}
function repo(files: Record<string, string>) {
  const d = mkdtempSync(join(tmpdir(), "psync-"));
  dirs.push(d);
  g(d, "init", "-q", "-b", "main");
  put(d, { "public-export.exclude": "secret/\n.github/privacy-denylist.txt\n", ".github/privacy-denylist.txt": "term\tZZPRIVATE\n", ...files });
  g(d, "add", "-A");
  g(d, "commit", "-qm", "base");
  return d;
}

describe("public-sync import", () => {
  it("applies a public commit on public-pr/pr-<n>, keeping its author, subject and a Public-PR trailer", () => {
    const d = repo({ "a.txt": "one\n" });
    g(d, "branch", "wolf/1uk4");
    put(d, { "a.txt": "two\n" });
    g(d, "add", "-A");
    g(d, "commit", "-qm", "Fix a", "--author", "Ext <ext@x.test>");
    expect(sync(d, "import", "HEAD", "--base", "wolf/1uk4", "--pr", "7").code).toBe(0);
    expect(g(d, "log", "-1", "--format=%an <%ae>|%s", "public-pr/pr-7")).toBe("Ext <ext@x.test>|Fix a");
    expect(g(d, "log", "-1", "--format=%B", "public-pr/pr-7")).toContain("Public-PR: 7");
    expect(g(d, "show", "public-pr/pr-7:a.txt")).toBe("two");
  });

  it("keeps the feature commit's subject and author when the public ref is a merge commit", () => {
    const d = repo({ "a.txt": "one\n" });
    g(d, "branch", "wolf/1uk4");
    g(d, "checkout", "-q", "-b", "feat");
    put(d, { "a.txt": "two\n" });
    g(d, "add", "-A");
    g(d, "commit", "-qm", "Feature x", "--author", "Ext <ext@x.test>");
    g(d, "checkout", "-q", "main");
    g(d, "merge", "--no-ff", "-qm", "Merge pull request #3", "feat");
    expect(sync(d, "import", "HEAD", "--base", "wolf/1uk4", "--pr", "3").code).toBe(0);
    expect(g(d, "log", "-1", "--format=%an <%ae>|%s", "public-pr/pr-3")).toBe("Ext <ext@x.test>|Feature x");
  });

  it("refuses a public change that touches an excluded path", () => {
    const d = repo({ "a.txt": "one\n" });
    g(d, "branch", "wolf/1uk4");
    put(d, { "secret/x.txt": "hi\n" });
    g(d, "add", "-A");
    g(d, "commit", "-qm", "sneaky");
    const r = sync(d, "import", "HEAD", "--base", "wolf/1uk4");
    expect(r.code).toBe(1);
    expect(r.out).toContain("secret/x.txt");
  });
});

describe("public-sync export", () => {
  it("drops excluded files and AI co-author trailers from the initial commit", () => {
    const d = repo({ "a.txt": "one\n", "secret/s.txt": "s\n" });
    const r = exp(d, "main", "--initial", "--message", "Initial");
    expect(r.code).toBe(0);
    const files = g(d, "ls-tree", "-r", "--name-only", "public-initial").split("\n");
    expect(files).toContain("a.txt");
    expect(files).not.toContain("secret/s.txt");
    expect(g(d, "log", "-1", "--format=%an|%B", "public-initial")).toBe("Maint|Initial");
  });

  it("parents onto the public branch, lists changes in a dry run, and is a no-op when unchanged", () => {
    const d = repo({ "a.txt": "one\n", "secret/s.txt": "s\n" });
    exp(d, "main", "--initial", "--message", "Initial");
    g(d, "branch", "pubmain", "public-initial");
    put(d, { "a.txt": "two\n", "secret/s.txt": "t\n" });
    g(d, "add", "-A");
    g(d, "commit", "-qm", "next");
    const before = g(d, "rev-parse", "pubmain");
    const dry = exp(d, "main", "--public-branch", "pubmain", "--message", "Sync", "--dry-run");
    expect(dry.out).toMatch(/M\ta\.txt/);
    expect(dry.out).not.toContain("secret");
    expect(g(d, "rev-parse", "pubmain")).toBe(before);
    expect(exp(d, "main", "--public-branch", "pubmain", "--message", "Sync").code).toBe(0);
    expect(g(d, "rev-parse", "pubmain^")).toBe(before);
    expect(exp(d, "main", "--public-branch", "pubmain", "--message", "Sync").out).toContain("unchanged");
  });

  it("refuses to export a tree containing a denylisted term", () => {
    const d = repo({ "a.txt": "has ZZPRIVATE inside\n" });
    const r = exp(d, "main", "--initial", "--message", "x");
    expect(r.code).toBe(1);
    expect(r.out).toContain("a.txt:1");
  });

  it("refuses a denylisted term in the commit message", () => {
    const d = repo({ "a.txt": "one\n" });
    const r = exp(d, "main", "--initial", "--message", "about ZZPRIVATE");
    expect(r.code).toBe(1);
    expect(r.out).toContain("commit message");
  });

  it("refuses a denylisted term in the author identity", () => {
    const d = repo({ "a.txt": "one\n" });
    const r = sync(d, "export", "main", "--initial", "--message", "x", "--author-name", "ZZPRIVATE Bob", "--author-email", "b@x.test");
    expect(r.code).toBe(1);
    expect(r.out).toContain("<author>");
  });

  it("refuses --initial when public-initial exists", () => {
    const d = repo({ "a.txt": "one\n" });
    expect(exp(d, "main", "--initial", "--message", "x").code).toBe(0);
    const r = exp(d, "main", "--initial", "--message", "x");
    expect(r.code).toBe(1);
    expect(r.out).toContain("already exists");
  });

  it("refuses without an explicit identity", () => {
    const d = repo({ "a.txt": "one\n" });
    const r = sync(d, "export", "main", "--initial", "--message", "x");
    expect(r.code).toBe(1);
    expect(r.out).toContain("--author-name");
  });

  it("refuses when the public branch is checked out", () => {
    const d = repo({ "a.txt": "one\n" });
    g(d, "branch", "pubmain");
    g(d, "checkout", "-q", "pubmain");
    const r = exp(d, "main", "--public-branch", "pubmain", "--message", "x");
    expect(r.code).toBe(1);
    expect(r.out).toContain("checked out");
  });

  it("refuses a submodule entry naming its path", () => {
    const d = repo({ "a.txt": "one\n" });
    g(d, "update-index", "--add", "--cacheinfo", "160000,1234567890123456789012345678901234567890,vendor/sub");
    g(d, "commit", "-qm", "gitlink");
    const r = exp(d, "main", "--initial", "--message", "x");
    expect(r.code).toBe(1);
    expect(r.out).toContain("vendor/sub");
  });

  it("strips AI co-author trailers but keeps a human co-author, and leaves HEAD, index and tree untouched", () => {
    const d = repo({ "a.txt": "one\n" });
    put(d, { "dirty.txt": "wip\n" });
    const head = g(d, "rev-parse", "HEAD");
    const status = g(d, "status", "--porcelain");
    const msg = "Sync\n\nCo-authored-by: Claude <noreply@anthropic.com>\nCo-authored-by: Copilot <copilot@github.com>\nCo-authored-by: Ann <ann@x.test>";
    expect(exp(d, "main", "--initial", "--message", msg).code).toBe(0);
    expect(g(d, "log", "-1", "--format=%B", "public-initial")).toBe("Sync\n\nCo-authored-by: Ann <ann@x.test>");
    expect(g(d, "rev-parse", "HEAD")).toBe(head);
    expect(g(d, "status", "--porcelain")).toBe(status);
  });
});

describe("public-sync import safety", () => {
  it("refuses a delete or rename out of an excluded path", () => {
    const d = repo({ "a.txt": "one\n", "secret/s.txt": "s\n" });
    g(d, "branch", "wolf/1uk4");
    g(d, "mv", "secret/s.txt", "s.txt");
    g(d, "commit", "-qm", "move out");
    const r = sync(d, "import", "HEAD", "--base", "wolf/1uk4");
    expect(r.code).toBe(1);
    expect(r.out).toContain("secret/s.txt");
  });

  it("leaves no branch or worktree behind when the patch does not apply", () => {
    const d = repo({ "a.txt": "one\n" });
    g(d, "branch", "wolf/1uk4");
    put(d, { "a.txt": "two\n" });
    g(d, "add", "-A");
    g(d, "commit", "-qm", "public edit");
    g(d, "checkout", "-q", "wolf/1uk4");
    put(d, { "a.txt": "three\n" });
    g(d, "add", "-A");
    g(d, "commit", "-qm", "private edit");
    g(d, "checkout", "-q", "main");
    const r = sync(d, "import", "HEAD", "--base", "wolf/1uk4", "--pr", "9");
    expect(r.code).toBe(1);
    expect(g(d, "branch", "--list", "public-pr/*")).toBe("");
    expect(g(d, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  });
});
