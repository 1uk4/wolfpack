// Workspaces' service: one backend interface, over the SDK's `/v1` (workspaceApi + the hub registry) or over the fixtures (`#/workspaces?demo=1` only).
// Ids come in as parameters; views use hooks.ts.
import type { WorkspaceEvent } from "@wolfpack/protocol";
import type { StoreSet } from "../../shared/workspaces/events-store";
import {
  DEMO_INSTANCES,
  DEMO_THREADS,
  OFFLINE_WOLVES,
  demoBump,
  demoDiff,
  demoFile,
  demoHello,
  demoListing,
  demoSet,
  demoSetsOf,
  demoTree,
} from "../../shared/workspaces/fixtures";
import type { WorkspaceInstance } from "../../shared/workspaces/registry";
import type { ListDir } from "./scope";
import type { Api } from "../../shared/sdk";
import { demoOps } from "../../shared/workspaces/fixtures";

type Ops = Api["workspaceApi"];
export type CleanupPlan = Awaited<ReturnType<Ops["cleanupPlan"]>>;
export type CleanupResults = Awaited<ReturnType<Ops["cleanupApply"]>>;
export type RebuildPlan = Awaited<ReturnType<Ops["rebuildPlan"]>>;
export type RebuildJob = Awaited<ReturnType<Ops["rebuildJob"]>>;

export interface ThreadRow {
  id: string;
  title: string;
  wolf: string;
  home?: boolean;
  parentThreadId?: string;
  branch?: string;
  live?: string;
  workspaceName?: string;
}
export interface FileBody {
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content?: string;
}

export interface Backend {
  demo: boolean;
  instances(signal?: AbortSignal): Promise<WorkspaceInstance[]>;
  threads(wolf: string, signal?: AbortSignal): Promise<ThreadRow[]>;
  changes(wolf: string, threadId: string, signal?: AbortSignal, workspace?: string): Promise<StoreSet[]>;
  changeSet(wolf: string, threadId: string, setId: string): Promise<StoreSet>;
  diff(wolf: string, setId: string, path: string, signal?: AbortSignal): Promise<string>;
  tree(wolf: string, root: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  file(wolf: string, root: string, path: string): Promise<FileBody>;
  listDir(wolf: string, root: string, dir: string): ReturnType<ListDir>;
  events(wolf: string, signal: AbortSignal): AsyncIterable<WorkspaceEvent>;
  cleanupPlan(wolf: string, root: string, paths?: string[], repo?: string): Promise<CleanupPlan>;
  cleanupApply(wolf: string, root: string, token: string, paths: string[], repo?: string): Promise<CleanupResults>;
  rebuildPlan(wolf: string, root: string, repo?: string): Promise<RebuildPlan>;
  rebuild(wolf: string, root: string, digest: string, force?: boolean, repo?: string): Promise<{ jobId: string }>;
  rebuildJob(wolf: string, jobId: string): Promise<RebuildJob>;
  rebuildAbort(wolf: string, jobId: string): Promise<{ aborted: boolean }>;
}

/** True for the hub's "machine offline" answer. */
export const isOffline = (e: unknown): boolean => (e as { status?: number } | null)?.status === 503;
/** True for the file route's "denied" refusal: shown as "hidden for safety". */
export const isDenied = (e: unknown): boolean => (e as { status?: number } | null)?.status === 403;

/** A 403 from the file route carries `details.reason`; the viewer reads `reason` ("denied" shows "hidden for safety"). */
function markDenied(e: unknown): never {
  const err = e as { status?: number; details?: { reason?: string } } | null;
  if (err?.status === 403 && err.details?.reason === "denied") throw Object.assign(e as object, { reason: "denied" });
  throw e;
}

/** Open threads only (closed and graduated ones are history, a non-goal here); sub-agents stay under their open parent, and an open one whose parent is closed or missing shows at top level. */
/** Open threads only; a wolf's home thread is titled with the wolf's name (owner rule: no "Home"). */
export function openThreads(
  items: readonly {
    id: string;
    title: string;
    wolf: string;
    kind?: string | undefined;
    parentThreadId?: string | undefined;
    closed?: boolean | undefined;
    workspaceName?: string | undefined;
  }[],
): ThreadRow[] {
  const open = new Set(items.filter((t) => t.closed !== true).map((t) => t.id));
  return items
    .filter((t) => open.has(t.id))
    .map((t) => ({
      id: t.id,
      title: t.kind === "home" ? t.wolf : t.title,
      wolf: t.wolf,
      ...(t.workspaceName ? { workspaceName: t.workspaceName } : {}),
      ...(t.kind === "home" ? { home: true } : {}),
      ...(t.parentThreadId && open.has(t.parentThreadId) ? { parentThreadId: t.parentThreadId } : {}),
    }));
}

/** Label of a change set: its thread's title (matched on id), else "thread xxxx…"; never a raw UUID. */
export function setLabel(set: { threadId: string }, threads: readonly { id: string; title: string }[] | undefined): string {
  return threads?.find((t) => t.id === set.threadId)?.title ?? `thread ${set.threadId.slice(0, 4)}…`;
}

/** Option text for a set in a picker: its thread's title, version, and the title of the set it came from; never a raw id. */
export function setOptionLabel(set: StoreSet, all: readonly StoreSet[], threads: readonly { id: string; title: string }[] | undefined): string {
  const from = set.parentSetId ? all.find((s) => s.id === set.parentSetId) : undefined;
  return `${setLabel(set, threads)} · v${set.version}${from ? ` (from ${setLabel(from, threads)})` : ""}`;
}

/** The hub pages thread lists (100 a page): follow `next` so an open thread past the first page is not lost. */
async function allThreads(api: Api, wolf: string, signal?: AbortSignal) {
  const items: Awaited<ReturnType<Api["threads"]["list"]>>["items"] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 50; i++) {
    const page = await api.threads.list({ query: { wolf, ...(cursor ? { cursor } : {}) } }, signal ? { signal } : undefined);
    items.push(...page.items);
    if (!page.next) break;
    cursor = page.next;
  }
  return items;
}

export function realBackend(api: Api): Backend {
  return {
    demo: false,
    instances: async (signal) => {
      const reg = (api as unknown as { registry?: { instances(a?: void, o?: { signal?: AbortSignal }): Promise<{ instances: WorkspaceInstance[] }> } })
        .registry;
      if (!reg) throw Object.assign(new Error("The hub has no instance registry yet."), { status: 404 });
      return (await reg.instances(undefined, signal ? { signal } : undefined)).instances;
    },
    threads: async (wolf, signal) => openThreads(await allThreads(api, wolf, signal)),
    changes: async (_w, id, signal, workspace) =>
      (await api.workspaceApi.changes({ path: { id }, ...(workspace ? { query: { workspace } } : {}) }, signal ? { signal } : undefined))
        .sets as unknown as StoreSet[],
    changeSet: async (_w, id, setId) => (await api.workspaceApi.changeSet({ path: { id, setId } })).set as unknown as StoreSet,
    diff: async (name, set, path, signal) => (await api.workspaceApi.diff({ path: { name }, query: { set, path } }, signal ? { signal } : undefined)).diff,
    tree: (name, root, signal) => api.workspaceApi.tree({ path: { name }, query: { root, fresh: "1" } }, signal ? { signal } : undefined),
    file: (name, root, path) => api.workspaceApi.file({ path: { name }, query: { root, path } }).catch(markDenied),
    listDir: async (name, root, dir) => {
      const r = await api.workspaceApi.listing({ path: { name }, query: { root, ...(dir ? { dir } : {}) } });
      return { dirs: r.dirs, files: r.files };
    },
    events: (name, signal) => api.workspaceApi.events({ path: { name } }, { signal }),
    cleanupPlan: (name, root, paths, repo) =>
      api.workspaceApi.cleanupPlan({ path: { name }, ...(repo ? { query: { repo } } : {}), body: { root, ...(paths ? { paths } : {}) } }),
    cleanupApply: (name, root, token, paths, repo) =>
      api.workspaceApi.cleanupApply({ path: { name }, ...(repo ? { query: { repo } } : {}), body: { root, token, paths } }),
    rebuildPlan: (name, root, repo) => api.workspaceApi.rebuildPlan({ path: { name }, ...(repo ? { query: { repo } } : {}), body: { root } }),
    rebuild: (name, root, digest, force, repo) =>
      api.workspaceApi.rebuild({ path: { name }, ...(repo ? { query: { repo } } : {}), body: { root, digest, ...(force ? { force: true } : {}) } }),
    rebuildJob: (name, jobId) => api.workspaceApi.rebuildJob({ path: { name, jobId } }),
    rebuildAbort: (name, jobId) => api.workspaceApi.rebuildAbort({ path: { name, jobId } }),
  };
}

const offline = (wolf: string) => {
  if (OFFLINE_WOLVES.has(wolf)) throw Object.assign(new Error("machine offline"), { status: 503 });
};
const later = <T>(v: () => T): Promise<T> =>
  new Promise((ok, no) =>
    setTimeout(() => {
      try {
        ok(v());
      } catch (e) {
        no(e);
      }
    }, 120),
  );

export function demoBackend(): Backend {
  const ops = demoOps();
  return {
    ...ops,
    demo: true,
    instances: () => later(() => DEMO_INSTANCES),
    threads: (wolf) =>
      later(() => {
        offline(wolf);
        return (DEMO_THREADS[wolf] ?? []) as ThreadRow[];
      }),
    changes: (wolf, id) =>
      later(() => {
        offline(wolf);
        return demoSetsOf(id);
      }),
    changeSet: (wolf, _id, setId) =>
      later(() => {
        offline(wolf);
        return demoSet(setId);
      }),
    diff: (wolf, setId, path) =>
      later(() => {
        offline(wolf);
        return demoDiff(setId, path);
      }),
    tree: (wolf, root) =>
      later(() => {
        offline(wolf);
        return demoTree(root);
      }),
    file: (wolf, _root, path) =>
      later(() => {
        offline(wolf);
        return demoFile(path);
      }),
    listDir: (wolf, root, dir) =>
      later(() => {
        offline(wolf);
        return demoListing(dir, root);
      }),
    async *events(wolf, signal) {
      if (OFFLINE_WOLVES.has(wolf)) return;
      yield demoHello();
      while (!signal.aborted) {
        await new Promise((r) => setTimeout(r, 5000));
        if (signal.aborted) return;
        yield demoBump();
      }
    },
  };
}
