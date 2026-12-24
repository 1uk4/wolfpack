// Loops' service: the loop list, one loop's recent runs, and today's runs of several loops.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { MutationDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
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

/** Fixture loops have ids like `l-jobs`; a real work item id starts with `work-`. Only fixtures stay on the in-memory store. */
export const isRealId = (id: string): boolean => id.startsWith("work-");

type LoopBlock = {
  repeat: string;
  whenBusy: "parallel" | "wait";
  ifOffline: "skip" | "retry";
  enabled: boolean;
  dropAfterMinutes?: number;
  lastRun: null | { at: string; status: "ok" | "failed" | "skipped"; summary: string };
};

/** One `{loop}` PATCH: reads the item (etag and current block), builds the new block, writes with If-Match; a 412 is read again and retried once. The hub's refusal (403 owner-only, 422) rejects with its own message. */
async function writeLoop(api: Api, id: string, build: (cur: Partial<LoopBlock> | undefined) => LoopBlock): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const got = await api.work.get({ path: { id } });
    if (!got.etag) throw new Error("The item has no etag to write against.");
    const cur = (got.item as { loop?: Partial<LoopBlock> }).loop;
    try {
      await api.work.update({ path: { id }, body: { loop: build(cur) } }, { ifMatch: got.etag });
      return;
    } catch (e) {
      if (attempt === 0 && (e as { code?: string } | null)?.code === "precondition_failed") continue;
      throw e;
    }
  }
}

export const mutations = {
  /** Real items: the work update with the loop block (the time cap `durationMinutes` and the prompt are not patchable through the Work API yet, so they are not written). Fixtures: the in-memory store. */
  save: (api: Api): MutationDef<{ id: string; write: LoopWrite; meta?: LoopItemMeta }, void> => ({
    mutationFn: (v) =>
      !isRealId(v.id)
        ? saveLoop(v.id, v.write, v.meta)
        : writeLoop(api, v.id, (cur) => ({
            repeat: v.write.loop.repeat,
            whenBusy: v.write.loop.whenBusy,
            ifOffline: v.write.loop.ifOffline,
            enabled: cur?.enabled ?? true,
            ...(v.write.loop.dropAfterMinutes !== undefined ? { dropAfterMinutes: v.write.loop.dropAfterMinutes } : {}),
            lastRun: cur?.lastRun ?? null,
          })),
    invalidate: refreshWithWork,
  }),
  create: (): MutationDef<NewLoop, string> => ({ mutationFn: (v) => createLoop(v), invalidate: refresh }),
  setEnabled: (api: Api): MutationDef<{ id: string; enabled: boolean }, void> => ({
    mutationFn: (v) =>
      !isRealId(v.id)
        ? setEnabled(v.id, v.enabled)
        : writeLoop(api, v.id, (cur) => {
            if (!cur?.repeat) throw new Error("This item is not a loop.");
            return {
              repeat: cur.repeat,
              whenBusy: cur.whenBusy ?? "wait",
              ifOffline: cur.ifOffline ?? "skip",
              ...(cur.dropAfterMinutes !== undefined ? { dropAfterMinutes: cur.dropAfterMinutes } : {}),
              enabled: v.enabled,
              lastRun: cur.lastRun ?? null,
            };
          }),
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
