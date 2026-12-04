"use client";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useTopic } from "../../../shared/events";
import type { ThreadApi } from "../api";

const href = (id: string) => `#/threads?${new URLSearchParams({ id }).toString()}`;
const dot = { idle: "bg-neutral-400", busy: "bg-emerald-500", "needs-you": "bg-amber-500" } as const;

export function ThreadList({ api, wolf }: { api: ThreadApi; wolf?: string }): ReactNode {
	const [threads, setThreads] = useState<AnyThreadSummary[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [reload, setReload] = useState(0);
	// A thread opened, closed or raised a card: read the list again.
	const again = () => setReload((n) => n + 1);
	useTopic("thread.events", again, again);
	useEffect(() => {
		let gone = false;
		api.listThreads(wolf).then(
			(t) => { if (!gone) { setThreads(t); setError(null); } },
			(e: unknown) => { if (!gone) setError(e instanceof Error ? e.message : "Could not load threads"); },
		);
		return () => { gone = true; };
	}, [api, wolf, reload]);
	return (
		<section className="flex flex-col gap-2 p-4">
			<h1 className="text-lg font-medium">Threads</h1>
			{error ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>
			) : threads === null ? (
				<p className="text-sm text-neutral-500">Loading.</p>
			) : threads.length === 0 ? (
				<p className="text-sm text-neutral-500">No threads yet.</p>
			) : (
				<ul className="flex flex-col">
					{threads.map((t) => (
						<li key={t.id}>
							<a href={href(t.id)} className="flex min-h-11 items-center gap-3 rounded-md px-2 hover:bg-neutral-500/10">
								<span className={`size-2 shrink-0 rounded-full ${dot[t.status ?? "idle"]}`} aria-hidden="true" />
								<span className="min-w-0 flex-1 truncate text-sm">{t.title}</span>
								<span className="shrink-0 text-xs text-neutral-500">{t.wolf}</span>
							</a>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
