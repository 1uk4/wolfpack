import { readPluginLimits, type LimitReading } from "@wolfpack/engine/plugins";
import type { RouteDef } from "./router.js";

const REUSE_MS = 5 * 60_000;
const PASSED_REUSE_MS = 60_000;

type Identity = Pick<LimitReading, "provider" | "providerLabel" | "account">;

function limitsReader(): () => Promise<LimitReading[]> {
  const known = new Map<string, Identity[]>();
  let last: { at: number; readings: LimitReading[] } | undefined;
  let running: Promise<LimitReading[]> | undefined;

  function named(plugin: string, readings: LimitReading[]): LimitReading[] {
    const good = readings.filter((r) => r.status === "ok");
    if (good.length) {
      const ids = good.map(({ provider, providerLabel, account }) => ({ provider, providerLabel, ...(account ? { account } : {}) }));
      known.set(plugin, [...new Map(ids.map((i) => [JSON.stringify([i.provider, i.account]), i])).values()]);
      return readings;
    }
    const [failed] = readings;
    const ids = known.get(plugin);
    return failed && ids ? ids.map((id) => ({ ...id, plan: null, status: "unavailable", readAt: failed.readAt, limits: [] })) : readings;
  }

  const reusable = ({ at, readings }: { at: number; readings: LimitReading[] }) => {
    const now = Date.now();
    const fits = (reset: number) => reset > now || (at >= reset && now < (at < reset + PASSED_REUSE_MS ? reset : at) + PASSED_REUSE_MS);
    return now - at < REUSE_MS && readings.every((r) => r.limits.every((l) => l.resetsAt === null || fits(Date.parse(l.resetsAt))));
  };

  return async () => {
    if (last && reusable(last)) return last.readings;
    return (running ??= readPluginLimits()
      .then((all) => {
        const readings = all.flatMap((p) => named(p.plugin, p.readings));
        last = { at: Date.now(), readings };
        return readings;
      })
      .finally(() => (running = undefined)));
  };
}

export function limitsRoutes(): RouteDef[] {
  const read = limitsReader();
  return [
    {
      key: "GET /v1/wolves/:name/limits",
      wolfScoped: true,
      handler: async (c) => c.json(200, { readings: await read() }),
    },
  ];
}
