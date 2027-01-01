// Mounts a static-console view on a fake SDK client, a fake event hub, a memory snapshot store and a connection store, in a linkedom DOM.
// Import this file first in a test: it installs the DOM globals before the views load.
import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;

import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installRadixDom } from "./radix-dom.ts";

const dom = parseHTML("<html><body></body></html>");
export const location = { hash: "#/", origin: "https://hub.example" };
Object.assign(globalThis, { window: Object.assign(dom.window, { location }), document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
// linkedom has no layout: React Flow (the task graph) only needs the observers to exist.
class NoopObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
const g = globalThis as Record<string, unknown>;
installRadixDom(dom);
if (!g.ResizeObserver) g.ResizeObserver = NoopObserver;
if (!g.requestAnimationFrame) g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
if (!g.cancelAnimationFrame) g.cancelAnimationFrame = (h: ReturnType<typeof setTimeout>) => clearTimeout(h);

const { RuntimeProvider } = await import("../shared/app/app.tsx");
const { createConnectionStore } = await import("../shared/app/connection.ts");
const { createSnapshotStore, memoryBackend } = await import("../shared/app/device-store.ts");
const { EventHubProvider } = await import("../shared/events/index.ts");
const { createQueryClient } = await import("../shared/query/query-client.ts");
const { DataProvider } = await import("../shared/query/provider.tsx");
const { memoryKeyValue } = await import("../shared/query/persist.ts");

export { createConnectionStore, createSnapshotStore, memoryBackend };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let activeClient: { isFetching(): number; isMutating(): number } | null = null;
/** Waits ms, then (unless `settle: false`, for a test that holds a fetch open on purpose) until the mounted query client has nothing in flight (React Query notifies observers on a later timer than the fetch ends). */
export const tick = async (ms = 15, o: { settle?: boolean } = {}) => {
  await sleep(ms);
  if (o.settle === false) return;
  // Idle for three checks in a row: a finished fetch renders, and the render may start the next one.
  for (let i = 0, idle = 0; i < 60 && activeClient && idle < 3; i++) {
    idle = activeClient.isFetching() > 0 || activeClient.isMutating() > 0 ? 0 : idle + 1;
    await sleep(10);
  }
};

/** An event hub a test drives: `emit` calls the handlers of a topic, `resync` calls their onResync. */
export function fakeHub() {
  const subs = new Map<string, Set<{ handler: (e: { type: string; [k: string]: unknown }) => void; onResync?: () => void }>>();
  const hub = {
    subscribe(topic: string, handler: (e: { type: string; [k: string]: unknown }) => void, opts?: { onResync?: () => void }) {
      const s = { handler, onResync: opts?.onResync };
      if (!subs.has(topic)) subs.set(topic, new Set());
      subs.get(topic)!.add(s);
      return () => {
        subs.get(topic)?.delete(s);
      };
    },
    subscribed: (topic: string) => (subs.get(topic)?.size ?? 0) > 0,
    emit(topic: string, type: string, extra: Record<string, unknown> = {}) {
      for (const s of subs.get(topic) ?? []) s.handler({ type, ...extra });
    },
    resync() {
      for (const set of subs.values()) for (const s of set) s.onResync?.();
    },
  };
  return hub;
}
export type FakeHub = ReturnType<typeof fakeHub>;

let root: Root | null = null;
let clearClient: (() => void) | null = null;
/** Unmounts the current view (call it in afterEach). */
export function unmountView(): void {
  if (root) act(() => root!.unmount());
  root = null;
  activeClient = null;
  clearClient?.();
  clearClient = null;
}

export interface MountOptions {
  hash: string;
  api: unknown;
  connection?: ReturnType<typeof createConnectionStore>;
  hub?: FakeHub;
  /** How long an unwatched query stays cached, in ms; default 0 (the app keeps it 5 minutes). */
  gcTime?: number;
  /** The SDK client's `prefs` (read/write), for views that save hub prefs. */
  prefs?: unknown;
  /** The console mode; default hub. "direct" is the desktop bundle reading workerd's local copy. */
  mode?: "hub" | "direct";
  /** False: do not wait for the query client to go idle (a test holding a fetch open). */
  settle?: boolean;
  /** The cache storage the data layer persists to; default a fresh in-memory one. */
  storage?: ReturnType<typeof memoryKeyValue>;
  /** Mount under React.StrictMode (effects run twice). */
  strict?: boolean;
  /** Event debounce of the bridge in ms; default 0 (immediate). */
  debounceMs?: number;
  /** The paired identity of the data layer; default "test". */
  identity?: string;
  /** Default true. */
  paired?: boolean;
  auth?: { get(): { local: boolean }; subscribe(fn: () => void): () => void };
}

export async function mountView(view: ReactNode, o: MountOptions) {
  location.hash = o.hash;
  const connection = o.connection ?? createConnectionStore();
  const authState = { local: false };
  const hub = o.hub ?? fakeHub();
  const runtime = {
    // Default prefs: an empty store, so views that read slot/hidden-system prefs on mount work without each test passing one.
    client: { api: o.api, prefs: o.prefs ?? { read: async () => ({ value: null }), write: async () => {} } },
    connection,
    // A paired hub, not a local pack.
    auth: o.auth ?? { subscribe: () => () => {}, get: () => authState },
    mode: { mode: o.mode ?? "hub", baseUrl: o.mode === "direct" ? "http://127.0.0.1:7141/direct" : "" },
  } as never;
  // A fresh query client per mount (no retries, no cache after unmount) under the real DataProvider with in-memory storage.
  const queryClient = createQueryClient({ queries: { retry: false, gcTime: o.gcTime ?? 0 } });
  activeClient = queryClient;
  clearClient = () => queryClient.clear();
  const settle = o.settle !== false;
  const storage = o.storage ?? memoryKeyValue();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const tree = (scope: { identity: string; paired: boolean }) => (
    <RuntimeProvider runtime={runtime}>
      <EventHubProvider hub={hub as never}>
        <DataProvider
          hub={hub as never}
          hubOrigin="test|hub"
          identity={scope.identity}
          paired={scope.paired}
          client={queryClient}
          storage={storage}
          debounceMs={o.debounceMs ?? 0}
          throttleMs={0}
        >
          {view}
        </DataProvider>
      </EventHubProvider>
    </RuntimeProvider>
  );
  const render = (scope: { identity: string; paired: boolean }) => root!.render(o.strict ? <React.StrictMode>{tree(scope)}</React.StrictMode> : tree(scope));
  await act(async () => {
    render({ identity: o.identity ?? "test", paired: o.paired ?? true });
    await tick(15, { settle });
  });
  // Outside act the render that follows an answer can start the next fetch (workspaces, then the list); wait for the chain to end.
  if (settle) {
    await tick();
    await act(async () => {
      await tick(0);
    });
  }
  /** Re-renders under the same client with another pairing (an unpair, a repair, a new pairing). */
  const update = async (scope: { identity: string; paired: boolean }) => {
    await act(async () => {
      render(scope);
      await tick(15, { settle: false });
    });
  };
  return { host, connection, hub, queryClient, storage, update };
}

export const button = (host: Element, text: RegExp) =>
  [...host.querySelectorAll("button")].find((b) => text.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
export const text = (host: Element) => host.textContent ?? "";
