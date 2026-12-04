"use client";
// Mounts the data layer once per runtime: the QueryClient, the device cache and the event bridge. The app wraps its shell in this (shared/app/app.tsx).
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import type { EventHub } from "../events";
import { startEventBridge } from "./event-bridge";
import { createQueryClient } from "./query-client";
import { startPersist } from "./persist";
import { SERVICE_EVENTS } from "./services";

export function DataProvider({ hub, hubOrigin, client: given, children }: { hub: EventHub; hubOrigin: string; /** Test seam: a client the test owns. */ client?: QueryClient; children: ReactNode }): ReactNode {
	const [client] = useState(() => given ?? createQueryClient());
	useEffect(() => startEventBridge(hub, client, SERVICE_EVENTS), [hub, client]);
	useEffect(() => {
		const p = startPersist(client, { hubOrigin });
		return p.stop;
	}, [client, hubOrigin]);
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
