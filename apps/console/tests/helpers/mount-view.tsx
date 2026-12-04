// Mounts a static-console view on a fake SDK client, a fake event hub, a memory snapshot store and a connection store, in a linkedom DOM.
// Import this file first in a test: it installs the DOM globals before the views load.
import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;

import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
export const location = { hash: "#/", origin: "https://hub.example" };
Object.assign(globalThis, { window: Object.assign(dom.window, { location }), document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

const { RuntimeProvider } = await import("../../src/shared/app/app.tsx");
const { createConnectionStore } = await import("../../src/shared/app/connection.ts");
const { createSnapshotStore, memoryBackend } = await import("../../src/shared/app/snapshots.ts");
const { EventHubProvider } = await import("../../src/shared/events/index.ts");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../../src/shared/data/query-client.ts");
const { startEventBridge } = await import("../../src/shared/data/event-bridge.ts");
const { SERVICE_EVENTS } = await import("../../src/shared/data/services.ts");

export { createConnectionStore, createSnapshotStore, memoryBackend };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let activeClient: { isFetching(): number; isMutating(): number } | null = null;
/** Waits ms, then until the mounted query client has nothing in flight (React Query notifies observers on a later timer than the fetch ends). */
export const tick = async (ms = 15) => {
	await sleep(ms);
	// Idle for three checks in a row: a finished fetch renders, and the render may start the next one.
	for (let i = 0, idle = 0; i < 60 && activeClient && idle < 3; i++) {
		idle = activeClient.isFetching() > 0 || activeClient.isMutating() > 0 ? 0 : idle + 1;
		await sleep(10);
	}
};

/** An event hub a test drives: `emit` calls the handlers of a topic, `resync` calls their onResync. */
export function fakeHub() {
	const subs = new Map<string, Set<{ handler: (e: { type: string }) => void; onResync?: () => void }>>();
	const hub = {
		subscribe(topic: string, handler: (e: { type: string }) => void, opts?: { onResync?: () => void }) {
			const s = { handler, onResync: opts?.onResync };
			if (!subs.has(topic)) subs.set(topic, new Set());
			subs.get(topic)!.add(s);
			return () => { subs.get(topic)?.delete(s); };
		},
		subscribed: (topic: string) => (subs.get(topic)?.size ?? 0) > 0,
		emit(topic: string, type: string) { for (const s of subs.get(topic) ?? []) s.handler({ type }); },
		resync() { for (const set of subs.values()) for (const s of set) s.onResync?.(); },
	};
	return hub;
}
export type FakeHub = ReturnType<typeof fakeHub>;

let root: Root | null = null;
let stopBridge: (() => void) | null = null;
let clearClient: (() => void) | null = null;
/** Unmounts the current view (call it in afterEach). */
export function unmountView(): void {
	if (root) act(() => root!.unmount());
	root = null;
	stopBridge?.();
	stopBridge = null;
	activeClient = null;
	clearClient?.();
	clearClient = null;
}

export interface MountOptions {
	hash: string;
	api: unknown;
	connection?: ReturnType<typeof createConnectionStore>;
	snapshots?: ReturnType<typeof createSnapshotStore>;
	hub?: FakeHub;
	/** The SDK client's `prefs` (read/write), for views that save hub prefs. */
	prefs?: unknown;
	/** The console mode; default hub. "direct" is the desktop bundle reading workerd's local copy. */
	mode?: "hub" | "direct";
}

export async function mountView(view: ReactNode, o: MountOptions) {
	location.hash = o.hash;
	const snapshots = o.snapshots ?? createSnapshotStore(memoryBackend());
	const connection = o.connection ?? createConnectionStore();
	const hub = o.hub ?? fakeHub();
	const runtime = { client: { api: o.api, prefs: o.prefs }, snapshots, connection, mode: { mode: o.mode ?? "hub", baseUrl: o.mode === "direct" ? "http://127.0.0.1:7141/direct" : "" } } as never;
	// A fresh query client per mount, no retries and no cache after unmount; the bridge applies the services' event tables at once.
	const queryClient = createQueryClient({ queries: { retry: false, gcTime: 0 } });
	activeClient = queryClient;
	clearClient = () => queryClient.clear();
	stopBridge = startEventBridge(hub as never, queryClient, SERVICE_EVENTS, { debounceMs: 0 });
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<RuntimeProvider runtime={runtime}><EventHubProvider hub={hub as never}><QueryClientProvider client={queryClient}>{view}</QueryClientProvider></EventHubProvider></RuntimeProvider>);
		await tick();
	});
	// Outside act the render that follows an answer can start the next fetch (workspaces, then the list); wait for the chain to end.
	await tick();
	await act(async () => { await tick(0); });
	return { host, snapshots, connection, hub, queryClient };
}

export const button = (host: Element, text: RegExp) => [...host.querySelectorAll("button")].find((b) => text.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
export const text = (host: Element) => host.textContent ?? "";
