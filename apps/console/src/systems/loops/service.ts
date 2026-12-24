// Loops' service: the loop list, one loop's recent runs, and today's runs of several loops.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import { listLoops, listRuns } from "./api";
import { type LoopItem, type Run } from "./model";

export const keys = {
  list: (): QueryKey => ["loops", "list"],
  runs: (id: string): QueryKey => ["loops", "runs", id],
  today: (ids: string): QueryKey => ["loops", "today", ids],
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
  /** Recent runs of several loops at once (the timeline filters them to today). Stand-in: the real API should be one call (GET runs since the day start, all loops); work-wolfpack-o7MyQG6 wires it. The key stays the sorted ids. */
  today: (ids: readonly string[]): QueryDef<Record<string, Run[]>> => ({
    queryKey: keys.today([...ids].sort().join(",")),
    queryFn: async () => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await listRuns(id, 30)] as const))),
  }),
};
