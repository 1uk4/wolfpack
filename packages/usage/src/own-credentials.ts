/**
 * Providers that bring their own credentials: those an installed plug-in lists in a manifest with `"ownCredentials": true`
 * (the folder @wolfpack/engine/plugins loads from). Their calls are not paid with a metered key.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getProviders } from "@earendil-works/pi-ai/compat";

// Every ledger row asks, so the manifests are re-read at most this often.
const TTL_MS = 60_000;
let cache: { key: string; at: number; providers: Set<string> } | undefined;

// A built-in id is never a plug-in's: the engine refuses one for a provider it registers itself (plugins/load.ts, anthropic),
// and a folder claiming any other must not turn that provider's metered spend into estimates.
function read(dir: string): Set<string> {
  const builtin = new Set<string>(getProviders());
  const out = new Set<string>();
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(dir);
  } catch {
    /* no plug-ins installed */
  }
  for (const id of ids) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, id, "package.json"), "utf8")).wolfpack;
      if (m?.ownCredentials === true && Array.isArray(m.providers)) for (const p of m.providers) if (typeof p === "string" && !builtin.has(p)) out.add(p);
    } catch {
      /* not a plug-in folder */
    }
  }
  return out;
}

export function hasOwnCredentials(provider: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const key = `${env.WOLFPACK_PLUGINS_DIR}\n${env.WOLFPACK_HOME}\n${env.HOME}`;
  if (cache?.key !== key || Date.now() - cache.at >= TTL_MS) {
    const dir = env.WOLFPACK_PLUGINS_DIR?.trim() || path.join(env.WOLFPACK_HOME?.trim() || path.join(os.homedir(), ".wolfpack"), "plugins");
    cache = { key, at: Date.now(), providers: read(dir) };
  }
  return cache.providers.has(provider);
}
