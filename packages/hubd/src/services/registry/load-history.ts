import { LIVE_LOAD_EVENT_THROTTLE_MS, LOAD_HISTORY_MS, LOAD_HISTORY_POINTS, type LoadPoint } from "@wolfpack/protocol";

export function createLoadHistory(now: () => number) {
  const hosts = new Map<string, LoadPoint[]>();
  const awaited = new Set<string>();
  const waiting = new Set<() => void>();
  const trim = (points: LoadPoint[]) => points.filter((p) => p.at >= now() - LOAD_HISTORY_MS).slice(-LOAD_HISTORY_POINTS);
  const arrived = (host: string) => {
    awaited.delete(host);
    if (!awaited.size) for (const done of [...waiting]) done();
  };
  return {
    add(host: string, p: Omit<LoadPoint, "at">): void {
      const old = hosts.get(host) ?? [];
      const at = now();
      if (old.length && at - old[old.length - 1]!.at < LIVE_LOAD_EVENT_THROTTLE_MS) return;
      hosts.set(host, trim([...old, { at, cpuPct: p.cpuPct, memPct: p.memPct }]));
    },
    fill(host: string, workerNow: number, points: LoadPoint[]): void {
      const t = now();
      const mine = points
        .map((p) => ({ ...p, at: t - (workerNow - p.at) }))
        .filter((p) => p.at <= t && p.at >= t - LOAD_HISTORY_MS)
        .sort((a, b) => a.at - b.at);
      if (mine.length) {
        const from = mine[0]!.at - LIVE_LOAD_EVENT_THROTTLE_MS;
        const to = mine[mine.length - 1]!.at + LIVE_LOAD_EVENT_THROTTLE_MS;
        const rest = (hosts.get(host) ?? []).filter((p) => p.at <= from || p.at >= to);
        hosts.set(host, trim([...rest, ...mine].sort((a, b) => a.at - b.at)));
      }
      arrived(host);
    },
    expect: (host: string) => void awaited.add(host),
    forget: arrived,
    clear(): void {
      hosts.clear();
      for (const h of [...awaited]) arrived(h);
    },
    async read(waitMs: number): Promise<{ now: number; machines: { id: string; points: LoadPoint[] }[] }> {
      if (awaited.size) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            waiting.delete(done);
            resolve();
          };
          const timer = setTimeout(() => {
            for (const h of [...awaited]) arrived(h);
          }, waitMs);
          waiting.add(done);
        });
      }
      const machines = [...hosts].flatMap(([id, all]) => {
        const points = trim(all);
        if (!points.length) hosts.delete(id);
        return points.length ? [{ id, points }] : [];
      });
      return { now: now(), machines };
    },
  };
}
export type LoadHistory = ReturnType<typeof createLoadHistory>;
