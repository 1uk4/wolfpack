import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { loadWolfConfig as loadEngineWolfConfig, normalizeSandbox } from "@wolfpack/engine";

export interface WolfConfig {
  id?: string;
  name: string;
  role?: string;
  specialty?: string;
  /** The wolf's KB domains, read from wolf.yaml `workspaces:` (the legacy `domains:` key is refused). */
  domains?: string[];
  extensions?: string[];
  /** Provider plug-ins to load from the plugins folder (folder names). */
  plugins?: string[];
  telegram?: {
    tokenEnv?: string;  // env var name for bot token (default: TELEGRAM_BOT_TOKEN)
    ownerId: number;    // allowed user id
  };
  /** `sandbox: true` (dev root <wolf home>/sandbox) or `{root}` in wolf.yaml; loadWolfConfig normalizes it to `{root}`. */
  sandbox?: { root: string };
  memory?: {
    enabled?: boolean;           // default: true if extensions includes 'memory'
    /** Durable memory may write the live roots. Off unless set (fail closed); sandbox is the other way on. */
    live?: boolean;
    consolidation?: {
      trigger?: "timer" | "threshold" | "hybrid" | "manual";  // default: hybrid
      interval?: string;         // e.g. "24h" - pi-durable only
      threshold?: number;        // pool tokens that trigger consolidation (default: DEFAULT_CONSOLIDATION.threshold in @wolfpack/engine)
      poolTarget?: number;       // pool tokens left after a consolidation (default: 10000)
      timeoutMs?: number;        // longest one consolidation drain may run (default: DEFAULT_CONSOLIDATION.timeoutMs, 360000)
      maxTopics?: number;        // session topics sent to the model; older move to evicted/ (default: 40)
    };
    /** Librarian mode - enables KB inbox tools and sweep */
    librarian?: boolean;
    /** Domain for observations the observer leaves untagged; one of `domains`. loadWolfConfig fills in the first when unset. */
    defaultDomain?: string;
    /** Sweep interval (e.g., "15m", "1h") - auto-triggers sweep on timer */
    sweepInterval?: string;
  };
  harness?: {
    storage?: string;
    compaction?: {
      reserveTokens?: number;
      backgroundTokens?: number;
    };
  };
}

export async function loadWolfConfig(): Promise<WolfConfig> {
  const wolfDen = process.env.WOLF_DEN;
  if (!wolfDen) {
    throw new Error("WOLF_DEN environment variable is required");
  }

  // wolf.yaml is in the home directory (parent of den), not in den itself
  // VPS layout: <wolf home>/{wolf.yaml, den/, agent/}
  const homeDir = join(wolfDen, "..");
  const configPath = join(homeDir, "wolf.yaml");
  const content = await readFile(configPath, "utf-8");
  const config = parseYaml(content) as WolfConfig;

  if (!config.name) {
    throw new Error("wolf.yaml must specify 'name'");
  }
  const rawPlugins: unknown = config.plugins;
  if (rawPlugins !== undefined && (!Array.isArray(rawPlugins) || rawPlugins.some((p) => typeof p !== "string"))) {
    throw new Error(`invalid wolf.yaml: plugins must be a list of plug-in folder names (strings), got ${JSON.stringify(rawPlugins)}`);
  }
  const rawDefault: unknown = config.memory?.defaultDomain;
  if (rawDefault !== undefined && (typeof rawDefault !== "string" || !rawDefault)) {
    throw new Error(`invalid wolf.yaml: memory.defaultDomain must be a non-empty string, got ${JSON.stringify(rawDefault)}`);
  }
  // The engine loader owns the wolf.yaml contract: it refuses a legacy key (`domains:`, `workspace:`, a `workspaces:`
  // mapping) with the rename, validates the schema and memory.defaultDomain, and derives the domains from `workspaces:`.
  const { config: engine } = loadEngineWolfConfig(configPath);
  const domains = engine.identity.domains;
  config.domains = domains;
  const defaultDomain = engine.memory.defaultDomain ?? domains[0];
  if (defaultDomain) config.memory = { ...config.memory, defaultDomain };
  // Throws on a malformed value: it must never silently run live.
  const sandbox = normalizeSandbox(config.sandbox as unknown, homeDir);
  if (sandbox) config.sandbox = sandbox;
  else delete config.sandbox;

  return config;
}

// Extension loading moved to extensions.ts
