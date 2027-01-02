// Usage's service (decision 0105): GET /v1/usage/stats grouped by one field, GET /v1/limits, and the wolves for their colours. No events:
// usage is read on demand; the only thing kept on the device is the unit (hooks.ts).
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { demoApi, usageDemo } from "./usage-demo";

type Stats = Awaited<ReturnType<Api["usage"]["stats"]>>;
type By = "day" | "wolf" | "step" | "model" | "project";

export const keys = { all: ["usage"] as const };
const key = (...parts: string[]): QueryKey => [...keys.all, usageDemo() ?? "live", ...parts];
const source = (api: Api) => {
  const demo = usageDemo();
  return demo ? demoApi(demo) : api;
};

export const queries = {
  /** The usage from `since` (a UTC day; undefined: everything), grouped by `by`. */
  stats: (api: Api, by: By, since?: string): QueryDef<Stats> => ({
    queryKey: key("stats", by, since ?? ""),
    queryFn: ({ signal }) => source(api).usage.stats({ query: since ? { since, by } : { by } }, { signal }),
  }),
  limits: (api: Api): QueryDef<Awaited<ReturnType<Api["usage"]["limits"]>>> => ({
    queryKey: key("limits"),
    queryFn: ({ signal }) => source(api).usage.limits(undefined, { signal }),
    pollMs: (data) => {
      const limits = data?.entries.flatMap((e) => e.limits) ?? [];
      const blank = limits.filter((l) => l.justReset);
      const fresh = blank.some((l) => l.resetAt !== undefined && Date.now() - Date.parse(l.resetAt) < 5 * 60_000);
      const again = fresh ? 60_000 : blank.length ? 5 * 60_000 : Infinity;
      const wait = Math.min(...limits.flatMap((l) => (l.resetsAt === null ? [] : [Date.parse(l.resetsAt) - Date.now()])));
      const next = Math.min(again, Math.max(0, wait) + 60_000);
      return next < 2 ** 31 ? next : false;
    },
  }),
  wolves: (api: Api): QueryDef<Awaited<ReturnType<Api["wolves"]["list"]>>> => ({
    queryKey: key("wolves"),
    queryFn: ({ signal }) => source(api).wolves.list({ query: { limit: 200 } }, { signal }),
  }),
};
