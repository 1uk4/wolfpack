/** A throwaway repo with a racy test, and a ready flake run on it, for the repro, prove and finish tests. */
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startOf } from "@wolfpack/engine";
import { testId } from "../parse.js";
import type { ReproPort } from "../repro.js";

// The writer has 300 ms to spare over the reader; a delay in the writer takes it all.
export const LIB = 'export async function load(box) {\n  box.value = "ready";\n}\n';
export const TEST = `import { appendFileSync } from "node:fs";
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
export const DELAY = ["--delay", "lib.mjs", "--before", 'box.value = "ready";', "--ms", "900"];
const here = createRequire(import.meta.url);

export function flakeRepo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flake-repo-")));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "node_modules"), { recursive: true });
  symlinkSync(dirname(here.resolve("vitest/package.json")), join(repo, "node_modules", "vitest"));

  const git = (args: string[], env?: Record<string, string>): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
      cwd: repo,
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...env },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

/** A committed repo and a ready run on it, the repo itself standing in for the worktree. */
  function world(o: { name?: string; env?: Record<string, string>; minutes?: number; files?: Record<string, string>; fileMs?: number } = {}) {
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
      ...{ status: "ready", env: { SEEN: seen, ...o.env }, ...(o.fileMs && { fileMs: o.fileMs }), pid: 1, pidStart: "gone" },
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
      // One pass to fit: how fast this machine runs the fixture stops nothing. Tests of the early stop ask for more.
      passes: { min: 1, max: 300 },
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
    type Saved = { complete: boolean; startedAt: string; delay?: { wait?: string }; modes: Record<string, { runs: number; failures: number; errors: number; hits?: number; errorLines: string[] }> };
    const results = () => (JSON.parse(readFileSync(join(dir, "repro.json"), "utf8")) as { repros: Saved[] }).repros;
    /** The pids of the test processes that got as far as asserting. */
    const pids = () => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n") : []).map((l) => Number(l.split(" ")[0]));
    return { port, id, dir, out, signals, builds, results, pids, seen };
  }

  return { root, repo, git, world, remove: () => rmSync(root, { recursive: true, force: true }) };
}
