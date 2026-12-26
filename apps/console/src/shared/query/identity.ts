// Who the device cache belongs to: the hub it talks to and the pairing it was made under. Neither is a secret.
// The pairing id is a random id the console makes when a pairing completes (`renewPairingId`, called by the runtime's `auth.paired()`) and keeps in
// localStorage; the token itself is never used. A new pairing or a repair after a 401 changes it, so the old cache can never be read again.
const KEY = "wolfpack.console.pairing-id";

const store = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};
const fresh = (): string => globalThis.crypto?.randomUUID?.() ?? `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** The id of the current pairing (made on first use when none is stored). */
export function pairingId(): string {
  const s = store();
  const have = s?.getItem(KEY);
  if (have) return have;
  const id = fresh();
  try {
    s?.setItem(KEY, id);
  } catch {
    /* blocked storage: the id lasts for this page only */
  }
  return id;
}

/** A pairing just completed: the cache of any earlier one is no longer readable. */
export function renewPairingId(): string {
  const id = fresh();
  try {
    store()?.setItem(KEY, id);
  } catch {
    /* see above */
  }
  return id;
}

/** What the data layer scopes its cache to. */
export function dataScope(runtime: { mode: { mode: string; baseUrl: string } }): { hubOrigin: string; identity: string } {
  const origin = runtime.mode.baseUrl || (typeof window !== "undefined" ? window.location.origin : "");
  return { hubOrigin: `${runtime.mode.mode}|${origin}`, identity: pairingId() };
}
