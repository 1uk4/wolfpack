import { HubError } from "../errors.js";

export const PAIR_FAILS_PER_MIN = 10;
const DEVICE_MUTATIONS_PER_MIN = 10;
const PAIR_LIMITER_MAX_KEYS = 10_000;

/**
 * The pairing-failure limiter and the device-mutation limiter, in memory.
 * Failed-redeem limiter, keyed by the socket peer address (behind a reverse proxy every client shares the proxy's
 * address; X-Forwarded-For is NOT trusted because anyone could forge it). Only failures are stored; empty entries are deleted,
 * a sweep runs every minute (`stop()` ends it, from `close()`) and the map is capped.
 */
export function createAuthLimits(clock: () => number) {
  const pairFailures = new Map<string, number[]>();
  const pairFailureCount = (addr: string, t: number): number => {
    const cur = (pairFailures.get(addr) ?? []).filter((x) => t - x < 60_000);
    if (cur.length === 0) pairFailures.delete(addr);
    else pairFailures.set(addr, cur);
    return cur.length;
  };
  const recordPairFailure = (addr: string, t: number): void => {
    // Read the CURRENT list now (not a snapshot from before the body was awaited): parallel requests must not lose counts.
    const cur = pairFailures.get(addr) ?? [];
    cur.push(t);
    pairFailures.set(addr, cur);
    if (pairFailures.size > PAIR_LIMITER_MAX_KEYS) pairFailures.delete(pairFailures.keys().next().value as string);
  };
  const sweeper = setInterval(() => {
    const t = clock();
    for (const addr of [...pairFailures.keys()]) pairFailureCount(addr, t);
  }, 60_000);
  sweeper.unref();
  /** Mints and revokes: at most DEVICE_MUTATIONS_PER_MIN a minute per calling token (409 busy, retryable). */
  const deviceMutations = new Map<string, number[]>();
  function deviceMutationLimit(tokenId: string, t: number): void {
    const cur = (deviceMutations.get(tokenId) ?? []).filter((x) => t - x < 60_000);
    if (cur.length >= DEVICE_MUTATIONS_PER_MIN) {
      deviceMutations.set(tokenId, cur);
      throw new HubError("busy", "too many device changes; retry in a minute");
    }
    cur.push(t);
    deviceMutations.set(tokenId, cur);
    if (deviceMutations.size > 1000) deviceMutations.delete(deviceMutations.keys().next().value as string);
  }
  return { pairFailureCount, recordPairFailure, deviceMutationLimit, stop: () => clearInterval(sweeper) };
}
export type AuthLimits = ReturnType<typeof createAuthLimits>;
