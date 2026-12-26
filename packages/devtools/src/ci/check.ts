/**
 * `ci check`: CI's quick checks, run locally before a push. The list is read from the `checks` and `typecheck` jobs of
 * .github/workflows/ci.yml; a step this cannot reproduce faithfully is an error, never silently dropped.
 */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { CliError } from "../errors.js";
import { EXIT } from "./exit.js";

interface Step {
  name?: string;
  run?: string;
  env?: Record<string, unknown>;
  if?: string;
  id?: string;
  "continue-on-error"?: boolean;
  [key: string]: unknown;
}

interface Job {
  env?: Record<string, unknown>;
  steps: Step[];
}

interface Check {
  name: string;
  run: string;
  env: Record<string, string>;
  warnOnly: boolean;
  /** runs alone, before the rest: it writes the dist the others read */
  first: boolean;
}

/** Step conditions that always hold locally. */
const CONDITIONS = [undefined, "env.ANY == 'true'", "(success() || failure()) && env.ANY == 'true'"];
const KEYS = ["name", "run", "env", "if", "id", "continue-on-error"];

export function planChecks(ciYml: string): Check[] {
  const doc = parse(ciYml) as { env?: Record<string, unknown>; jobs: Record<string, Job | undefined> };
  return ["checks", "typecheck"].flatMap((jobName) => {
    const job = doc.jobs[jobName];
    if (!job) throw new CliError("ci.yml", `ci.yml has no "${jobName}" job; update ci check`);
    // The final gate step: a continue-on-error step it reads through `steps.<id>.outcome` still fails CI.
    const gates = job.steps.filter((s) => s.if?.includes("always()"));
    const gated = gates.flatMap((s) => Object.values(s.env ?? {})).join(" ");
    return job.steps
      .filter((s) => s.run !== undefined && !gates.includes(s))
      .map((s) => {
        const name = s.name ?? s.run!;
        const refuse = (why: string): never => {
          throw new CliError("ci.yml", `cannot run the ci.yml step "${name}" locally: ${why}; update packages/devtools/src/ci/check.ts`);
        };
        const unknown = Object.keys(s).filter((k) => !KEYS.includes(k));
        if (unknown.length) refuse(`unsupported key ${unknown.join(", ")}`);
        if (!CONDITIONS.includes(s.if)) refuse(`unsupported condition "${s.if}"`);
        const env = Object.fromEntries(Object.entries({ ...doc.env, ...job.env, ...s.env }).map(([k, v]) => [k, String(v)]));
        const run = localCommand(s.run!) ?? refuse("it needs CI's affected list");
        if ([run, ...Object.values(env)].some((v) => v.includes("${{"))) refuse("it uses a ${{ }} expression");
        return {
          name,
          run,
          env,
          warnOnly: s["continue-on-error"] === true && !(s.id && gated.includes(`steps.${s.id}.outcome`)),
          first: /\btsc --build\b/.test(run),
        };
      });
  });
}

/** Steps that read CI's affected list get a local form; the root `tsc --build` is incremental, so it only redoes what changed. */
function localCommand(run: string): string | undefined {
  if (!/process\.env\.A\b/.test(run)) return run;
  if (run.includes("tsc --build")) return "pnpm exec tsc --build";
  if (run.includes("@wolfpack/memory typecheck")) return "pnpm --filter @wolfpack/memory typecheck";
  return undefined;
}

interface Signals {
  on(name: string, fn: () => void): unknown;
  off(name: string, fn: () => void): unknown;
}

const INTERRUPTS = ["SIGINT", "SIGTERM", "SIGHUP"];

export async function runCheck(argv: string[], deps: { cwd?: string; print?: (text: string) => void; signals?: Signals } = {}): Promise<number> {
  const { cwd = process.cwd(), print = (t: string) => console.log(t), signals = process } = deps;
  if (argv.length) throw new CliError("usage", "Usage: ci check (no arguments)", { exitCode: EXIT.usage });
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  const checks = planChecks(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"));

  const groups = new Set<number>();
  const killGroup = (pid: number): void => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  };
  let interrupted = false;
  const interrupt = (): void => {
    interrupted = true;
    groups.forEach(killGroup);
  };
  INTERRUPTS.forEach((s) => signals.on(s, interrupt));

  const failed: { check: Check; output: string }[] = [];
  const run = async (check: Check): Promise<void> => {
    if (interrupted) return;
    const started = Date.now();
    const chunks: Buffer[] = [];
    const ok = await new Promise<boolean>((resolve) => {
      // its own process group, so an interrupt takes the whole tree
      const child = spawn("bash", ["-e", "-c", check.run], {
        cwd: root,
        env: { ...process.env, ...check.env },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (child.pid) groups.add(child.pid);
      child.stdout.on("data", (d: Buffer) => chunks.push(d));
      child.stderr.on("data", (d: Buffer) => chunks.push(d));
      child.once("error", (err) => {
        chunks.push(Buffer.from(err.message));
        resolve(false);
      });
      // anything the check left running would hold the pipes open
      child.once("exit", () => {
        if (child.pid) killGroup(child.pid);
      });
      child.once("close", (code) => {
        if (child.pid) groups.delete(child.pid);
        resolve(code === 0);
      });
    });
    if (interrupted) return;
    const status = ok ? "ok  " : check.warnOnly ? "warn" : "FAIL";
    print(`${status}  ${check.name}  ${((Date.now() - started) / 1000).toFixed(1)}s`);
    if (!ok) failed.push({ check, output: Buffer.concat(chunks).toString() });
  };

  try {
    for (const check of checks.filter((c) => c.first)) await run(check);
    const queue = checks.filter((c) => !c.first);
    const workers = Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)));
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) await run(next);
      }),
    );
  } finally {
    INTERRUPTS.forEach((s) => signals.off(s, interrupt));
  }
  if (interrupted) {
    print("interrupted");
    return EXIT.error;
  }
  for (const { check, output } of failed) print(`\n--- ${check.name}${check.warnOnly ? " (warn only)" : ""}: ${check.run.trim()}\n${output.trimEnd()}`);
  const errors = failed.filter((f) => !f.check.warnOnly).length;
  print(`\n${errors ? `${errors} of ${checks.length} checks failed` : "all checks passed"}`);
  return errors ? EXIT.error : EXIT.ok;
}
