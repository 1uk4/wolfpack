// The frame's service (decision 0105): the thread list and which wolves are online, for the sidebar groups. They live in the shared query layer, not in a
// system, because the frame works with any system switched off. Both keep a device copy, so the sidebar can show the last answer while the hub is out of reach.
// Nothing here reads the route or the runtime: the api comes in as a parameter.
import type { QueryKey } from "@tanstack/react-query";
import type { AnyThreadSummary, ModelRow } from "@wolfpack/protocol";
import type { Api } from "../sdk";
import type { MachineUpdate } from "../thread/thread-state";
import type { ServiceEvents } from "./event-bridge";
import { withDevFixture } from "./dev-plugin-fixture";
import type { MutationDef, QueryDef } from "./hooks";

export interface FrameWolf {
  name: string;
  online: boolean;
  /** The wolf's chosen palette colour (wolf.yaml `color`), when it has one. */
  color?: string;
  machine?: string;
  lastSeenAt?: string;
  update?: MachineUpdate;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  label?: string;
  description?: string;
}

/** A loop run is one turn in a thread of kind "loop"; the owner reaches it from the Loops page, so it is not listed. */
const notLoopRuns = (list: AnyThreadSummary[]): AnyThreadSummary[] => list.filter((t) => t.kind !== "loop");

const THREAD_PAGE = 200;
const MAX_CHILD_PAGES = 10;

export interface FeatureChildren {
  ids: string[];
  truncated: boolean;
}
/** Pages followed per list (4000 threads). */
const PRESENCE_WAIT_MS = 2_000;
const MAX_THREAD_PAGES = 20;

export const keys = {
  threads: (): QueryKey => ["frame", "threads"],
  loopThread: (id: string): QueryKey => ["frame", "threads", "run", id],
  loopRunStart: (workId: string, threadId: string): QueryKey => ["frame", "loop-run-start", workId, threadId],
  /** One wolf's threads (every wolf's when `wolf` is empty). Under the `threads` prefix, so the thread-event rule below refreshes it too. */
  wolfThreads: (wolf?: string): QueryKey => ["frame", "threads", "wolf", wolf ?? "*"],
  presence: (): QueryKey => ["frame", "presence"],
  featureChildIds: (feature: string): QueryKey => ["frame", "feature-children", feature],
  wolfNames: (): QueryKey => ["frame", "wolf-names"],
  /** The hub's workspaces. Keyed under `pack` because the Pack page's workspace writes invalidate it; every reader shares this one cache. */
  workspaces: (): QueryKey => ["pack", "workspaces"],
  /** The hub's model catalog, and the catalog as one wolf's machine sees it. Same keys the thread system used, so existing cache entries carry over. */
  models: (): QueryKey => ["thread", "models"],
  wolfModels: (wolf: string): QueryKey => ["thread", "models", wolf],
  /** Under the Pack wolf page's prefix, so its saves refetch this. */
  wolfSettings: (wolf: string): QueryKey => ["pack", "wolf", wolf, "settings"],
};

export const mutations = {
  putWolfSettings: (api: Api): MutationDef<{ name: string; etag: string; set: Record<string, unknown> }, unknown> => ({
    mutationFn: (v) => api.wolves.updateSettings({ path: { name: v.name }, body: { set: v.set } }, { ifMatch: v.etag }),
    invalidate: (v) => [["pack", "wolf", v.name], ["settings"]],
    invalidateOnError: (v, e) => (e.code === "precondition_failed" || e.code === "conflict" ? [keys.wolfSettings(v.name), ["settings"]] : []),
  }),
};

export const queries = {
  /** The hub's model catalog (GET /v1/models): built-in, so it changes only with a hub update. */
  models: (api: Api): QueryDef<ModelRow[]> => ({
    queryKey: keys.models(),
    staleTime: 300_000,
    queryFn: async ({ signal }) => (await api.models.list(undefined, { signal })).models,
  }),
  /** The catalog with `reachable` for one wolf's machine. */
  wolfModels: (api: Api, wolf: string): QueryDef<ModelRow[]> => ({
    queryKey: keys.wolfModels(wolf),
    staleTime: 60_000,
    queryFn: async ({ signal }) => withDevFixture((await api.models.list({ query: { wolf } }, { signal })).models),
  }),
  /** The wolf host's settings view: among others, the model each tier runs (`tierModels`, `tierProviders`). */
  wolfSettings: (api: Api, wolf: string): QueryDef<Awaited<ReturnType<Api["wolves"]["settingsView"]>>> => ({
    queryKey: keys.wolfSettings(wolf),
    queryFn: ({ signal }) => api.wolves.settingsView({ path: { name: wolf } }, { signal }),
  }),
  /** The ids of a feature's direct child work items (grandchildren are not followed), for the panel scope filter. Follows the cursor up to MAX_CHILD_PAGES pages; `truncated` is set when the cap cut the list. */
  featureChildIds: (api: Api, feature: string): QueryDef<FeatureChildren> => ({
    queryKey: keys.featureChildIds(feature),
    queryFn: async ({ signal }) => {
      const ids: string[] = [];
      let cursor: string | undefined;
      for (let n = 0; n < MAX_CHILD_PAGES; n++) {
        signal.throwIfAborted();
        const page = await api.work.list(
          { query: { partOf: feature, fields: "summary", archived: "1", limit: THREAD_PAGE, ...(cursor ? { cursor } : {}) } },
          { signal },
        );
        ids.push(...page.items.map((r) => r.id));
        if (!page.next) return { ids, truncated: false };
        cursor = page.next;
      }
      return { ids, truncated: true };
    },
  }),
  /** The names of the pack's wolves, retired ones left out: the one source for the memory picker and the panel scope chip. */
  wolfNames: (api: Api): QueryDef<string[]> => ({
    queryKey: keys.wolfNames(),
    queryFn: async ({ signal }) => (await api.wolves.list(undefined, { signal })).items.filter((w) => w.status !== "retired").map((w) => w.name),
  }),
  /** The hub's workspaces (the old domains): the Pack page, and the Loops domains (a loop can be filed under any workspace, loops or not). */
  workspaces: (api: Api): QueryDef<WorkspaceRow[]> => ({
    queryKey: keys.workspaces(),
    queryFn: async ({ signal }) =>
      (await api.workspaces.list(undefined, { signal })).items.map((w) => ({
        id: w.id,
        name: w.name,
        ...(w.label ? { label: w.label } : {}),
        ...(w.description ? { description: w.description } : {}),
      })),
  }),
  /** Every thread. */
  threads: (api: Api): QueryDef<AnyThreadSummary[]> => ({
    queryKey: keys.threads(),
    queryFn: async ({ signal }) => notLoopRuns((await api.threads.list({ query: { failed: "1" } }, { signal })).items),
    meta: { persist: true },
  }),
  loopThread: (api: Api, id: string): QueryDef<AnyThreadSummary | null> => ({
    queryKey: keys.loopThread(id),
    queryFn: async ({ signal }) => {
      try {
        return (await api.threads.get({ path: { id }, query: { limit: 1 } }, { signal })) as unknown as AnyThreadSummary;
      } catch (e) {
        if ((e as { status?: number } | null)?.status === 404) return null;
        throw e;
      }
    },
  }),
  loopRunStart: (api: Api, workId: string, threadId: string): QueryDef<string | null> => ({
    queryKey: keys.loopRunStart(workId, threadId),
    queryFn: async ({ signal }) =>
      (await api.work.listLoopRuns({ path: { id: workId }, query: { limit: 50 } }, { signal })).items.find((r) => r.threadId === threadId)?.startedAt ?? null,
  }),
  /** One wolf's threads (all wolves when omitted), following the cursor up to MAX_THREAD_PAGES pages; each row carries its `status` (idle, busy, needs-you). */
  wolfThreads: (api: Api, wolf?: string): QueryDef<AnyThreadSummary[]> => ({
    queryKey: keys.wolfThreads(wolf),
    queryFn: async ({ signal }) => {
      const items: AnyThreadSummary[] = [];
      let cursor: string | undefined;
      for (let n = 0; n < MAX_THREAD_PAGES; n++) {
        signal.throwIfAborted();
        const page = await api.threads.list({ query: { ...(wolf ? { wolf } : {}), limit: THREAD_PAGE, ...(cursor ? { cursor } : {}) } }, { signal });
        items.push(...page.items);
        if (!page.next) break;
        cursor = page.next;
      }
      return notLoopRuns(items);
    },
  }),
  /** The wolves and whether each is online. */
  presence: (api: Api): QueryDef<FrameWolf[]> => ({
    queryKey: keys.presence(),
    queryFn: async ({ signal }) => {
      const { items } = await api.wolves.list(undefined, { signal });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const seen = items.some((w) => w.state !== "online")
        ? await Promise.race([
            Promise.resolve()
              .then(() => api.presence.get(undefined, { signal }))
              .catch((e: unknown) => {
                if (signal.aborted) throw e;
                return null;
              }),
            new Promise<null>((done) => (timer = setTimeout(done, PRESENCE_WAIT_MS, null))),
          ])
        : null;
      clearTimeout(timer);
      return items.map((w): FrameWolf => {
        const color = (w as { color?: unknown }).color;
        const machine = w.state === "online" ? undefined : seen?.machines.find((m) => m.id === w.machine);
        const update = machine?.entries.find((e) => e.kind === "workerd")?.updateState;
        return {
          name: w.name,
          online: w.state === "online",
          ...(typeof color === "string" ? { color } : {}),
          ...(w.machine ? { machine: w.machine } : {}),
          ...(machine?.link === "offline" ? { lastSeenAt: new Date(machine.at).toISOString() } : {}),
          ...(update ? { update: { state: update.state, lastCheck: update.lastCheck, ...(update.phase ? { phase: update.phase } : {}) } } : {}),
        };
      });
    },
    meta: { persist: true },
  }),
};

export const events: ServiceEvents = {
  topics: {
    "thread.events": { keys: () => [keys.threads()] },
    "pack.machines": { keys: () => [keys.presence()] },
  },
};
export const frameEvents = events;
