// A cached speech-to-text token, so a dictation start does not wait on a mint. Pure given its mint function and clock.

/**
 * A token is reused for 90 s before it is minted again. The hub reuses a minted token for up to 150 s (TOKEN_REUSE_MS in
 * packages/hubd/src/adapters/stt.ts) and the Deepgram token lives 300 s, so the worst case age is 240 s, under the lifetime.
 */
export const WARM_TOKEN_TTL_MS = 90_000;

export type MintResult = { state: "ok"; token: string } | { state: "not_configured" };

export interface WarmMinter {
  /** The cached token, or one in-flight mint. A failed mint rejects and leaves nothing cached. */
  mint(): Promise<MintResult>;
  /** Mints in the background for the next run. Never throws. */
  refresh(): void;
}

const isNotConfigured = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { code?: unknown }).code === "not_configured";

export function createWarmMinter(mint: () => Promise<string>, now: () => number = Date.now, ttlMs: number = WARM_TOKEN_TTL_MS): WarmMinter {
  let cached: { promise: Promise<MintResult>; at: number } | null = null;
  // Set by a not_configured answer: background refreshes stop until a mint is asked for (or the page reloads).
  let unconfigured = false;
  const start = (): Promise<MintResult> => {
    const entry = {
      at: now(),
      promise: mint().then(
        (token): MintResult => ({ state: "ok", token }),
        (e: unknown): MintResult => {
          if (cached === entry) cached = null;
          if (isNotConfigured(e)) {
            unconfigured = true;
            return { state: "not_configured" };
          }
          throw e;
        },
      ),
    };
    cached = entry;
    // A missing key is not worth keeping: the owner may add one next.
    void entry.promise.then(
      (r) => {
        if (r.state === "not_configured" && cached === entry) cached = null;
      },
      () => {},
    );
    return entry.promise;
  };
  return {
    mint: () => {
      unconfigured = false;
      return cached && now() - cached.at <= ttlMs ? cached.promise : start();
    },
    refresh: () => {
      if (unconfigured || (cached && now() - cached.at <= ttlMs)) return;
      start().catch(() => {});
    },
  };
}
