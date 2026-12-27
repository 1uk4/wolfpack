import { WATCH_TTL_MS } from "@wolfpack/protocol";

/** Console watch leases (work-wolfpack-rCsWNLl): memory-only. `onActive(true)` fires on the first live lease, `onActive(false)` when the last one expires or is released. */
export interface WatchLeases {
  /** Renew (or take) the lease for `key`. False when the table is full and `key` is new. */
  renew(key: string): boolean;
  release(key: string): void;
  /** Drop expired leases; called from the presence sweep timer. */
  sweep(): void;
  active(): boolean;
}

export const WATCH_LEASE_MAX = 64;
/** Keys are `<token>:<watch id>`: one token may hold at most this many, so it cannot use up the global table. */
export const WATCH_LEASE_PER_TOKEN_MAX = 8;
const tokenOf = (key: string) => key.slice(0, key.lastIndexOf(":") + 1);

export function createWatchLeases(opts: { now: () => number; ttlMs?: number; onActive: (on: boolean) => void }): WatchLeases {
  const ttl = opts.ttlMs ?? WATCH_TTL_MS;
  const leases = new Map<string, number>();
  const drop = (key: string) => {
    if (leases.delete(key) && leases.size === 0) opts.onActive(false);
  };
  return {
    renew(key) {
      if (!leases.has(key)) {
        if (leases.size >= WATCH_LEASE_MAX) return false;
        const t = tokenOf(key);
        let n = 0;
        for (const k of leases.keys()) if (tokenOf(k) === t) n++;
        if (n >= WATCH_LEASE_PER_TOKEN_MAX) return false;
      }
      const was = leases.size > 0;
      leases.set(key, opts.now() + ttl);
      if (!was) opts.onActive(true);
      return true;
    },
    release: drop,
    sweep() {
      const t = opts.now();
      for (const [k, exp] of leases) if (exp <= t) drop(k);
    },
    active: () => leases.size > 0,
  };
}
