import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { loadPlugins } from "./load.js";

export {
  loadPlugins,
  loadedPlugins,
  pluginCatalog,
  pluginLabel,
  pluginsDir,
  type LoadedPlugin,
  type PluginModule,
  type PluginContext,
  type LoadPluginsOptions,
} from "./load.js";
export type { PluginKit } from "./kit.js";
export { readPluginLimits, type LimitsProvider } from "./limits.js";
export type { LimitReading } from "@wolfpack/protocol";

/**
 * For a standalone process that calls models (cli, consolidate, kb-curate): load the plug-ins the wolf's wolf.yaml `plugins:` names.
 * The wolf is found as the model table finds it: `file`, else `<WOLF_DEN>/../wolf.yaml`. No wolf.yaml, or no `plugins:`, loads nothing.
 * Call once, before loadModelTable().
 */
export async function loadWolfPlugins(opts: { file?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string[]> {
  const env = opts.env ?? process.env;
  const file = opts.file ?? (env.WOLF_DEN ? join(env.WOLF_DEN, "..", "wolf.yaml") : undefined);
  if (!file || !existsSync(file)) return [];
  let list: unknown;
  try {
    list = (parseYaml(readFileSync(file, "utf8")) as { plugins?: unknown } | null)?.plugins;
  } catch (e) {
    throw new Error(`${file}: cannot parse (${(e as Error).message.split("\n")[0]}).`);
  }
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) throw new Error(`${file}: plugins must be a list of plug-in folder names.`);
  return loadPlugins({ enabled: list as string[], env });
}
