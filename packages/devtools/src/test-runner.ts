/**
 * `wolfpack test`: run vitest with a result cache and, for agents, a host-wide queue.
 * Agents queue (a few runs at once, lowered priority, capped workers); the owner's runs skip the queue but still use
 * the cache. Vitest is resolved from the repo and run with node, never through npx or a package manager, so it works
 * under npm and pnpm alike.
 */
import { execFileSync, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, setPriority, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
/** True when the repo's vitest config (or a workspace file) defines projects, so `--project default` can match. */
export function configDefinesProjects(root: string): boolean {
  for (const ext of ["ts", "mts", "js", "mjs", "cts", "cjs"]) {
    if (existsSync(join(root, `vitest.workspace.${ext}`))) return true;
    const f = join(root, `vitest.config.${ext}`);
    if (existsSync(f) && /\bprojects\s*:/.test(readFileSync(f, "utf8"))) return true;
  }
  return false;
}
import { openCache, cacheKeyInfo } from "./test-cache.js";
import { consoleTestFiles, openResolver, relatedTests } from "./test-closure.js";
import { type MemoryWatch, overLine, recordPeaks, watchMemory } from "./test-memory.js";
import { formatWait, openQueue, QueueCancelled, QUEUE_TIMEOUT_MS, type Ticket } from "./test-queue.js";

const EXIT_QUEUE_TIMEOUT = 75;
const EXIT_RUN_TIMEOUT = 124;
const RUN_TIMEOUT_MS = 20 * 60_000;
const KILL_GRACE_MS = 10_000;
/** The console's `tsx --test` limit per file (node applies --test-timeout to each file as well as each test). Keep equal to the default of CONSOLE_TEST_TIMEOUT_MS in apps/console/scripts/test.sh. */
const CONSOLE_FILE_TIMEOUT_MS = 120_000;
const EXIT_REFUSED = 2;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const SIGNUM: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

export interface TestSettings {
  slots: number;
  workersPerRun: number;
  /** Memory limit of one test file with its child processes, in MB. WOLFPACK_TEST_MEMORY_MB overrides tests.memoryPerFileMb. */
  memoryPerFileMb?: number;
  /** A stored failure older than this is rerun instead of replayed (it may have been flaky). */
  failureTtlMs?: number;
  /** A console related run that selects more files than this prints the count (it still runs, in one queued run). */
  relatedWarnAt?: number;
}
const DEFAULT_FAILURE_TTL_MS = 30 * 60_000;
const DEFAULT_RELATED_WARN_AT = 40;
const DEFAULT_MEMORY_PER_FILE_MB = 2048;

function positiveInt(name: string, v: unknown): number {
  const n = typeof v === "string" ? (/^\d+$/.test(v.trim()) ? Number(v) : NaN) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error(`${name} must be an integer of at least 1 (got ${JSON.stringify(v)})`);
  return n;
}

/** tests.slots / workersPerRun / memoryPerFileMb from ~/.wolfpack/config.yaml, overridden by WOLFPACK_TEST_SLOTS / _WORKERS / _MEMORY_MB. */
export function testSettings(
  cfg: { tests?: { slots?: unknown; workersPerRun?: unknown; memoryPerFileMb?: unknown; failureTtlMinutes?: unknown; relatedWarnAt?: unknown } },
  env: NodeJS.ProcessEnv,
): TestSettings {
  const slots = env.WOLFPACK_TEST_SLOTS ?? cfg.tests?.slots ?? 2;
  const workers = env.WOLFPACK_TEST_WORKERS ?? cfg.tests?.workersPerRun ?? 2;
  const memory = env.WOLFPACK_TEST_MEMORY_MB ?? cfg.tests?.memoryPerFileMb ?? DEFAULT_MEMORY_PER_FILE_MB;
  const ttl = cfg.tests?.failureTtlMinutes;
  const warnAt = cfg.tests?.relatedWarnAt;
  return {
    slots: positiveInt("tests.slots", slots),
    workersPerRun: positiveInt("tests.workersPerRun", workers),
    memoryPerFileMb: positiveInt("tests.memoryPerFileMb", memory),
    failureTtlMs: ttl === undefined ? DEFAULT_FAILURE_TTL_MS : positiveInt("tests.failureTtlMinutes", ttl) * 60_000,
    relatedWarnAt: warnAt === undefined ? DEFAULT_RELATED_WARN_AT : positiveInt("tests.relatedWarnAt", warnAt),
  };
}

/** Agent shells carry WOLFPACK_AGENT_RUN=1 or are subagent children; WOLFPACK_TEST_BYPASS is the escape hatch. */
export function isAgentRun(env: NodeJS.ProcessEnv): boolean {
  if (env.WOLFPACK_TEST_BYPASS) return false;
  return env.WOLFPACK_AGENT_RUN === "1" || Boolean(env.PI_SUBAGENT_AGENT);
}

export const USAGE =
  "Usage: wolfpack run test -- [run|related] [paths…] [-t <name>] [--no-cache] [--rerun]\n`run <dir>` skips *.integration.test.* files (they spawn processes; CI runs them after merge). Name one to run it: `run path/x.integration.test.ts`; `related` includes them.";

/**
 * Allow-list parsing of `wolfpack run test -- …` (argv may still start with "test").
 * With `ctx`, path arguments are taken relative to the caller's directory and rewritten relative to the repo root
 * (vitest runs from the root): every `related` file; for `run`, a word that contains `/`, ends in a file extension or names an existing path at the caller's cwd (anything
 * else is a vitest filter and stays as typed). A path outside the repo is refused.
 */
export function parseTestArgs(argv: string[], ctx?: { cwd: string; root: string }): { args: string[]; noCache: boolean; rerun: boolean } {
  const rest = argv[0] === "test" ? argv.slice(1) : [...argv];
  let noCache = false;
  let rerun = false;
  const words: Array<{ text: string; value: boolean }> = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--no-cache") noCache = true;
    else if (a === "--rerun") rerun = true;
    else if (a === "-t" || a === "--testNamePattern") {
      const v = rest[++i];
      if (v === undefined) throw new Error(`${a} needs a value. ${USAGE}`);
      words.push({ text: a, value: false }, { text: v, value: false });
    } else if (a.startsWith("-")) throw new Error(`unknown argument "${a}". ${USAGE}`);
    else words.push({ text: a, value: true });
  }
  const mode = words[0]?.value && (words[0].text === "related" || words[0].text === "run") ? words.shift()!.text : "run";
  const out = words.map((w) => {
    if (!w.value || !ctx) return w.text;
    let abs = resolve(ctx.cwd, w.text);
    // a repo-root path typed from a subdirectory (apps/console/src/x.test.ts inside apps/console) is taken as it is
    if (w.text.includes("/") && !w.text.startsWith(".") && !existsSync(abs) && existsSync(resolve(ctx.root, w.text))) abs = resolve(ctx.root, w.text);
    // (in run mode a bare word is a vitest filter; it is a path only if it looks like one or exists at the caller's cwd)
    if (mode === "run" && !/\/|\.[A-Za-z0-9]+$/.test(w.text) && !existsSync(abs)) return w.text;
    const rel = relative(ctx.root, abs);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`"${w.text}" is outside the repo (${ctx.root}). ${USAGE}`);
    return rel || ".";
  });
  return { args: mode === "related" ? ["related", ...out, "--run"] : [mode, ...out], noCache, rerun };
}

export interface RunOptions {
  /** The repo root: vitest is resolved from here and the cache key is computed over its git state. */
  root: string;
  /** vitest arguments (`run …` or `related … --run`). */
  args: string[];
  noCache?: boolean;
  /** Run again even if the same failure is stored. */
  rerun?: boolean;
  env?: NodeJS.ProcessEnv;
  settings: TestSettings;
  queueDir?: string;
  cacheDir?: string;
  /** vitest's bin script; default: resolved from `root`. */
  vitestBin?: string;
  vitestVersion?: string;
  log?: (line: string) => void;
  stdio?: "inherit" | "ignore";
  signals?: EventEmitter;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  queueTimeoutMs?: number;
  runTimeoutMs?: number;
  /** After SIGTERM (timeout or signal), how long before the group gets SIGKILL (default 10 s). */
  killGraceMs?: number;
  /** The console's tsx bin script; default: resolved from apps/console. */
  tsxBin?: string;
  tsxVersion?: string;
  /** Per-file limit of a console run (default 120 s). */
  fileTimeoutMs?: number;
}

const CONSOLE = "apps/console";
const isConsolePath = (p: string) => p === CONSOLE || p.startsWith(`${CONSOLE}/`);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

type Plan =
  | { kind: "vitest" }
  | { kind: "mixed" }
  | { kind: "refused"; why: string }
  | { kind: "none" }
  | { kind: "console"; files: string[]; whole: boolean; namePattern?: string };

/** The most console files one agent run may name (an unquoted shell glob that expands to the whole suite is refused). */
const MAX_AGENT_CONSOLE_FILES = 5;
/** How long a finished test process's output pipe may keep draining before the group is killed and the pipe destroyed. */
const DRAIN_MS = 500;
const SAY_AFTER_MS = 2000;

/** Which runner the (root-relative) arguments belong to. A console run with no named test file is a whole-suite run. */
function planFor(args: string[], root: string, agent: boolean, tick: () => void): Plan {
  const paths: string[] = [];
  let namePattern: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "-t" || a === "--testNamePattern") namePattern = args[++i];
    else if (!a.startsWith("-")) paths.push(a);
  }
  if (!paths.some(isConsolePath)) return { kind: "vitest" };
  if (!paths.every(isConsolePath)) return { kind: "mixed" };
  if (args[0] === "related") {
    // the console tests whose import closure holds one of the files, run in one queued run (no per-agent file limit)
    const tests = relatedTests(root, paths, consoleTestFiles(root, false), openResolver(root, tick)).tests;
    return tests.length ? { kind: "console", files: tests, whole: false } : { kind: "none" };
  }
  for (const p of paths) {
    if (/[*?[\]{}]/.test(p)) return { kind: "refused", why: `${p}: glob characters are not allowed in console paths; name each file` };
  }
  const files = paths.filter((p) => TEST_FILE.test(p));
  const others = paths.filter((p) => !TEST_FILE.test(p) && !(p === CONSOLE && files.length === 0));
  if (others.length)
    return { kind: "refused", why: `${others[0]}: not a console test file; name test files, e.g. wolfpack run test -- run apps/console/src/<file>` };
  for (const f of files) if (!existsSync(join(root, f))) return { kind: "refused", why: `${f} does not exist` };
  if (agent && files.length > MAX_AGENT_CONSOLE_FILES)
    return { kind: "refused", why: `at most ${MAX_AGENT_CONSOLE_FILES} console test files per agent run; run fewer files or let CI run them` };
  return { kind: "console", files, whole: files.length === 0, ...(namePattern !== undefined ? { namePattern } : {}) };
}

function isCheckout(root: string): boolean {
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** `related a.ts --flag` → `run <selected tests> --flag`: vitest runs exactly the files the cache key covers. */
function vitestRunArgs(args: string[], tests: string[]): string[] {
  const flags: string[] = [];
  for (let k = 1; k < args.length; k++) {
    const a = args[k]!;
    if (a === "-t" || a === "--testNamePattern") flags.push(a, args[++k] ?? "");
    else if (a.startsWith("-")) flags.push(a);
  }
  return ["run", ...tests, ...flags];
}

export function resolveTsx(root: string): { bin: string; version: string } {
  const pkgPath = createRequire(join(root, CONSOLE, "package.json")).resolve("tsx/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string; bin?: string | Record<string, string> };
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.tsx;
  if (!rel) throw new Error("tsx has no bin entry");
  return { bin: resolve(dirname(pkgPath), rel), version: pkg.version };
}

export function resolveVitest(root: string): { bin: string; version: string } {
  const pkgPath = createRequire(join(root, "package.json")).resolve("vitest/package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string; bin?: string | Record<string, string> };
  const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.vitest;
  if (!rel) throw new Error("vitest has no bin entry");
  return { bin: resolve(dirname(pkgPath), rel), version: pkg.version };
}

type VitestReport = {
  testResults?: Array<{ name: string; message?: string; assertionResults?: Array<{ fullName?: string; status?: string; failureMessages?: string[] }> }>;
};
function readReport(file: string): VitestReport {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as VitestReport;
  } catch {
    return {};
  }
}
const readFailedFiles = (file: string) => (readReport(file).testResults ?? []).map((r) => r.name);
/** The failing tests of a vitest json report, one line each (first line of the message), at most 20. */
function failureSummary(file: string): string {
  const lines: string[] = [];
  for (const r of readReport(file).testResults ?? []) {
    const failed = (r.assertionResults ?? []).filter((a) => a.status === "failed");
    for (const a of failed) lines.push(`FAIL ${r.name} > ${a.fullName ?? ""}: ${(a.failureMessages?.[0] ?? "").split("\n")[0]}`);
    if (!failed.length && r.message) lines.push(`FAIL ${r.name}: ${r.message.split("\n")[0]}`);
  }
  return lines.slice(0, 20).join("\n");
}

/** Run the tests; resolves to the process exit code. */
export async function runTests(o: RunOptions): Promise<number> {
  const env = o.env ?? process.env;
  const log = o.log ?? ((l: string) => console.error(l));
  const signals = o.signals ?? process;
  const now = o.now ?? Date.now;
  const grace = o.killGraceMs ?? KILL_GRACE_MS;
  const sayIfSlow = (doing: string) => {
    const started = now();
    let told = false;
    return () => {
      if (told || now() - started <= SAY_AFTER_MS) return;
      told = true;
      log(`wolfpack test: working out ${doing}`);
    };
  };
  const plan = planFor(o.args, o.root, isAgentRun(env), sayIfSlow("which console tests to run"));
  if (plan.kind === "refused") {
    log(`wolfpack test: ${plan.why}`);
    return EXIT_REFUSED;
  }
  if (plan.kind === "none") {
    log(
      "wolfpack test: no console test imports these files, so there is nothing to run. Name test files with: wolfpack run test -- run apps/console/src/<file>",
    );
    return 0;
  }
  if (plan.kind === "console" && o.args[0] === "related" && plan.files.length > (o.settings.relatedWarnAt ?? DEFAULT_RELATED_WARN_AT)) {
    log(
      `wolfpack test: ${plan.files.length} console test files selected (more than ${o.settings.relatedWarnAt ?? DEFAULT_RELATED_WARN_AT}); running them in one queued run`,
    );
  }
  if (plan.kind === "mixed") {
    log("wolfpack test: console tests (apps/console) and package tests run separately. Run them in two commands.");
    return EXIT_REFUSED;
  }
  if (plan.kind === "console" && plan.whole && isAgentRun(env)) {
    log(
      "wolfpack test: a whole-suite console run is refused for agents; CI runs the whole console suite. Name the files: wolfpack run test -- run apps/console/src/<file>",
    );
    return EXIT_REFUSED;
  }
  const consoleFiles =
    plan.kind !== "console"
      ? []
      : plan.whole
        ? readdirSync(join(o.root, CONSOLE, "tests"))
            .filter((n) => /\.test\.tsx?$/.test(n))
            .sort()
            .map((n) => `${CONSOLE}/tests/${n}`)
        : plan.files;
  const resolved =
    plan.kind === "console"
      ? o.tsxBin
        ? { bin: o.tsxBin, version: o.tsxVersion ?? "unknown" }
        : resolveTsx(o.root)
      : o.vitestBin
        ? { bin: o.vitestBin, version: o.vitestVersion ?? "unknown" }
        : resolveVitest(o.root);

  // Signals first: from here on a SIGINT/SIGTERM/SIGHUP is never lost, whatever step we are in.
  let interrupted: string | undefined;
  let onInterrupt: (sig: string) => void = () => {};
  const wake = new Promise<"signal">((r) => {
    const prev = onInterrupt;
    onInterrupt = (s) => {
      prev(s);
      r("signal");
    };
  });
  const handlers = SIGNALS.map((s) => {
    const h = () => {
      interrupted = s;
      onInterrupt(s);
    };
    signals.on(s, h);
    return [s, h] as const;
  });
  const cleanupHandlers = () => handlers.forEach(([s, h]) => signals.off(s, h));
  const interruptCode = () => 128 + SIGNUM[interrupted!]!;

  // 1. The cache: a pass for the same files, command and environment needs no slot and no child.
  const cache = o.noCache ? undefined : openCache({ ...(o.cacheDir ? { dir: o.cacheDir } : {}), now });
  let said = false;
  let selected: string[] | undefined;
  const keyNow = (first = false) => {
    const tick = sayIfSlow(`the cache key ${first ? "before the run (what these tests depend on)" : "again (did anything change during the run?)"}`);
    try {
      const info = cacheKeyInfo({ root: o.root, args: o.args, vitestVersion: resolved.version, env, tick });
      if (first) selected = info.tests;
      // console tests are picked before the key is made: a key that lists others covers tests this run would not execute
      if (plan.kind === "console" && o.args[0] === "related" && String(info.tests ?? info.conservativeTests) !== String(plan.files)) {
        log("wolfpack test: the cache key lists other tests than this run picked; this run skips the cache");
        return undefined;
      }
      if (info.uncacheable) {
        if (first) log("wolfpack test: a test carries `// wolfpack-test: no-cache` (it reads repo files); this run skips the cache");
        return undefined;
      }
      if (info.conservative && !said) {
        said = true;
        log(`wolfpack test: cache key covers the whole git state, not just these tests (${info.conservative})`);
      }
      return info.key;
    } catch (e) {
      if (isCheckout(o.root)) log(`wolfpack test: could not work out the cache key (${(e as Error).message.split("\n")[0]}); this run skips the cache`);
      return undefined; // no key, no cache
    }
  };
  const key = cache ? keyNow(true) : undefined;
  const hit = cache && key ? cache.lookup(key) : undefined;
  if (hit?.status === "fail" && !o.rerun && now() - hit.at <= (o.settings.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS)) {
    cleanupHandlers();
    const left = Math.max(1, Math.ceil((hit.at + (o.settings.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS) - now()) / 60_000));
    log(
      `Same failure; nothing in these tests or their imports changed since the last run (${new Date(hit.at).toISOString()}). Fix something, or pass --rerun to run again (it reruns by itself in ${left} min).`,
    );
    if (hit.summary) log(hit.summary);
    return 1;
  }
  if (hit?.status === "pass") {
    cleanupHandlers();
    log(`PASS (cached: same files, command and environment passed on this host at ${new Date(hit.at).toISOString()})`);
    return 0;
  }

  const queue = isAgentRun(env)
    ? openQueue({ ...(o.queueDir ? { dir: o.queueDir } : {}), slots: o.settings.slots, now, ...(o.sleep ? { sleep: o.sleep } : {}) })
    : undefined;
  let ticket: Ticket | undefined;
  const report = mkdtempSync(join(tmpdir(), "wolfpack-test-"));
  const reportFile = join(report, "report.json");
  const cacheHome = o.cacheDir ? dirname(o.cacheDir) : join(homedir(), ".cache", "wolfpack");
  let memory: MemoryWatch | undefined;
  try {
    // 2. Agents wait their turn.
    if (queue) {
      try {
        ticket = await queue.enqueue({ wolf: env.WOLF_NAME || env.PI_SUBAGENT_AGENT || "agent", cwd: o.root, args: o.args }, () => interrupted !== undefined);
      } catch (e) {
        if (e instanceof QueueCancelled) return interruptCode();
        throw e;
      }
      if (interrupted) return interruptCode();
      const t = ticket;
      const timeoutMs = o.queueTimeoutMs ?? QUEUE_TIMEOUT_MS;
      let last = "";
      const turn = queue.waitTurn(t, {
        timeoutMs,
        onWait: (st) => {
          const line = formatWait(st, now());
          if (line !== last) log(line);
          last = line;
        },
      });
      turn.catch(() => {}); // after an interrupt the ticket is gone and the loop ends with an error nobody reads
      const verdict = await Promise.race([turn, wake]);
      if (verdict === "signal") return interruptCode();
      if (!verdict.admitted) {
        log(
          `wolfpack test: gave up after ${Math.round(timeoutMs / 60_000)} minutes waiting for a test slot. Running now: ${verdict.holders.map((h) => `${h.wolf} in ${h.cwd}`).join("; ") || "(nobody; try again)"}. Try again later, or ask the owner.`,
        );
        return EXIT_QUEUE_TIMEOUT;
      }
    }

    // 3. Run vitest at a lowered priority, in its own process group so a signal reaches its workers.
    try {
      // (this lowers the runner's own priority too, for the rest of its life: it only waits on the child, so that is fine)
      setPriority(0, 10);
    } catch {
      /* best effort */
    }
    // `--project default` (plus `slow` for `related` and when an *.integration.* file is named, so a renamed slow test still runs when an agent asks for it) (only where the config has projects; elsewhere vitest fails with "No projects matched") keeps *.live.* and *.eval.* files out even when named by path (vitest.config.ts).
    const args =
      plan.kind === "console"
        ? [
            resolved.bin,
            "--test",
            "--test-force-exit",
            `--test-timeout=${o.fileTimeoutMs ?? CONSOLE_FILE_TIMEOUT_MS}`,
            `--test-concurrency=${o.settings.workersPerRun}`,
            ...(plan.namePattern !== undefined ? [`--test-name-pattern=${plan.namePattern}`] : []),
            ...consoleFiles.map((f) => relative(CONSOLE, f)),
          ]
        : [
            resolved.bin,
            ...(selected && o.args[0] === "related" ? vitestRunArgs(o.args, selected) : o.args),
            ...(configDefinesProjects(o.root)
              ? o.args[0] === "related" || o.args.some((a) => /\.integration\.test\./.test(a))
                ? ["--project", "default", "--project", "slow"]
                : ["--project", "default"]
              : []),
            `--maxWorkers=${o.settings.workersPerRun}`,
            // (the report also says whether test files ran, for the "no memory limit" warning)
            "--reporter=default",
            "--reporter=json",
            `--outputFile.json=${reportFile}`,
          ];
    const limitMb = o.settings.memoryPerFileMb ?? DEFAULT_MEMORY_PER_FILE_MB;
    memory = watchMemory({ dir: report, hookDir: cacheHome, root: o.root, limitMb, env, log });
    const child =
      plan.kind === "console"
        ? spawn(...keepRoot(args), {
            cwd: join(o.root, CONSOLE),
            env: { ...memory.env, NODE_ENV: "test" },
            stdio: ["ignore", "pipe", o.stdio === "ignore" ? "ignore" : "inherit"],
            detached: true,
          })
        : spawn(...keepRoot(args), { cwd: o.root, env: { ...memory.env, WOLFPACK_TEST_QUEUED: "1" }, stdio: o.stdio ?? "inherit", detached: true });
    if (child.pid) memory.start(child.pid);
    const killGroup = (sig: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, sig);
      } catch {
        /* gone */
      }
    };
    // Piped console output is TAP: it names a file that hit the per-file limit (a top-level `not ok`
    // followed by testTimeoutFailure).
    // testTimeoutFailure names a file that ran out of time.
    const timedOutFiles: string[] = [];
    const tapFailures: string[] = [];
    let partial = "";
    let lastNotOk: string | undefined;
    child.stdout?.on("data", (d: Buffer) => {
      const lines = (partial + d.toString()).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (/^\s*not ok \d+ /.test(line)) tapFailures.push(line.trim());
        const m = /^not ok \d+ - (\S+\.test\.\w+)\s*$/.exec(line);
        if (m) lastNotOk = m[1];
        else if (/^(not )?ok \d+ /.test(line)) lastNotOk = undefined;
        else if (lastNotOk && /failureType: 'testTimeoutFailure'/.test(line)) {
          if (!timedOutFiles.includes(lastNotOk)) timedOutFiles.push(lastNotOk);
          lastNotOk = undefined;
        }
      }
    });
    if (o.stdio !== "ignore") child.stdout?.pipe(process.stdout, { end: false }); // (pipe keeps backpressure)
    // every listener is attached before the next await: a child that exits during it must still be seen
    const exit = new Promise<number>((res) => {
      child.on("error", (e) => {
        log(`wolfpack test: could not start the test runner: ${e.message}`);
        res(1);
      });
      // Exit, not pipe close: a grandchild that inherited the pipe would hold the run open.
      child.on("exit", (c, sig) => {
        const result = c ?? (sig ? 128 + (SIGNUM[sig] ?? 1) : 1);
        const out = child.stdout;
        if (!out || out.destroyed || out.readableEnded) return res(result);
        let done = false;
        const fin = () => {
          if (done) return;
          done = true;
          clearTimeout(drain);
          killGroup("SIGKILL");
          out.destroy();
          res(result);
        };
        const drain = setTimeout(fin, DRAIN_MS);
        out.once("end", fin);
        out.once("close", fin);
      });
    });
    if (ticket && child.pid) {
      await queue?.setChild(ticket, { pgid: child.pid }).catch((e: unknown) => {
        killGroup("SIGKILL");
        throw e;
      });
    }
    let exited = false;
    let hardKill: NodeJS.Timeout | undefined;
    // SIGTERM now, SIGKILL if the group is still there after the grace period
    const stop = (sig: NodeJS.Signals) => {
      killGroup(sig);
      hardKill ??= setTimeout(() => !exited && killGroup("SIGKILL"), grace);
    };
    let timedOut = false;
    onInterrupt = (s) => stop(s as NodeJS.Signals);
    if (interrupted) stop(interrupted as NodeJS.Signals);
    const timer = setTimeout(() => {
      timedOut = true;
      stop("SIGTERM");
    }, o.runTimeoutMs ?? RUN_TIMEOUT_MS);
    let code = await exit;
    exited = true;
    const { over, peaks, recorded } = memory.stop();
    recordPeaks(join(cacheHome, "test-memory-peaks.json"), peaks);
    const ranFiles = plan.kind === "console" ? consoleFiles.length > 0 : reportedFiles(reportFile).length > 0;
    if (!recorded && ranFiles && !interrupted && !timedOut) {
      log("wolfpack test: THIS RUN HAD NO MEMORY LIMIT: test files ran, but no process said which file it ran (see docs/testing.md)");
    }
    if (over.length) code ||= 1;
    for (const f of timedOutFiles) {
      log(`wolfpack test: ${f} ran longer than ${Math.round((o.fileTimeoutMs ?? CONSOLE_FILE_TIMEOUT_MS) / 1000)} s and was stopped`);
    }
    clearTimeout(timer);
    clearTimeout(hardKill);
    killGroup("SIGKILL"); // stragglers of the group
    if (interrupted) return interruptCode();
    if (timedOut) {
      log(`wolfpack test: the run took longer than ${Math.round((o.runTimeoutMs ?? RUN_TIMEOUT_MS) / 60_000)} minutes and was stopped`);
      return EXIT_RUN_TIMEOUT;
    }

    // 4. Remember a pass, together with the test files that actually ran, but only if the tree is exactly what it was
    // when the key was made (it may have been edited while we waited or ran).
    // (a run stopped for memory is never stored: the limit is not part of the cache key)
    const unchanged = cache && key && (code === 0 || !over.length) && keyNow() === key;
    if (unchanged && code === 0 && plan.kind === "console") {
      if (consoleFiles.length) cache.store(key, { status: "pass", files: consoleFiles, args: o.args });
    } else if (unchanged && code === 0) {
      try {
        const files = reportedFiles(reportFile);
        if (files.length) cache.store(key, { status: "pass", files, args: o.args });
      } catch {
        /* nothing to remember */
      }
    }
    if (unchanged && code !== 0) {
      const files = plan.kind === "console" ? consoleFiles : readFailedFiles(reportFile);
      cache.store(key, {
        status: "fail",
        files,
        args: o.args,
        summary: plan.kind === "console" ? tapFailures.slice(0, 20).join("\n") : failureSummary(reportFile),
      });
    }
    for (const f of over) log(overLine(f, limitMb));
    return code;
  } finally {
    memory?.stop();
    if (ticket) await queue?.release(ticket);
    cleanupHandlers();
    rmSync(report, { recursive: true, force: true });
  }
}

function reportedFiles(reportFile: string): string[] {
  try {
    const rep = JSON.parse(readFileSync(reportFile, "utf8")) as { testResults?: Array<{ name: string }> };
    return (rep.testResults ?? []).map((r) => r.name);
  } catch {
    return [];
  }
}

/** Spawn args that start node with WOLFPACK_KEEP=<its own pid> (sh execs node, so the pid stays): the runner root is exempt from the bash reaper, its workers and leaks are not. */
export function keepRoot(args: string[]): [string, string[]] {
  return ["/bin/sh", ["-c", 'WOLFPACK_KEEP=$$ exec "$@"', "sh", process.execPath, ...args]];
}
