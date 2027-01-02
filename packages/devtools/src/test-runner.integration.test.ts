import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openQueue } from "./test-queue.js";
import { isAgentRun, parseTestArgs, runTests, testSettings } from "./test-runner.js";

let tmp: string;
let repo: string;
let logs: string[];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "test-runner-"));
  repo = join(tmp, "repo");
  execFileSync("mkdir", [repo]);
  writeFileSync(join(repo, "vitest.config.ts"), "export default { test: { projects: [{ test: { name: 'default' } }] } };\n");
  for (const a of [
    ["init", "-q"],
    ["config", "user.email", "t@t"],
    ["config", "user.name", "t"],
  ])
    execFileSync("git", a, { cwd: repo });
  writeFileSync(join(repo, "a.ts"), "export {};\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "i"], { cwd: repo });
  logs = [];
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// A stand-in for vitest's bin: records each call, writes the json report when asked, and behaves as the env says.
const stub = join(tmpdir(), `stub-vitest-${process.pid}.mjs`);
writeFileSync(
  stub,
  `import fs from "node:fs"; import os from "node:os";
const a = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args: a, nice: os.getPriority(), cwd: process.cwd(), nodeEnv: process.env.NODE_ENV }) + "\\n");
const o = a.find((x) => x.startsWith("--outputFile.json="));
if (o) fs.writeFileSync(o.slice(18), JSON.stringify({ testResults: [{ name: process.env.STUB_FILE ?? "/r/packages/cli/src/x.test.ts" }] }));
console.log("stub says hi");
if (process.env.STUB_DO) await import(process.env.STUB_DO);
if (process.env.STUB_EDIT) fs.appendFileSync(process.env.STUB_EDIT, "// edited during the run\\n");
if (process.env.STUB_IGNORE_TERM) process.on("SIGTERM", () => {});
if (process.env.STUB_HANG) { fs.writeFileSync(process.env.STUB_HANG + '.tmp', String(process.pid)); fs.renameSync(process.env.STUB_HANG + '.tmp', process.env.STUB_HANG); setInterval(() => {}, 1000); }
else process.exit(Number(process.env.STUB_EXIT ?? 0));
`,
);

const base = () => ({
  root: repo,
  vitestBin: stub,
  vitestVersion: "3.0.0",
  queueDir: join(tmp, "queue"),
  cacheDir: join(tmp, "cache"),
  settings: { slots: 1, workersPerRun: 2 },
  log: (l: string) => logs.push(l),
  sleep: async () => {},
});
const calls = () =>
  existsSync(join(tmp, "calls.log"))
    ? readFileSync(join(tmp, "calls.log"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { args: string[]; nice: number; cwd: string; nodeEnv?: string })
    : [];
const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", STUB_LOG: join(tmp, "calls.log"), ...extra });

describe("wolfpack test runner", () => {
  it("passes the vitest exit code through and caps workers from the config", async () => {
    const code = await runTests({
      ...base(),
      args: ["run", "a.test.ts"],
      env: env({ STUB_EXIT: "3" }),
      settings: { slots: 1, workersPerRun: 3 },
      stdio: "ignore",
    });
    expect(code).toBe(3);
    expect(calls()[0]!.args).toContain("--maxWorkers=3");
    expect(calls()[0]!.args.slice(0, 2)).toEqual(["run", "a.test.ts"]);
    // the repo's config defines projects: always the default one, so an explicit .live./.eval. path finds nothing instead of running a slow test
    expect(calls()[0]!.args).toEqual(expect.arrayContaining(["--project", "default"]));
  });

  it("sees a child that exits while the queue is still recording it", async () => {
    const lock = join(tmp, "queue", ".lock");
    const settings = {
      slots: 1,
      // read after the slot is granted and before the child starts: the lock is then busy when its pid is recorded
      get workersPerRun() {
        mkdirSync(lock, { recursive: true });
        writeFileSync(join(lock, "owner"), "someone-else");
        return 2;
      },
    };
    const sleep = async () => {
      await new Promise((r) => setTimeout(r, 500));
      rmSync(lock, { recursive: true, force: true });
    };
    const code = await runTests({ ...base(), settings, sleep, args: ["run"], env: env({ WOLFPACK_AGENT_RUN: "1", STUB_EXIT: "3" }), stdio: "ignore" });
    expect(code).toBe(3);
  }, 15_000);

  it("stops the child when recording it in the queue fails", async () => {
    const lock = join(tmp, "queue", ".lock");
    const pidFile = join(tmp, "pid");
    const settings = {
      slots: 1,
      get workersPerRun() {
        mkdirSync(lock, { recursive: true });
        writeFileSync(join(lock, "owner"), "someone-else");
        return 2;
      },
    };
    const sleep = async () => {
      while (!existsSync(pidFile)) await new Promise((r) => setTimeout(r, 20));
      rmSync(lock, { recursive: true, force: true });
      throw new Error("queue broke");
    };
    const run = runTests({ ...base(), settings, sleep, args: ["run"], env: env({ WOLFPACK_AGENT_RUN: "1", STUB_HANG: pidFile }), stdio: "ignore" });
    await expect(run).rejects.toThrow("queue broke");
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 100 && alive(); i++) await new Promise((r) => setTimeout(r, 20));
    const left = alive();
    if (left) process.kill(pid, "SIGKILL");
    expect(left).toBe(false);
  }, 15_000);

  it("says a run had no memory limit when test files ran and none was recorded", async () => {
    await runTests({ ...base(), args: ["run"], env: env(), stdio: "ignore" });
    expect(logs.join("\n")).toContain("THIS RUN HAD NO MEMORY LIMIT");
  });

  it("omits --project in a repo whose vitest config defines no projects", async () => {
    writeFileSync(join(repo, "vitest.config.ts"), "export default { test: { include: ['**/*.test.ts'] } };\n");
    expect(await runTests({ ...base(), args: ["run", "a.test.ts"], env: env(), stdio: "ignore" })).toBe(0);
    expect(calls()[0]!.args).not.toContain("--project");
  });

  it("replays an unchanged failure without running, reruns on --rerun or after the TTL, and serves a pass from the cache", async () => {
    // test-change: a failure is now remembered under its key (it used to rerun every time)
    let clock = 1_000_000;
    const o = { ...base(), args: ["run", "a.test.ts"], stdio: "ignore" as const, now: () => clock };
    expect(await runTests({ ...o, env: env({ STUB_EXIT: "1" }) })).toBe(1);
    expect(calls()).toHaveLength(1);
    logs.length = 0;
    expect(await runTests({ ...o, env: env() })).toBe(1);
    expect(calls()).toHaveLength(1);
    expect(logs.join("\n")).toMatch(
      /^Same failure; nothing in these tests or their imports changed since the last run \(.+\)\. Fix something, or pass --rerun to run again \(it reruns by itself in 30 min\)\.$/m,
    );
    expect(await runTests({ ...o, rerun: true, env: env({ STUB_EXIT: "1" }) })).toBe(1);
    expect(calls()).toHaveLength(2);
    clock += 31 * 60_000; // past the 30 minute TTL: it may have been flaky
    expect(await runTests({ ...o, env: env({ STUB_EXIT: "1" }) })).toBe(1);
    expect(calls()).toHaveLength(3);
    expect(await runTests({ ...o, rerun: true, env: env() })).toBe(0);
    expect(calls()).toHaveLength(4);
    logs.length = 0;
    expect(await runTests({ ...o, env: env() })).toBe(0);
    expect(calls()).toHaveLength(4);
    expect(logs.join("\n")).toMatch(/^PASS \(cached: same files, command and environment passed on this host at .+\)$/m);
    // --no-cache runs it again
    expect(await runTests({ ...o, noCache: true, env: env() })).toBe(0);
    expect(calls()).toHaveLength(5);
  });

  it("never caches a pass whose run included a test that reads the home config", async () => {
    const o = {
      ...base(),
      args: ["run", "a.test.ts"],
      stdio: "ignore" as const,
      env: env({ STUB_FILE: "/r/packages/devtools/src/sandbox-cmd.integration.test.ts" }),
    };
    await runTests(o);
    await runTests(o);
    expect(calls()).toHaveLength(2);
  });

  it("runs vitest at a lower priority", async () => {
    await runTests({ ...base(), args: ["run"], env: env(), stdio: "ignore", noCache: true });
    expect(calls()[0]!.nice).toBeGreaterThanOrEqual(10);
  });

  it("agents wait for a slot and give up with 75; the owner skips the queue", async () => {
    const holder = openQueue({ dir: join(tmp, "queue"), slots: 1 });
    const t = await holder.enqueue({ wolf: "other", cwd: "/w/o", args: ["run"] });
    await holder.waitTurn(t, { timeoutMs: 10 });
    let clock = 0;
    const waiting = {
      ...base(),
      args: ["run", "a.test.ts"],
      stdio: "ignore" as const,
      queueTimeoutMs: 20 * 60_000,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms;
      },
    };
    expect(await runTests({ ...waiting, env: env({ WOLFPACK_AGENT_RUN: "1", WOLF_NAME: "me" }) })).toBe(75);
    expect(calls()).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/Waiting for a test slot: 1st in line.*other in \/w\/o/);
    expect(logs.join("\n")).toMatch(/gave up after 20 minutes/);
    expect(holder.snapshot().map((e) => e.wolf)).toEqual(["other"]);
    expect(await runTests({ ...waiting, env: env() })).toBe(0);
    expect(calls()).toHaveLength(1);
  });

  it("an agent run takes a slot, then frees it", async () => {
    const q = openQueue({ dir: join(tmp, "queue"), slots: 1 });
    expect(await runTests({ ...base(), args: ["run"], env: env({ WOLFPACK_AGENT_RUN: "1" }), stdio: "ignore" })).toBe(0);
    expect(q.snapshot()).toEqual([]);
  });

  it("on SIGTERM kills the child, frees the ticket and exits 143", async () => {
    const sig = new EventEmitter();
    const pidFile = join(tmp, "child.pid");
    const q = openQueue({ dir: join(tmp, "queue"), slots: 1 });
    const p = runTests({ ...base(), args: ["run"], env: env({ WOLFPACK_AGENT_RUN: "1", STUB_HANG: pidFile }), stdio: "ignore", signals: sig });
    for (let i = 0; i < 200 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 25));
    expect(q.snapshot()).toHaveLength(1);
    sig.emit("SIGTERM");
    expect(await p).toBe(143);
    const pid = Number(readFileSync(pidFile, "utf8"));
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(() => process.kill(pid, 0)).toThrow();
    expect(q.snapshot()).toEqual([]);
  });
});

describe("wolfpack test runner: interruption, timeouts, drift", () => {
  it("does not remember a pass when the tree changed during the run", async () => {
    const o = { ...base(), args: ["run", "a.test.ts"], stdio: "ignore" as const };
    expect(await runTests({ ...o, env: env({ STUB_EDIT: join(repo, "a.ts") }) })).toBe(0);
    // the edit is undone: the tree is exactly as it was when the run began. A pass filed under that state would be wrong.
    writeFileSync(join(repo, "a.ts"), "export {};\n");
    expect(await runTests({ ...o, env: env() })).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it("a signal while still joining the queue exits promptly and leaves no ticket", async () => {
    const dir = join(tmp, "queue");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, ".lock"));
    writeFileSync(join(dir, ".lock", "owner"), "someone-else");
    const sig = new EventEmitter();
    const t0 = Date.now();
    const p = runTests({
      ...base(),
      args: ["run"],
      env: env({ WOLFPACK_AGENT_RUN: "1" }),
      stdio: "ignore",
      signals: sig,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
    setTimeout(() => sig.emit("SIGINT"), 100);
    expect(await p).toBe(130);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(openQueue({ dir, slots: 1 }).snapshot()).toEqual([]);
    expect(calls()).toHaveLength(0);
  });

  it("after the run timeout sends SIGTERM and then SIGKILL to a vitest that ignores it", async () => {
    const pidFile = join(tmp, "child.pid");
    const code = await runTests({
      ...base(),
      args: ["run"],
      env: env({ STUB_HANG: pidFile, STUB_IGNORE_TERM: "1" }),
      stdio: "ignore",
      noCache: true,
      runTimeoutMs: 400,
      killGraceMs: 300,
    });
    expect(code).toBe(124);
    const pid = Number(readFileSync(pidFile, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("records the vitest process group in the ticket while it runs", async () => {
    const pidFile = join(tmp, "child.pid");
    const sig = new EventEmitter();
    const q = openQueue({ dir: join(tmp, "queue"), slots: 1 });
    const p = runTests({ ...base(), args: ["run"], env: env({ WOLFPACK_AGENT_RUN: "1", STUB_HANG: pidFile }), stdio: "ignore", signals: sig });
    for (let i = 0; i < 200 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 25));
    const pid = Number(readFileSync(pidFile, "utf8"));
    for (let i = 0; i < 40 && !q.snapshot()[0]?.child; i++) await new Promise((r) => setTimeout(r, 25));
    expect(q.snapshot()[0]?.child?.pgid).toBe(pid);
    sig.emit("SIGTERM");
    await p;
  });
});

describe("wolfpack test runner: a change during the run", () => {
  const w = (rel: string, text: string) => {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), text);
  };
  beforeEach(() => {
    w("src/t.test.ts", 'import "./leaf.js";\nimport "./dir.js";\nimport "@a/x";\nimport "@x/lib";\nconst d = "data";\n');
    w("src/leaf.ts", "export const leaf = 1;\n");
    w("src/dir.js/index.ts", "export {};\n");
    w("src/a/x.ts", "export {};\n");
    w("src/b/x.ts", "export {};\n");
    w("data/one.txt", "1");
    w("tsconfig.json", '{ "extends": "./paths.json" }\n');
    w("paths.json", '{ "compilerOptions": { "paths": { "@a/*": ["src/a/*"] } } }\n');
    w("pnpm-workspace.yaml", 'packages:\n  - "apps/*"\n');
    w("pnpm-lock.yaml", "a: 1\n");
    w("packages/p/dist/index.js", "1");
  });

  const rerunsAfter = async (during: string, undo: () => void) => {
    const script = join(tmp, "during.mjs");
    writeFileSync(script, `import fs from "node:fs";\nprocess.chdir(${JSON.stringify(repo)});\n${during}\n`);
    const run = (extra: Record<string, string> = {}) => runTests({ ...base(), args: ["run", "src/t.test.ts"], env: env(extra), stdio: "ignore" });
    expect(await run({ STUB_DO: script })).toBe(0);
    undo();
    expect(await run()).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(await run()).toBe(0);
    expect(calls()).toHaveLength(2);
  };
  const sneak = (file: string, from: string, to: string) =>
    `const s = fs.statSync("${file}"); fs.writeFileSync("${file}", fs.readFileSync("${file}", "utf8").replace("${from}", "${to}")); fs.utimesSync("${file}", s.atime, s.mtime);`;
  const put = (rel: string, text: string) => () => writeFileSync(join(repo, rel), text);
  const drop = (rel: string) => () => rmSync(join(repo, rel), { recursive: true });

  it.each([
    ["a source file", "src/leaf.ts", "export const leaf = 2;\n"],
    ["the test file", "src/t.test.ts", 'import "./leaf.js";\nimport "./dir.js";\nimport "@a/x";\nimport "@x/lib";\nconst d = "data";\n// changed\n'],
    ["pnpm-lock.yaml", "pnpm-lock.yaml", "a: 2\n"],
    ["the vitest config", "vitest.config.ts", "export default { test: { globals: true } };\n"],
    ["a new untracked file in a folder the test reads", "data/two.txt", "2"],
  ])("serves a stored pass while nothing changed, and starts vitest again after a change to %s", async (_, file, text) => {
    const run = () => runTests({ ...base(), args: ["run", "src/t.test.ts"], env: env(), stdio: "ignore" });
    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(calls()).toHaveLength(1);
    w(file, text);
    expect(await run()).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(logs.join("\n")).not.toContain("covers the whole git state");
  });

  it("on the git-state key, serves an unchanged run from the cache and starts vitest again after each change", async () => {
    w("src/t.test.ts", "const m = './x.js';\nawait import(m);\n");
    w("pnpm-lock.yaml", "a: 1\n");
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["commit", "-q", "-m", "computed import"], { cwd: repo });
    w("a.ts", "export const changed = 1;\n");
    const run = () => runTests({ ...base(), args: ["run", "src/t.test.ts"], env: env(), stdio: "ignore" });
    const runs = async (n: number) => {
      expect(await run()).toBe(0);
      expect(calls()).toHaveLength(n);
    };
    await runs(1);
    expect(logs.join("\n")).toContain("covers the whole git state");
    await runs(1);
    w("a.ts", "export const changed = 2;\n");
    await runs(2);
    w("new.txt", "1");
    await runs(3);
    w("pnpm-lock.yaml", "a: 2\n");
    await runs(4);
  });

  it("says what it is doing when working out the key takes long, before and after the run, and not otherwise", async () => {
    const run = (cache: string, now: () => number) =>
      runTests({ ...base(), args: ["run", "src/t.test.ts"], env: env(), stdio: "ignore", cacheDir: join(tmp, cache), now });
    await run("quick", () => 1_000_000);
    expect(logs.join("\n")).not.toContain("working out");
    let t = 1_000_000;
    await run("slow", () => (t += 3000));
    expect(logs.filter((l) => l.includes("working out"))).toEqual([expect.stringContaining("before the run"), expect.stringContaining("again")]);
  });
  it("reruns after a mid-run edit that left size and mtime as they were", () =>
    rerunsAfter(sneak("src/leaf.ts", "1", "2"), put("src/leaf.ts", "export const leaf = 1;\n")));
  it("reruns after a mid-run edit to a config that the tsconfig extends", () =>
    rerunsAfter(sneak("paths.json", "src/a/", "src/b/"), put("paths.json", '{ "compilerOptions": { "paths": { "@a/*": ["src/a/*"] } } }\n')));
  it("reruns after a file added mid-run takes over an import", () => rerunsAfter('fs.writeFileSync("src/dir.ts", "");', drop("src/dir.ts")));
  it("reruns after a workspace package added mid-run takes over an import", () =>
    rerunsAfter(
      'fs.mkdirSync("apps/lib/dist", { recursive: true }); fs.writeFileSync("apps/lib/package.json", \'{"name":"@x/lib","main":"./dist/i.js"}\'); fs.writeFileSync("apps/lib/dist/i.js", "1");',
      drop("apps"),
    ));
  it("reruns after a file named by a string, missing at the start, was created mid-run", () => {
    w("src/t.test.ts", 'const l = "later.txt";\n');
    return rerunsAfter('fs.writeFileSync("later.txt", "1");', drop("later.txt"));
  });
  it("reruns after a file was added mid-run to a folder the test reads", () => rerunsAfter('fs.writeFileSync("data/two.txt", "2");', drop("data/two.txt")));
});

// The console's tests run with tsx --test, through the same queue, cache and process group as vitest.
describe("wolfpack test runner: console tests", () => {
  const consoleBase = () => ({ ...base(), tsxBin: stub, tsxVersion: "4.0.0", stdio: "ignore" as const });
  const realTsx = join(__dirname, "..", "..", "..", "apps", "console", "node_modules", "tsx", "dist", "cli.mjs");
  const writeConsoleFile = (name: string, body: string) => {
    writeFileSync(join(repo, "apps", "console", "src", name), body);
  };
  beforeEach(() => {
    mkdirSync(join(repo, "apps", "console", "src"), { recursive: true });
    writeConsoleFile("a.test.ts", "");
  });

  it("runs named console files with tsx --test in apps/console, NODE_ENV=test, a 120 s per-file limit and the configured concurrency", async () => {
    const code = await runTests({
      ...consoleBase(),
      args: ["run", "apps/console/src/a.test.ts", "-t", "quiz"],
      env: env({ WOLFPACK_AGENT_RUN: "1" }),
      settings: { slots: 1, workersPerRun: 3 },
    });
    expect(code).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(calls()[0]!.args).toEqual([
      "--test",
      "--test-force-exit",
      "--test-timeout=120000",
      "--test-concurrency=3",
      "--test-name-pattern=quiz",
      "src/a.test.ts",
    ]);
    expect(calls()[0]!.cwd).toMatch(/apps\/console$/);
    expect(calls()[0]!.nodeEnv).toBe("test");
    expect(calls()[0]!.nice).toBeGreaterThanOrEqual(10);
    expect(openQueue({ dir: join(tmp, "queue"), slots: 1 }).snapshot()).toEqual([]);
  });

  it("refuses a whole-suite console run from an agent, naming CI, and starts nothing", async () => {
    expect(await runTests({ ...consoleBase(), args: ["run", "apps/console"], env: env({ WOLFPACK_AGENT_RUN: "1" }) })).toBe(2);
    expect(logs.join("\n")).toMatch(/CI runs the whole console suite.*wolfpack run test -- run apps\/console\/src\/<file>/);
    expect(calls()).toHaveLength(0);
  });

  // test-change: related with console paths used to be refused; it now selects the console tests that import the files
  describe("related", () => {
    beforeEach(() => {
      mkdirSync(join(repo, "apps", "console", "src"), { recursive: true });
      writeFileSync(join(repo, "apps", "console", "src", "x.ts"), "export const x = 1;\n");
      writeFileSync(join(repo, "apps", "console", "src", "y.ts"), 'export * from "./x.js";\n');
      writeConsoleFile("a.test.ts", 'import "../src/y.js";\n');
      writeConsoleFile("b.test.ts", 'import "../src/x.js";\n');
      writeConsoleFile("c.test.ts", "");
    });
    const rel = (extra = {}) => ({ ...consoleBase(), args: ["related", "apps/console/src/y.ts", "--run"], env: env({ WOLFPACK_AGENT_RUN: "1" }), ...extra });

    it("runs, in one run, only the console tests whose imports reach the file (even past the 5-file agent limit)", async () => {
      expect(await runTests(rel())).toBe(0);
      expect(calls()).toHaveLength(1);
      expect(calls()[0]!.args.slice(-1)).toEqual(["src/a.test.ts"]);
      logs.length = 0;
      expect(await runTests({ ...rel(), args: ["related", "apps/console/src/x.ts", "--run"] })).toBe(0);
      expect(calls()[1]!.args.slice(-2)).toEqual(["src/a.test.ts", "src/b.test.ts"]);
    });

    it("says so and runs nothing when no console test imports the file", async () => {
      writeFileSync(join(repo, "apps", "console", "src", "z.ts"), "export {};\n");
      expect(await runTests({ ...rel(), args: ["related", "apps/console/src/z.ts", "--run"] })).toBe(0);
      expect(calls()).toHaveLength(0);
      expect(logs.join("\n")).toMatch(/no console test imports/);
    });

    const badName = () => writeFileSync(Buffer.concat([Buffer.from(`${repo}/`), Buffer.from([0xff])]), "");

    it("still picks and runs the console tests beside a file name that is not UTF-8", async () => {
      badName();
      expect(await runTests({ ...rel(), noCache: true })).toBe(0);
      expect(calls()[0]!.args.slice(-1)).toEqual(["src/a.test.ts"]);
    });

    it("says why the cache is skipped, but nothing in a folder that is not a git checkout", async () => {
      badName();
      expect(await runTests(rel())).toBe(0);
      expect(logs.filter((l) => l.includes("skips the cache"))).toEqual([expect.stringContaining("a file name is not UTF-8")]);
      rmSync(join(repo, ".git"), { recursive: true });
      logs.length = 0;
      expect(await runTests({ ...consoleBase(), args: ["run", "apps/console/src/a.test.ts"], env: env() })).toBe(0);
      expect(logs.join("\n")).not.toContain("skips the cache");
    });

    it("says it is picking the console tests while that takes long", async () => {
      let t = 1_000_000;
      await runTests({ ...consoleBase(), args: ["related", "apps/console/src/a.test.ts", "--run"], env: env(), noCache: true, now: () => (t += 3000) });
      expect(logs.filter((l) => l.includes("working out which console tests"))).toHaveLength(1);
    });

    const addedOnceTheFilesArePicked = async (body: string) => {
      const o = {
        ...consoleBase(),
        args: ["related", "apps/console/src/a.test.ts", "--run"],
        env: env(),
        settings: { slots: 1, workersPerRun: 2, relatedWarnAt: 0 },
      };
      const log = (l: string) => {
        if (l.includes("console test files selected")) writeConsoleFile("late.test.ts", body);
      };
      expect(await runTests({ ...o, log })).toBe(0);
      expect(await runTests(o)).toBe(0);
      expect(calls()).toHaveLength(2);
      expect(calls()[1]!.args).toContain("src/late.test.ts");
    };
    it("does not reuse a pass when a console test appeared after the files to run were picked", () => addedOnceTheFilesArePicked('import "./a.test";\n'));
    it("does not reuse it either when the key covers the whole git state", () =>
      addedOnceTheFilesArePicked('import "./a.test";\nawait import(`./${process.env.X}`);\n'));

    it("prints the count when more files are selected than the cap, and still runs them in one run", async () => {
      expect(
        await runTests({ ...rel({ args: ["related", "apps/console/src/x.ts", "--run"] }), settings: { slots: 1, workersPerRun: 2, relatedWarnAt: 1 } }),
      ).toBe(0);
      expect(logs.join("\n")).toMatch(/2 console test files selected \(more than 1\)/);
      expect(calls()).toHaveLength(1);
    });
  });

  it("refuses glob characters, a missing file, a non-test console path and more than 5 files in an agent run", async () => {
    for (let i = 1; i <= 6; i++) writeConsoleFile(`f${i}.test.ts`, "");
    const agent = env({ WOLFPACK_AGENT_RUN: "1" });
    const refused = async (args: string[], want: RegExp) => {
      logs.length = 0;
      expect(await runTests({ ...consoleBase(), args, env: agent })).toBe(2);
      expect(logs.join("\n")).toMatch(want);
    };
    await refused(["run", "apps/console/src/*.test.ts"], /glob/);
    await refused(["run", "apps/console/src/{a,f1}.test.ts"], /glob/);
    await refused(["run", "apps/console/src/nope.test.ts"], /nope\.test\.ts.*does not exist/);
    await refused(["run", "apps/console/src/server/jobs.ts"], /jobs\.ts.*not a console test file/);
    await refused(["run", "apps/console/src"], /src.*not a console test file/);
    await refused(["run", ...[1, 2, 3, 4, 5, 6].map((i) => `apps/console/src/f${i}.test.ts`)], /at most 5.*CI/);
    expect(calls()).toHaveLength(0);
    // five named files are fine
    expect(await runTests({ ...consoleBase(), args: ["run", ...[1, 2, 3, 4, 5].map((i) => `apps/console/src/f${i}.test.ts`)], env: agent })).toBe(0);
  });

  it("returns when the test process exits even if a grandchild keeps the output pipe open", async () => {
    // a stand-in for tsx that leaves a child in its process group holding stdout, then exits 0 (as a test that leaks a process would)
    const orphanTsx = join(tmp, "orphan-tsx.mjs");
    writeFileSync(orphanTsx, 'import { spawn } from "node:child_process";\nspawn("sleep", ["60"], { stdio: ["ignore", "inherit", "inherit"] }).unref();\n');
    const t0 = Date.now();
    const code = await runTests({
      ...base(),
      tsxBin: orphanTsx,
      tsxVersion: "x",
      args: ["run", "apps/console/src/a.test.ts"],
      env: env(),
      noCache: true,
      stdio: "ignore",
    });
    expect(code).toBe(0);
    expect(Date.now() - t0).toBeLessThan(8_000);
  }, 30_000);

  it("refuses console paths mixed with package paths", async () => {
    expect(await runTests({ ...consoleBase(), args: ["run", "apps/console/src/a.test.ts", "packages/cli/src/x.test.ts"], env: env() })).toBe(2);
    expect(logs.join("\n")).toMatch(/separately/);
    expect(calls()).toHaveLength(0);
  });

  it("serves a console pass from the cache and reruns when a console source changes", async () => {
    const o = { ...consoleBase(), args: ["run", "apps/console/src/a.test.ts"], env: env({ STUB_FILE: "/r/apps/console/src/a.test.ts" }) };
    expect(await runTests(o)).toBe(0);
    expect(await runTests(o)).toBe(0);
    expect(calls()).toHaveLength(1);
    // (test-change: the key follows the test's imports, so the edited source must be one the test imports)
    mkdirSync(join(repo, "apps", "console", "src"), { recursive: true });
    writeConsoleFile("a.test.ts", 'import "../src/x.js";\n');
    writeFileSync(join(repo, "apps", "console", "src", "x.ts"), "export const x = 1;\n");
    expect(await runTests(o)).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(await runTests(o)).toBe(0);
    expect(calls()).toHaveLength(2);
    writeFileSync(join(repo, "apps", "console", "src", "x.ts"), "export const x = 2;\n");
    expect(await runTests(o)).toBe(0);
    expect(calls()).toHaveLength(3);
  });

  it("ends a console file with its last test, whatever timers it left, and still reports a failure", async () => {
    const left = "setInterval(() => {}, 1000);\n";
    writeConsoleFile("left.test.mjs", `import { it } from "node:test";\nit("ok", () => {});\n${left}`);
    writeConsoleFile("bad.test.mjs", `import { it } from "node:test";\nit("bad", () => { throw new Error("no"); });\n${left}`);
    const run = (file: string) =>
      runTests({
        ...base(),
        tsxBin: realTsx,
        tsxVersion: "x",
        args: ["run", `apps/console/src/${file}`],
        env: env(),
        noCache: true,
        fileTimeoutMs: 10_000,
        stdio: "ignore",
      });
    expect(await run("left.test.mjs")).toBe(0);
    expect(await run("bad.test.mjs")).not.toBe(0);
  }, 30_000);

  it("fails a console file that never finishes within the per-file limit and names it", async () => {
    writeConsoleFile("hang.test.mjs", 'import { it } from "node:test";\nit("hangs", () => new Promise(() => {}));\nsetInterval(() => {}, 1000);\n');
    const t0 = Date.now();
    const out: string[] = [];
    const code = await runTests({
      ...base(),
      tsxBin: realTsx,
      tsxVersion: "x",
      args: ["run", "apps/console/src/hang.test.mjs"],
      env: env(),
      noCache: true,
      fileTimeoutMs: 1500,
      log: (l) => out.push(l),
      stdio: "ignore",
    });
    expect(code).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(out.join("\n")).toMatch(/hang\.test\.mjs ran longer than 2 s and was stopped/);
  }, 30_000);
});

describe("wolfpack test settings and arguments", () => {
  it("defaults to 2 slots and 2 workers; the config and then the env override; bad values are refused", () => {
    // test-change: testSettings also carries the failure TTL and the related-file cap
    expect(testSettings({}, {})).toEqual({ slots: 2, workersPerRun: 2, memoryPerFileMb: 2048, failureTtlMs: 30 * 60_000, relatedWarnAt: 40 });
    expect(testSettings({ tests: { slots: 3, workersPerRun: 4, failureTtlMinutes: 5, relatedWarnAt: 10 } }, {})).toEqual({
      slots: 3,
      workersPerRun: 4,
      memoryPerFileMb: 2048,
      failureTtlMs: 5 * 60_000,
      relatedWarnAt: 10,
    });
    expect(testSettings({ tests: { slots: 3 } }, { WOLFPACK_TEST_SLOTS: "1", WOLFPACK_TEST_WORKERS: "5" })).toEqual({
      slots: 1,
      workersPerRun: 5,
      memoryPerFileMb: 2048,
      failureTtlMs: 30 * 60_000,
      relatedWarnAt: 40,
    });
    expect(() => testSettings({ tests: { slots: 0 } }, {})).toThrow(/tests\.slots/);
    expect(() => testSettings({}, { WOLFPACK_TEST_WORKERS: "1.5" })).toThrow(/tests\.workersPerRun/);
    expect(testSettings({ tests: { memoryPerFileMb: 500 } }, {}).memoryPerFileMb).toBe(500);
    expect(testSettings({ tests: { memoryPerFileMb: 500 } }, { WOLFPACK_TEST_MEMORY_MB: "700" }).memoryPerFileMb).toBe(700);
    expect(() => testSettings({}, { WOLFPACK_TEST_MEMORY_MB: "1g" })).toThrow(/tests\.memoryPerFileMb/);
  });

  it("knows an agent run, and the bypass", () => {
    expect(isAgentRun({})).toBe(false);
    expect(isAgentRun({ WOLFPACK_AGENT_RUN: "1" })).toBe(true);
    expect(isAgentRun({ PI_SUBAGENT_AGENT: "worker" })).toBe(true);
    expect(isAgentRun({ PI_SUBAGENT_AGENT: "" })).toBe(false);
    expect(isAgentRun({ WOLFPACK_AGENT_RUN: "1", WOLFPACK_TEST_BYPASS: "1" })).toBe(false);
  });

  it("resolves path arguments against the caller's directory, relative to the repo root", () => {
    const sub = join(repo, "packages", "x");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "a.test.ts"), "");
    const ctx = { cwd: sub, root: repo };
    expect(parseTestArgs(["test", "related", "a.ts", "../y.ts"], ctx).args).toEqual(["related", "packages/x/a.ts", "packages/y.ts", "--run"]);
    // an existing path is resolved; a word that is no path stays a vitest filter; -t takes a name, not a path
    expect(parseTestArgs(["test", "run", "a.test.ts", "queue", "-t", "a.ts"], ctx).args).toEqual(["run", "packages/x/a.test.ts", "queue", "-t", "a.ts"]);
    expect(parseTestArgs(["test", "run", "a.test.ts"], { cwd: repo, root: repo }).args).toEqual(["run", "a.test.ts"]);
    // a bare word that names an existing path at the caller's cwd is that path; one with no such path is a filter
    mkdirSync(join(sub, "src"), { recursive: true });
    expect(parseTestArgs(["test", "run", "src", "queue", "sub/dir", "x.test.ts"], ctx).args).toEqual([
      "run",
      "packages/x/src",
      "queue",
      "packages/x/sub/dir",
      "packages/x/x.test.ts",
    ]);
    expect(() => parseTestArgs(["test", "related", "../../../outside.ts"], ctx)).toThrow(/outside the repo/);
  });

  it("takes a repo-root path typed from inside a subdirectory as it is, instead of doubling the directory", () => {
    const sub = join(repo, "apps", "console");
    mkdirSync(join(sub, "src"), { recursive: true });
    writeFileSync(join(sub, "src", "w.test.ts"), "");
    expect(parseTestArgs(["test", "run", "apps/console/src/w.test.ts"], { cwd: sub, root: repo }).args).toEqual(["run", "apps/console/src/w.test.ts"]);
    expect(parseTestArgs(["test", "run", "src/w.test.ts"], { cwd: sub, root: repo }).args).toEqual(["run", "apps/console/src/w.test.ts"]);
  });

  it("accepts run and related with paths, and refuses anything else", () => {
    expect(parseTestArgs(["test", "related", "b.ts", "a.ts", "--no-cache"])).toEqual({
      args: ["related", "b.ts", "a.ts", "--run"],
      noCache: true,
      rerun: false,
    });
    // test-change: parseTestArgs also returns rerun (--rerun)
    expect(parseTestArgs(["test", "run", "--rerun"])).toEqual({ args: ["run"], noCache: false, rerun: true });
    expect(parseTestArgs(["test"])).toEqual({ args: ["run"], noCache: false, rerun: false });
    expect(parseTestArgs(["test", "run", "packages/cli", "-t", "queue"])).toEqual({
      args: ["run", "packages/cli", "-t", "queue"],
      noCache: false,
      rerun: false,
    });
    expect(() => parseTestArgs(["test", "--watch"])).toThrow(/unknown argument/);
    expect(() => parseTestArgs(["test", "run", "--config=/x.ts"])).toThrow(/unknown argument/);
  });
});

describe("wolfpack test --help", () => {
  // The agents' command router asks `wolfpack test --help` (exit 0) to learn that this install can run `test`.
  it("prints the usage and exits 0 without running anything", () => {
    const bin = join(__dirname, "..", "dist", "bin.js");
    const out = execFileSync(process.execPath, [bin, "test", "--help"], { encoding: "utf8", env: { ...process.env, HOME: tmpdir() } });
    expect(out).toMatch(/Usage: wolfpack run test -- \[run\|related\]/);
  });
});
