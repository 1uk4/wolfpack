/**
 * wolf.yaml v2 — identity + capability + serve.
 *
 * File shape (flat identity, so every existing wolf.yaml keeps parsing):
 *
 *   id: ddkyhT              # optional, defaults to name
 *   name: howler              # required
 *   workspaces: [personal]  # workspaces this wolf reads (default [])
 *   tools: [coding]         # capability: built-in tool registry names (default ["coding"]); does NOT limit tools from `extensions`
 *   tiers:                  # capability: per-tier overrides on the models file
 *     fast: { model: claude-sonnet-5-5, thinking: low }
 *   cwd: ~/Code/x           # capability: home-thread cwd (default: the wolf's dir)
 *   plugins: [my-provider]  # provider plug-ins loaded from <WOLFPACK_HOME>/plugins/<id>/ (default none)
 *   extensions: [memory]    # extensions loaded from <den>/extensions/<name>/index.js (default none)
 *   serve:                  # all optional
 *     socket: ~/.wolfpack/run/howler.sock   # default shown
 *     port: 7421                          # optional TCP (127.0.0.1); unset = none
 *   subagents:              # optional
 *     maxRunning: 3         # subagents running at once for this wolf (default 3); the rest queue
 *   sandbox: true           # redirect den / KB_OPS / WORK_ENDPOINT at a snapshot dev root (default <dir>/sandbox)
 *   sandbox: { root: ~/dev/sf-snap }      # ...or at an explicit dev root
 *   identity: ~/wolves/local/me/agent/AGENTS.md   # optional; default <wolf-home>/agent/AGENTS.md
 *   prompts:
 *     structuredOutput: |   # overrides the default decision/graph/checklist guidance; `false` removes the section
 *       ...
 *   memory:
 *     defaultDomain: personal  # domain for untagged observations (one of domains; default: first)
 *     live: true            # durable memory may write the LIVE roots (nothing sets this until cutover)
 *     consolidation:        # all optional; defaults shown (pi's thresholds)
 *       threshold: 20000    # pool tokens that trigger consolidation
 *       poolTarget: 10000   # pool tokens left in the pool after one
 *       trigger: hybrid     # threshold | timer | hybrid | manual
 *       interval: 4h        # timer / hybrid cadence
 *
 * There is NO `runtime` field: durable is the engine. Unknown keys (runtime,
 * profile, role, transport, models, …) are accepted, ignored, and
 * reported in `warnings`. (`models:` is known: per-tier provider/model/thinking that wolfd regenerates models.json from.) `den` is derived: <dir>/den.
 */
import { z } from "zod";

/** An editable prompt section: text replaces the default, `false` (or empty text) removes it. */
export type PromptSection = string | false;

export const DEFAULT_TOOLS = ["coding"] as const;

/** Default consolidation timer period. */
export const DEFAULT_CONSOLIDATION_INTERVAL = "4h";
/** The default period in ms. */
export const DEFAULT_CONSOLIDATION_INTERVAL_MS = 4 * 3600_000;
/** setInterval overflows (fires every 1ms) above this. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** "30s" | "15m" | "4h" | "1d" -> ms; undefined when malformed, zero or beyond setInterval's 2^31-1 ms limit. */
export function parseConsolidationInterval(interval: string): number | undefined {
  const m = /^(\d+)(s|m|h|d)$/.exec(interval);
  if (!m) return undefined;
  const ms = Number(m[1]) * { s: 1000, m: 60_000, h: 3600_000, d: 86_400_000 }[m[2] as "s" | "m" | "h" | "d"];
  return ms > 0 && ms <= MAX_TIMER_MS ? ms : undefined;
}

/** The interval actually used: the given text when valid, else 4h. Shared by the memory extension and the memory panel. */
export function effectiveConsolidationInterval(interval: string | undefined): string {
  return interval !== undefined && parseConsolidationInterval(interval) !== undefined ? interval : DEFAULT_CONSOLIDATION_INTERVAL;
}

/** Pi's consolidation defaults (packages/memory-extension/index.ts), plus the existing trigger and interval. */
export const DEFAULT_CONSOLIDATION = { threshold: 20000, poolTarget: 10000, trigger: "hybrid", interval: "4h", maxTopics: 40, timeoutMs: 360_000 } as const;

const TierOverride = z.object({ model: z.string().min(1).optional(), thinking: z.string().min(1).optional() }).loose();

/** One tier of the wolf.yaml `models:` block: pi provider id, model id, thinking level. */
const ModelTierSetting = z
  .object({ provider: z.string().min(1).optional(), model: z.string().min(1).optional(), thinking: z.string().min(1).optional() })
  .loose();

export const WolfFileSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  /** The workspaces (KB domains) the wolf reads. */
  workspaces: z.array(z.string().min(1)).optional(),
  /** The git worktree block (`root`, `autosquash`), read by wolfd's readWorkspacesConfig and ignored here. */
  worktree: z.record(z.string(), z.unknown()).optional(),
  tools: z.array(z.string().min(1)).default([...DEFAULT_TOOLS]),
  tiers: z.object({ main: TierOverride.optional(), smart: TierOverride.optional(), fast: TierOverride.optional() }).loose().optional(),
  models: z
    .object({
      main: ModelTierSetting.optional(),
      smart: ModelTierSetting.optional(),
      fast: ModelTierSetting.optional(),
      /** Glob patterns (`*`, `?`) of model ids this wolf must not use, e.g. `claude-fable-*`. The Settings save refuses a matching model. */
      deny: z.array(z.string().min(1)).optional(),
    })
    .loose()
    .optional(),
  /** The wolf's one main color: a THREAD_COLOR_KEYS key (validated by the settings store on write). Unset = automatic. */
  color: z.string().min(1).optional(),
  /** Home-thread cwd. */
  cwd: z.string().min(1).optional(),
  extensions: z.array(z.string().min(1)).default([]),
  /** Provider plug-ins to load from the plugins folder, by folder name. A folder alone never runs. */
  plugins: z.array(z.string().min(1)).default([]),
  serve: z
    .object({
      socket: z.string().min(1).optional(),
      port: z.number().int().min(1).max(65535).optional(),
    })
    .loose()
    .prefault({}),
  subagents: z
    .object({ maxRunning: z.number().int().min(1).optional() })
    .loose()
    .optional(),
  sandbox: z.union([z.boolean(), z.object({ root: z.string().min(1) }).loose()]).optional(),
  identity: z.string().min(1).optional(),
  prompts: z
    .object({ structuredOutput: z.union([z.string(), z.literal(false)]).optional() })
    .loose()
    .optional(),
  compaction: z
    .object({
      startAt: z.number().int().positive().optional(),
      reserveTokens: z.number().int().nonnegative().optional(),
      keepRecentTokens: z.number().int().nonnegative().optional(),
      enabled: z.boolean().optional(),
    })
    .loose()
    .optional(),
  watchdog: z
    .object({
      enabled: z.boolean().optional(),
      intervalS: z.number().positive().optional(),
      orphanGraceS: z.number().nonnegative().optional(),
      cpuPct: z.number().positive().optional(),
      cpuMinutes: z.number().positive().optional(),
    })
    .loose()
    .optional(),
  memory: z
    .object({
      live: z.boolean().optional(),
      librarian: z.boolean().optional(),
      hubKb: z.boolean().optional(),
      generalToDen: z.boolean().optional(),
      subagentMemory: z.enum(["on", "off"]).optional(),
      workLog: z.enum(["fold", "append"]).optional(),
      /** F9a: the observer hook runs (default true). */
      observe: z.boolean().optional(),
      /** F9a: `record.mode` is the settings-surface name of `workLog`; when both are set, `record.mode` wins. */
      record: z
        .object({ mode: z.enum(["append", "fold"]).optional() })
        .loose()
        .optional(),
      /** F9a: `auto` is stored and shown; the daily promote pass is not controlled by it (ADR 0020). */
      promote: z.object({ auto: z.boolean().optional() }).loose().optional(),
      /** F9a: stored only; nothing reads it until the extract pass exists. */
      extract: z.object({ onThreadEnd: z.boolean().optional() }).loose().optional(),
      defaultDomain: z.string().min(1).optional(),
      /** The model the wolf's memory engine steps (observe, consolidate, ...) use, in place of the smart and fast tiers' models. */
      model: z.string().min(1).optional(),
      sweepInterval: z
        .string()
        .regex(/^\d+(s|m|h|d)$/, 'expected a duration like "30s", "1m", "1h"')
        .optional(),
      consolidation: z
        .object({
          threshold: z.number().int().positive().optional(),
          poolTarget: z.number().int().nonnegative().optional(),
          maxTopics: z.number().int().positive().optional(),
          timeoutMs: z.number().int().min(60_000).max(1_800_000).optional(),
          trigger: z.enum(["threshold", "timer", "hybrid", "manual"]).optional(),
          interval: z
            .string()
            .regex(/^\d+(s|m|h|d)$/, 'expected a duration like "30m", "4h", "1d"')
            .optional(),
        })
        .loose()
        .prefault({}),
    })
    .loose()
    .prefault({}),
});

/** Keys the v2 file schema knows; anything else is ignored with a warning. */
export const KNOWN_TOP_LEVEL_KEYS: readonly string[] = [
  "id",
  "name",
  "tools",
  "tiers",
  "models",
  "color",
  "cwd",
  "extensions",
  "plugins",
  "serve",
  "subagents",
  "sandbox",
  "identity",
  "prompts",
  "compaction",
  "memory",
  "watchdog",
  "workspaces",
  "worktree",
];

export interface TierOverrideConfig {
  model?: string;
  thinking?: string;
}

/** Normalized, defaults-applied wolf config. */
export interface WolfConfig {
  /** The wolf's chosen colour (wolf.yaml `color`, a palette key). Absent = automatic. */
  color?: string;
  identity: {
    id: string;
    name: string;
    domains: string[];
    /** Absolute path of the wolf.yaml `identity:` file (loaded into home and feature prompts); unset = `<wolf-home>/agent/AGENTS.md`. */
    file?: string;
  };
  capability: {
    tools: string[];
    tiers?: Partial<Record<"main" | "smart" | "fast", TierOverrideConfig>>;
    /** wolf.yaml `models:`; when present wolfd regenerates the wolf's models.json from it at start. */
    models?: Partial<Record<"main" | "smart" | "fast", { provider?: string; model?: string; thinking?: string }>>;
    /** wolf.yaml `models.deny`: glob patterns of model ids the Settings save refuses. */
    modelDeny?: string[];
    /** Absolute path. Default: the directory holding wolf.yaml. */
    workspace: string;
  };
  serve: {
    /** Absolute path. Default: ~/.wolfpack/run/<name>.sock */
    socket: string;
    /** Optional 127.0.0.1 TCP port; undefined = not listening on TCP. */
    port?: number;
  };
  /** Subagent limits (wolf.yaml `subagents:`); unset fields take wolfd's defaults. */
  subagents?: { maxRunning?: number };
  /** Present when `sandbox` is on: the dev root everything outward is redirected into. Absolute path. */
  sandbox?: { root: string };
  /** Editable prompt sections; unset = the harness default. */
  prompts: {
    /** Replaces the default structured-output guidance; `false` removes the section. */
    structuredOutput?: PromptSection;
  };
  /** Context compaction policy (wolf.yaml `compaction:`); unset = pi-durable's defaults. `startAt` is an absolute token count. */
  compaction?: { startAt?: number; reserveTokens?: number; keepRecentTokens?: number; enabled?: boolean };
  /** Runaway watchdog (wolf.yaml `watchdog:`); every field optional, wolfd applies the defaults (on, 60 s, 30 s, 90 %, 30 min). The CPU rule can kill a legitimate single process pinned at 90 % CPU or more for 30 minutes. */
  watchdog?: { enabled?: boolean; intervalS?: number; orphanGraceS?: number; cpuPct?: number; cpuMinutes?: number };
  memory: {
    /** Durable memory may write the live roots. Off unless explicitly set (fail closed). */
    live: boolean;
    /** Librarian mode (mutates KB_BASE); in a sandbox only on a KB copy (`<root>/kb-base`), otherwise refused. */
    librarian: boolean;
    /** Declaration for the hub/workerd only: this wolf runs in hub-KB mode (its .env has WOLFPACK_HUB_KB=1), so workerd reports it kbReadable. wolfd ignores it and keeps reading its own env. */
    hubKb?: boolean;
    /** General observations (owner preferences, standing rules, tooling facts) go to the den even while a task is bound. Default off. */
    generalToDen?: boolean;
    /** The observer hook runs (wolf.yaml `memory.observe`, default true). */
    observe?: boolean;
    /** `on`: subagents (worker, planner, investigator, reviewer, scout) record their own observations; the orchestrator's observer skips subagent traffic. Default off. */
    subagentMemory?: "on" | "off";
    /** How work observations reach their item: `fold` (default) rewrites the feature Record; `append` adds lines to the task's or feature's own log. */
    workLog?: "fold" | "append";
    /** Model for the memory engine steps (wolf.yaml `memory.model`); unset = the smart and fast tiers' own models. */
    model?: string;
    /** Librarian sweep interval (e.g. "1m"); default 1m. */
    sweepInterval?: string;
    /** Domain stamped on observations the observer leaves untagged. One of `identity.domains`; default: the first. */
    defaultDomain?: string;
    /** Pool thresholds and trigger, defaults applied. */
    consolidation: {
      /** Pool tokens at which consolidation runs. */
      threshold: number;
      /** Pool tokens left behind by a consolidation (the newest observations). */
      poolTarget: number;
      /** Session topics the consolidator sends the model; older ones move to `evicted/` (default 40). */
      maxTopics: number;
      /** Longest one consolidation work drain may run, in ms (default 360000). */
      timeoutMs: number;
      trigger: "threshold" | "timer" | "hybrid" | "manual";
      interval: string;
    };
  };
  /**
   * Extensions to load, by wolf.yaml short name (`memory`, `ask`, ...), in order. The loader that resolves them is
   * the harness's; the same list drives wolfd and wolfd.
   */
  extensions: string[];
  /** Provider plug-ins to load (wolf.yaml `plugins:`), by folder name under the plugins dir. */
  plugins: string[];
  /** The raw wolf.yaml block of each listed extension that has one (`memory:` etc.), as the loader hands it over. */
  extensionConfig: Record<string, Record<string, unknown>>;
  /** Derived: <dir>/den. */
  den: string;
  /** Directory containing wolf.yaml. */
  dir: string;
  /** Absolute path of wolf.yaml. */
  file: string;
}

/** The first `models.deny` glob (`*` any run, `?` one character) matching the whole model id (case-insensitive), or undefined. */
export function deniedModelPattern(deny: readonly string[] | undefined, modelId: string): string | undefined {
  return (deny ?? []).find((g) => {
    const re = g
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*")
      .replace(/\?/g, ".");
    return new RegExp(`^${re}$`, "i").test(modelId);
  });
}
