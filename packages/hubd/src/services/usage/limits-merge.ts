import type { LimitEntry, LimitReading } from "@wolfpack/protocol";

const STALE_MS = 3 * 60 * 60 * 1000;
/** Older than this, a reading is forgotten: a removed source must not show as unavailable for ever. */
const FORGET_MS = 7 * 24 * 60 * 60 * 1000;

export type LimitKeyOf = (provider: string, account: string | undefined, status: LimitReading["status"]) => string;

export function mergeLimits(readings: readonly LimitReading[], keyOf: LimitKeyOf, now: number): LimitEntry[] {
  const providers = new Map<string, LimitReading[]>();
  const newestFirst = readings.filter((r) => now - Date.parse(r.readAt) <= FORGET_MS).sort((a, b) => Date.parse(b.readAt) - Date.parse(a.readAt));
  for (const r of newestFirst) providers.set(r.provider, [...(providers.get(r.provider) ?? []), r]);
  const out: LimitEntry[] = [];
  for (const [provider, all] of providers) {
    const accounts = new Map<string | undefined, LimitReading[]>();
    for (const r of all) {
      if (r.status !== "ok" || now - Date.parse(r.readAt) > STALE_MS) continue;
      accounts.set(r.account, [...(accounts.get(r.account) ?? []), r]);
    }
    if (!accounts.size) {
      const { providerLabel, readAt } = all[0]!;
      out.push({ key: keyOf(provider, undefined, "unavailable"), provider, providerLabel, plan: null, status: "unavailable", readAt, limits: [] });
      continue;
    }
    for (const [account, group] of accounts) {
      const limits = new Map<string, LimitReading["limits"][number]>();
      for (const r of group) for (const l of r.limits) if (!limits.has(l.id)) limits.set(l.id, l);
      const { providerLabel, plan, readAt } = group[0]!;
      out.push({
        key: keyOf(provider, account, "ok"),
        provider,
        providerLabel,
        plan,
        status: "ok",
        readAt,
        limits: [...limits.values()].map((l) =>
          l.resetsAt !== null && Date.parse(l.resetsAt) <= now
            ? { ...l, usedPercent: null, startsAt: null, resetsAt: null, ...(l.usedPercent === null ? {} : { justReset: true, resetAt: l.resetsAt }) }
            : l,
        ),
      });
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
