// Usage's service (decision 0105): GET /v1/usage/stats grouped by one field, and the names for the filter pickers. No events: usage is read on demand
// and refreshed by the owner; nothing is kept on the device.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { cleanFilters, type UsageBy, type UsageFilters } from "./api";
import type { UsagePickOptions } from "./model";

const sorted = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort();
const nameOf = (r: Record<string, unknown>) => (typeof r.name === "string" ? r.name : typeof r.id === "string" ? r.id : "");

export const keys = {
  all: ["usage"] as const,
  stats: (by: UsageBy, filters: UsageFilters): QueryKey => ["usage", "stats", by, cleanFilters(filters)],
  options: (): QueryKey => ["usage", "options"],
};

export const queries = {
  /** The usage of the filtered calls, grouped by `by`. */
  stats: (api: Api, by: UsageBy, filters: UsageFilters): QueryDef<Awaited<ReturnType<Api["usage"]["stats"]>>> => ({
    queryKey: keys.stats(by, filters),
    queryFn: ({ signal }) => api.usage.stats({ query: { ...cleanFilters(filters), by } }, { signal }),
  }),
  /** Names for the Wolf, Machine and Workspace pickers. A list that fails leaves that picker as free text. */
  options: (api: Api): QueryDef<UsagePickOptions> => ({
    queryKey: keys.options(),
    queryFn: async ({ signal }) => {
      const o = { signal };
      const [w, m, ws] = await Promise.allSettled([
        api.wolves.list({ query: { limit: 200 } }, o),
        api.machines.list(undefined, o),
        api.workspaces.list({ query: { limit: 200 } }, o),
      ]);
      if (signal.aborted) throw signal.reason;
      return {
        wolf: w.status === "fulfilled" ? sorted(w.value.items.map((x) => x.name ?? x.id)) : [],
        machine: m.status === "fulfilled" ? sorted(m.value.machines.map(nameOf)) : [],
        workspace: ws.status === "fulfilled" ? sorted(ws.value.items.map((x) => x.name)) : [],
      };
    },
  }),
};
