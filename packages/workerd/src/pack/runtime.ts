/**
 * The pack runtime of one workerd: syncs the pack on a timer (conditional, see sync.ts), holds the current pack, and reads local.yaml
 * fresh each time it is needed. `onChange` fires only when the revision changed (never for an unchanged or offline sync).
 */
import type { InventoryEntry, LocalFile, PackFile } from "@wolfpack/protocol";
import { reconcileKeys } from "./keys.js";
import { localFile } from "./generate.js";
import { readLocal, type LocalState } from "./local.js";
import { createPackSync, type PackSync } from "./sync.js";

export interface PackRuntimeOptions {
  hubUrl: string;
  token: string;
  /** workerd's state dir: holds local.yaml and the pack cache. */
  stateDir: string;
  /** Default 60 s. */
  intervalMs?: number;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** A new pack revision arrived. */
  onChange?: (pack: PackFile) => void | Promise<void>;
}

export interface PackRuntime {
  start(): void;
  stop(): void;
  /** One sync now; resolves after `onChange` ran. */
  syncNow(): Promise<void>;
  pack(): PackFile | undefined;
  /** local.yaml, read fresh; undefined when absent or unreadable (logged once per failure). */
  local(): LocalState | undefined;
  /** The key presence for the workerd entry, local.yaml winning over pack.yaml `keys` (keys.ts). */
  keys(presence: InventoryEntry["keys"]): InventoryEntry["keys"];
}

export function createPackRuntime(o: PackRuntimeOptions): PackRuntime {
  const sync: PackSync = createPackSync({ hubUrl: o.hubUrl, token: o.token, cacheFile: `${o.stateDir}/pack-cache.json`, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.log ? { log: o.log } : {}) });
  let pack = sync.cached();
  let timer: NodeJS.Timeout | undefined;
  let busy: Promise<void> | undefined;
  let lastLocalError = "";
  const local = (): LocalState | undefined => {
    try {
      return readLocal(localFile(o.stateDir));
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (m !== lastLocalError) o.log?.(`[workerd] ${m}`);
      lastLocalError = m;
      return undefined;
    }
  };
  const syncNow = (): Promise<void> =>
    (busy ??= (async () => {
      try {
        const r = await sync.sync();
        if (r.pack) pack = r.pack;
        if (r.status === "changed" && r.pack) await o.onChange?.(r.pack);
      } catch (e) {
        o.log?.(`[workerd] pack change failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        busy = undefined;
      }
    })());
  return {
    start() {
      void syncNow();
      timer = setInterval(() => void syncNow(), o.intervalMs ?? 60_000);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
    },
    syncNow,
    pack: () => pack,
    local,
    keys: (presence) => reconcileKeys(presence, pack, local()?.local as LocalFile | undefined),
  };
}
