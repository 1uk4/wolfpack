"use client";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useRuntime } from "../../../shared/app/app";
import { createGraphSource } from "../api/source";
import { loadGraph } from "../api/load";

type Loaded = Awaited<ReturnType<typeof loadGraph>>;

/** Placeholder: loads the graph through the SDK and refetches on graph.changed. The renderer is ported in the next step. */
export function GraphPage() {
	const rt = useRuntime();
	const source = useMemo(() => createGraphSource<Loaded>({ load: () => loadGraph(rt.client), hub: rt.hub }), [rt]);
	useEffect(() => { source.start(); return () => source.stop(); }, [source]);
	const data = useSyncExternalStore(source.subscribe, source.get, source.get);
	const err = useSyncExternalStore(source.subscribe, source.error, source.error);
	return (
		<section className="flex h-full min-h-0 flex-col" aria-label="Graph">
			<h1 className="border-b border-neutral-200 p-4 text-lg font-medium dark:border-neutral-800">Graph</h1>
			{data ? <p className="p-6 text-sm text-neutral-500">{data.graph.nodes.length} nodes, {data.graph.edges.length} edges. The map is coming back.</p> : null}
			{!data && !err ? <p className="p-6 text-sm text-neutral-500">Loading the graph…</p> : null}
			{!data && err ? <p className="p-6 text-sm text-red-600 dark:text-red-400">The graph could not be loaded. It retries when the hub changes it.</p> : null}
		</section>
	);
}
