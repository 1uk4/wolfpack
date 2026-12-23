// The browser entry (`@wolfpack/client/browser`, F16-2). Imports no node built-in and no Node global; a test walks its import graph.
// Pairing: POST /v1/pair (public, hubPair) with the single-use code from `hubd pair --kind browser` (or the hub's /pair page); the answer's
// `token` is stored in a TokenStore. Every request then carries it. A 401 from the hub (including the reconnect of an event stream the hub
// closed because the token was revoked: the hub destroys the stream, it sends no frame) drops the token and fires the re-pair listeners.
import { PairResponseSchema } from "@wolfpack/protocol";
import { createV1Client, type V1Api } from "./routes/client.js";
import { V1ClientError } from "./transport/errors.js";
import { createPrefs, type Prefs, type PrefsCache } from "./prefs.js";
import { buildHeaders, resolveClientId } from "./transport/headers.js";

/** Where the device token lives. Synchronous so a request can read it at send time. */
export interface TokenStore {
  get(): string | undefined;
  set(token: string): void;
  /** The hub-signed `wpt1.` token from pairing, used on the desktop direct path (decision 0034). Optional: a store without it never goes direct. */
  getSigned?(): string | undefined;
  setSigned?(token: string): void;
  /** Clears both tokens. */
  clear(): void;
  /** Clears only the signed token (a direct-mode 401 must not wipe the valid hub token). Optional: without it a direct 401 clears nothing. */
  clearSigned?(): void;
}

export const TOKEN_STORAGE_KEY = "wolfpack.hub-token";

export function memoryTokenStore(initial?: string): TokenStore {
  let t = initial;
  let signed: string | undefined;
  return {
    get: () => t,
    set: (v) => {
      t = v;
    },
    getSigned: () => signed,
    setSigned: (v) => {
      signed = v;
    },
    clear: () => {
      t = undefined;
      signed = undefined;
    },
    clearSigned: () => {
      signed = undefined;
    },
  };
}

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

/** A TokenStore over a `localStorage`-shaped object. A storage that throws (private mode, quota) behaves as empty. */
export function storageTokenStore(storage: StorageLike, key = TOKEN_STORAGE_KEY): TokenStore {
  return {
    get: () => {
      try {
        return storage.getItem(key) ?? undefined;
      } catch {
        return undefined;
      }
    },
    set: (v) => {
      try {
        storage.setItem(key, v);
      } catch {
        /* keep going without persistence */
      }
    },
    getSigned: () => {
      try {
        return storage.getItem(`${key}.signed`) ?? undefined;
      } catch {
        return undefined;
      }
    },
    setSigned: (v) => {
      try {
        storage.setItem(`${key}.signed`, v);
      } catch {
        /* keep going without persistence */
      }
    },
    clear: () => {
      try {
        storage.removeItem(key);
        storage.removeItem(`${key}.signed`);
      } catch {
        /* nothing to clear */
      }
    },
    clearSigned: () => {
      try {
        storage.removeItem(`${key}.signed`);
      } catch {
        /* nothing to clear */
      }
    },
  };
}

/** The default store: `localStorage` when the page has one, otherwise memory. */
export function defaultTokenStore(): TokenStore {
  const ls = (globalThis as { localStorage?: StorageLike }).localStorage;
  if (ls) {
    try {
      ls.getItem(TOKEN_STORAGE_KEY);
      return storageTokenStore(ls);
    } catch {
      /* blocked: fall through */
    }
  }
  return memoryTokenStore();
}

export interface BrowserClientOptions {
  /** The hub's origin (a path prefix is allowed). Default: same origin (relative URLs), which is how the hub-served console runs. */
  baseUrl?: string;
  /**
   * The console's detected mode (its `detectMode` result). On `direct` the client talks to `mode.baseUrl` (`<workerd origin>/direct`) and
   * sends the hub-signed token instead of the hub token; with no signed token it sends none (workerd answers 401, which asks for a re-pair).
   * On `hub`, or when absent, `baseUrl` and the hub token apply.
   */
  mode?: { mode: "hub" | "direct"; baseUrl: string };
  store?: TokenStore;
  /** Device cache for prefs reads (default: localStorage when present, memory otherwise). */
  prefsCache?: PrefsCache;
  /** `name/semver`, like `V1ClientOptions.client`. */
  client?: string;
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
  streamRetryBaseMs?: number;
}

export interface BrowserClient {
  /** The typed `/v1` client; reads the token from the store on every request. */
  api: V1Api;
  /** Exchanges a pairing code for a browser token and stores it. Throws V1ClientError (`unauthenticated` for a bad or used code). */
  pair(code: string, label: string): Promise<{ tokenId: string }>;
  /** Hub prefs with a device cache: offline reads return the cached copy, offline writes are refused. */
  prefs: Prefs;
  /** True when a token is stored. */
  isPaired(): boolean;
  /** Forgets the token without signalling re-pair (sign out). */
  signOut(): void;
  /** Subscribes to "re-pair needed" (a hub 401 dropped the token). Returns the unsubscribe. */
  onRepair(listener: () => void): () => void;
  /** Subscribes to "re-pair for offline use": workerd answered 401 in direct mode, so the signed token was dropped. The hub token is still valid. */
  onOfflineRepair(listener: () => void): () => void;
}

export function createBrowserClient(opts: BrowserClientOptions = {}): BrowserClient {
  const store = opts.store ?? defaultTokenStore();
  const direct = opts.mode?.mode === "direct";
  const base = (direct ? opts.mode!.baseUrl : (opts.baseUrl ?? "")).replace(/\/+$/, "");
  // Pairing always goes to the hub, never to workerd.
  const hubBase = (opts.baseUrl ?? "").replace(/\/+$/, "");
  const bearer = (): string | undefined => (direct ? store.getSigned?.() : store.get());
  const rawFetch: typeof fetch = opts.fetch ?? ((...a) => fetch(...a));
  const clientId = resolveClientId(opts.client);
  const listeners = new Set<() => void>();
  const offlineListeners = new Set<() => void>();
  const notify = (set: Set<() => void>) => {
    for (const l of [...set]) {
      try {
        l();
      } catch {
        /* a listener must not break the request */
      }
    }
  };
  const repair = () => {
    if (direct) {
      store.clearSigned?.();
      notify(offlineListeners);
      return;
    }
    store.clear();
    notify(listeners);
  };
  const authedFetch: typeof fetch = async (input, init) => {
    const token = bearer();
    const headers = new Headers(init?.headers);
    if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
    const res = await rawFetch(input, { ...init, headers });
    // Only a 401 of a request that carried the stored token drops it: a stale answer must not drop a token a re-pair just stored.
    if (res.status === 401 && token !== undefined && bearer() === token) repair();
    return res;
  };
  const api = createV1Client({
    baseUrl: base,
    fetch: authedFetch,
    ...(opts.client !== undefined ? { client: opts.client } : {}),
    ...(opts.requestTimeoutMs !== undefined ? { requestTimeoutMs: opts.requestTimeoutMs } : {}),
    ...(opts.streamRetryBaseMs !== undefined ? { streamRetryBaseMs: opts.streamRetryBaseMs } : {}),
  });
  return {
    api,
    prefs: createPrefs(api, opts.prefsCache),
    async pair(code, label) {
      const res = await rawFetch(`${hubBase}/v1/pair`, {
        method: "POST",
        headers: buildHeaders(undefined, clientId, { "Content-Type": "application/json" }),
        body: JSON.stringify({ code, label, kind: "browser" }),
      });
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        data = undefined;
      }
      if (!res.ok) {
        const e = (data as { error?: { message?: string } } | undefined)?.error;
        throw new V1ClientError(
          res.status === 401 ? "unauthenticated" : "server_error",
          e?.message ?? `pairing failed (${res.status})`,
          undefined,
          undefined,
          res.status,
        );
      }
      const parsed = PairResponseSchema.safeParse(data);
      if (!parsed.success) throw new V1ClientError("bad_response", "pair answer does not match the route schema", undefined, undefined, res.status);
      store.set(parsed.data.token);
      if (parsed.data.signedToken) store.setSigned?.(parsed.data.signedToken);
      return { tokenId: parsed.data.tokenId };
    },
    isPaired: () => store.get() !== undefined,
    signOut: () => store.clear(),
    onRepair(l) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    onOfflineRepair(l) {
      offlineListeners.add(l);
      return () => {
        offlineListeners.delete(l);
      };
    },
  };
}

export { V1ClientError } from "./transport/errors.js";
export { isHubUnreachable, MAX_PREF_BYTES, PrefTooLargeError, PrefsOfflineError, memoryPrefsCache, storagePrefsCache, defaultPrefsCache } from "./prefs.js";
export type { Prefs, PrefsCache, PrefRead, CachedPref } from "./prefs.js";

// Browser-safe runtime helpers (health, updates, providers, seal): the console reaches them only through this entry.
export * from "./runtime/index.js";
