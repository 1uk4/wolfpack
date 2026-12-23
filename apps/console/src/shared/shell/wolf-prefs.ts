// Pin / hide of wolves in the sessions sidebar (the Den). The value lives in the hub pref `console.sidebar` under `wolfPrefs`, read and
// written by frame-data; this file is the pure part. A wolf is in one place: hiding a pinned wolf unpins it, pinning a hidden one shows it.
export type WolfPrefs = { pinned: string[]; hidden: string[] };

export const NO_WOLF_PREFS: WolfPrefs = { pinned: [], hidden: [] };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The stored pref value (junk or nothing included) as prefs: anything unreadable reads as nothing pinned or hidden. */
export function wolfPrefsOf(stored: unknown): WolfPrefs {
  const w = typeof stored === "object" && stored !== null ? (stored as { wolfPrefs?: { pinned?: unknown; hidden?: unknown } }).wolfPrefs : undefined;
  return { pinned: strings(w?.pinned), hidden: strings(w?.hidden) };
}

/** Where the old console kept the same choice, per browser. */
export const OLD_PINS_KEY = "wolfpack:sidebar-wolf-prefs";

/** The old browser-only pins and hidden wolves (the stored text), or null when there is nothing worth moving. Junk reads as nothing. */
export function oldPinsOf(raw: string | null): WolfPrefs | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as { pinned?: unknown; hidden?: unknown };
    const pinned = strings(j.pinned);
    const p = { pinned, hidden: strings(j.hidden).filter((w) => !pinned.includes(w)) };
    return p.pinned.length + p.hidden.length > 0 ? p : null;
  } catch {
    return null;
  }
}

/** True when the hub pref already holds a `wolfPrefs` value (even an empty one): the owner has chosen there, so old browser pins are not moved over it. */
export function hasWolfPrefs(stored: unknown): boolean {
  return (
    typeof stored === "object" &&
    stored !== null &&
    typeof (stored as { wolfPrefs?: unknown }).wolfPrefs === "object" &&
    (stored as { wolfPrefs?: unknown }).wolfPrefs !== null
  );
}

export function togglePinned(p: WolfPrefs, wolf: string): WolfPrefs {
  return { pinned: p.pinned.includes(wolf) ? p.pinned.filter((w) => w !== wolf) : [...p.pinned, wolf], hidden: p.hidden.filter((w) => w !== wolf) };
}

export function toggleHidden(p: WolfPrefs, wolf: string): WolfPrefs {
  return { pinned: p.pinned.filter((w) => w !== wolf), hidden: p.hidden.includes(wolf) ? p.hidden.filter((w) => w !== wolf) : [...p.hidden, wolf] };
}

/** Into the Den (idempotent). */
export function hideWolf(p: WolfPrefs, wolf: string): WolfPrefs {
  return p.hidden.includes(wolf) ? p : toggleHidden(p, wolf);
}

/** Out of the Den (idempotent). */
export function showWolf(p: WolfPrefs, wolf: string): WolfPrefs {
  return p.hidden.includes(wolf) ? toggleHidden(p, wolf) : p;
}

/** Pinned (in pin order), hidden, and the rest (original order). */
export function partitionWolves<G extends { wolf: string }>(groups: readonly G[], prefs: WolfPrefs): { pinned: G[]; main: G[]; hidden: G[] } {
  return {
    pinned: prefs.pinned.flatMap((w) => groups.filter((g) => g.wolf === w)),
    hidden: groups.filter((g) => prefs.hidden.includes(g.wolf)),
    main: groups.filter((g) => !prefs.pinned.includes(g.wolf) && !prefs.hidden.includes(g.wolf)),
  };
}
