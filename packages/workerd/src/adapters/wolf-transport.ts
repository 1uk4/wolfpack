import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { WolfConfig } from "@wolfpack/engine";
import { pluginsDir } from "@wolfpack/engine/plugins";

export type WolfTransport = "api" | "plugin";

/** Provider ids of the enabled plug-ins whose manifest declares `"ownCredentials": true` (the plug-in brings its own credentials). */
function ownCredentialProviders(plugins: readonly string[], env: NodeJS.ProcessEnv): Set<string> {
  const out = new Set<string>();
  for (const id of plugins) {
    try {
      const m = JSON.parse(readFileSync(join(pluginsDir(env), id, "package.json"), "utf8")).wolfpack;
      if (m?.ownCredentials === true && Array.isArray(m.providers)) for (const p of m.providers) if (typeof p === "string") out.add(p);
    } catch {
      // An unreadable manifest contributes nothing, so its wolf falls back to the Pack key: say so, once per plug-in dir.
      const dir = join(pluginsDir(env), id);
      if (!warned.has(dir)) {
        warned.add(dir);
        console.warn(`plug-in ${dir}: manifest unreadable; its providers are not treated as bringing their own credentials`);
      }
    }
  }
  return out;
}

const warned = new Set<string>();

/** Forget which warnings were already printed (tests). */
export function resetWolfTransportWarnings(): void {
  warned.clear();
}

/**
 * A wolf's transport. The product is API-key first: a wolf is "plugin" (no Pack key) only when every tier of its models.json runs on a
 * provider of an enabled plug-in that declares `ownCredentials`. Anything else (no models.json, no transport, a legacy "subscription",
 * mixed or built-in tiers) is "api" and gets the key. A stored transport of plugin/subscription over built-in tiers is warned about once.
 */
export function wolfTransport(config: Pick<WolfConfig, "file"> & { plugins?: readonly string[] }, env: NodeJS.ProcessEnv = process.env): WolfTransport {
  let stored: string | undefined;
  try {
    const j = JSON.parse(readFileSync(join(dirname(config.file), "models.json"), "utf8")) as {
      transport?: unknown;
      tiers?: Record<string, { piProvider?: unknown } | undefined>;
    };
    const own = ownCredentialProviders(config.plugins ?? [], env);
    const used = Object.values(j.tiers ?? {}).map((x) => x?.piProvider);
    if (own.size > 0 && used.length > 0 && used.every((p) => typeof p === "string" && own.has(p))) return "plugin";
    stored = typeof j.transport === "string" ? j.transport.trim() : undefined;
  } catch {
    stored = undefined;
  }
  stored ||= env.WOLF_TRANSPORT?.trim() || undefined; // only feeds the warning below; it never makes a wolf plugin
  if ((stored === "plugin" || stored === "subscription") && !warned.has(config.file)) {
    warned.add(config.file);
    console.warn(`wolf ${config.file}: transport "${stored}" but no tier runs on a plug-in that brings its own credentials; using the API key`);
  }
  return "api";
}

/** Names of the wolves that run on an API key: the only ones that receive or are restarted for the Anthropic key. */
export function apiWolfNames(
  configs: (Pick<WolfConfig, "file" | "identity"> & { plugins?: readonly string[] })[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return configs.filter((c) => wolfTransport(c, env) === "api").map((c) => c.identity.name);
}
