import { GatewayError } from "../errors.js";
import type { Network } from "../network.js";
import type { LockedSignIn, StoredSignIn, TokenStore } from "../stores.js";
import { refreshTokensOn } from "./tokens.js";
import type { OAuthSession, TokenSet } from "./types.js";

/** A store must wait for its lock longer than this. */
const RENEWAL_TIMEOUT_MS = 30_000;
const MARGIN_MS = 60_000;

export interface TokenKeeper {
  /** `rejected` is a token the service answered 401 to. `signal` ends this caller's wait, not the renewal. */
  accessToken(connectionId: string, options?: { rejected?: string | undefined; signal?: AbortSignal | undefined }): Promise<string>;
  keep(connectionId: string, session: OAuthSession, tokens: TokenSet): Promise<void>;
  /** Returns what was deleted, for revoking. */
  forget(connectionId: string): Promise<StoredSignIn | undefined>;
  stop(): Promise<void>;
  renewing(): boolean;
}

const signInAgain = () => new GatewayError("needs_sign_in", "this service needs a new sign-in");

const needsSignIn = (error: unknown) => error instanceof GatewayError && error.kind === "needs_sign_in";

const expired = ({ expiresAtMs }: TokenSet) => expiresAtMs !== undefined && expiresAtMs <= Date.now();

function due({ tokens: { expiresAtMs }, savedAtMs }: StoredSignIn): boolean {
  if (expiresAtMs === undefined) return false;
  return expiresAtMs - Date.now() <= Math.min(MARGIN_MS, (expiresAtMs - savedAtMs) / 4);
}

function live(signIn: StoredSignIn | undefined): StoredSignIn {
  if (!signIn || signIn.needsSignIn) throw signInAgain();
  return signIn;
}

type Spend = <T>(run: () => Promise<T>) => Promise<T>;

async function renew(network: Network, entry: LockedSignIn, rejected: string | undefined, spend: Spend): Promise<string> {
  const signIn = live(await entry.read());
  const { session, tokens } = signIn;
  const refused = tokens.accessToken === rejected;
  if (!refused && !due(signIn)) return tokens.accessToken;
  const dead = () => entry.write({ ...signIn, needsSignIn: true }).catch(() => {});
  if (tokens.refreshToken === undefined) {
    if (!refused && !expired(tokens)) return tokens.accessToken;
    await dead();
    throw signInAgain();
  }
  // A store that cannot save must fail before the refresh token is spent.
  await entry.write(signIn);
  const { refreshToken } = tokens;
  return spend(async () => {
    let renewed: TokenSet;
    try {
      renewed = await refreshTokensOn(network, session, refreshToken, { timeoutMs: RENEWAL_TIMEOUT_MS });
    } catch (error) {
      if (needsSignIn(error)) await dead();
      throw error;
    }
    const scopes = renewed.scopes ?? tokens.scopes;
    await entry.write({ session, tokens: { ...renewed, ...(scopes ? { scopes } : {}) }, savedAtMs: Date.now() }).catch(() => {
      throw new GatewayError("server_error", "the renewed sign-in could not be saved", true);
    });
    return renewed.accessToken;
  });
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new GatewayError("aborted", "the wait for a sign-in was stopped"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function tokenKeeperOn(network: Network, store: TokenStore): TokenKeeper {
  const renewals = new Map<string, Promise<string>>();
  const sent = new Set<Promise<unknown>>();
  const saving = new Set<Promise<unknown>>();
  let stopping = false;

  function track<T>(set: Set<Promise<unknown>>, promise: Promise<T>): Promise<T> {
    set.add(promise);
    const done = () => void set.delete(promise);
    promise.then(done, done);
    return promise;
  }

  const spend: Spend = (run) => (stopping ? Promise.reject(new GatewayError("aborted", "no sign-in is renewed while stopping")) : track(sent, run()));

  function shared(connectionId: string, rejected: string | undefined, again = false): Promise<string> {
    const running = renewals.get(connectionId);
    // A renewal already running may answer with the very token this caller saw rejected.
    if (running)
      return running.then(
        (token) => (token === rejected ? shared(connectionId, rejected, again) : token),
        (error: unknown) => {
          if (again || rejected === undefined || needsSignIn(error)) throw error;
          return shared(connectionId, rejected, true);
        },
      );
    const renewal = store
      .locked(connectionId, (entry) => renew(network, entry, rejected, spend))
      .finally(() => {
        if (renewals.get(connectionId) === renewal) renewals.delete(connectionId);
      });
    renewals.set(connectionId, renewal);
    return renewal;
  }

  /** Changes made here end the sharing of a renewal that began before them. */
  function change<T>(connectionId: string, run: (entry: LockedSignIn) => Promise<T>): Promise<T> {
    renewals.delete(connectionId);
    return store.locked(connectionId, run);
  }

  return {
    async accessToken(connectionId, { rejected, signal } = {}) {
      const signIn = live(await store.read(connectionId));
      if (signIn.tokens.accessToken !== rejected && !due(signIn)) return signIn.tokens.accessToken;
      try {
        return await waitFor(shared(connectionId, rejected), signal);
      } catch (error) {
        // An early renewal that fails, or cannot get the lock, leaves the current token usable.
        if (signal?.aborted || needsSignIn(error) || signIn.tokens.accessToken === rejected || expired(signIn.tokens)) throw error;
        return signIn.tokens.accessToken;
      }
    },
    keep: (connectionId, session, tokens) =>
      track(
        saving,
        change(connectionId, (entry) => entry.write({ session, tokens, savedAtMs: Date.now() })),
      ),
    renewing: () => sent.size > 0,
    async stop() {
      stopping = true;
      while (sent.size + saving.size > 0) await Promise.allSettled([...sent, ...saving]);
    },
    forget: (connectionId) =>
      change(connectionId, async (entry) => {
        // An unreadable record is deleted all the same.
        const signIn = await entry.read().catch(() => undefined);
        await entry.delete();
        return signIn;
      }),
  };
}
