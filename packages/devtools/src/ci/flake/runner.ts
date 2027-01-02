/** One run of one test file, or of the target test alone in it, in a fresh process, judged by the target test alone. */
import { spawn, type StdioOptions } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { CliError } from "../../errors.js";
import { configDefinesProjects, keepRoot, resolveTsx, resolveVitest } from "../../test-runner.js";
import { EXIT } from "../exit.js";
import { pinned } from "./load.js";
import { clean } from "./parse.js";

type Outcome = "pass" | "fail" | "timeout" | "error";

export interface Target {
  worktree: string;
  file: string;
  /** As the flake log names it: "suite > test", the leaf name for console tests, "(file)" for the file itself. */
  name: string;
  env: Record<string, string>;
  /** Run only the test of this name, not the whole file (vitest only; see singlesOut). */
  alone?: boolean | undefined;
}

export interface RunOptions {
  limitMs: number;
  pinnedCpus?: string | undefined;
  signal: AbortSignal;
  /** A file for the process's output, which is otherwise dropped. */
  output?: string | undefined;
  /** Told the run's process group once it has started. */
  onSpawn?: (pgid: number) => Promise<void> | void;
}

interface Verdict {
  outcome: Outcome;
  error?: string;
}

export interface RunResult extends Verdict {
  ms: number;
  /** The whole process was stopped at its limit. */
  killed: boolean;
}

interface NodeResult {
  name: string;
  ok: boolean;
  skipped: boolean;
  timedOut: boolean;
  error: string;
}

const CONSOLE = "apps/console/";
const TIMED_OUT = /(Test|Hook) timed out in \d+ms/;

/** node:test has no JSON reporter: this one writes a line per finished test. */
const NODE_REPORTER = `export default async function* (source) {
  for await (const { type, data } of source) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    const err = data.details?.error;
    yield JSON.stringify({
      name: data.name,
      ok: type === "test:pass",
      skipped: data.skip !== undefined || data.todo !== undefined,
      timedOut: err?.failureType === "testTimeoutFailure",
      error: String(err?.cause?.message ?? err?.message ?? ""),
    }) + "\\n";
  }
}
`;

interface Report {
  testResults?: {
    name: string;
    status: string;
    message?: string;
    assertionResults?: { ancestorTitles?: string[]; title: string; status: string; failureMessages?: string[] }[];
  }[];
}

const read = (file: string): string => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

const firstLine = (text: string): string => clean(text.split("\n")[0] ?? "");
const failed = (error: string, timedOut = TIMED_OUT.test(error)): Verdict => ({ outcome: timedOut ? "timeout" : "fail", error: firstLine(error) });
const notRun = (why: string): Verdict => ({ outcome: "error", error: firstLine(why) || "the target test did not run" });

function judgeVitest(report: string, path: string, name: string): Verdict {
  let parsed: Report;
  try {
    parsed = JSON.parse(report) as Report;
  } catch {
    return notRun("the run wrote no report");
  }
  const file = parsed.testResults?.find((r) => r.name === path);
  if (!file) return notRun("the test file did not run");
  const tests = (file.assertionResults ?? []).map((a) => ({ ...a, id: clean([...(a.ancestorTitles ?? []), a.title].join(" > ")) }));
  const mine = name === "(file)" ? tests : tests.filter((t) => t.id === name);
  const bad = mine.find((t) => t.status === "failed");
  if (bad) return failed(bad.failureMessages?.[0] ?? "");
  if (name === "(file)" && file.status === "failed") return failed(file.message ?? "");
  return mine.some((t) => t.status === "passed") ? { outcome: "pass" } : notRun(file.message ?? "");
}

function judgeNode(report: string, name: string): Verdict {
  const results = report
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as NodeResult);
  const mine = results.filter((r) => clean(r.name) === name && !r.skipped);
  const bad = mine.find((r) => !r.ok);
  if (bad) return failed(bad.error, bad.timedOut);
  return mine.length ? { outcome: "pass" } : notRun(results.find((r) => !r.ok)?.error ?? "");
}

interface Command {
  report: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  judge: (report: string) => Verdict;
}

/** A pass counts only when the whole run passed: a failing hook or an unhandled error says it did not. */
const whole = (verdict: Verdict, code: number | null): Verdict =>
  verdict.outcome === "pass" && code !== 0 ? notRun(`the target test passed but its run failed (exit ${code})`) : verdict;

/**
 * vitest matches a pattern against describe titles and test name joined by spaces, and `list` prints them joined by " > ",
 * as the flake log does; a title may itself hold " > ", so either is accepted.
 */
const namePattern = (name: string): string => `--testNamePattern=^${name.split(" > ").map(escape).join("(?: > | )")}$`;
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** vitest's own arguments for this target's file, after `run` or `list`. */
function vitestArgs(target: Target, root: string): string[] {
  const projects = configDefinesProjects(root) ? ["--project", "default", "--project", "slow"] : [];
  const only = target.alone ? [namePattern(target.name)] : [];
  return [join(root, target.file), "--root", root, ...projects, ...only];
}

function command(target: Target, root: string, dir: string, limitMs: number): Command {
  const report = join(dir, "report");
  if (target.file.startsWith(CONSOLE)) {
    const reporter = join(dir, "reporter.mjs");
    writeFileSync(reporter, NODE_REPORTER);
    const args = [
      resolveTsx(root).bin,
      "--test",
      "--test-force-exit",
      `--test-timeout=${Math.ceil(limitMs)}`,
      `--test-reporter=${pathToFileURL(reporter).href}`,
      `--test-reporter-destination=${report}`,
      relative(CONSOLE, target.file),
    ];
    return { report, args, cwd: join(root, CONSOLE), env: { NODE_ENV: "test" }, judge: (text: string) => judgeNode(text, target.name) };
  }
  const path = join(root, target.file);
  const args = [resolveVitest(root).bin, "run", ...vitestArgs(target, root), "--maxWorkers=1", "--reporter=json", `--outputFile.json=${report}`];
  return { report, args, cwd: root, env: {}, judge: (text: string) => judgeVitest(text, path, target.name) };
}

/** CI=true and the flake's env; through the test queue's gate (the caller holds a ticket), never around it. */
function environment(more: Record<string, string>): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST") && key !== "WOLFPACK_TEST_BYPASS");
  return { ...Object.fromEntries(kept), CI: "true", ...more, WOLFPACK_TEST_QUEUED: "1" };
}

/** One process in its own group, killed at the limit or on a signal, stragglers included. */
async function execute(run: Pick<Command, "args" | "cwd" | "env">, o: RunOptions): Promise<{ code: number | null; killed: boolean }> {
  const [cmd, args] = keepRoot(run.args);
  const out = o.output ? openSync(o.output, "w") : undefined;
  const stdio: StdioOptions = out === undefined ? "ignore" : ["ignore", out, out];
  const child = spawn(...pinned(o.pinnedCpus, cmd, args), { cwd: run.cwd, env: environment(run.env), stdio, detached: true });
  if (out !== undefined) closeSync(out);
  const kill = (): void => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // already gone
    }
  };
  let killed = false;
  let code: number | null = null;
  const timer = setTimeout(() => {
    killed = true;
    kill();
  }, o.limitMs);
  o.signal.addEventListener("abort", kill);
  try {
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    if (o.signal.aborted) kill();
    if (child.pid) await o.onSpawn?.(child.pid);
    code = await exited;
  } finally {
    clearTimeout(timer);
    o.signal.removeEventListener("abort", kill);
    kill();
  }
  return { code, killed };
}

/**
 * Whether a name pattern runs the target test and no other: asked of vitest itself, so duplicate names, names that read
 * alike joined by spaces, and templated names are settled by what would run. A name clean() may have cut never is,
 * nor is a whole file or a node:test console file.
 */
export async function singlesOut(target: Target, o: RunOptions): Promise<boolean> {
  if (target.name === "(file)" || target.name.length >= 300 || target.file.startsWith(CONSOLE)) return false;
  const root = realpathSync(target.worktree);
  const dir = mkdtempSync(join(tmpdir(), "flake-list-"));
  try {
    const report = join(dir, "list.json");
    const args = [resolveVitest(root).bin, "list", ...vitestArgs({ ...target, alone: true }, root), `--json=${report}`];
    const output = join(dir, "output");
    const { code, killed } = await execute({ args, cwd: root, env: target.env }, { ...o, output });
    if (o.signal.aborted) return false; // the caller reports the signal
    let listed: { name: string }[] | undefined;
    try {
      // An unhandled error while collecting can leave exit 0 and no report.
      if (!killed && code === 0) listed = JSON.parse(read(report)) as { name: string }[];
    } catch {
      // unreadable: the same as no report
    }
    if (!listed) {
      const lines = read(output).split("\n").map(clean).filter(Boolean);
      const why = killed
        ? `did not finish in ${Math.round(o.limitMs / 1000)}s`
        : `${lines.find((l) => /Error: /.test(l)) ?? lines.find((l) => /error/i.test(l)) ?? lines.at(-1) ?? ""} (exit ${code})`;
      throw new CliError("error", `vitest list failed, so whether the test can run alone is unknown: ${why}`, { exitCode: EXIT.error });
    }
    return listed.length === 1 && clean(listed[0]!.name) === target.name;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runOnce(target: Target, o: RunOptions): Promise<RunResult> {
  const root = realpathSync(target.worktree);
  const dir = mkdtempSync(join(tmpdir(), "flake-run-"));
  try {
    const run = command(target, root, dir, o.limitMs);
    const began = performance.now();
    const { code, killed } = await execute({ ...run, env: { ...run.env, ...target.env } }, o);
    const ms = Math.round(performance.now() - began);
    const verdict: Verdict = killed
      ? { outcome: "timeout", error: `the run did not finish in ${Math.round(o.limitMs / 1000)}s` }
      : whole(run.judge(read(run.report)), code);
    return { ...verdict, ms, killed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
