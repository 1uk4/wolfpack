/**
 * Roster discovery. Later directories win: package, then the wolf's agent dir, then the project (`<cwd>/.pi/agents`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseAgentDefinition, type AgentDefinition, type AgentSource, type ListedAgentDefinition } from "./profile.js";

/** The profiles shipped with wolfpack (`packages/agents/agents`). */
export function bundledAgentsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // In the install bundle the code sits at the bundle top, so `agents/` is beside it, not one level up.
  const beside = join(here, "agents");
  return existsSync(beside) ? beside : resolve(here, "..", "agents");
}

// The shipped standards folder is resolved once (it never moves); standard TEXT is not cached: an override edit applies on the next load.
let standardsDir: string | undefined;
// Files already reported as unreadable: the roster is rebuilt often, so each is logged once per process.
const reportedUnreadable = new Set<string>();

/**
 * The standards shipped with wolfpack. From source and dist this is `packages/agents/standards`; in the den extension bundle
 * (discover.ts inlined into an extension bundle) it is the `standards` folder copied next to the bundle (`wolfpack.assets`).
 */
export function bundledStandardsDir(): string {
  if (standardsDir === undefined) {
    const here = dirname(fileURLToPath(import.meta.url));
    const beside = join(here, "standards");
    standardsDir = existsSync(beside) ? beside : join(here, "..", "standards");
  }
  return standardsDir;
}

/** Capabilities a standard needs from the workspace adapter (01: `standards.needs`). The git standard is skipped for a folder workspace. */
export const DEFAULT_STANDARD_NEEDS: Readonly<Record<string, readonly string[]>> = { git: ["status", "history"] };

/** Whether the workspace can follow standard `name`. No capabilities declared (a git checkout, or no workspace file) = every standard applies. */
function standardApplies(name: string, opts: DiscoverOptions): boolean {
  if (!opts.capabilities) return true;
  const needs = opts.standardNeeds?.[name] ?? DEFAULT_STANDARD_NEEDS[name] ?? [];
  return needs.every((c) => opts.capabilities?.[c] === true);
}

const STANDARD_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * The standards a profile gets: exactly the ones its frontmatter `standards:` line names, each once. Nothing is appended
 * from code, so the profile view shows what a child receives. Throws on an invalid standard name.
 */
export function standardsFor(declared: readonly string[] = []): string[] {
  const names = [...new Set(declared)];
  for (const name of names) {
    if (!STANDARD_NAME.test(name)) throw new Error(`Invalid standard name "${name}" (letters, digits, "-" and "_" only)`);
  }
  return names;
}

/**
 * One standard's text, read fresh each time. Precedence, highest first: the workspace's hub standard (`hubStandards`), the project's `<cwd>/.pi/standards/<name>.md`, the wolf's
 * `<agentDir>/standards/<name>.md`, the shipped default. Undefined (with a loud error naming the agent, standard and path) when
 * the shipped default cannot be read either.
 */
function readStandard(agent: string, name: string, opts: DiscoverOptions): string | undefined {
  const hub = opts.hubStandards?.[name.toLowerCase()];
  if (hub !== undefined) return hub.trim();
  for (const dir of [join(opts.cwd, ".pi", "standards"), join(opts.agentDir, "standards")]) {
    try {
      return readFileSync(join(dir, `${name}.md`), "utf8").trim();
    } catch {
      // no override here
    }
  }
  const file = join(opts.standardsDir ?? bundledStandardsDir(), `${name}.md`);
  try {
    return readFileSync(file, "utf8").trim();
  } catch (err) {
    if (!reportedUnreadable.has(file)) {
      reportedUnreadable.add(file);
      console.error(`Agent "${agent}" loads WITHOUT standard "${name}": cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return undefined;
  }
}

/**
 * Append the profile's standards to its body, so they reach the prompt whichever directory the profile came from.
 * An invalid standard name throws; a standard that cannot be read is logged and left out (the agent still loads).
 */
function withStandards<T extends AgentDefinition>(def: T, opts: DiscoverOptions): T {
  const names = standardsFor(def.standards).filter((n) => standardApplies(n, opts));
  if (!names.length) return def;
  const texts = names.map((n) => readStandard(def.name, n, opts)).filter((t): t is string => t !== undefined);
  return { ...def, body: [def.body, ...texts].filter(Boolean).join("\n\n---\n\n") };
}

export interface DiscoverOptions {
  /** Project directory: `<cwd>/.pi/agents` overrides everything else. */
  cwd: string;
  /** The wolf's agent dir (`$PI_CODING_AGENT_DIR`, or `<wolf-home>/agent`): `<agentDir>/agents` overrides the packages. */
  agentDir: string;
  /** Package directories, lowest precedence first. Default: the bundled profiles. */
  packageDirs?: readonly string[];
  /** @internal Tests only. Where the shipped standards live; default: the bundled `standards` folder. Tests point it at a fixture. */
  standardsDir?: string;
  /** Adapter capabilities of the workspace (workspace.yaml). A standard whose needed capabilities are false is left out; the override order is unchanged. Unset: all standards apply. */
  capabilities?: Readonly<Record<string, boolean>>;
  /** Per-standard needed capabilities from workspace.yaml `standards.needs`; replaces the default for the names it lists. */
  standardNeeds?: Readonly<Record<string, readonly string[]>>;
  /** The workspace's standards already fetched from the hub, by lower-case name. A hub standard always wins over the project, wolf and shipped ones; `capabilities` still filters first. */
  hubStandards?: Readonly<Record<string, string>>;
}

/** Directories in precedence order, lowest first. */
function sources(opts: DiscoverOptions): Array<{ path: string; source: AgentSource }> {
  return [
    ...(opts.packageDirs ?? [bundledAgentsDir()]).map((path) => ({ path, source: "package" as AgentSource })),
    { path: join(opts.agentDir, "agents"), source: "global" },
    { path: join(opts.cwd, ".pi", "agents"), source: "project" },
  ];
}

/** Every profile in the roster, same-named ones overridden by the higher-precedence directory. */
export function discoverAgents(opts: DiscoverOptions): ListedAgentDefinition[] {
  const agents = new Map<string, ListedAgentDefinition>();
  for (const { path: dir, source } of sources(opts)) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)
      .sort()
      .filter((entry) => entry.endsWith(".md"))) {
      const parsed = parseAgentDefinition(readFileSync(join(dir, file), "utf8"), file.replace(/\.md$/, ""));
      if (!parsed) continue;
      try {
        agents.set(parsed.name, withStandards({ ...parsed, source }, opts));
      } catch (err) {
        // A shipped profile with an invalid standard name is a packaging bug: keep throwing. A user's profile must not take the whole roster down.
        if (source === "package") throw err;
        console.warn(`Skipping agent profile ${join(dir, file)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  // Sorted by name: readdir order is filesystem-dependent and the roster is part of the system prompt (a changed order would look like a persona change).
  return [...agents.values()].sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
}

/**
 * One profile by file name (`<name>.md`): project, then the wolf's agent dir, then the package dirs in the order given.
 * Like the roster, a user profile with an invalid standard name is skipped with a warning and the next directory is tried.
 */
export function loadAgent(name: string, opts: DiscoverOptions): AgentDefinition | null {
  const [project, global, ...packages] = sources(opts).reverse();
  for (const { path: dir, source } of [project, global, ...packages.reverse()]) {
    const p = join(dir, `${name}.md`);
    if (!existsSync(p)) continue;
    const parsed = parseAgentDefinition(readFileSync(p, "utf8"), name);
    if (!parsed) continue;
    try {
      return withStandards(parsed, opts);
    } catch (err) {
      if (source === "package") throw err;
      console.warn(`Skipping agent profile ${p}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return null;
}
