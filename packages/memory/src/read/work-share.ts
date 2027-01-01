/** One hub read of a work item for the several readers of a submitted message, so a slow hub is waited for once (work-wolfpack-fhXZLYb). */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

export interface SharedRead {
  kind: string;
  timedOut?: boolean;
  item?: unknown;
}

interface Scope {
  open: boolean;
  reads: Map<string, Promise<unknown>>;
}

interface Read {
  startedAt: number;
  settledAt?: number;
  result: Promise<SharedRead>;
  value?: SharedRead;
}

/** Well inside the completion check's own 10 s cache, so nothing gets staler than it already could. */
const RECENT_MS = 3000;
/** The task notice's limit (task-notice.ts). */
const JOIN_MS = 1500;

// One of each per process, on globalThis: a bundled copy of @wolfpack/memory inside an extension shares them with wolfd. A read older than its item's last forget is dead in every scope.
const READS = Symbol.for("wolfpack.workReads");
const SCOPE = Symbol.for("wolfpack.workReadScope");
const FORGOT = Symbol.for("wolfpack.workReadForgets");
interface Forgets {
  times: Map<string, number>;
  at: WeakMap<Promise<unknown>, number>;
}
const g = globalThis as { [READS]?: Map<string, Read>; [SCOPE]?: AsyncLocalStorage<Scope>; [FORGOT]?: Forgets };
const forgot = (g[FORGOT] ??= { times: new Map(), at: new WeakMap() });
const reads = (g[READS] ??= new Map());
const scope = (g[SCOPE] ??= new AsyncLocalStorage());

type Hub = { endpoint?: string; token?: string };
const keyOf = (hub: Hub, id: string) =>
  `${id}\u0000${(hub.endpoint ?? "").replace(/\/+$/, "")}\u0000${createHash("sha256")
    .update(hub.token ?? "")
    .digest("base64url")}`;
/** Any other failure is quick: the next reader asks again. */
const shareable = (r: SharedRead) => r.kind !== "error" || r.timedOut === true;

/** Runs `fn` with one read per work item, shared with a scope already open around it. Work started inside that outlives `fn` reads afresh. */
export async function shareWorkReads<T>(fn: () => Promise<T>): Promise<T> {
  const outer = scope.getStore();
  const s: Scope = { open: true, reads: outer?.open ? outer.reads : new Map() };
  try {
    return await scope.run(s, fn);
  } finally {
    s.open = false;
  }
}

export const sharingWorkReads = (): boolean => scope.getStore()?.open === true;

export function sharedRead<T extends SharedRead>(hub: Hub, id: string, read: () => Promise<T>): Promise<T> {
  const key = keyOf(hub, id);
  const s = scope.getStore();
  const known = s?.open ? (s.reads.get(key) as Promise<T> | undefined) : undefined;
  const times = forgot.times.get(id) ?? 0;
  if (known && (forgot.at.get(known) ?? 0) === times) return known;
  const result = read();
  forgot.at.set(result, times);
  const entry: Read = { startedAt: Date.now(), result };
  reads.delete(key);
  reads.set(key, entry);
  if (reads.size > 100) reads.delete(reads.keys().next().value as string);
  if (s?.open) s.reads.set(key, result);
  const drop = () => {
    s?.reads.delete(key);
    if (reads.get(key) === entry) reads.delete(key);
  };
  void result.then((r) => {
    entry.value = r;
    entry.settledAt = Date.now();
    if (!shareable(r)) drop();
  }, drop);
  return result;
}

/** `late`: the hub has not answered in time, do not wait again; `late` resolves with any answer, `timedOut` says if it never will. undefined: read it yourself. */
export async function recentWorkItem<T>(hub: Hub, id: string): Promise<T | { late: Promise<T | undefined>; timedOut: Promise<boolean> } | undefined> {
  const e = reads.get(keyOf(hub, id));
  if (!e) return undefined;
  const item = (r: SharedRead) => (r.kind === "ok" ? (r.item as T) : undefined);
  const late = () => ({
    late: e.result.then(item, () => undefined),
    timedOut: e.result.then(
      (r: SharedRead) => r.timedOut === true,
      () => false,
    ),
  });
  let r = e.value;
  if (!r) {
    const left = e.startedAt + JOIN_MS - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (left > 0) r = await Promise.race([e.result, new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), left)))]);
    clearTimeout(timer);
    if (!r) return late();
  } else if (Date.now() - (e.settledAt ?? 0) > RECENT_MS) return undefined;
  return r.timedOut ? late() : item(r);
}

export function forgetWorkRead(id: string): void {
  forgot.times.set(id, (forgot.times.get(id) ?? 0) + 1);
  const s = scope.getStore();
  for (const map of [reads, s?.reads]) for (const key of map?.keys() ?? []) if (key.startsWith(`${id}\u0000`)) map?.delete(key);
}
