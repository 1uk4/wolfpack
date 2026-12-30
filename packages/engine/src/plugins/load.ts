/**
 * Provider plug-ins (work-wolfpack-66JSDus). A plug-in is a folder `<pluginsDir>/<id>/` whose package.json has a
 * `wolfpack` field (manifest, see providers/README.md). It loads only when wolf.yaml lists it under `plugins:`;
 * a folder alone never runs code. loadPlugins() runs once at startup, before the main model is chosen, and registers
 * its model providers and engine adapters. Any failure of an enabled plug-in throws: there is no silent fallback.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { LimitReadingSchema, PluginCatalogProviderSchema, type LimitReading, type PluginCatalogProvider } from "@wolfpack/protocol";
import "../providers/adapters/index.js"; // built-ins register first, so the collision checks below see them
import { hasAdapter, registerAdapter, registerWarm, unregisterAdapter, unregisterWarm, warmFor, type AdapterFactory } from "../providers/adapters/registry.js";
import { packStateDir } from "@wolfpack/client/node";
import { hasProviderFactory, LOOKUP_MODELS, PROVIDER_FACTORIES, registerProviderFactory, unregisterProviderFactory } from "../providers/index.js";
import { pluginKit, type PluginKit } from "./kit.js";
import { limitsHooks, type LimitsProvider } from "./limits.js";
import type { ProviderContext, ProviderFactory } from "../providers/types.js";

const PLUGIN_API_VERSION = 1;

/** What a plug-in's factories are handed: the environment narrowed to the manifest's `requiredEnv`, plus the usual context. */
export type PluginContext = Omit<ProviderContext, "env"> & { env: Record<string, string>; kit: PluginKit };

/** The default export of a plug-in's entry file. */
export interface PluginModule {
  apiVersion: 1;
  createProvider?(ctx: PluginContext): ReturnType<ProviderFactory>;
  createEngineAdapter?(ctx: { env: Record<string, string>; kit: PluginKit; config: Parameters<AdapterFactory>[0] }): ReturnType<AdapterFactory>;
  /** The provider's model list without starting it (stored refs to it resolve lookup-only). */
  models?(ctx: PluginContext): readonly any[];
  /** Optional: how each provider this plug-in registers is listed in the model picker. Every `provider` must be in the manifest's `providers`. */
  catalog?(ctx: PluginContext): readonly PluginCatalogProvider[];
  /** Optional warm-up (load an SDK, open a connection) a host may call ahead of the first call to any provider this plug-in registers. */
  warm?(ctx: { env: Record<string, string> }): Promise<void>;
  /** Optional: the plan limits of the account this plug-in uses, read by readPluginLimits(). */
  limits?(ctx: { env: Record<string, string> }): Promise<LimitReading[]>;
  limitsProvider?: LimitsProvider;
}

interface Manifest {
  apiVersion?: unknown;
  entry?: unknown;
  label?: unknown;
  requiredEnv?: unknown;
  optionalEnv?: unknown;
  providers?: unknown;
  engineProviders?: unknown;
}

export interface LoadedPlugin {
  id: string;
  /** The manifest `label` (shown to the owner); the plug-in id when it has none. */
  label: string;
  providers: string[];
  engineProviders: string[];
  catalog: PluginCatalogProvider[];
}
// On globalThis like the adapter registry: wolfd's bundles each carry their own copy of this module.
const loaded = ((globalThis as any)[Symbol.for("wolfpack.engine.loadedPluginInfo")] ??= new Map<string, LoadedPlugin>()) as Map<string, LoadedPlugin>;
export const loadedPlugins = (): LoadedPlugin[] => [...loaded.values()];
/** The label of the plug-in that registered `provider` (a pi provider or engine adapter id), or undefined for a built-in. */
export const pluginLabel = (provider: string): string | undefined =>
  loadedPlugins().find((p) => p.providers.includes(provider) || p.engineProviders.includes(provider))?.label;
/** The model-picker listings of every loaded plug-in's `catalog()`. */
export const pluginCatalog = (): PluginCatalogProvider[] => loadedPlugins().flatMap((p) => p.catalog);

const loadedKeys = ((globalThis as any)[Symbol.for("wolfpack.engine.loadedPlugins")] ??= new Set<string>()) as Set<string>;

const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

function stringList(id: string, key: string, v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new Error(`Plug-in ${id}: "${key}" in its wolfpack manifest must be an array of strings.`);
  return v as string[];
}

export function pluginsDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.WOLFPACK_PLUGINS_DIR?.trim() || join(packStateDir(env), "plugins");
}

export interface LoadPluginsOptions {
  /** wolf.yaml `plugins:`. Nothing else is read from disk. */
  enabled: readonly string[];
  dir?: string;
  env?: NodeJS.ProcessEnv;
}

export async function loadPlugins(opts: LoadPluginsOptions): Promise<string[]> {
  const env = opts.env ?? process.env;
  const dir = opts.dir ?? pluginsDir(env);
  for (const id of opts.enabled) {
    // A host (and a test) may reach this twice for one plug-in; it registers once per process.
    const key = join(dir, String(id));
    if (loadedKeys.has(key)) continue;
    await loadOne(id, dir, env);
    loadedKeys.add(key);
  }
  return [...opts.enabled];
}

async function loadOne(id: string, dir: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (typeof id !== "string" || !ID_RE.test(id) || id === "." || id === "..")
    throw new Error(`Plug-in id ${JSON.stringify(id)} is not valid; use lowercase letters, digits, ".", "_" and "-" (no path separators).`);
  const root = join(dir, id);
  const pkgFile = join(root, "package.json");
  if (!existsSync(pkgFile)) throw new Error(`Plug-in ${id} is enabled in wolf.yaml but ${pkgFile} was not found; install it there or remove it from plugins:.`);
  let manifest: Manifest | undefined;
  try {
    manifest = JSON.parse(readFileSync(pkgFile, "utf8")).wolfpack;
  } catch (e) {
    throw new Error(`Plug-in ${id}: cannot read ${pkgFile} (${(e as Error).message}).`);
  }
  if (!manifest || typeof manifest !== "object") throw new Error(`Plug-in ${id}: ${pkgFile} has no "wolfpack" field.`);
  if (manifest.apiVersion !== PLUGIN_API_VERSION)
    throw new Error(`Plug-in ${id} was built for plug-in API ${String(manifest.apiVersion)}; this Wolfpack needs ${PLUGIN_API_VERSION}.`);
  const required = stringList(id, "requiredEnv", manifest.requiredEnv);
  const optional = stringList(id, "optionalEnv", manifest.optionalEnv);
  const providers = stringList(id, "providers", manifest.providers);
  const engineProviders = stringList(id, "engineProviders", manifest.engineProviders);
  if (manifest.label !== undefined && (typeof manifest.label !== "string" || !manifest.label.trim() || manifest.label.length > 64))
    throw new Error(`Plug-in ${id}: "label" in its wolfpack manifest must be a non-empty string of at most 64 characters.`);
  if (manifest.entry !== undefined && typeof manifest.entry !== "string") throw new Error(`Plug-in ${id}: "entry" in its wolfpack manifest must be a string.`);
  const pluginEnv: Record<string, string> = {};
  for (const name of required) {
    const v = env[name];
    if (!v) throw new Error(`Plug-in ${id} needs ${name}; set it and restart.`);
    pluginEnv[name] = v;
  }
  // optionalEnv: copied only when set; never an error when missing.
  for (const name of optional) if (env[name]) pluginEnv[name] = env[name]!;
  for (const p of providers) {
    if (hasProviderFactory(p) || Object.hasOwn(LOOKUP_MODELS, p))
      throw new Error(`Plug-in ${id} declares provider "${p}", which is already registered (a built-in or another plug-in); rename it.`);
  }

  const entryPath = resolve(root, (manifest.entry as string | undefined) ?? "./dist/index.js");
  if (!existsSync(entryPath)) throw new Error(`Plug-in ${id}: entry ${entryPath} was not found; build or reinstall the plug-in.`);
  // Confinement: the real folder and the real entry must both stay inside the plug-ins dir, and the entry inside its folder.
  const dirReal = realpathSync(dir);
  const rootReal = realpathSync(root);
  const entry = realpathSync(entryPath);
  if (!rootReal.startsWith(dirReal + sep)) throw new Error(`Plug-in ${id}: its folder must be inside the plug-ins folder.`);
  if (!entry.startsWith(rootReal + sep)) throw new Error(`Plug-in ${id}: entry must be inside its folder.`);
  let mod: PluginModule;
  try {
    const ns = await import(pathToFileURL(entry).href);
    mod = (ns.default ?? ns) as PluginModule;
  } catch (e) {
    throw new Error(`Plug-in ${id} failed to load (${(e as Error).message}).`);
  }
  if (mod?.apiVersion !== PLUGIN_API_VERSION)
    throw new Error(`Plug-in ${id} was built for plug-in API ${String(mod?.apiVersion)}; this Wolfpack needs ${PLUGIN_API_VERSION}.`);

  if (providers.length && !mod.createProvider) throw new Error(`Plug-in ${id} declares providers but its entry has no createProvider.`);
  if (engineProviders.length && !mod.createEngineAdapter) throw new Error(`Plug-in ${id} declares engineProviders but its entry has no createEngineAdapter.`);
  let catalog: PluginCatalogProvider[] = [];
  if (mod.catalog) {
    const parsed = PluginCatalogProviderSchema.array().safeParse(mod.catalog({ cwd: process.cwd(), env: pluginEnv, kit: pluginKit }));
    if (!parsed.success)
      throw new Error(`Plug-in ${id}: its catalog is not valid (${parsed.error.issues[0]?.path.join(".") || "catalog"}: ${parsed.error.issues[0]?.message}).`);
    for (const c of parsed.data)
      if (!providers.includes(c.provider))
        throw new Error(`Plug-in ${id}: its catalog lists provider "${c.provider}", which its manifest does not declare under providers.`);
    catalog = parsed.data;
  }
  let declared: LimitsProvider | undefined;
  if (mod.limitsProvider !== undefined) {
    const parsed = LimitReadingSchema.pick({ provider: true, providerLabel: true }).safeParse(mod.limitsProvider);
    if (!parsed.success) throw new Error(`Plug-in ${id}: its limitsProvider is not valid (${parsed.error.issues[0]?.path.join(".") || "limitsProvider"}).`);
    declared = parsed.data;
  }
  // Every collision is checked before anything is registered, so a refused plug-in leaves no trace.
  for (const p of engineProviders)
    if (hasAdapter(p)) throw new Error(`Plug-in ${id}: engine adapter "${p}" is already registered; rename the engine provider.`);
  const warmIds = mod.warm ? [...new Set([...providers, ...engineProviders])] : [];
  for (const p of warmIds) if (warmFor(p)) throw new Error(`Plug-in ${id}: a warm-up for "${p}" is already registered; rename the provider.`);
  const withEnv = (ctx: ProviderContext): PluginContext => ({ ...ctx, env: pluginEnv, kit: pluginKit });
  // The engine config carries the API key; only a plug-in that declared ANTHROPIC_API_KEY gets it.
  const adapterConfig = (config: Parameters<AdapterFactory>[0]) => {
    if (required.includes("ANTHROPIC_API_KEY")) return config;
    const { apiKey: _drop, ...rest } = config as typeof config & { apiKey?: string };
    return rest as typeof config;
  };
  const done: Array<() => void> = [];
  try {
    for (const p of providers) {
      registerProviderFactory(p, (ctx) => mod.createProvider!(withEnv(ctx)), mod.models ? (ctx) => mod.models!(withEnv(ctx)) : undefined);
      done.push(() => unregisterProviderFactory(p));
    }
    for (const p of engineProviders) {
      registerAdapter(p, (config) => mod.createEngineAdapter!({ env: pluginEnv, kit: pluginKit, config: adapterConfig(config) }));
      done.push(() => unregisterAdapter(p));
    }
    for (const p of warmIds) {
      registerWarm(p, () => mod.warm!({ env: pluginEnv }));
      done.push(() => unregisterWarm(p));
    }
  } catch (e) {
    for (const undo of done.reverse()) undo();
    throw new Error(`Plug-in ${id}: ${(e as Error).message}`);
  }
  const label = (manifest.label as string | undefined)?.trim() || id;
  loaded.set(id, { id, label, providers, engineProviders, catalog });
  if (mod.limits) limitsHooks.set(id, { id, label, declared, read: () => mod.limits!({ env: { ...pluginEnv } }) });
}
