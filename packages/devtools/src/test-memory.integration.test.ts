import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { watchMemory } from "./test-memory.js";
import { resolveTsx, resolveVitest, runTests } from "./test-runner.js";

const here = join(dirname(fileURLToPath(import.meta.url)), "../../..");
let tmp: string;
let repo: string;
let logs: string[];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "test-memory-"));
  repo = join(tmp, "repo");
  mkdirSync(join(repo, "apps/console/src"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "vitest.config.mjs"), "export default { test: { globals: true, include: ['*.test.mjs'] } };\n");
  logs = [];
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// Grows by 20 MB every 20 ms up to 1 GB, so a missing limit ends the fixture rather than the machine.
const HOG = "const held = []; const grow = () => { held.push(Buffer.alloc(20 * 2 ** 20, 1)); if (held.length < 50) setTimeout(grow, 20); }; grow();";

const run = (args: string[], noCache = true) =>
  runTests({
    root: repo,
    args,
    noCache,
    env: { PATH: process.env.PATH ?? "" },
    settings: { slots: 1, workersPerRun: 1, memoryPerFileMb: 300 },
    cacheDir: join(tmp, "cache"),
    queueDir: join(tmp, "queue"),
    stdio: "ignore",
    log: (l) => logs.push(l),
    vitestBin: resolveVitest(here).bin,
    tsxBin: resolveTsx(here).bin,
  });
const stopped = (file: string) => `wolfpack test: ${file} used more than the memory limit of 300 MB per test file and was stopped (tests.memoryPerFileMb)`;

describe("the memory limit per test file", () => {
  it("says nothing about a sample still running when the run is over and its directory gone", async () => {
    const watch = watchMemory({ dir: tmp, hookDir: tmp, root: repo, limitMb: 300, env: {}, log: (l) => logs.push(l) });
    watch.start(process.pid);
    watch.stop();
    rmSync(tmp, { recursive: true, force: true });
    await new Promise((r) => setTimeout(r, 1000));
    expect(logs).toEqual([]);
  });

  it("keeps the limit after one failed sample", async () => {
    const watch = watchMemory({ dir: tmp, hookDir: tmp, root: repo, limitMb: 300, env: { PATH: process.env.PATH ?? "" }, log: (l) => logs.push(l) });
    writeFileSync(join(repo, "hog.test.js"), `${HOG} setTimeout(() => {}, 3000);\n`);
    const child = spawn(process.execPath, [join(repo, "hog.test.js")], { env: watch.env, stdio: "ignore" });
    const exited = new Promise((r) => child.on("exit", r));
    while (!existsSync(join(tmp, "procs", String(child.pid)))) await new Promise((r) => setTimeout(r, 10));
    renameSync(join(tmp, "procs"), join(tmp, "away"));
    watch.start(process.pid);
    await new Promise((r) => setTimeout(r, 100));
    renameSync(join(tmp, "away"), join(tmp, "procs"));
    await exited;
    watch.stop();
    expect(logs).toEqual([stopped("hog.test.js")]);
  }, 30_000);

  it("says once that there is no limit when samples keep failing", async () => {
    const watch = watchMemory({ dir: tmp, hookDir: tmp, root: repo, limitMb: 300, env: {}, log: (l) => logs.push(l) });
    rmSync(join(tmp, "procs"), { recursive: true });
    watch.start(process.pid);
    while (!logs.length) await new Promise((r) => setTimeout(r, 50));
    watch.stop();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("no memory limit for this run");
  });

  it("keeps the NODE_OPTIONS already set, and lets node start after the run's directory is gone", () => {
    const dir = join(tmp, "run");
    mkdirSync(dir);
    const env = { PATH: process.env.PATH ?? "", NODE_OPTIONS: "--title=kept" };
    const watch = watchMemory({ dir, hookDir: tmp, root: repo, limitMb: 300, env, log: (l) => logs.push(l) });
    rmSync(dir, { recursive: true });
    expect(execFileSync(process.execPath, ["-p", "process.title"], { env: watch.env, encoding: "utf8" }).trim()).toBe("kept");
  });

  it("replaces a truncated preload", () => {
    const watch = () => watchMemory({ dir: mkdtempSync(join(tmp, "run-")), hookDir: join(tmp, "hooks"), root: repo, limitMb: 300, env: {}, log: () => {} });
    watch();
    const hook = join(tmp, "hooks", readdirSync(join(tmp, "hooks"))[0]!);
    const whole = readFileSync(hook, "utf8");
    writeFileSync(hook, whole.slice(0, 20));
    watch();
    expect(readFileSync(hook, "utf8")).toBe(whole);
  });

  it("does not remember a run stopped for memory", async () => {
    writeFileSync(join(repo, "hog.test.mjs"), `test("hog", async () => { ${HOG} await new Promise((r) => setTimeout(r, 5000)); });\n`);
    execFileSync("git", ["add", "."], { cwd: repo });
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i"], { cwd: repo });
    expect(await run(["run", "hog.test.mjs"], false)).toBe(1);
    logs = [];
    expect(await run(["run", "hog.test.mjs"], false)).toBe(1);
    expect(logs).toContain(stopped("hog.test.mjs"));
    expect(logs.join("\n")).not.toContain("cached");
  }, 60_000);

  it("fails and names a vitest file that grows past it, and no other", async () => {
    writeFileSync(join(repo, "hog.test.mjs"), `test("hog", async () => { ${HOG} await new Promise((r) => setTimeout(r, 5000)); });\n`);
    writeFileSync(join(repo, "ok.test.mjs"), 'test("ok", () => expect(1 + 1).toBe(2));\n');
    expect(await run(["run", "hog.test.mjs", "ok.test.mjs"])).toBe(1);
    expect(logs).toContain(stopped("hog.test.mjs"));
    expect(logs.join("\n")).not.toContain("ok.test.mjs");
    expect(logs.join("\n")).not.toContain("NO MEMORY LIMIT");
  }, 60_000);

  it("counts a console test's child processes towards its file", async () => {
    const file = "apps/console/src/child.test.ts";
    writeFileSync(
      join(repo, file),
      `import { spawnSync } from "node:child_process";\nimport { test } from "node:test";\ntest("child", () => { spawnSync(process.execPath, ["-e", ${JSON.stringify(HOG)}]); });\n`,
    );
    expect(await run(["run", file])).toBe(1);
    expect(logs).toContain(stopped(file));
  }, 60_000);
});
