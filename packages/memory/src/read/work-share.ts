/** One hub read of a work item for the several readers of a submitted message, so a slow hub is waited for once (work-wolfpack-fhXZLYb). */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

export interface SharedRead {
  kind: string;
  timedOut?: boolean;
  item?: unknown;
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

// One of each per process, on globalThis: a bundled copy of @wolfpack/memory inside an extension shares them with wolfd.
const READS = Symbol.for("wolfpack.workReads");
const SCOPE = Symbol.for("wolfpack.workReadScope");
const g = globalThis as { [READS]?: Map<string, Read>; [SCOPE]?: AsyncLocalStorage<{ open: boolean; reads: Map<string, Promise<unknown>> }> };
const reads = (g[READS] ??= new Map());
const scope = (g[SCOPE] ??= new AsyncLocalStorage());

type Hub = { endpoint?: string; token?: string };
const keyOf = (hub: Hub, id: string) =>
  `${id}\u0000${(hub.endpoint ?? "").replace(/\/+$/, "")}\u0000${createHash("sha256")
    .update(hub.token ?? "")
    .digest("base64url")}`;
/** Any other failure is quick: the next reader asks again. */
const shareable = (r: SharedRead) => r.kind !== "error" || r.timedOut === true;

/** Runs `fn` with one read per work item. Work started inside that outlives `fn` reads afresh. */
export async function shareWorkReads<T>(fn: () => Promise<T>): Promise<T> {
  const s = { open: true, reads: new Map<string, Promise<unknown>>() };
  try {
    return await scope.run(s, fn);
  } finally {
    s.open = false;
  }
}

export function sharedRead<T extends SharedRead>(hub: Hub, id: string, read: () => Promise<T>): Promise<T> {
  const key = keyOf(hub, id);
  const s = scope.getStore();
  const known = s?.open ? (s.reads.get(key) as Promise<T> | undefined) : undefined;
  if (known) return known;
  const result = read();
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

/** `late`: the hub has not answered in time, do not wait again; it resolves with the answer, if one comes. undefined: no recent read, make your own. */
export async function recentWorkItem<T>(hub: Hub, id: string): Promise<T | { late: Promise<T | undefined> } | undefined> {
  const e = reads.get(keyOf(hub, id));
  if (!e) return undefined;
  const item = (r: SharedRead) => (r.kind === "ok" ? (r.item as T) : undefined);
  const late = () => ({ late: e.result.then(item, () => undefined) });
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
  for (const key of reads.keys()) if (key.startsWith(`${id}\u0000`)) reads.delete(key);
}
