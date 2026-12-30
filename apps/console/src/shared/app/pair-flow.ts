// Pair flow logic (F16-7), kept pure: where an unpaired browser goes, what the code field starts with, what a failure says.
import { DESIGN_CATALOGUE_ENABLED, DESIGN_PATH } from "../design/enabled";
import { PAIR_PATH } from "../shell/hash-router";

/** The hash path to move to, or null to stay. Unpaired: everything goes to the pair page. Paired: the pair page goes home. */
export function routeGate(s: {
  paired: boolean;
  path: string;
  /** A refused signed token: stay on the pair page to pair again for offline use. */ offlineRepair?: boolean;
  /** A pairing link whose code has not been tried yet: stay on the pair page so the code is not lost, even when a token is stored. */ linkPending?: boolean;
}): string | null {
  if (!s.paired) return s.path === PAIR_PATH || (DESIGN_CATALOGUE_ENABLED && s.path === DESIGN_PATH) ? null : PAIR_PATH;
  return s.path === PAIR_PATH && !s.offlineRepair && !s.linkPending ? "/" : null;
}

/** The pairing link the page was opened with: read once when the app starts, before the router or a 401 repair can rewrite the URL, and kept across the pair page remounting. `tried` is set when the one automatic attempt starts. */
export interface PairLink {
  code: string;
  tried: boolean;
  /** The attempt has finished, or there was no code to try. */ settled: boolean;
}
export function readPairLink(search: string, hash: string): PairLink {
  const code = pairPrefill(search, hash);
  return { code, tried: false, settled: code === "" };
}

/** A pairing code from `?code=` or `?token=` in the page query or in the hash query ("#/pair?code=..."). */
export function pairPrefill(search: string, hash: string): string {
  const cut = hash.indexOf("?");
  const queries = [new URLSearchParams(search), new URLSearchParams(cut < 0 ? "" : hash.slice(cut + 1))];
  for (const q of queries) {
    const v = q.get("code") ?? q.get("token");
    if (v) return v;
  }
  return "";
}

const CODE_SHAPE = /^[A-Za-z0-9_-]{16}$/;

export type AutoPairResult = { status: "skipped" } | { status: "paired" } | { status: "failed"; error: string };

/** Pair once with a prefilled code from the link. Malformed codes are skipped (the person submits by hand); failures never retry and never touch a stored token. Once an attempt has run the code leaves the URL on every outcome: it is single-use, so a reload must not show or retry a spent code. On success the token must read back as stored (`isPaired`); a browser that could not save it reports a failure, not a pairing that vanishes on reload. */
export async function autoPair(
  code: string,
  deps: { pair: (code: string) => Promise<void>; isPaired: () => boolean; replaceUrl: () => void },
): Promise<AutoPairResult> {
  const c = code.trim();
  if (!CODE_SHAPE.test(c)) return { status: "skipped" };
  try {
    await deps.pair(c);
  } catch (e) {
    deps.replaceUrl();
    return { status: "failed", error: pairErrorMessage(e) };
  }
  deps.replaceUrl();
  if (!deps.isPaired()) return { status: "failed", error: unsavedMessage() };
  return { status: "paired" };
}

export function pairErrorMessage(e: unknown): string {
  const status = (e as { status?: unknown } | null)?.status;
  if (status === 401) return "That code was not accepted. It may have been used already or expired; ask for a new one.";
  if (typeof status === "number") return `The hub refused the request (${status}). Try again in a moment.`;
  return "Could not reach the hub. Check your connection and try again.";
}

export function unsavedMessage(): string {
  return "Paired, but this browser could not save the sign-in (storage is blocked or full). Free some space or leave private mode, then pair again with a new code.";
}

export function offlineRepairMessage(): string {
  return "Offline use needs a new pairing: this browser is still signed in to the hub, but the desktop app refused its offline token. Pair again with a new code.";
}

export function repairMessage(): string {
  return "This browser is no longer signed in (the hub rejected its token). Pair again with a new code.";
}
