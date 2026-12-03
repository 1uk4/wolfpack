"use client";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { runThreadWatch, type ThreadApi } from "../api";
import { emptyThreadView, reduceThread, viewFromDetail, type ThreadView as View } from "../model";
import { CardStack } from "./CardStack";
import { ConnectionBadge, type WatchState } from "./ConnectionBadge";

const toolNames = (tools: readonly { name: string }[]) => tools.map((t) => t.name).join(", ");

/** A thread, read-only: the transcript, the turn in flight and the cards waiting. */
export function ThreadView({ api, id }: { api: ThreadApi; id: string }): ReactNode {
	const [view, setView] = useState<View>(emptyThreadView);
	const [state, setState] = useState<WatchState>("loading");
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		const ctl = new AbortController();
		setView(emptyThreadView);
		setState("loading");
		setError(null);
		void runThreadWatch({
			api,
			id,
			signal: ctl.signal,
			onDetail: (d) => { setView(viewFromDetail(d)); setState("live"); },
			onEvent: (e) => setView((v) => reduceThread(v, e)),
			onError: (e) => { setState("failed"); setError(e instanceof Error ? e.message : "Could not read this thread"); },
		});
		return () => ctl.abort();
	}, [api, id]);
	return (
		<section className="flex min-h-full flex-col gap-3 p-4">
			<header className="flex items-center gap-2">
				<a href="#/threads" aria-label="All threads" className="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-neutral-500/10">
					<ArrowLeft className="size-5" aria-hidden="true" />
				</a>
				<h1 className="min-w-0 flex-1 truncate text-lg font-medium">{view.thread?.title ?? "Thread"}</h1>
				<ConnectionBadge state={state} />
			</header>
			{error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
			<ol className="flex flex-col gap-3">
				{view.messages.map((m) => (
					<li key={m.id} className={m.role === "user" ? "max-w-[85%] self-end whitespace-pre-wrap rounded-lg bg-neutral-500/15 px-3 py-2 text-sm" : "max-w-full whitespace-pre-wrap text-sm"}>
						{m.compaction ? <em className="text-neutral-500">Earlier conversation was summarised.</em> : m.text}
						{m.tools && m.tools.length > 0 && <p className="mt-1 text-xs text-neutral-500">{toolNames(m.tools)}</p>}
					</li>
				))}
				{view.live && (
					<li className="max-w-full whitespace-pre-wrap text-sm" aria-live="polite">
						{view.live.text || <span className="text-neutral-500">Working.</span>}
						{view.live.tools.length > 0 && <p className="mt-1 text-xs text-neutral-500">{toolNames(view.live.tools)}</p>}
					</li>
				)}
			</ol>
			{view.error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{view.error}</p>}
			<CardStack cards={view.cards} />
		</section>
	);
}
