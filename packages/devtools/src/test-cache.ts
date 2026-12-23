/**
 * The host-local result cache for `wolfpack test`. A PASS is reused only when the same files, command and environment
 * already passed on this host. Failures are never stored, and neither is any run that included a test that reads the
 * developer's home config (its result depends on state outside the repo; a full run therefore never caches).
 * Store: `~/.cache/wolfpack/test-results/<key>.json`, evicted after 14 days or past 200 entries.
 *
 * Passes are shared across worktrees (and between the owner and agents) BY CONTENT, on purpose: the key holds file
 * contents, never paths or the checkout's name, so a second worktree at the same content reuses the first one's pass.
 * Who runs it (WOLFPACK_AGENT_RUN, WOLFPACK_TEST_BYPASS, PI_SUBAGENT_*) is not in the key for the same reason.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Closure, consoleTestFiles, hashFiles, listFiles, openResolver, relatedTests, type Resolver } from "./test-closure.js";

const DEFAULT_CACHE_DIR = join(homedir(), ".cache", "wolfpack", "test-results");
const MAX_AGE_MS = 14 * 86_400_000;
const MAX_ENTRIES = 200;
/** Only these environment variables are part of the key. */
const ENV_ALLOW_LIST = ["CI", "TZ", "LANG", "LC_ALL", "NODE_OPTIONS", "FORCE_COLOR"] as const;

/**
 * Tests whose outcome depends on the real home directory or its config.
 * Method: the whole default suite was run once with HOME pointed at an empty temp dir. Of 4421 tests, the files below
 * marked "measured" failed (they need the pack config's models: block) and pass again under the real HOME.
 * The others pass either way but read or write under the real home by absolute path (their expected values come from
 * the same homedir()), so they are kept out of the cache as a precaution; a wrongly uncached run only costs a rerun.
 */
const HOME_CONFIG_TESTS = [
  // measured
  "packages/memory-extension/consolidation-trigger.integration.test.ts",
  "packages/memory-extension/session-topics.integration.test.ts",
  "packages/memory-extension/unbind-on-complete.test.ts",
  // read by hand: real homedir() / HOME
  "packages/wolfd/src/wolfd/children/integration/children-containment.integration.test.ts",
  "packages/devtools/src/sandbox-cmd.integration.test.ts",
  "packages/hubd/src/cli/devmode.test.ts",
  "packages/kb-store/src/shared/mirror-guard.test.ts",
];

const sha = (...parts: string[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(`${p.length}:${p}`);
  return h.digest("hex");
};

const gitOut = (root: string, args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });

const fileHash = (root: string, rel: string) => {
  try {
    return createHash("sha256")
      .update(readFileSync(join(root, rel)))
      .digest("hex");
  } catch {
    return "gone";
  }
};

/**
 * Hash of every file under `dir` (path order) except type declarations and source maps; node_modules is skipped.
 * Symlinks are followed (statSync) and the target's content is hashed; `seen` holds the real paths of the directories
 * already entered, so a link back up the tree cannot loop.
 */
function treeHash(h: ReturnType<typeof createHash>, dir: string, rel: string, seen = new Set<string>(), decl = false): void {
  let names: string[];
  try {
    const real = realpathSync(dir);
    if (seen.has(real)) return;
    seen.add(real);
    names = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (name === "node_modules") continue;
    const full = join(dir, name);
    let st: import("node:fs").Stats;
    try {
      st = statSync(full);
    } catch {
      continue; // a dangling link
    }
    if (st.isDirectory()) treeHash(h, full, `${rel}/${name}`, seen, decl);
    else if (st.isFile() && (decl ? !/\.map$/.test(name) : !/\.d\.ts$|\.map$/.test(name))) h.update(`${rel}/${name}\0`).update(readFileSync(full)).update("\0");
  }
}

/**
 * Hash of the built output the tests import: vitest has no alias for @wolfpack/*, so `import "@wolfpack/engine"`
 * resolves through node_modules to packages/<pkg>/dist (gitignored, so git's view does not cover it).
 */
function distHash(root: string): string {
  const h = createHash("sha256");
  let pkgs: string[] = [];
  try {
    pkgs = readdirSync(join(root, "packages")).sort();
  } catch {
    /* no packages dir */
  }
  for (const p of pkgs) treeHash(h, join(root, "packages", p, "dist"), `packages/${p}/dist`);
  return h.digest("hex");
}

/**
 * pi-claude-bridge-stateless is a Mac-only git/file dependency: the lockfile names it by commit, but what is installed
 * may be a local checkout or a link that moved on. Its installed version, the `resolved` the install recorded, and
 * the content of its package.json and built/source files are part of the key.
 */
function bridgeStamp(root: string): string {
  const dir = join(root, "node_modules", "pi-claude-bridge-stateless");
  if (!existsSync(dir)) return "bridge:absent";
  const h = createHash("sha256");
  h.update(fileHash(root, "node_modules/pi-claude-bridge-stateless/package.json"));
  try {
    const installed = JSON.parse(readFileSync(join(root, "node_modules", ".package-lock.json"), "utf8")) as {
      packages?: Record<string, { version?: string; resolved?: string }>;
    };
    const e = installed.packages?.["node_modules/pi-claude-bridge-stateless"];
    h.update(`${e?.version ?? ""} ${e?.resolved ?? ""}`);
  } catch {
    /* no install record */
  }
  for (const sub of ["dist", "src"]) treeHash(h, join(dir, sub), sub);
  return `bridge:${h.digest("hex")}`;
}

/**
 * Config files under the home config dir (~/.wolfpack) that the code reads: config.yaml (CLI config and the pack
 * models: block), devices.yaml (the mesh), .env (global secrets; only hashed, never
 * stored). Run state, logs, keys and the usage and workerd dirs are not config and are left out.
 * Blind spot, on purpose: a test that reads any OTHER file under the home directory is not covered by this hash;
 * such tests are listed in HOME_CONFIG_TESTS, which are never cached.
 */
const HOME_CONFIG_FILES = ["config.yaml", "devices.yaml", ".env"] as const;

function configHash(configDir: string): string {
  const h = createHash("sha256");
  for (const f of HOME_CONFIG_FILES) {
    try {
      h.update(`${f}\0`)
        .update(readFileSync(join(configDir, f)))
        .update("\0");
    } catch {
      h.update(`${f}:absent\0`);
    }
  }
  return h.digest("hex");
}

/** `related` takes a set of files: their order must not matter. */
function normaliseArgs(args: string[]): string[] {
  if (args[0] !== "related") return args;
  const flags = args.slice(1).filter((a) => a.startsWith("-"));
  const files = args
    .slice(1)
    .filter((a) => !a.startsWith("-"))
    .sort();
  return ["related", ...flags, ...files];
}

export interface KeyInput {
  root: string;
  args: string[];
  vitestVersion: string;
  nodeVersion?: string;
  env?: NodeJS.ProcessEnv;
  /** The home config dir (default ~/.wolfpack); injectable for tests. */
  configDir?: string;
  /** One resolver for the whole run: scans are revalidated by mtime, so sharing it is safe and saves the repeat scan. */
  resolver?: Resolver;
}

export interface KeyInfo {
  key: string;
  /** Why the key is the conservative git-state one (undefined: it is a content key). */
  conservative?: string;
  /** The test files the scanner selected (content keys only): a `related` run executes exactly these. */
  tests?: string[];
  /** A selected test carries `// wolfpack-test: no-cache` (it reads repo files via fs): the run is never read from or written to the cache. */
  uncacheable?: boolean;
}

const NO_CACHE_MARKER = /^[ \t]*\/\/ wolfpack-test: no-cache[ \t]*$/m;

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const CONFIG_FILES = [
  "vitest.config.ts",
  "vitest.setup.ts",
  "vitest.config.mts",
  "vitest.workspace.ts",
  "tsconfig.json",
  "tsconfig.base.json",
  "tsconfig.extensions.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];

/**
 * The test files a run selects and the files they depend on, or the reason that cannot be known.
 * `run` must name existing test files; `related` selects every test (default project) whose import closure holds a named file.
 */
function selection(root: string, args: string[], r: Resolver): { files: string[]; data: string[]; dist: string[]; tests: string[] } | string {
  const rest: string[] = [];
  for (let k = 1; k < args.length; k++) {
    const a = args[k]!;
    if (a === "-t" || a === "--testNamePattern") k++;
    else if (!a.startsWith("-")) rest.push(a);
  }
  if (!rest.length) return "whole-suite run";
  let tests: string[];
  let c: Closure;
  if (args[0] === "related") {
    const cand = rest.every((f) => f.startsWith("apps/console/"))
      ? consoleTestFiles(root)
      : listFiles(root, TEST_FILE).filter((f) => !/\.(?:live|eval)\.test\./.test(f) && !f.startsWith("apps/console/"));
    tests = relatedTests(root, rest, cand, r).tests;
    if (!tests.length) return "no test file imports these files; vitest decides what is related";
    c = r.closure([...rest.filter((f) => CODE_FILE.test(f) && existsSync(join(root, f))), ...tests]);
  } else if (args[0] === "run" && rest.every((f) => TEST_FILE.test(f) && existsSync(join(root, f)))) {
    tests = rest;
    c = r.closure(tests);
  } else return "the arguments are not a list of test files";
  if (c.unresolved.length) return c.unresolved.slice(0, 3).join("; ");
  return { files: c.files, data: c.data, dist: c.dist, tests };
}

/** The package.json / tsconfig / vitest config of every directory above a closure file. */
function nearbyConfig(root: string, files: string[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    const parts = f.split("/");
    for (let n = parts.length - 1; n >= 1; n--) {
      const dir = parts.slice(0, n).join("/");
      for (const c of ["package.json", "tsconfig.json", "vitest.config.ts"]) if (existsSync(join(root, dir, c))) out.add(`${dir}/${c}`);
    }
  }
  return [...out];
}

export function cacheKeyInfo(i: KeyInput): KeyInfo {
  const { root } = i;
  const env = i.env ?? process.env;
  const sel = selection(root, i.args, i.resolver ?? openResolver(root));
  const common = [
    JSON.stringify(normaliseArgs(i.args)),
    i.nodeVersion ?? process.version,
    i.vitestVersion,
    distHash(root),
    bridgeStamp(root),
    configHash(i.configDir ?? join(homedir(), ".wolfpack")),
    `${process.platform}-${process.arch}`,
    ENV_ALLOW_LIST.map((k) => `${k}=${env[k] ?? ""}`).join("\n"),
  ];
  if (typeof sel === "string") {
    const dirty = gitOut(root, ["diff", "--name-only", "HEAD"]).split("\n").filter(Boolean);
    const untracked = gitOut(root, ["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
    const changed = [...new Set([...dirty, ...untracked])].sort().map((f) => `${f}=${fileHash(root, f)}`);
    const lock = ["package-lock.json", "pnpm-lock.yaml"].find((f) => existsSync(join(root, f)));
    return {
      conservative: sel,
      key: sha("git", gitOut(root, ["ls-files", "-s"]), changed.join("\n"), lock ? `${lock}=${fileHash(root, lock)}` : "no-lockfile", ...common),
    };
  }
  const cfg = [...new Set([...CONFIG_FILES, ...nearbyConfig(root, sel.files)])].sort();
  const all = [...new Set([...sel.files, ...sel.data, ...cfg, ...sel.tests])].sort();
  // INVARIANT: every workspace package a test imports is hashed by its built output, declarations included.
  const built = createHash("sha256");
  for (const d of sel.dist) {
    try {
      if (statSync(join(root, d)).isDirectory()) treeHash(built, join(root, d), d, new Set(), true);
      else built.update(`${d}\0`).update(readFileSync(join(root, d)));
    } catch {
      built.update(`${d}:gone`);
    }
  }
  const uncacheable = sel.tests.some((t) => {
    try {
      return NO_CACHE_MARKER.test(readFileSync(join(root, t), "utf8"));
    } catch {
      return false;
    }
  });
  return {
    tests: sel.tests,
    ...(uncacheable ? { uncacheable } : {}),
    key: sha("content", sel.tests.join("\n"), hashFiles(root, all), built.digest("hex"), ...common),
  };
}

export function cacheKey(i: KeyInput): string {
  return cacheKeyInfo(i).key;
}

export interface CacheRun {
  status: "pass" | "fail";
  /** The test files that actually ran. */
  files: string[];
  args: string[];
  /** A failure's short summary, replayed on an identical rerun. */
  summary?: string;
}

export function openCache(o: { dir?: string; now?: () => number; maxEntries?: number; maxAgeMs?: number } = {}) {
  const dir = o.dir ?? DEFAULT_CACHE_DIR;
  const now = o.now ?? Date.now;
  const maxEntries = o.maxEntries ?? MAX_ENTRIES;
  const maxAge = o.maxAgeMs ?? MAX_AGE_MS;

  const entries = () => {
    let names: string[];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
    return names.flatMap((n) => {
      try {
        const e = JSON.parse(readFileSync(join(dir, n), "utf8")) as { at: number };
        return typeof e.at === "number" ? [{ n, at: e.at }] : [];
      } catch {
        return [];
      }
    });
  };

  const evict = () => {
    const all = entries().sort((a, b) => b.at - a.at);
    all.forEach((e, i) => {
      if (now() - e.at > maxAge || i >= maxEntries) rmSync(join(dir, e.n), { force: true });
    });
  };

  return {
    /** When the same state last passed or failed (with the failure summary), or undefined. */
    lookup(key: string): { at: number; status: "pass" | "fail"; summary?: string } | undefined {
      try {
        const e = JSON.parse(readFileSync(join(dir, `${key}.json`), "utf8")) as { at: number; status?: string; summary?: string };
        if (typeof e.at !== "number" || now() - e.at > maxAge) return undefined;
        return e.status === "fail" ? { at: e.at, status: "fail", summary: e.summary ?? "" } : { at: e.at, status: "pass" };
      } catch {
        return undefined;
      }
    },

    /** Store a pass or a failure. False (nothing written) for a run that included a home-config test. */
    store(key: string, run: CacheRun): boolean {
      if (run.files.some((f) => HOME_CONFIG_TESTS.some((h) => f === h || f.endsWith(`/${h}`)))) return false;
      mkdirSync(dir, { recursive: true });
      // temp file + rename: a reader never sees a half-written entry
      const tmp = join(dir, `.${key}.${process.pid}.tmp`);
      writeFileSync(
        tmp,
        JSON.stringify({ at: now(), status: run.status, args: run.args, files: run.files, ...(run.summary !== undefined ? { summary: run.summary } : {}) }),
      );
      renameSync(tmp, join(dir, `${key}.json`));
      evict();
      return true;
    },
  };
}
