/**
 * Model resolution — the single source of truth for which model each use runs.
 *
 * Models are named by tier (main / smart / fast). Configuration lives in two
 * places only, lowest to highest:
 *   1. the pack's `models:` block in ~/.wolfpack/config.yaml
 *   2. the wolf's wolf.yaml (`transport:` and a `models:` block)
 * There are no env-var overrides and no defaults in code: a pack config
 * without `models:` is an error (`wolfpack pack init` / `wolfpack pack edit` write it).
 *
 * `resolveModelTable` is pure. `loadModelTable` is the one loader every
 * runtime calls: it reads a table handed over by `wolfpack launch` / shipped
 * in a bundle (WOLFPACK_MODELS_FILE), else resolves from the config files.
 *
 *   # ~/.wolfpack/config.yaml
 *   models:
 *     main:  { model: claude-opus-5-5 }
 *     smart: { model: claude-sonnet-5-5 }
 *     fast:  { model: claude-haiku-5-5 }
 *     transport: { local: subscription, vps: api }
 *
 *   # wolf.yaml (all optional)
 *   transport: subscription
 *   models:
 *     fast: { model: claude-sonnet-5-5, thinking: low }
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { packStateDir } from "@wolfpack/client/node";
import { parse as parseYaml } from "yaml";
import { hasAdapter } from "../providers/adapters/registry.js";

export const TIERS = ["main", "smart", "fast"] as const;
export type Tier = (typeof TIERS)[number];

/** Every engine step the repo calls. Adding one here forces a tier below. */
export const ENGINE_STEPS = [
  "classify",
  "consolidate",
  "distill",
  "workRecord",
  "workLog",
  "workDistill",
  "workCompact",
  "produce",
  "contradict",
  "classifyToSection",
  "matchSubject",
  "confirmSubject",
  "sectionSummary",
  "labelSection",
  "splitSection",
  "workTidy",
] as const;
export type EngineStep = (typeof ENGINE_STEPS)[number];

/** Fixed use → tier map. Wolves can't remap a step to another tier. */
export const STEP_TIERS: Record<EngineStep, Tier> = {
  classify: "fast",
  consolidate: "smart",
  distill: "smart",
  workRecord: "smart",
  workLog: "fast",
  workDistill: "smart",
  workCompact: "fast",
  produce: "smart",
  contradict: "fast",
  classifyToSection: "fast",
  matchSubject: "fast",
  confirmSubject: "fast",
  sectionSummary: "fast",
  labelSection: "fast",
  splitSection: "fast",
  workTidy: "smart",
};

/** pi's thinking levels (`pi --help`), used everywhere thinking is set. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** Provider effort level for a thinking level (`minimal` has no effort equivalent → `low`). */
export function effortFor(level: Exclude<ThinkingLevel, "off">): "low" | "medium" | "high" | "xhigh" | "max" {
  return level === "minimal" ? "low" : level;
}

export const TRANSPORTS = ["subscription", "api"] as const;
export type Transport = (typeof TRANSPORTS)[number];

export type WolfLocation = "local" | "vps";

/**
 * Model IDs known on 2026-10-20 (Anthropic `GET /v1/models`; the bridge lists
 * the same undated IDs). Used only to warn about likely typos — an unknown ID
 * still resolves, so a brand-new model works before this list is updated.
 */
export const KNOWN_MODELS: readonly string[] = [
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-1",
  "claude-opus-5",
  "claude-sonnet-5",
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-opus-4-5",
  "claude-opus-4-5-20251101",
  "claude-sonnet-4-5",
  "claude-sonnet-4-5-20250929",
  "claude-haiku-4-5",
  "claude-haiku-4-5-20251001",
];

/**
 * The `models:` block `wolfpack pack init` writes into a new pack config. Not a
 * runtime fallback — the resolver never reads this; it only seeds config.
 */
export const STARTER_PACK_MODELS = {
  main: { model: "claude-opus-5-5" },
  smart: { model: "claude-sonnet-5-5" },
  fast: { model: "claude-haiku-5-5" },
  transport: { local: "subscription", vps: "api" },
} as const satisfies PackModels;

/** Engine provider and pi provider per transport. The model ID is identical. */
const TRANSPORT_PROVIDERS: Record<Transport, { engine: string; pi: string }> = {
  subscription: { engine: "claude-agent-sdk", pi: "claude-stateless" },
  api: { engine: "anthropic", pi: "anthropic" },
};

/** Engine provider for a pi provider id; ids not listed here are used as-is. */
const ENGINE_PROVIDER_FOR_PI: Record<string, string> = { "claude-stateless": "claude-agent-sdk" };

/** The retired durable-core bridge. Old models.json files and wolf.yaml `provider:` values still say it. */
const LEGACY_BRIDGE = "claude-bridge";
const STATELESS = "claude-stateless";
let legacyAliasLogged = false;
function logLegacyAlias(): void {
  if (legacyAliasLogged) return;
  legacyAliasLogged = true;
  console.warn(`[models] provider "${LEGACY_BRIDGE}" is retired; using "${STATELESS}" (run \`wolfpack pack apply\` or edit wolf.yaml (provider: ${STATELESS}) to drop this notice)`);
}
/** Is this provider id (or the provider part of a `<provider>/<model>` ref) the retired bridge? Logs the notice once when it is. */
const isLegacyBridge = (idOrRef: unknown): boolean => {
  if (typeof idOrRef !== "string") return false;
  const hit = idOrRef === LEGACY_BRIDGE || idOrRef.startsWith(`${LEGACY_BRIDGE}/`);
  if (hit) logLegacyAlias();
  return hit;
};
/** A pi provider id with the retired `claude-bridge` mapped to `claude-stateless`. */
export function canonicalPiProvider(id: string): string {
  if (id !== LEGACY_BRIDGE) return id;
  logLegacyAlias();
  return STATELESS;
}

/**
 * Engine providers that have an adapter (adapters/index.ts). Engine steps (memory, consolidation, KB sweep,
 * librarian) read `tiers.smart` / `tiers.fast`, so those tiers stay on anthropic or the Agent SDK providers; only
 * `main` (the pi-durable conversation path) may name any other pi provider.
 */
const ENGINE_ADAPTER_PROVIDERS: readonly string[] = ["anthropic", "claude-agent-sdk"];
const ENGINE_STEP_TIERS: readonly Tier[] = [...new Set(Object.values(STEP_TIERS))];

export interface TierSetting {
  model?: string;
  /** pi provider id for this tier (e.g. "claude-stateless", "anthropic", "openrouter"). Wins over the transport default. */
  provider?: string;
  thinking?: string;
}

/** The pack's `models:` block (~/.wolfpack/config.yaml). */
export interface PackModels {
  main?: TierSetting;
  smart?: TierSetting;
  fast?: TierSetting;
  transport?: { local?: string; vps?: string };
}

/** The model-related keys of a wolf.yaml. */
export interface WolfModels {
  transport?: string;
  models?: { main?: TierSetting; smart?: TierSetting; fast?: TierSetting };
}

export type ModelSource = "pack" | "wolf";

export interface ResolvedTier {
  model: string;
  modelSource: ModelSource;
  thinking?: ThinkingLevel;
  thinkingSource?: ModelSource;
  /**
   * ENGINE provider (`createEngine({ provider })`: "anthropic" | "claude-agent-sdk"). Not the pi provider: that is
   * `piProvider`. In config INPUT (`models.<tier>.provider`) the field names the pi provider instead.
   */
  provider: string;
  /** pi model string: `<pi provider>/<id>`, without the thinking suffix. */
  piModel: string;
  /** pi provider id (the `piModel` prefix). Absent in tables written before per-tier providers: use `tierPiProvider`. */
  piProvider?: string;
}

/**
 * The pi provider of a tier. Tables written before per-tier providers carry only `transport`: they map to the
 * `piModel` prefix, else to the transport's provider, so legacy configs keep resolving.
 */
export function tierPiProvider(table: Pick<ModelTable, "transport">, tier: Pick<ResolvedTier, "piModel" | "piProvider">): string {
  // The piModel prefix / piProvider wins over `transport`: a per-tier provider may differ from the transport default.
  if (tier.piProvider) return canonicalPiProvider(tier.piProvider);
  const slash = tier.piModel?.indexOf("/") ?? -1;
  if (slash > 0) return canonicalPiProvider(tier.piModel.slice(0, slash));
  return TRANSPORT_PROVIDERS[table.transport]?.pi ?? "anthropic";
}

export interface ModelTable {
  location: WolfLocation;
  transport: Transport;
  transportSource: ModelSource;
  tiers: Record<Tier, ResolvedTier>;
  steps: Record<EngineStep, { tier: Tier }>;
  warnings: string[];
}

export interface ResolveInput {
  pack: PackModels | undefined;
  wolf?: WolfModels;
  location: WolfLocation;
}

const FIX_HINT = "run `wolfpack pack edit` (or `wolfpack pack init`) to write the pack's models: block";

export class ModelConfigError extends Error {
  constructor(message: string) {
    super(`${message} — ${FIX_HINT}`);
    this.name = "ModelConfigError";
  }
}

export function isTier(value: unknown): value is Tier {
  return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

function isTransport(value: unknown): value is Transport {
  return typeof value === "string" && (TRANSPORTS as readonly string[]).includes(value);
}

/** Resolve the wolf's model table. Pure; throws ModelConfigError on missing pack config. */
export function resolveModelTable(input: ResolveInput): ModelTable {
  const { pack, wolf, location } = input;
  const warnings: string[] = [];
  if (!pack) throw new ModelConfigError("No models: block in the pack config");

  // Transport: wolf.yaml > pack default for the wolf's location.
  const packTransport = pack.transport?.[location];
  if (!isTransport(packTransport)) {
    throw new ModelConfigError(
      `Pack models.transport.${location} must be one of ${TRANSPORTS.join("|")} (got ${JSON.stringify(packTransport)})`,
    );
  }
  let transport: Transport = packTransport;
  let transportSource: ModelSource = "pack";
  if (wolf?.transport !== undefined) {
    if (isTransport(wolf.transport)) {
      transport = wolf.transport;
      transportSource = "wolf";
    } else {
      warnings.push(
        `wolf.yaml transport "${wolf.transport}" is not ${TRANSPORTS.join("|")}; using the pack default (${packTransport})`,
      );
    }
  }
  const providers = TRANSPORT_PROVIDERS[transport];

  const tiers = {} as Record<Tier, ResolvedTier>;
  for (const tier of TIERS) {
    const packTier = pack[tier];
    const wolfTier = wolf?.models?.[tier];

    const packModel = nonEmpty(packTier?.model);
    if (!packModel) throw new ModelConfigError(`Pack models.${tier}.model is not set`);
    const wolfModel = nonEmpty(wolfTier?.model);
    const model = wolfModel ?? packModel;
    const modelSource: ModelSource = wolfModel ? "wolf" : "pack";
    if (!KNOWN_MODELS.includes(model)) {
      warnings.push(`${tier}: unknown model "${model}" (${modelSource}) — check for a typo`);
    }

    // Provider: wolf tier > pack tier > the transport's default (legacy configs).
    const configured = nonEmpty(wolfTier?.provider) ?? nonEmpty(packTier?.provider);
    const piProvider = configured ? canonicalPiProvider(configured) : providers.pi;
    const engineProvider = ENGINE_PROVIDER_FOR_PI[piProvider] ?? piProvider;
    if (ENGINE_STEP_TIERS.includes(tier) && !ENGINE_ADAPTER_PROVIDERS.includes(engineProvider) && !hasAdapter(engineProvider)) {
      throw new ModelConfigError(
        `models.${tier}.provider "${piProvider}" has no engine adapter; engine steps (memory, consolidation, KB sweep) need ${ENGINE_ADAPTER_PROVIDERS.join("|")} or the plug-in that provides it enabled (wolf.yaml plugins:) for the ${tier} tier (only main can use other providers)`,
      );
    }
    const resolved: ResolvedTier = {
      model,
      modelSource,
      provider: ENGINE_PROVIDER_FOR_PI[piProvider] ?? piProvider,
      piModel: `${piProvider}/${model}`,
      piProvider,
    };

    // Thinking: wolf > pack, each value checked against pi's levels.
    for (const [source, raw] of [["wolf", wolfTier?.thinking], ["pack", packTier?.thinking]] as const) {
      const value = nonEmpty(raw);
      if (value === undefined) continue;
      if (!isThinkingLevel(value)) {
        warnings.push(`${tier}: unknown thinking level "${value}" (${source}); ignored — use ${THINKING_LEVELS.join("|")}`);
        continue;
      }
      resolved.thinking = value;
      resolved.thinkingSource = source;
      break;
    }
    tiers[tier] = resolved;
  }

  const steps = {} as Record<EngineStep, { tier: Tier }>;
  for (const step of ENGINE_STEPS) steps[step] = { tier: STEP_TIERS[step] };

  return { location, transport, transportSource, tiers, steps, warnings };
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** pi `--model` value for a tier: `<provider>/<id>[:<thinking>]`. */
export function piModelArg(tier: ResolvedTier): string {
  return tier.thinking ? `${tier.piModel}:${tier.thinking}` : tier.piModel;
}

/**
 * Per-step model config for `createEngine({ steps })`, from the table. Call
 * sites only layer non-model knobs (e.g. maxTokens) on top.
 */
export function engineSteps(table: ModelTable): Record<EngineStep, { model: string; thinking?: ThinkingLevel }> {
  const out = {} as Record<EngineStep, { model: string; thinking?: ThinkingLevel }>;
  for (const step of ENGINE_STEPS) {
    const t = table.tiers[table.steps[step].tier];
    out[step] = t.thinking ? { model: t.model, thinking: t.thinking } : { model: t.model };
  }
  return out;
}

/** Canonical JSON of the table (sorted keys, no warnings) — the drift-hash input. */
export function modelTableFingerprint(table: ModelTable): string {
  const { warnings: _warnings, ...rest } = table;
  return canonicalJson(rest);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

// ── Loader ───────────────────────────────────────────────────────────────────

/** Env var naming a resolved-table file (set by `wolfpack launch`, or the harness). A pointer, not config. */
export const MODELS_FILE_ENV = "WOLFPACK_MODELS_FILE";

/** The pack config file: ~/.wolfpack/config.yaml. */
export function packConfigPath(home?: string): string {
  return home ? path.join(home, ".wolfpack", "config.yaml") : path.join(packStateDir(), "config.yaml");
}

/** Read the `models:` block of a pack config file (undefined if absent or unreadable). */
export function readPackModels(file: string = packConfigPath()): PackModels | undefined {
  const parsed = readYaml(file) as { models?: PackModels } | undefined;
  return parsed?.models ?? undefined;
}

/** Read the model keys (`transport`, `models`) of a wolf.yaml. */
export function readWolfModels(file: string): WolfModels | undefined {
  const parsed = readYaml(file) as WolfModels | undefined;
  if (!parsed) return undefined;
  return { transport: parsed.transport, models: parsed.models };
}

function readYaml(file: string): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  return parseYaml(raw) ?? undefined;
}

export function writeModelTable(file: string, table: ModelTable): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(table, null, 2) + "\n");
}

/**
 * Where a wolf runs, from its on-disk layout: a local wolf's dir is `<wolvesRoot>/local/<name>` (the CLI's LOCAL_HOST
 * layout); a VPS wolf lives in `<WOLFPACK_HOME_ROOT>/wolf-<id>`. An existing models.json that says `vps` wins.
 * Anything else is "unknown" (callers must not write).
 */
export function detectWolfLocation(wolfYaml: string): WolfLocation | "unknown" {
  const dir = path.dirname(path.resolve(wolfYaml));
  try {
    const existing = JSON.parse(fs.readFileSync(path.join(dir, "models.json"), "utf8")) as { location?: unknown };
    if (existing.location === "vps") return "vps";
  } catch {
    /* no readable file: fall through to the layout */
  }
  return path.basename(path.dirname(dir)) === "local" ? "local" : "unknown";
}

export type RegenerateStatus = "no-models-block" | "not-local" | "unchanged" | "written";

/**
 * Regenerate a wolf's models.json from the `models:` block of its wolf.yaml (pack `models:` < wolf.yaml), for wolves
 * wolfd starts without the CLI's launch/sync step. models.json is therefore GENERATED whenever wolf.yaml has `models:`:
 * hand edits are overwritten. Nothing happens without a block, or unless the wolf is local (a VPS wolf's table is
 * shipped by the CLI with location vps/api and must never be rebuilt here; an undetectable location counts as not
 * local). Rewritten only when the content differs, via tmp file + rename (existing mode and, best effort, owner kept).
 * A resolve error throws before anything is touched.
 */
export function regenerateWolfModelsFile(opts: {
  wolfYaml: string;
  models: WolfModels["models"] | undefined;
  packConfigFile?: string;
  /** Override detection (tests). */
  location?: WolfLocation | "unknown";
}): { path: string; status: RegenerateStatus; replaced?: boolean } {
  const file = path.join(path.dirname(path.resolve(opts.wolfYaml)), "models.json");
  if (!opts.models || Object.keys(opts.models).length === 0) return { path: file, status: "no-models-block" };
  const location = opts.location ?? detectWolfLocation(opts.wolfYaml);
  if (location !== "local") return { path: file, status: "not-local" };
  const table = resolveModelTable({
    pack: readPackModels(opts.packConfigFile ?? packConfigPath()),
    wolf: { transport: readWolfModels(opts.wolfYaml)?.transport, models: opts.models },
    location,
  });
  const next = JSON.stringify(table, null, 2) + "\n";
  let current: string | undefined;
  let st: fs.Stats | undefined;
  try {
    current = fs.readFileSync(file, "utf8");
    st = fs.statSync(file);
  } catch {
    current = undefined;
  }
  if (current === next) return { path: file, status: "unchanged" };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, next);
    if (st) {
      fs.chmodSync(tmp, st.mode & 0o7777);
      try {
        fs.chownSync(tmp, st.uid, st.gid);
      } catch {
        /* best effort: not permitted unless root */
      }
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw e;
  }
  return { path: file, status: "written", replaced: current !== undefined };
}

export function readModelTable(file: string): ModelTable {
  const table = JSON.parse(fs.readFileSync(file, "utf8")) as ModelTable;
  if (!table?.tiers || !table.steps || !table.transport) {
    throw new Error(`${file} is not a resolved model table`);
  }
  // A table written before a step existed (e.g. `distill`) lacks it. Steps are
  // a fixed use → tier map, so fill the gap rather than fail until the next sync.
  for (const step of ENGINE_STEPS) {
    if (!table.steps[step]) table.steps[step] = { tier: STEP_TIERS[step] };
  }
  // A table written while `claude-bridge` existed: alias it to claude-stateless (same model ids).
  for (const t of Object.values(table.tiers)) {
    if (!t) continue;
    if (isLegacyBridge(t.piProvider)) t.piProvider = STATELESS;
    if (isLegacyBridge(t.piModel)) t.piModel = `${STATELESS}/${t.piModel.slice(LEGACY_BRIDGE.length + 1)}`;
    if (isLegacyBridge(t.provider)) t.provider = ENGINE_PROVIDER_FOR_PI[STATELESS]!;
  }
  return table;
}

export interface LoadModelTableOptions {
  /** Explicit table file (wins over the env var). */
  file?: string;
  /** Environment to read WOLFPACK_MODELS_FILE / WOLF_DEN from (default process.env). */
  env?: NodeJS.ProcessEnv;
  /** Pack config file (default ~/.wolfpack/config.yaml). */
  packConfigFile?: string;
  /** wolf.yaml to layer on (default $WOLF_DEN/../wolf.yaml when WOLF_DEN is set). */
  wolfYaml?: string;
  /** Location used when resolving from config (default local). */
  location?: WolfLocation;
}

/**
 * The one loader both runtimes call. Prefers a handed-over table: an explicit
 * file or WOLFPACK_MODELS_FILE, else the models.json beside the wolf's
 * wolf.yaml (written by launch, shipped by sync — so a VPS CLI run with only
 * WOLF_DEN set finds it). Otherwise resolves from the pack config and the
 * wolf's wolf.yaml. `fromLaunch` is false for that fallback so a pi session
 * can flag it.
 */
export function loadModelTable(opts: LoadModelTableOptions = {}): { table: ModelTable; fromLaunch: boolean } {
  const env = opts.env ?? process.env;
  const file = opts.file ?? env[MODELS_FILE_ENV];
  if (file) return { table: readModelTable(file), fromLaunch: true };

  const wolfHome = env.WOLF_DEN ? path.join(env.WOLF_DEN, "..") : undefined;
  const besideWolf = wolfHome ? path.join(wolfHome, "models.json") : undefined;
  if (besideWolf && fs.existsSync(besideWolf)) return { table: readModelTable(besideWolf), fromLaunch: true };

  const wolfYaml = opts.wolfYaml ?? (wolfHome ? path.join(wolfHome, "wolf.yaml") : undefined);
  const table = resolveModelTable({
    pack: readPackModels(opts.packConfigFile ?? packConfigPath()),
    wolf: wolfYaml ? readWolfModels(wolfYaml) : undefined,
    location: opts.location ?? "local",
  });
  return { table, fromLaunch: false };
}
