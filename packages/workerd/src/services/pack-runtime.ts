/**
 * The pack runtime of one workerd: syncs the pack on a timer (conditional, see sync.ts), holds the current pack, and reads local.yaml
 * fresh each time it is needed. `onChange` fires when the revision changed, and once after start for the pack already held (see the option).
 */
import { readFileSync } from "node:fs";
import type { InventoryEntry, LocalFile, PackFile } from "@wolfpack/protocol";
import { reconcileKeys } from "./pack-keys.js";
import { localFile } from "./pack-generate.js";
import { readLocal, type LocalState } from "./pack-local.js";
import { createPackSync, type PackSync } from "./pack-sync.js";

export interface PackRuntimeOptions {
  hubUrl: string;
  token: string;
  /** workerd's state dir: holds local.yaml and the pack cache. */
  stateDir: string;
  /** Default 60 s. */
  intervalMs?: number;
  /** How often local.yaml is checked for an edit, ms (default 5 s). An edit re-applies the current pack (onChange with prev = the same pack), so files are regenerated and no restart-class key differs. */
  localPollMs?: number;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** A new revision arrived (`prev` = the one before it), or, once after start, the pack already held (`prev` undefined: apply files, restart nothing). Never for an unchanged revision after that. */
  onChange?: (pack: PackFile, prev: PackFile | undefined) => void | Promise<void>;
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
  const sync: PackSync = createPackSync({
    hubUrl: o.hubUrl,
    token: o.token,
    cacheFile: `${o.stateDir}/pack-cache.json`,
    ...(o.fetch ? { fetch: o.fetch } : {}),
    ...(o.log ? { log: o.log } : {}),
  });
  let pack = sync.cached();
  let timer: NodeJS.Timeout | undefined;
  let busy: Promise<void> | undefined;
  let lastLocalError = "";
  let first = true;
  let localTimer: NodeJS.Timeout | undefined;
  let localSeen: string | undefined;
  const localText = (): string => {
    try {
      return readFileSync(localFile(o.stateDir), "utf8");
    } catch {
      return "";
    }
  };
  const checkLocal = (): void => {
    const now = localText();
    if (now === localSeen) return;
    localSeen = now;
    if (pack && !first)
      void (async () => {
        try {
          await o.onChange?.(pack!, pack);
        } catch (e) {
          o.log?.(`[workerd] local.yaml change failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();
  };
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
        const prev = pack;
        const r = await sync.sync();
        if (r.pack) pack = r.pack;
        const wasFirst = first;
        if (r.pack) first = false;
        if (r.pack && r.status === "changed") await o.onChange?.(r.pack, prev);
        else if (r.pack && wasFirst) await o.onChange?.(r.pack, undefined);
      } catch (e) {
        o.log?.(`[workerd] pack change failed: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        busy = undefined;
      }
    })());
  return {
    start() {
      localSeen = localText();
      localTimer = setInterval(checkLocal, o.localPollMs ?? 5_000);
      localTimer.unref();
      void syncNow();
      timer = setInterval(() => void syncNow(), o.intervalMs ?? 60_000);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
      if (localTimer) clearInterval(localTimer);
    },
    syncNow,
    pack: () => pack,
    local,
    keys: (presence) => reconcileKeys(presence, pack, local()?.local as LocalFile | undefined),
  };
}
