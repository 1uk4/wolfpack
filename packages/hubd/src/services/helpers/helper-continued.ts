import { randomUUID } from "node:crypto";
import { addWish, markUnknown, sendAgain, type Accepted } from "./helper-changes.js";
import type { HelperRecord } from "./helper-store.js";

// The same helper enrolled again keeps its record; what has no answer is numbered before the new version line, in order.
export function continued(old: HelperRecord, next: HelperRecord): HelperRecord {
  const { flight, versionBack: _v, statusBehind: _b, status: _s, keyChanged: _k, unheard: _u, version, ...kept } = structuredClone(old);
  const { helperId, hostId, publicKey, fingerprint, tokenHash, hubKey, wolves, enrolledAt, keyChanged } = next;
  const again = flight?.narrow && flight.change.kind === "rules" ? sendAgain(kept as HelperRecord, flight) : undefined;
  if (flight) markUnknown(kept as HelperRecord, flight);
  const users = new Set(wolves.map((w) => w.user));
  const mine = (e: { user: string }) => users.has(e.user);
  const line = Math.max(version, ...[...kept.waiting, ...kept.unknown].map((e) => e.version));
  const marks = (list: Accepted[]) =>
    list.map((e) => ({ ...e, ...(e.change.kind === "blocks" ? { user: wolves[0]!.user } : {}), version: e.version - line - 1 })).filter(mine);
  const held = kept.held.filter(mine).map(({ newKey: _n, refused: _r, retryAt: _a, ...h }) => h);
  const result: HelperRecord = {
    ...kept,
    ...{ helperId, hostId, publicKey, fingerprint, tokenHash, hubKey, wolves, enrolledAt },
    ...(keyChanged ? { keyChanged } : {}),
    version: 0,
    wishes: [...(again ? [again] : []), ...kept.wishes.filter((w) => w.narrow)].filter(mine).map((w) => ({ ...w, changeId: `ch-${randomUUID()}` })),
    waiting: marks(kept.waiting),
    unknown: marks(kept.unknown),
    held,
    ...(kept.refusedOff ? { refusedOff: kept.refusedOff.filter(mine) } : {}),
    adopted: held.filter((h) => !h.gone).map(({ user, service }) => ({ user, service })),
    formerly: [...new Set([...(kept.formerly ?? []), old.helperId, ...(next.formerly ?? [])])],
  };
  for (const wish of next.wishes) addWish(result, wish);
  return result;
}
