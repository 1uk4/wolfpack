// Loops' service: the loop list, one loop's recent runs, and the readable domains for the tabs.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { listLoops, listRuns } from "./api";
import { subscribedDomains, type LoopItem, type Run } from "./model";

export const keys = {
  all: ["loops"] as const,
  list: (): QueryKey => ["loops", "list"],
  runs: (id: string): QueryKey => ["loops", "runs", id],
  domains: (): QueryKey => ["loops", "domains"],
};

export const queries = {
  list: (): QueryDef<LoopItem[]> => ({
    queryKey: keys.list(),
    queryFn: () => listLoops(),
  }),
  runs: (id: string, limit = 5): QueryDef<Run[]> => ({
    queryKey: keys.runs(id),
    queryFn: () => listRuns(id, limit),
  }),
  /** The domains the owner reads (distinct domains of the pack registry's non-retired wolves). */
  domains: (api: Api): QueryDef<string[]> => ({
    queryKey: keys.domains(),
    queryFn: async () => subscribedDomains((await api.pack.get()).pack),
  }),
};
