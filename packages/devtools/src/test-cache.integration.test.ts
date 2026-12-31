import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cacheKey, cacheKeyInfo, openCache } from "./test-cache.js";

let repo: string;
let store: string;
const git = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
const base = { args: ["run", "a.test.ts"], vitestVersion: "3.2.7", nodeVersion: "v22.1.0", env: {} as NodeJS.ProcessEnv };
let cfg: string;
const key = (o: Partial<Parameters<typeof cacheKey>[0]> = {}) => cacheKey({ root: repo, configDir: cfg, ...base, ...o });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "test-cache-repo-"));
  store = mkdtempSync(join(tmpdir(), "test-cache-store-"));
  cfg = mkdtempSync(join(tmpdir(), "test-cache-home-"));
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(repo, "package-lock.json"), "{}\n");
  writeFileSync(join(repo, ".gitignore"), "ignored.txt\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(store, { recursive: true, force: true });
  rmSync(cfg, { recursive: true, force: true });
});

describe("test cache key", () => {
  it("is the same for the same state and changes with each input that matters", () => {
    const k = key();
    expect(key()).toBe(k);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    // args, node version, vitest version, allow-listed env
    expect(key({ args: ["run", "b.test.ts"] })).not.toBe(k);
    expect(key({ nodeVersion: "v24.0.0" })).not.toBe(k);
    expect(key({ vitestVersion: "3.2.8" })).not.toBe(k);
    expect(key({ env: { TZ: "Asia/Tokyo" } })).not.toBe(k);
    // not allow-listed: ignored
    expect(key({ env: { SOME_TOKEN: "x", PATH: "/bin" } })).toBe(k);
    // who runs it (owner or agent) must not matter: they share passes
    expect(key({ env: { WOLFPACK_AGENT_RUN: "1", WOLFPACK_TEST_BYPASS: "1", PI_SUBAGENT_AGENT: "worker" } })).toBe(k);
  });

  it("changes when a tracked, dirty or untracked file changes, but not for an ignored file", () => {
    const k = key();
    writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");
    const dirty = key();
    expect(dirty).not.toBe(k);
    writeFileSync(join(repo, "new.ts"), "x\n");
    const untracked = key();
    expect(untracked).not.toBe(dirty);
    writeFileSync(join(repo, "new.ts"), "y\n");
    expect(key()).not.toBe(untracked);
    writeFileSync(join(repo, "ignored.txt"), "z\n");
    expect(key()).toBe(key());
    const before = key();
    writeFileSync(join(repo, "ignored.txt"), "zz\n");
    expect(key()).toBe(before);
    // committing the same content as a new state is a different tree
    git("add", ".");
    git("commit", "-q", "-m", "more");
    expect(key()).not.toBe(before);
  });

  it.each(["é.ts", 'a "b".ts'])("sees a second edit to %s, untracked and then already edited", (name) => {
    const edit = (text: string) => {
      writeFileSync(join(repo, name), text);
      return key();
    };
    expect(edit("1")).not.toBe(edit("2"));
    git("add", ".");
    git("commit", "-q", "-m", "named");
    expect(edit("3")).not.toBe(edit("4"));
  });

  it("gives no key when a listed file is there but cannot be read", () => {
    symlinkSync("nowhere", join(repo, "dangling"));
    expect(() => key()).toThrow("ENOENT");
  });

  it("changes with the lockfile, and a related run does not depend on the order of its files", () => {
    const k = key({ args: ["related", "a.ts", "b.ts"] });
    expect(key({ args: ["related", "b.ts", "a.ts"] })).toBe(k);
    writeFileSync(join(repo, "package-lock.json"), '{"x":1}\n');
    expect(key({ args: ["related", "a.ts", "b.ts"] })).not.toBe(k);
  });
});

describe("test cache key by content", () => {
  const w = (f: string, s: string) => {
    mkdirSync(join(repo, f, ".."), { recursive: true });
    writeFileSync(join(repo, f), s);
  };
  const args = ["run", "src/t.test.ts"];
  beforeEach(() => {
    w("src/t.test.ts", 'import { mid } from "./mid.js";\nmid();\n');
    w("src/mid.ts", 'import { leaf } from "./leaf.js";\nexport const mid = () => leaf;\n');
    w("src/leaf.ts", "export const leaf = 1;\n");
    w("src/unrelated.ts", "export const u = 1;\n");
    w("vitest.config.ts", "export default {};\n");
  });

  it("ignores an edit to a file the tests do not import", () => {
    const k = key({ args });
    w("src/unrelated.ts", "export const u = 2;\n");
    w("brand-new.ts", "x\n");
    expect(key({ args })).toBe(k);
  });

  it("changes when pnpm-lock.yaml changes", () => {
    w("pnpm-lock.yaml", "a: 1\n");
    const info = cacheKeyInfo({ root: repo, configDir: cfg, ...base, args });
    expect(info.conservative).toBeUndefined();
    w("pnpm-lock.yaml", "a: 2\n");
    expect(key({ args })).not.toBe(info.key);
  });

  it("marks a run uncacheable when a selected test carries the no-cache marker", () => {
    expect(cacheKeyInfo({ root: repo, args, vitestVersion: "1", env: {} }).uncacheable).toBeUndefined();
    w("src/t.test.ts", '// wolfpack-test: no-cache\nimport { mid } from "./mid.js";\nmid();\n');
    expect(cacheKeyInfo({ root: repo, args, vitestVersion: "1", env: {} }).uncacheable).toBe(true);
  });

  it("misses when a file two imports deep changes, or the vitest config, or the test", () => {
    const k = key({ args });
    w("src/leaf.ts", "export const leaf = 2;\n");
    const k2 = key({ args });
    expect(k2).not.toBe(k);
    w("vitest.config.ts", "export default { test: {} };\n");
    const k3 = key({ args });
    expect(k3).not.toBe(k2);
    w("src/t.test.ts", 'import { mid } from "./mid.js";\nmid(); mid();\n');
    expect(key({ args })).not.toBe(k3);
  });

  it("falls back to the git-state key, with a reason, when an import cannot be resolved", () => {
    w("src/mid.ts", "export const mid = async (n: string) => import(`./${n}.js`);\n");
    const info = cacheKeyInfo({ root: repo, configDir: cfg, ...base, args });
    expect(info.conservative).toMatch(/src\/mid\.ts: dynamic import/);
    w("src/unrelated.ts", "export const u = 3;\n");
    expect(cacheKey({ root: repo, configDir: cfg, ...base, args })).not.toBe(info.key);
  });
});

describe("test cache key and built output", () => {
  // Tests import @wolfpack/* through node_modules -> package main -> dist/ (no vitest alias), and dist/ is gitignored:
  // the built output is an input of the result and part of the key.
  it("changes when a package's built output changes, not when something under its node_modules does", () => {
    mkdirSync(join(repo, "packages", "p", "dist"), { recursive: true });
    mkdirSync(join(repo, "packages", "p", "node_modules", "dep"), { recursive: true });
    writeFileSync(join(repo, ".gitignore"), "ignored.txt\ndist/\nnode_modules/\n");
    writeFileSync(join(repo, "packages", "p", "dist", "index.js"), "export const v = 1;\n");
    const k = key();
    writeFileSync(join(repo, "packages", "p", "node_modules", "dep", "x.js"), "1\n");
    expect(key()).toBe(k);
    writeFileSync(join(repo, "packages", "p", "dist", "index.js"), "export const v = 2;\n");
    expect(key()).not.toBe(k);
  });
});

describe("test cache key and built output that cannot be read", () => {
  it("gives no key for an imported package whose built file is there but unreadable", () => {
    mkdirSync(join(repo, "apps", "q", "dist"), { recursive: true });
    writeFileSync(join(repo, ".gitignore"), "dist/\n");
    writeFileSync(join(repo, "pnpm-workspace.yaml"), 'packages:\n  - "apps/*"\n');
    writeFileSync(join(repo, "apps", "q", "package.json"), '{ "name": "@a/q", "main": "dist/index.js" }\n');
    writeFileSync(join(repo, "apps", "q", "dist", "index.js"), "1", { mode: 0o000 });
    writeFileSync(join(repo, "a.test.ts"), 'import "@a/q";\n');
    expect(() => key()).toThrow("EACCES");
  });
});

describe("test cache key and the home config", () => {
  // Blind spot, kept on purpose: only the config files named in HOME_CONFIG_FILES are in the key. A test that reads some
  // other file under the home directory is not covered by it (such tests belong in HOME_CONFIG_TESTS).
  it("changes when a config file under the home config dir changes, not for run state or logs", () => {
    writeFileSync(join(cfg, "config.yaml"), "models: {}\n");
    const k = key();
    writeFileSync(join(cfg, "config.yaml"), "models: { main: x }\n");
    const edited = key();
    expect(edited).not.toBe(k);
    writeFileSync(join(cfg, "devices.yaml"), "a: 1\n");
    expect(key()).not.toBe(edited);
    const withDevices = key();
    mkdirSync(join(cfg, "run"), { recursive: true });
    writeFileSync(join(cfg, "run", "x.sock"), "1");
    writeFileSync(join(cfg, "workerd.log"), "line\n");
    expect(key()).toBe(withDevices);
  });
});

describe("test cache key and installed code outside git", () => {
  const ignore = () => writeFileSync(join(repo, ".gitignore"), "ignored.txt\ndist/\nnode_modules/\n");

  it("covers every built file except type declarations and source maps", () => {
    ignore();
    mkdirSync(join(repo, "packages", "p", "dist"), { recursive: true });
    const d = (f: string, c: string) => writeFileSync(join(repo, "packages", "p", "dist", f), c);
    d("index.js", "1");
    const k = key();
    d("index.d.ts", "types");
    d("index.js.map", "map");
    expect(key()).toBe(k);
    d("data.node", "binary-ish");
    const withNode = key();
    expect(withNode).not.toBe(k);
    d("styles.css", "a{}");
    expect(key()).not.toBe(withNode);
  });

  it("follows symlinks in dist (hashing the target), and survives a symlink cycle", () => {
    ignore();
    const dist = join(repo, "packages", "p", "dist");
    mkdirSync(dist, { recursive: true });
    const target = join(store, "elsewhere.js"); // outside the repo: git cannot see it
    writeFileSync(target, "one");
    symlinkSync(target, join(dist, "linked.js"));
    symlinkSync(dist, join(dist, "loop"));
    const k = key();
    writeFileSync(target, "two");
    expect(key()).not.toBe(k);
  });
});

describe("test cache store", () => {
  const T0 = 1_700_000_000_000;
  const open = (now = T0, extra: { maxEntries?: number } = {}) => openCache({ dir: store, now: () => now, ...extra });

  it("remembers a pass with its time and forgets nothing it was not given", () => {
    const c = open();
    expect(c.lookup("k1")).toBeUndefined();
    expect(c.store("k1", { status: "pass", files: ["packages/cli/src/x.test.ts"], args: ["run"] })).toBe(true);
    expect(c.lookup("k1")).toEqual({ at: T0, status: "pass" });
    expect(readdirSync(store)).toEqual(["k1.json"]); // written whole (temp file + rename): no leftovers
    expect(c.lookup("k2")).toBeUndefined();
  });

  it("remembers a failure with its summary, and a later pass under the same key replaces it", () => {
    // test-change: failures are now remembered (same-failure replay); they used to be refused
    const c = open();
    expect(c.store("k1", { status: "fail", files: ["x.test.ts"], args: ["run"], summary: "x.test.ts > adds: expected 1 to be 2" })).toBe(true);
    expect(c.lookup("k1")).toEqual({ at: T0, status: "fail", summary: "x.test.ts > adds: expected 1 to be 2" });
    c.store("k1", { status: "pass", files: ["x.test.ts"], args: ["run"] });
    expect(c.lookup("k1")).toEqual({ at: T0, status: "pass" });
  });

  it("never stores a run that includes a test that reads the home config", () => {
    const c = open();
    expect(
      c.store("k1", { status: "pass", files: ["packages/cli/src/x.test.ts", "packages/memory-extension/unbind-on-complete.test.ts"], args: ["run"] }),
    ).toBe(false);
    expect(c.lookup("k1")).toBeUndefined();
  });

  it("drops entries older than 14 days and keeps no more than the newest 200", () => {
    const old = open(T0);
    old.store("old", { status: "pass", files: ["a.test.ts"], args: [] });
    const later = open(T0 + 15 * 86_400_000);
    expect(later.lookup("old")).toBeUndefined();

    for (let i = 0; i < 5; i++) open(T0 + i * 1000, { maxEntries: 3 }).store(`e${i}`, { status: "pass", files: ["a.test.ts"], args: [] });
    expect(readdirSync(store).sort()).toEqual(["e2.json", "e3.json", "e4.json"]);
  });
});
