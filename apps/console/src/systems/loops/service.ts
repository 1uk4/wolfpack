// Loops' service: the loop list, one loop's recent runs, and today's runs of several loops.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { MutationDef } from "../../shared/query/hooks";
import { createLoop, getLoopDetail, listLoops, listRuns, runNow, saveLoop, setEnabled, type LoopItemMeta, type LoopWrite, type NewLoop } from "./api";
import { type LoopItem, type Run } from "./model";

export const keys = {
  list: (): QueryKey => ["loops", "list"],
  runs: (id: string): QueryKey => ["loops", "runs", id],
  detail: (id: string): QueryKey => ["loops", "detail", id],
  today: (ids: string): QueryKey => ["loops", "today", ids],
};

const refresh = (): QueryKey[] => [["loops"]];
/** Making a work item a loop changes it in the work lists too; the key prefix is the only coupling. */
const refreshWithWork = (): QueryKey[] => [["loops"], ["work"]];

export const mutations = {
  /** Mock write; the real one is the work update op (see api/loops-store.ts). */
  save: (): MutationDef<{ id: string; write: LoopWrite; meta?: LoopItemMeta }, void> => ({
    mutationFn: (v) => saveLoop(v.id, v.write, v.meta),
    invalidate: refreshWithWork,
  }),
  create: (): MutationDef<NewLoop, string> => ({ mutationFn: (v) => createLoop(v), invalidate: refresh }),
  setEnabled: (): MutationDef<{ id: string; enabled: boolean }, void> => ({
    mutationFn: (v) => setEnabled(v.id, v.enabled),
    invalidate: refresh,
  }),
  runNow: (): MutationDef<{ id: string; wolf: string }, void> => ({
    mutationFn: (v) => runNow(v.id, v.wolf),
    invalidate: refresh,
  }),
};

export const queries = {
  detail: (id: string): QueryDef<{ prompt: string }> => ({ queryKey: keys.detail(id), queryFn: () => getLoopDetail(id) }),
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
