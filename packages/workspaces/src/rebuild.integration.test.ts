import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInstallLimiter,
  makeTempRepo,
  parseManifest,
  rebuildWorkspace,
  validateOrigin,
  type RebuildOptions,
  type TempRepo,
  type WorkspaceManifest,
} from "./index.js";

let t: TempRepo;
let origin: string;
let target: string;
beforeEach(() => {
  t = makeTempRepo("src");
  t.git(["branch", "-m", "stable"]);
  origin = join(t.base, "origin.git");
  t.git(["clone", "-q", "--bare", t.dir, origin], t.base);
  target = join(t.base, "ws", "demo");
});
afterEach(() => t.cleanup());

const mk = (setup: unknown[] = [], env: string[] = [], o = origin): WorkspaceManifest =>
  parseManifest(JSON.stringify({ name: "demo", origin: o, base: "stable", setup, env }));
const node = (code: string, extra: object = {}) => ({ run: ["node", "-e", code], ...extra });
/** A local bare repo is not an allowed origin by default; tests permit it explicitly. */
const opts = (manifest: WorkspaceManifest, extra: Partial<RebuildOptions> = {}): RebuildOptions => ({
  manifest,
  targetDir: target,
  workspacesRoot: join(t.base, "ws"),
  validateOrigin: () => true,
  gitAllowProtocol: "file:https:git",
  ...extra,
});
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("rebuildWorkspace", () => {
  it("clones, checks out the base, runs setup with keyStore env and logs privately inside .git", async () => {
    const events: string[] = [];
    const r = await rebuildWorkspace(
      opts(mk([node("console.log('KEY='+process.env.MY_KEY); require('fs').writeFileSync('out.txt','x')", { name: "a" })], ["MY_KEY"]), {
        keyStore: (n) => (n === "MY_KEY" ? "v1" : undefined),
        onEvent: (e) => events.push(e.type),
      }),
    );
    expect(r.ok).toBe(true);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ name: "a", code: 0, timedOut: false });
    expect(existsSync(join(target, "out.txt"))).toBe(true);
    const log = join(target, ".git", "wolfpack-rebuild.log");
    expect(readFileSync(log, "utf8")).toContain("KEY=v1");
    expect(statSync(log).mode & 0o777).toBe(0o600);
    expect(events).toEqual(["clone", "checkout", "step-start", "step-end"]);
    expect(r.timeToUsableMs).toBeGreaterThan(0);
  });

  it("does not leak process.env secrets to a step, only the allowlist and declared names", async () => {
    process.env.SOME_SECRET = "hunter2";
    try {
      const r = await rebuildWorkspace(
        opts(
          mk(
            [
              node(
                "require('fs').writeFileSync('seen.json',JSON.stringify({s:process.env.SOME_SECRET??null,d:process.env.DECLARED??null,p:!!process.env.PATH}))",
              ),
            ],
            ["DECLARED"],
          ),
          { keyStore: () => "yes" },
        ),
      );
      expect(r.ok).toBe(true);
      expect(JSON.parse(readFileSync(join(target, "seen.json"), "utf8"))).toEqual({ s: null, d: "yes", p: true });
    } finally {
      delete process.env.SOME_SECRET;
    }
  });

  it("gives steps CI=true", async () => {
    const r = await rebuildWorkspace(opts(mk([node("require('fs').writeFileSync('ci.txt',String(process.env.CI))")])));
    expect(r.ok).toBe(true);
    expect(readFileSync(join(target, "ci.txt"), "utf8")).toBe("true");
  });

  it("kills a timed-out step and its grandchild, marks it, and leaves timeToUsableMs unset", async () => {
    const code =
      "const c=require('child_process').spawn('sleep',['60'],{stdio:'ignore'});require('fs').writeFileSync('pid',String(c.pid));setTimeout(()=>{},60000)";
    const r = await rebuildWorkspace(opts(mk([node(code, { timeoutSec: 1 }), node("0")])));
    expect(r.ok).toBe(false);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]!.timedOut).toBe(true);
    expect(r.timeToUsableMs).toBeUndefined();
    const pid = Number(readFileSync(join(target, "pid"), "utf8"));
    // The group got SIGKILL before rebuild returned, but the orphaned grandchild is reaped by init a moment later, and
    // kill(pid, 0) still succeeds until then. Wait for it to be gone; a grandchild outside the killed group (sleep 60) fails here.
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5000, interval: 25 });
  });

  it("abort stops a running step with error aborted", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 700);
    const r = await rebuildWorkspace(opts(mk([node("setTimeout(()=>{},60000)")]), { signal: ac.signal }));
    expect(r.ok).toBe(false);
    expect(r.error).toBe("aborted");
  });

  it("lists a missing env key without failing", async () => {
    const r = await rebuildWorkspace(opts(mk([node("0")], ["NOPE_KEY"]), { keyStore: () => undefined }));
    expect(r.ok).toBe(true);
    expect(r.missingEnv).toEqual(["NOPE_KEY"]);
  });

  it("reuses an existing clone and fast-forwards to new upstream commits", async () => {
    await rebuildWorkspace(opts(mk()));
    t.commitFile("new.txt", "n");
    t.git(["push", "-q", origin, "stable"]);
    const events: { type: string; reused?: boolean }[] = [];
    const second = await rebuildWorkspace(opts(mk(), { onEvent: (e) => events.push(e) }));
    expect(second.ok).toBe(true);
    expect(events.find((e) => e.type === "clone")!.reused).toBe(true);
    expect(existsSync(join(target, "new.txt"))).toBe(true);
  });

  it("refuses to reuse a clone with a different origin, a dirty tree (unless force), or a diverged base", async () => {
    await rebuildWorkspace(opts(mk()));
    const other = await rebuildWorkspace(opts(mk([], [], join(t.base, "elsewhere.git"))));
    expect(other.ok).toBe(false);
    expect(other.error).toMatch(/origin/);

    writeFileSync(join(target, "README.md"), "dirty\n");
    const dirty = await rebuildWorkspace(opts(mk()));
    expect(dirty.ok).toBe(false);
    expect(dirty.error).toMatch(/uncommitted/);
    writeFileSync(join(target, "README.md"), "# demo\n");

    t.git(["config", "user.name", "T"], target);
    t.git(["config", "user.email", "t@e.x"], target);
    t.commitFile("local.txt", "l", "local", target);
    t.commitFile("up.txt", "u");
    t.git(["push", "-q", origin, "stable"]);
    const diverged = await rebuildWorkspace(opts(mk()));
    expect(diverged.ok).toBe(false);
    expect(diverged.error).toMatch(/diverged/);
  });

  it("a failed fetch is not ready: ok false and stale", async () => {
    await rebuildWorkspace(opts(mk()));
    rmSync(origin, { recursive: true });
    const r = await rebuildWorkspace(opts(mk()));
    expect(r.ok).toBe(false);
    expect(r.stale).toBe(true);
  });

  it("rejects disallowed origins by default and a targetDir outside the workspaces root", async () => {
    for (const bad of ["ext::sh -c id", "file:///etc", "/tmp/repo", "-oProxyCommand=x", "../x"]) expect(validateOrigin(bad)).toBe(false);
    for (const good of ["https://github.com/a/b.git", "ssh://git@host/a/b", "git@github.com:a/b.git", "git://host/a"]) expect(validateOrigin(good)).toBe(true);
    const local = await rebuildWorkspace({ manifest: mk(), targetDir: target, workspacesRoot: join(t.base, "ws") });
    expect(local.ok).toBe(false);
    expect(local.error).toMatch(/origin is not allowed/);
    const outside = await rebuildWorkspace(opts(mk(), { targetDir: join(t.base, "elsewhere") }));
    expect(outside.error).toMatch(/not under/);
  });

  it("warns when the pnpm store is on another device", async () => {
    mkdirSync(join(t.base, "store"));
    const stat = (p: string) => ({ dev: p.includes("store") ? 2 : 1 });
    const r = await rebuildWorkspace(opts(mk(), { storeDir: join(t.base, "store"), stat }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join("\n")).toMatch(/different filesystem/);
  });

  it("reports clearly when pnpm cannot be found", async () => {
    const r = await rebuildWorkspace(opts(mk([{ run: ["pnpm", "install"] }]), { findPnpm: () => null }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/pnpm not found/);
  });

  it("runs pnpm steps through the located pnpm and the limiter, injecting --frozen-lockfile for installs", async () => {
    const fake = {
      command: process.execPath,
      args: ["-e", "require('fs').writeFileSync(process.env.OUT||'argv.json',JSON.stringify(process.argv.slice(1)))", "--"],
    };
    let acquired = 0;
    const inner = createInstallLimiter(1);
    const limiter = {
      acquire: (s?: AbortSignal) => {
        acquired++;
        return inner.acquire(s);
      },
    };
    const r = await rebuildWorkspace(opts(mk([{ run: ["pnpm", "-r", "install"] }]), { findPnpm: () => fake, limiter }));
    expect(r.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(target, "argv.json"), "utf8"))).toEqual(["-r", "install", "--frozen-lockfile"]);
    expect(acquired).toBe(1);
  });

  it("warns and logs when it strips --no-frozen-lockfile from an install", async () => {
    const fake = { command: process.execPath, args: ["-e", "0", "--"] };
    const r = await rebuildWorkspace(opts(mk([{ run: ["pnpm", "install", "--no-frozen-lockfile"] }]), { findPnpm: () => fake }));
    expect(r.ok).toBe(true);
    expect(r.warnings.join("\n")).toMatch(/--no-frozen-lockfile/);
    expect(readFileSync(join(target, ".git", "wolfpack-rebuild.log"), "utf8")).toMatch(/# removed --no-frozen-lockfile/);
  });

  it("only installs take the install slot: a full limiter times out an install but not a build", async () => {
    const fake = { command: process.execPath, args: ["-e", "0", "--"] };
    const lim = createInstallLimiter(1);
    const hold = await lim.acquire();
    const build = await rebuildWorkspace(opts(mk([{ run: ["pnpm", "run", "build"] }]), { findPnpm: () => fake, limiter: lim }));
    expect(build.ok).toBe(true);
    rmSync(target, { recursive: true });
    const inst = await rebuildWorkspace(opts(mk([{ run: ["pnpm", "install"] }]), { findPnpm: () => fake, limiter: lim, limiterWaitMs: 200 }));
    expect(inst.ok).toBe(false);
    expect(inst.error).toBe("install queue timeout");
    hold();
  });

  it("rejects a targetDir that escapes the workspaces root through a symlink", async () => {
    mkdirSync(join(t.base, "ws"), { recursive: true });
    mkdirSync(join(t.base, "outside"));
    symlinkSync(join(t.base, "outside"), join(t.base, "ws", "link"));
    const r = await rebuildWorkspace(opts(mk(), { targetDir: join(t.base, "ws", "link", "demo") }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not under/);
    expect(existsSync(join(t.base, "outside", "demo"))).toBe(false);
  });
});
