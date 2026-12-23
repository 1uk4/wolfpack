import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureFresh, writeStamp } from "./self-rebuild.js";

let root: string;
let pkgDir: string;
let builds: number;
let runs: { argv: string[]; env: NodeJS.ProcessEnv }[];
let warnings: string[];
let lockHeldDuringRun: boolean[];

const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root, stdio: "ignore" });
const edit = (text: string) => writeFileSync(join(root, "packages", "lib", "a.ts"), text);
const commit = (text: string) => {
  edit(text);
  git("commit", "-q", "-am", text);
};
const call = (o: { build?: number; lockWaitMs?: number; env?: NodeJS.ProcessEnv } = {}) =>
  ensureFresh({
    argv: ["status"],
    pkgDir,
    env: o.env ?? {},
    lockWaitMs: o.lockWaitMs ?? 0,
    warn: (l) => warnings.push(l),
    build: () => {
      builds++;
      return o.build ?? 0;
    },
    run: (_bin, argv, env) => {
      runs.push({ argv, env });
      lockHeldDuringRun.push(existsSync(join(pkgDir, ".rebuild.lock")));
      return { status: 3, signal: null };
    },
  });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "wp-selfrebuild-")));
  pkgDir = join(root, "packages", "cli");
  mkdirSync(join(root, "packages", "lib"), { recursive: true });
  mkdirSync(join(pkgDir, "dist"), { recursive: true });
  writeFileSync(join(root, ".gitignore"), "dist/\n");
  writeFileSync(join(pkgDir, "package.json"), "{}\n");
  git("init", "-q");
  edit("v1");
  git("add", ".");
  git("commit", "-q", "-m", "v1");
  writeStamp(pkgDir);
  builds = 0;
  runs = [];
  warnings = [];
  lockHeldDuringRun = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("ensureFresh", () => {
  it("rebuilds a stale checkout once, re-runs the CLI with the guard env and returns its exit code", () => {
    expect(call()).toBeUndefined(); // stamp matches: nothing to do
    commit("v2");
    expect(call()).toEqual({ exit: 3 });
    expect(builds).toBe(1);
    expect(runs[0]!.argv.slice(-1)).toEqual(["status"]);
    expect(runs[0]!.env.WOLFPACK_NO_SELF_REBUILD).toBe("1");
    expect(call()).toBeUndefined();
    expect(builds).toBe(1);
    expect(lockHeldDuringRun).toEqual([false]); // the lock is released before the CLI re-runs
  });

  it("does nothing with WOLFPACK_NO_SELF_REBUILD=1", () => {
    commit("v2");
    expect(call({ env: { WOLFPACK_NO_SELF_REBUILD: "1" } })).toBeUndefined();
    expect(builds).toBe(0);
  });

  it("sees a further edit on an already dirty tree", () => {
    edit("dirty1");
    writeStamp(pkgDir);
    expect(call()).toBeUndefined();
    edit("dirty2");
    expect(call()).toEqual({ exit: 3 });
    expect(builds).toBe(1);
  });

  it("waits for a live lock, then continues with the old build", () => {
    commit("v2");
    writeFileSync(join(pkgDir, ".rebuild.lock"), String(process.pid));
    expect(call({ lockWaitMs: 300 })).toBeUndefined();
    expect(builds).toBe(0);
    expect(existsSync(join(pkgDir, ".rebuild.lock"))).toBe(true); // not ours: left alone
  });

  it("reclaims a lock whose process is dead", () => {
    commit("v2");
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(join(pkgDir, ".rebuild.lock"), String(dead));
    expect(call()).toEqual({ exit: 3 });
    expect(builds).toBe(1);
    expect(existsSync(join(pkgDir, ".rebuild.lock"))).toBe(false);
  });

  it("does not retry a failed rebuild for the same content, but retries after another edit", () => {
    commit("v2");
    expect(call({ build: 1 })).toBeUndefined();
    expect(call({ build: 1 })).toBeUndefined();
    expect(builds).toBe(1);
    expect(warnings.filter((w) => w.includes("failed earlier"))).toHaveLength(1); // once per failure hash
    commit("v3");
    expect(call()).toEqual({ exit: 3 });
    expect(builds).toBe(2);
  });
});
