import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startOf } from "@wolfpack/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testId } from "./parse.js";
import { type ReproPort, runRepro } from "./repro.js";

// The writer has 300 ms to spare over the reader; a delay in the writer takes it all.
const LIB = 'export async function load(box) {\n  box.value = "ready";\n}\n';
const TEST = `import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import { load } from "./lib.mjs";

it("loads in time", async () => {
  const box = {};
  void load(box);
  await new Promise((r) => setTimeout(r, 300));
  if (process.env.HANG) await new Promise(() => {});
  appendFileSync(process.env.SEEN, \`\${process.pid} \${process.env.CI}\\n\`);
  expect(box.value).toBe("ready");
}, 60_000);
`;
const DELAY = ["--delay", "lib.mjs", "--before", 'box.value = "ready";', "--ms", "900"];
const here = createRequire(import.meta.url);

let root = "";
let repo = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "flake-repro-")));
  repo = join(root, "repo");
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  symlinkSync(dirname(here.resolve("vitest/package.json")), join(repo, "node_modules", "vitest"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const git = (args: string[], env?: Record<string, string>): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd: repo,
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** A committed repo and a ready run on it, the repo itself standing in for the worktree. */
function world(o: { name?: string; env?: Record<string, string>; minutes?: number; files?: Record<string, string> } = {}) {
  const files = { "package.json": '{"type":"module"}', ".gitignore": "node_modules\n", "lib.mjs": LIB, ...(o.files ?? { "a.test.mjs": TEST }) };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  }
  git(["init", "-q", "-b", "trunk"]);
  git(["add", "-A"]);
  git(["commit", "-qm", "base"]);
  const file = Object.keys(files).find((f) => /\.test\.(mjs|ts)$/.test(f))!;
  const name = o.name ?? "loads in time";
  const id = testId(file, name);
  const seen = join(root, "seen");
  const home = join(root, "flakes");
  const dir = join(home, "runs", id);
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const state = {
    ...{ version: 1, id, file, name, worktree: repo, branch: "trunk", base: "trunk", baseSha: git(["rev-parse", "HEAD"]).trim() },
    ...{ createdAt: new Date(now).toISOString(), deadline: new Date(now + (o.minutes ?? 5) * 60_000).toISOString() },
    ...{ status: "ready", env: { SEEN: seen, ...o.env }, pid: 1, pidStart: "gone" },
  };
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const out: string[] = [];
  const signals = new EventEmitter();
  const builds: string[] = [];
  const port: ReproPort = {
    home,
    self: { pid: process.pid, pidStart: startOf(process.pid)! },
    processStart: (pid) => startOf(pid, undefined, true),
    queue: { dir: join(root, "queue"), slots: 1 },
    runs: { plain: 2, load: 2, delay: 7 },
    cpus: 2,
    signals,
    buildSteps: () => [],
    packageBuild: () => ({ cmd: "build", args: [] }),
    step: async (_step, cwd) => (builds.push(`${cwd} ${readFileSync(join(cwd, "src", "lib.mjs"), "utf8").includes("setTimeout")}`), "ok"),
    gh: () => "[]",
    git,
    readLog: () => "",
    appendLog: () => {},
    now: () => new Date(),
    print: (t) => out.push(t),
    warn: (t) => out.push(t),
  };
  type Saved = { complete: boolean; modes: Record<string, { runs: number; failures: number; errorLines: string[] }> };
  const results = () => (JSON.parse(readFileSync(join(dir, "repro.json"), "utf8")) as { repros: Saved[] }).repros;
  /** The pids of the test processes that got as far as asserting. */
  const pids = () => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : []).map((l) => Number(l.split(" ")[0]));
  return { port, id, dir, out, signals, builds, results, pids, seen };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** Load burners that are still children of this test process. */
const burners = (): string => spawnSync("pgrep", ["-P", String(process.pid), "-f", "slice"], { encoding: "utf8" }).stdout.trim();
const exit = (p: Promise<number>): Promise<number> => p.catch((err: { exitCode?: number }) => err.exitCode ?? -1);

describe("ci flake repro", () => {
  it("reproduces a race with a delay, stops at 5 failures, and leaves the file and the processes as they were", async () => {
    const w = world();
    expect(await runRepro([w.id, ...DELAY], w.port)).toBe(0);
    expect(w.out[0]!.split("\n")[0]).toBe("plain 0/2 · load 0/2 · delay 5/5");
    expect(readFileSync(join(repo, "lib.mjs"), "utf8")).toBe(LIB);
    expect(existsSync(join(w.dir, "delay.json"))).toBe(false);
    expect(w.results()[0]).toMatchObject({ complete: true, cpus: 2, delay: { ms: 900 }, modes: { load: { load: { nice: 10 } } } });
    expect(w.results()[0]!.modes.delay!.errorLines).toEqual([expect.stringContaining("expected undefined to be 'ready'")]);
    // A fresh process per run, with CI set, none of them left.
    expect(new Set(w.pids()).size).toBe(9);
    expect(readFileSync(w.seen, "utf8")).toContain(" true\n");
    expect(w.pids().filter(alive)).toEqual([]);
    expect(burners()).toBe("");
  });

  it("exits 1 when the target never ran, after printing and saving the results, adding to earlier ones", async () => {
    const w = world({ name: "is not there" });
    w.port.runs = { plain: 1, load: 0, delay: 0 };
    const neverRan = { exitCode: 1, message: expect.stringMatching(/never ran: the target test did not run.*repro\.json/) };
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject(neverRan);
    await expect(runRepro([w.id, "--json"], w.port)).rejects.toMatchObject(neverRan);
    expect(w.out).toHaveLength(2);
    expect(w.out[0]).toContain("plain 0/1 (1 errors)");
    expect(JSON.parse(w.out[1]!)).toMatchObject({ reproduced: false, complete: true, modes: { plain: { errors: 1 } } });
    expect(w.results()).toHaveLength(2);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 1, errors: 1, failures: 0 });
  });

  it("exits 3 when some run reached the test, even if others did not", async () => {
    // Registers the test in the first run only.
    const once = `import { existsSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
if (!existsSync(process.env.SEEN)) it("loads in time", () => expect(1).toBe(1));
else it("renamed", () => {});
writeFileSync(process.env.SEEN, "");
`;
    const w = world({ files: { "a.test.mjs": once } });
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    expect(await runRepro([w.id], w.port)).toBe(3);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 2, errors: 1, failures: 0 });
  });

  it("refuses a changed worktree, a line that is not unique, a symlink and a path outside, running nothing", async () => {
    const w = world({ files: { "a.test.mjs": TEST, "two.mjs": "x();\nx();\n" } });
    const delay = (file: string) => runRepro([w.id, "--delay", file, "--before", "x();", "--ms", "5"], w.port);
    await expect(delay("two.mjs")).rejects.toThrow("matches 2");
    await expect(delay("../seen")).rejects.toThrow("not a file of the worktree");
    writeFileSync(join(root, "outside.mjs"), "x();\n");
    mkdirSync(join(repo, "node_modules", "sub"));
    writeFileSync(join(repo, ".git", "info", "exclude"), "link.mjs\n");
    symlinkSync(join(root, "outside.mjs"), join(repo, "link.mjs"));
    await expect(delay("link.mjs")).rejects.toThrow("symlink");
    writeFileSync(join(repo, "lib.mjs"), `${LIB}// edited\n`);
    await expect(runRepro([w.id], w.port)).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("original code") });
    expect(w.pids()).toEqual([]);
  });

  it("restores and rebuilds a compiled file left delayed by a killed run", async () => {
    const pkg = { "a.test.mjs": TEST, "pkg/package.json": '{"scripts":{"build":"x"}}', "pkg/src/lib.mjs": LIB, "pkg/dist/.keep": "" };
    const w = world({ files: pkg });
    const edited = `${LIB}// delayed\n`;
    const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
    // What a SIGKILL between insert and restore leaves behind.
    writeFileSync(join(w.dir, "delay.bak"), LIB);
    writeFileSync(join(w.dir, "delay.json"), JSON.stringify({ file: "pkg/src/lib.mjs", before: sha(LIB), after: sha(edited), pkg: "pkg" }));
    writeFileSync(join(repo, "pkg/src/lib.mjs"), edited);
    w.port.runs = { plain: 1, load: 0, delay: 0 };
    await runRepro([w.id], w.port);
    expect(readFileSync(join(repo, "pkg/src/lib.mjs"), "utf8")).toBe(LIB);
    expect(w.builds).toEqual([`${join(repo, "pkg")} false`]);
  });

  it("takes the delay out and kills the test when signalled mid-run", async () => {
    const w = world({ env: { HANG: "1" } });
    w.port.runs = { plain: 0, load: 0, delay: 1 };
    const done = exit(runRepro([w.id, ...DELAY], w.port));
    while (!readFileSync(join(repo, "lib.mjs"), "utf8").includes("setTimeout(900)")) await new Promise((r) => setTimeout(r, 20));
    w.signals.emit("SIGTERM");
    expect(await done).toBe(1);
    expect(readFileSync(join(repo, "lib.mjs"), "utf8")).toBe(LIB);
    expect(existsSync(join(w.dir, "delay.json"))).toBe(false);
  });

  it("counts a run that passes its own limit as a timeout", async () => {
    const w = world({ env: { HANG: "1" } });
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    w.port.runLimitMs = 1500;
    expect(await runRepro([w.id], w.port)).toBe(0);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 2, failures: 2 });
  });

  it("exits 124 at the deadline and keeps what ran until then", async () => {
    const w = world({ minutes: 0.07 });
    w.port.runs = { plain: 50, load: 0, delay: 0 };
    expect(await exit(runRepro([w.id], w.port))).toBe(124);
    expect(w.results()[0]!.complete).toBe(false);
    expect(w.results()[0]!.modes.plain!.runs).toBeGreaterThan(0);
    expect(w.results()[0]!.modes.plain!.failures).toBe(0);
  });

  it("judges a console test by its node:test result", async () => {
    const consoleTest = `import { test } from "node:test";\nimport assert from "node:assert";\ntest("opens", () => assert.equal(1, 2));\ntest("other", () => {});\n`;
    const w = world({ name: "opens", files: { "apps/console/package.json": '{"type":"module"}', "apps/console/src/a.test.ts": consoleTest } });
    const tsx = createRequire(join(process.cwd(), "apps/console/package.json")).resolve("tsx/package.json");
    symlinkSync(dirname(tsx), join(repo, "node_modules", "tsx"));
    w.port.runs = { plain: 2, load: 0, delay: 0 };
    expect(await runRepro([w.id], w.port)).toBe(0);
    expect(w.results()[0]!.modes.plain).toMatchObject({ runs: 2, failures: 2 });
  });
});
