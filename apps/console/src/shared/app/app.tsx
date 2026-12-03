"use client";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { EventHubProvider } from "../events";
import type { SystemManifest } from "../manifest";
import { EmptyPage } from "../ui/empty-page";
import { Shell } from "../shell/shell";
import { useHashPath } from "../shell/route-seam";
import { readRuntimeConfig } from "./config";
import { ConnectionBanner } from "./connection-banner";
import { PairView } from "./pair-view";
import { routeGate } from "./pair-flow";
import { registerServiceWorker } from "./register-sw";
import { createRuntime, type Runtime } from "./runtime";

const RuntimeContext = createContext<Runtime | null>(null);

/** The app runtime for views: client, hub, connection, snapshots and drafts. */
export function useRuntime(): Runtime {
	const r = useContext(RuntimeContext);
	if (!r) throw new Error("useRuntime outside <App>");
	return r;
}

/** False while the hub is not answering: views disable their write controls and show saved data as read-only. */
export function useWritesEnabled(): boolean {
	const rt = useRuntime();
	const s = useSyncExternalStore(rt.connection.subscribe, () => rt.connection.get(), () => rt.connection.get());
	return s.status === "connected" || s.status === "connecting";
}

function Ready({ runtime, systems }: { runtime: Runtime; systems: readonly SystemManifest[] }): ReactNode {
	const conn = useSyncExternalStore(runtime.connection.subscribe, runtime.connection.get, runtime.connection.get);
	const auth = useSyncExternalStore(runtime.auth.subscribe, runtime.auth.get, runtime.auth.get);
	const path = useHashPath();
	useEffect(() => {
		const to = routeGate({ paired: auth.paired, path });
		if (to !== null) window.location.hash = `#${to}`;
	}, [auth.paired, path]);
	useEffect(() => { void runtime.refresh(); }, [runtime, auth.paired]);
	return (
		<RuntimeContext.Provider value={runtime}>
			<EventHubProvider hub={runtime.hub}>
				<Shell systems={systems} banner={<ConnectionBanner state={conn} />} pair={<PairView runtime={runtime} repair={auth.repair} />} />
			</EventHubProvider>
		</RuntimeContext.Provider>
	);
}

/** The static console: creates the runtime once in the browser, registers the service worker, and mounts the shell. */
export function App({ systems }: { systems: readonly SystemManifest[] }): ReactNode {
	const [runtime, setRuntime] = useState<Runtime | null>(null);
	useEffect(() => {
		const config = readRuntimeConfig();
		registerServiceWorker(config.serviceWorker);
		let made: Runtime | undefined;
		let gone = false;
		void createRuntime(systems, config).then((r) => {
			if (gone) r.dispose();
			else { made = r; setRuntime(r); }
		});
		return () => { gone = true; made?.dispose(); };
	}, [systems]);
	if (!runtime) return <EmptyPage title="Wolfpack Console" note="Loading." />;
	return <Ready runtime={runtime} systems={systems} />;
}
