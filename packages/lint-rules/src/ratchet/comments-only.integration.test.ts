import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("./comments-only.mjs", import.meta.url));
const env = "@vitest-" + "environment";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "comments-only-"));
  dirs.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, stdio: "ignore" });
  const write = (more: Record<string, string>) => {
    for (const [p, c] of Object.entries(more)) writeFileSync(join(root, p), c);
  };
  write(files);
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "c");
  const runIn = (dir: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd: join(root, dir), encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const run = (...args: string[]) => runIn(".", ...args);
  return { root, write, run, runIn, remove: (f: string) => rmSync(join(root, f)) };
}

function change(before: string, after: string, file = "a.tsx") {
  const r = repo({ [file]: before });
  r.write({ [file]: after });
  return r.run();
}

describe("check:comments-only", () => {
  it("passes comments deleted, shortened and added, with the lines rejoined as a formatter would", () => {
    const r = repo({
      "a.ts": "// one\n// two\nexport const a = [\n  1, // first\n  2,\n];\n",
      "b.js": "export const b = 1;\n",
      "c.tsx": "export const c = () => (\n  // why\n  <p>\n    {/* note */}\n    <b>hi</b>\n  </p>\n);\n",
    });
    r.write({
      "a.ts": "// one\nexport const a = [1, 2];\n",
      "b.js": "/** new */\nexport const b = /* mid */ 1;\n",
      "c.tsx": "export const c = () => <p>\n    <b>hi</b>\n  </p>;\n",
    });
    expect(r.run()).toEqual({ code: 0, out: "comments only: 3 file(s) compared\n" });
  });

  it("names changed code with its first line, and added, deleted and non-source files", () => {
    const r = repo({ "a.ts": "export const a = 1;\nexport const b = 2;\n", "gone.ts": "1;\n", "n.md": "x\n", "same.ts": "// c\n1;\n" });
    r.write({ "a.ts": "export const a = 1;\nexport const b = 3;\n", "new.ts": "1;\n", "n.md": "y\n", "same.ts": "1;\n" });
    r.remove("gone.ts");
    const { code, out } = r.run("HEAD");
    expect(code).toBe(1);
    expect(out.trim().split("\n").sort()).toEqual([
      "a.ts:2: not only comments: export const b = 3;",
      "gone.ts: not only comments (deleted)",
      "n.md: not only comments (not a source file)",
      "new.ts: not only comments (added)",
    ]);
    expect(r.run("--", "same.ts")).toEqual({ code: 0, out: "comments only: 1 file(s) compared\n" });
  });

  it.each([
    ["a string", 'f("a // b");', 'f("a // c");'],
    ["a regex", "f(/a\\/*b*/);", "f(/a\\/*c*/);"],
    ["JSX spacing", "f(<p>a{/* c */} b</p>);", "f(<p>a{/* c */}b</p>);"],
  ])("counts what only looks like a comment in %s as code", (_, before, after) => {
    expect(change(before, after).code).toBe(1);
  });

  it.each([
    ["a lint directive", "// eslint-disable-next-line no-console\nf();\n", "f();\n"],
    ["a type directive's place", "// @ts-ignore\nf();\ng();\n", "f();\n// @ts-ignore\ng();\n"],
    ["a test environment", `/** ${env} jsdom */\nf();\n`, `/** ${env} node */\nf();\n`],
    ["a directive before a closing doc comment", "f();\n// @ts-nocheck\n/** d */\n", "f();\n/** d */\n"],
    ["a shebang", "#!/usr/bin/env node\nf();\n", "#!/usr/bin/env bun\nf();\n"],
    ["a boundary marker", "// boundary-allow: paths: temp files.\nf();\n", "f();\n"],
    ["a lint configuration comment", "/* eslint no-console: off */\nf();\n", "f();\n"],
    ["a licence header", "// Copyright (c) 2026 Someone\n\nf();\n", "f();\n"],
  ])("reports a removed or changed %s", (_, before, after) => {
    expect(change(before, after).code).toBe(1);
  });

  it("passes a deleted comment that closes a file", () => {
    expect(change("f();\n/** d */\n", "f();\n").code).toBe(0);
  });

  it("lists new files of the whole repo when run from a subfolder", () => {
    const r = repo({ "a.ts": "1;\n" });
    mkdirSync(join(r.root, "sub"));
    r.write({ "new.ts": "1;\n" });
    expect(r.runIn("sub")).toEqual({ code: 1, out: "new.ts: not only comments (added)\n" });
  });

  it("reports a changed mode and a file turned into a symlink", () => {
    const r = repo({ "run.ts": "1;\n", "link.ts": "same.ts", "same.ts": "1;\n" });
    chmodSync(join(r.root, "run.ts"), 0o755);
    r.remove("link.ts");
    symlinkSync("same.ts", join(r.root, "link.ts"));
    const { code, out } = r.run();
    expect([code, out.trim().split("\n").sort()]).toEqual([1, ["link.ts: not only comments (mode changed)", "run.ts: not only comments (mode changed)"]]);
  });

  it("errors on a named file that git ignores", () => {
    const r = repo({ ".gitignore": "skip.ts\n" });
    r.write({ "skip.ts": "1;\n" });
    expect(r.run("--", "skip.ts")).toEqual({ code: 2, out: "git ignores this file: skip.ts\n" });
  });

  it("reports a removed comment that changes where a statement ends", () => {
    const { code, out } = change("function f() {\n  return /*\n  */ 1;\n}\n", "function f() {\n  return 1;\n}\n", "a.js");
    expect([code, out.includes("a.js:")]).toEqual([1, true]);
  });

  it("errors on a file it cannot parse and on an unknown base", () => {
    const broken = change("f();\n", "f(;\n", "a.ts");
    expect([broken.code, broken.out.includes("cannot parse a.ts")]).toEqual([2, true]);
    const unknown = repo({ "a.ts": "1;\n" }).run("no-such-base");
    expect([unknown.code, unknown.out.includes("unknown base: no-such-base")]).toEqual([2, true]);
  });
});
