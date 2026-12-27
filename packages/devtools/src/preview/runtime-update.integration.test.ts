import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain .mjs script
import { buildCommands, classify, runUpdate } from "./runtime-update.mjs";
// @ts-expect-error plain .mjs script
import { restartConsole } from "./runtime-preview-console.mjs";

let tmp: string;
let main: string, intWt: string, rtWt: string, origin: string;
const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
const commit = (cwd: string, file: string, body: string, msg = `edit ${file}`) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), body);
  g(cwd, "add", file);
  g(cwd, "commit", "-q", "-m", msg);
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rtupd-")));
  origin = path.join(tmp, "origin.git");
  g(tmp, "init", "-q", "--bare", "-b", "main", origin);
  main = path.join(tmp, "main");
  g(tmp, "init", "-q", "-b", "main", main);
  g(main, "config", "user.email", "t@t");
  g(main, "config", "user.name", "t");
  g(main, "remote", "add", "origin", origin);
  commit(main, "README.md", "hi");
  commit(main, "shared.txt", "base\n");
  g(main, "branch", "wolf/1uk4");
  g(main, "branch", "stable");
  g(main, "push", "-q", "origin", "stable");
  intWt = path.join(tmp, "int");
  rtWt = path.join(tmp, "rt");
  g(main, "worktree", "add", "-q", intWt, "wolf/1uk4");
  g(main, "worktree", "add", "-q", rtWt, "stable");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The owner merges a release on GitHub: stable on origin moves. Done from a separate clone, like the owner's merge would. */
const ownerMerges = (file: string, body = "x") => {
  const clone = path.join(tmp, "owner");
  if (!fs.existsSync(clone)) {
    g(tmp, "clone", "-q", "-b", "stable", origin, clone);
    g(clone, "config", "user.email", "o@o");
    g(clone, "config", "user.name", "o");
  }
  commit(clone, file, body);
  g(clone, "push", "-q", "origin", "stable");
  return g(clone, "rev-parse", "HEAD");
};

const steps = () => ({ build: vi.fn(), refreshExtensions: vi.fn(async () => []), restartPreviewConsole: vi.fn() });
const run = (argv: string[], s = steps()) => {
  const logs: string[] = [];
  const warns: string[] = [];
  return runUpdate({
    argv,
    env: { WOLVES_DIR: path.join(tmp, "wolves") },
    cwd: intWt,
    steps: s,
    log: (m: string) => logs.push(m),
    warn: (m: string) => warns.push(m),
  }).then((r: any) => ({ r, logs, warns, s }));
};

describe("runtime-update", () => {
  it("fetches, fast-forwards the stable worktree to origin/stable and builds; it never pushes and never touches wolf/1uk4", async () => {
    const owner = ownerMerges("apps/console/a.tsx");
    const intBefore = g(intWt, "rev-parse", "HEAD");
    const { r, s } = await run([]);
    expect(r.exitCode).toBe(0);
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(owner);
    expect(s.build).toHaveBeenCalledWith(rtWt);
    expect(r.classification.action).toBe("reload");
    expect(r).not.toHaveProperty("pushed");
    expect(g(intWt, "rev-parse", "HEAD")).toBe(intBefore);
    expect(g(origin, "rev-parse", "stable")).toBe(owner);
    expect(g(origin, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/stable");
  });

  it("restarts the preview console agent after a real update's build, and never on a dry run", async () => {
    ownerMerges("apps/console/a.tsx");
    const order: string[] = [];
    const s = steps();
    s.build.mockImplementation(() => void order.push("build"));
    s.restartPreviewConsole.mockImplementation(() => void order.push("restart"));
    await run([], s);
    expect(order).toEqual(["build", "restart"]);
    expect(s.restartPreviewConsole).toHaveBeenCalledWith(rtWt);
    const dry = await run(["--dry-run"]);
    expect(dry.s.restartPreviewConsole).not.toHaveBeenCalled();
  });

  it("--sha <commit> checks out exactly that commit (detached) from origin's branches and builds, so the main channel runs what its manifest names", async () => {
    const clone = path.join(tmp, "owner2");
    g(tmp, "clone", "-q", "-b", "stable", origin, clone);
    g(clone, "config", "user.email", "o@o");
    g(clone, "config", "user.name", "o");
    g(clone, "checkout", "-q", "-b", "wolf/1uk4");
    commit(clone, "apps/console/m.tsx", "m");
    const sha = g(clone, "rev-parse", "HEAD");
    commit(clone, "later.txt", "later");
    g(clone, "push", "-q", "origin", "wolf/1uk4");
    const { r, s } = await run(["--sha", sha]);
    expect(r.exitCode).toBe(0);
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(sha);
    expect(g(rtWt, "branch", "--show-current")).toBe("");
    expect(s.build).toHaveBeenCalledWith(rtWt);
    const bad = await run(["--sha", "0123456789abcdef0123456789abcdef01234567"]);
    expect(bad.r.exitCode).toBe(1);
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(sha);
    // A short sha is refused: the manifest names a full commit id.
    expect((await run(["--sha", sha.slice(0, 7)])).r.exitCode).toBe(1);
  });

  it("--sha with --versions records the manifest's per-component versions for the checked-out sha in runtime-release.json", async () => {
    const clone = path.join(tmp, "owner3");
    g(tmp, "clone", "-q", "-b", "stable", origin, clone);
    g(clone, "config", "user.email", "o@o");
    g(clone, "config", "user.name", "o");
    g(clone, "checkout", "-q", "-b", "wolf/1uk4");
    commit(clone, "apps/console/r.tsx", "r");
    const sha = g(clone, "rev-parse", "HEAD");
    g(clone, "push", "-q", "origin", "wolf/1uk4");
    const file = path.join(tmp, "runtime-release.json");
    const logs: string[] = [];
    const r = await runUpdate({
      argv: ["--sha", sha, "--versions", "console=0.1.20-main.3,hubd=0.1.15,workerd=0.1.6,wolfd=0.1.15"],
      env: { WOLVES_DIR: path.join(tmp, "wolves"), WOLFPACK_RUNTIME_RELEASE_FILE: file },
      cwd: intWt,
      steps: steps(),
      log: (m: string) => logs.push(m),
      warn: () => {},
    });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      sha,
      channel: "main",
      versions: { console: "0.1.20-main.3", hubd: "0.1.15", workerd: "0.1.6", wolfd: "0.1.15" },
    });
  });

  it("--sha refuses a commit that exists locally but is on no origin branch any more", async () => {
    const clone = path.join(tmp, "owner3");
    g(tmp, "clone", "-q", "-b", "stable", origin, clone);
    g(clone, "config", "user.email", "o@o");
    g(clone, "config", "user.name", "o");
    g(clone, "checkout", "-q", "-b", "tmp");
    commit(clone, "t.txt", "t");
    const sha = g(clone, "rev-parse", "HEAD");
    g(clone, "push", "-q", "origin", "tmp");
    g(rtWt, "fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*"); // the object is now in the runtime repo
    g(clone, "push", "-q", "origin", ":tmp"); // ... and gone from origin
    const before = g(rtWt, "rev-parse", "HEAD");
    const r = await run(["--sha", sha]);
    expect(r.r.exitCode).toBe(1);
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(before);
  });

  it("refuses a branch argument, pointing at wolfpack run pr -- prepare, and changes nothing", async () => {
    const stableBefore = g(rtWt, "rev-parse", "HEAD");
    ownerMerges("a.txt");
    const { r, warns, s } = await run(["feat/x"]);
    expect(r.exitCode).toBe(1);
    expect(warns.join("\n")).toContain("wolfpack run pr -- prepare");
    expect(warns.join("\n")).toContain("feat/x");
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(stableBefore);
    expect(s.build).not.toHaveBeenCalled();
    expect(s.refreshExtensions).not.toHaveBeenCalled();
  });

  it("refuses when stable has diverged from origin/stable, and changes nothing there", async () => {
    commit(rtWt, "stable-only.txt", "s");
    const stableBefore = g(rtWt, "rev-parse", "HEAD");
    ownerMerges("owner.txt");
    const { r, warns, s } = await run([]);
    expect(r.exitCode).toBe(1);
    expect(warns.join("\n")).toContain("diverged");
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(stableBefore);
    expect(s.build).not.toHaveBeenCalled();
  });

  it("says 'ahead' not 'diverged', and changes nothing, when stable is merely ahead of origin/stable", async () => {
    commit(rtWt, "local-only.txt", "s");
    const before = g(rtWt, "rev-parse", "HEAD");
    const { r, warns, s } = await run([]);
    expect(r.exitCode).toBe(1);
    expect(warns.join("\n")).toContain("ahead of origin/stable");
    expect(warns.join("\n")).not.toContain("diverged");
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(before);
    expect(s.build).not.toHaveBeenCalled();
  });

  it("refuses a dirty runtime worktree", async () => {
    ownerMerges("a.txt");
    fs.writeFileSync(path.join(rtWt, "README.md"), "dirty");
    const o = await run([]);
    expect(o.r.exitCode).toBe(1);
    expect(o.warns.join()).toContain("runtime worktree");
    expect(o.s.build).not.toHaveBeenCalled();
  });

  it("ignores generated files when checking for a dirty tree", async () => {
    const owner = ownerMerges("apps/console/next-env.d.ts", "a");
    g(main, "fetch", "-q", "origin");
    g(rtWt, "merge", "-q", "--ff-only", "origin/stable");
    fs.writeFileSync(path.join(rtWt, "apps/console/next-env.d.ts"), "regenerated");
    const { r } = await run([]);
    expect(r.exitCode).toBe(0);
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(owner);
    fs.writeFileSync(path.join(rtWt, "README.md"), "dirty");
    expect((await run([])).r.exitCode).toBe(1);
  });

  it("fails clearly when a branch is not checked out", async () => {
    const logs: string[] = [];
    const r = await runUpdate({ argv: [], env: { RUNTIME_BRANCH: "nope" }, cwd: intWt, steps: steps(), log: () => {}, warn: (m: string) => logs.push(m) });
    expect(r.exitCode).toBe(1);
    expect(logs[0]).toContain("nope is not checked out");
  });

  it("fails clearly, changing nothing, when the fetch fails", async () => {
    const before = g(rtWt, "rev-parse", "HEAD");
    g(main, "remote", "set-url", "origin", path.join(tmp, "missing.git"));
    const { r, warns, s } = await run([]);
    expect(r.exitCode).toBe(1);
    expect(warns.join()).toContain("fetch failed");
    expect(g(rtWt, "rev-parse", "HEAD")).toBe(before);
    expect(s.build).not.toHaveBeenCalled();
  });

  it("dry-run does not fetch, changes no refs and runs no steps", async () => {
    ownerMerges("packages/wolfd/src/a.ts");
    g(main, "fetch", "-q", "origin", "+refs/heads/stable:refs/remotes/origin/stable");
    ownerMerges("later.txt");
    const refs = () => g(main, "for-each-ref", "--format=%(refname) %(objectname)");
    const before = refs();
    const { r, logs, s } = await run(["--dry-run"]);
    expect(r.exitCode).toBe(0);
    expect(refs()).toBe(before);
    expect(s.build).not.toHaveBeenCalled();
    expect(logs.join("\n")).toContain("would fast-forward stable to origin/stable");
  });

  it("reports already up to date", async () => {
    const { r, logs } = await run([]);
    expect(r.classification.lines).toEqual(["already up to date"]);
    expect(logs.join()).toContain("already up to date");
  });
});

describe("runtime-update: pnpm checkouts and npm checkouts", () => {
  const dry = (pnpmFound: boolean) => {
    const logs: string[] = [];
    return runUpdate({
      argv: ["--dry-run"],
      env: { WOLVES_DIR: path.join(tmp, "wolves") },
      cwd: intWt,
      pnpmFound,
      steps: steps(),
      log: (m: string) => logs.push(m),
      warn: () => {},
    }).then(() => logs.join("\n"));
  };
  const stableGainsPnpmLock = () => {
    commit(rtWt, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    g(rtWt, "push", "-q", "origin", "stable");
  };

  it("buildCommands: pnpm = frozen install + the shared-cache turbo wrapper; npm = the old npx turbo", () => {
    expect(buildCommands("pnpm")).toEqual([
      { cmd: "pnpm", args: ["install", "--frozen-lockfile", "--prefer-offline"] },
      { cmd: "node", args: ["scripts/turbo.mjs", "run", "build"] },
    ]);
    expect(buildCommands("npm")).toEqual([{ cmd: "npx", args: ["turbo", "run", "build"] }]);
  });

  it("a target with pnpm-lock.yaml and pnpm on the PATH installs and builds with pnpm", async () => {
    stableGainsPnpmLock();
    const text = await dry(true);
    expect(text).toContain("pnpm install --frozen-lockfile --prefer-offline");
    expect(text).toContain("node scripts/turbo.mjs run build");
    expect(text).not.toContain("npx turbo");
  });

  it("a target without pnpm-lock.yaml keeps the npm path unchanged", async () => {
    const text = await dry(true);
    expect(text).toContain("would run: npx turbo run build");
    expect(text).not.toContain("pnpm install");
  });

  it("pnpm-lock.yaml but no pnpm on the PATH falls back to npm and says why", async () => {
    stableGainsPnpmLock();
    const text = await dry(false);
    expect(text).toContain("would run: npx turbo run build");
    expect(text).toContain("pnpm is not installed");
  });

  it("tells the pnpm checkout to restart with pnpm", () => {
    expect(classify(["packages/wolfd/src/a.ts"], [], "pnpm").lines[0]).toBe("restart the stack: pnpm stack restart");
    expect(classify(["packages/wolfd/src/a.ts"]).lines[0]).toBe("restart the stack: npm run stack -- restart");
  });
});

describe("restartConsole (launchctl stubbed)", () => {
  const setup = (workingDir?: string) => {
    const home = path.join(tmp, "home");
    if (workingDir) {
      const dir = path.join(home, "Library", "LaunchAgents");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "com.wolfpack.preview-console.plist"), `<dict><key>WorkingDirectory</key><string>${workingDir}</string></dict>`);
    }
    const calls: string[][] = [];
    const launchctl = (...a: string[]) => (calls.push(a), 0);
    return { home, calls, launchctl, prepare: vi.fn() };
  };

  it("kicks the agent when it serves the updated runtime, so it stops serving stale HTML against new chunks", () => {
    const o = setup(path.join(rtWt, "apps/console/static-shell/out"));
    expect(restartConsole({ home: o.home, runtimeDir: rtWt, uid: 501, launchctl: o.launchctl, prepare: o.prepare })).toBe("restarted");
    expect(o.calls).toEqual([["kickstart", "-k", "gui/501/com.wolfpack.preview-console"]]);
    expect(o.prepare).toHaveBeenCalledWith(rtWt);
  });

  it("leaves the agent alone when none is installed or it serves another checkout", () => {
    const none = setup();
    expect(restartConsole({ home: none.home, runtimeDir: rtWt, uid: 501, launchctl: none.launchctl, prepare: none.prepare })).toBe("none");
    const other = setup(path.join(tmp, "elsewhere/apps/console"));
    expect(restartConsole({ home: other.home, runtimeDir: rtWt, uid: 501, launchctl: other.launchctl, prepare: other.prepare })).toBe("other-build");
    expect([...none.calls, ...other.calls]).toEqual([]);
  });
});

describe("classify", () => {
  it("console only / docs / tests", () => {
    expect(classify(["apps/console/src/a.tsx", "docs/x.md", "packages/kb/src/a.test.ts"]).lines).toEqual(["console only: reload the window (Cmd-R)"]);
    expect(classify(["docs/x.md"]).action).toBe("none");
  });
  it("restart for runtime packages, extensions, refreshed bundles", () => {
    for (const f of [
      "packages/wolfd/src/a.ts",
      "packages/workerd/src/a.ts",
      "packages/protocol/src/a.ts",
      "packages/client/src/a.ts",
      "packages/engine/src/a.ts",
      "packages/memory/src/a.ts",
      "packages/kb/src/a.ts",
      "packages/memory-extension/index.ts",
    ])
      expect(classify(["apps/console/a.tsx", f]).lines[0]).toContain("restart the stack");
    expect(classify([], ["howler"]).action).toBe("restart");
  });
});
