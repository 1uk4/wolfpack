"use client";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Conversation, ConversationContent } from "../../../shared/ui/conversation";
import { Message, MessageContent, MessageResponse } from "../../../shared/ui/message";
import { runThreadWatch, type ThreadApi, type WatchState } from "../api";
import { emptyThreadView, reduceThread, viewFromDetail, type ThreadView } from "../model";
import { projectMessages } from "../model/project";
import { renderItems, runOpen, type ToolItem } from "../model/tool-rows";
import { threadAccent, threadCssVars } from "../model/thread-color";
import { CardStack } from "./CardStack";
import { ThreadHeader } from "./ThreadHeader";
import { ThreadSkeleton } from "./ThreadSkeleton";
import { ToolGroup, ToolRow } from "./ToolRow";
import { richArtifact } from "./tool-views";

const isNotFound = (e: unknown): boolean => {
	const x = e as { status?: unknown; code?: unknown } | null;
	return x?.status === 404 || x?.code === "not_found";
};

/** Padding for the transcript: the measured height of whatever sits in the dock slot, so the last message clears it. */
function useDockHeight(): [(el: HTMLElement | null) => void, number] {
	const [height, setHeight] = useState(0);
	const [el, setEl] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
		ro.observe(el);
		setHeight(el.offsetHeight);
		return () => ro.disconnect();
	}, [el]);
	return [setEl, height];
}

/**
 * A thread page: header, transcript, and a dock slot. Reads through the thread data layer (detail, then the live stream).
 * Later rounds fill the slots: R2 transcript paging and session writes, R3 pinned strip, R4 composer in the dock,
 * R5 cards and objects, R6 find, R7 sub-agents, R10 close, colour picker and context chip.
 */
export function ThreadPage({ api, id, wolfColor }: { api: ThreadApi; id: string; wolfColor?: string }): ReactNode {
	const [view, setView] = useState<ThreadView>(emptyThreadView);
	// One map of expand state keyed by row key, so a row keeps its state when new rows arrive or it joins a group.
	const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
	const setRowOpen = (key: string, open: boolean) => setOpenRows((o) => (o[key] === open ? o : { ...o, [key]: open }));
	const [state, setState] = useState<WatchState>("connecting");
	const [error, setError] = useState<unknown>(null);
	useEffect(() => {
		const ctl = new AbortController();
		// `gone` guards every state write: a late answer for a thread we left must not touch the next one.
		let gone = false;
		setView(emptyThreadView);
		setState("connecting");
		setError(null);
		void runThreadWatch({
			api,
			id,
			signal: ctl.signal,
			onDetail: (d) => { if (!gone) setView(viewFromDetail(d)); },
			onEvent: (e) => { if (!gone) setView((v) => reduceThread(v, e)); },
			onState: (s) => { if (!gone) setState(s); },
			onError: (e) => { if (!gone) setError(e); },
		});
		return () => { gone = true; ctl.abort(); };
	}, [api, id]);

	const accent = useMemo(() => threadAccent(id, wolfColor), [id, wolfColor]);
	const vars = useMemo(() => threadCssVars(accent), [accent]);
	// The accent lives on the page root. The canvas tint must reach the document (it paints the strip behind the page),
	// so it goes on <html> and is removed on unmount: leaving the page must not leave its tint behind.
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--wp-canvas-bg", vars["--wp-canvas-bg"]);
		return () => { root.style.removeProperty("--wp-canvas-bg"); };
	}, [vars]);

	const [dockRef, dockHeight] = useDockHeight();
	const messages = useMemo(() => projectMessages(view), [view]);

	const style = { "--thread-accent": vars["--thread-accent"], "--thread-accent-foreground": vars["--thread-accent-foreground"] } as CSSProperties;
	const loaded = view.thread !== null;
	const message = error instanceof Error ? error.message : error ? "Could not read this thread" : null;

	let body: ReactNode;
	if (!loaded && error) {
		body = isNotFound(error)
			? <p className="p-6 text-sm text-muted-foreground">Thread not found. It may have been removed.</p>
			: <p role="alert" className="p-6 text-sm text-destructive">{message}</p>;
	} else if (!loaded) {
		body = <ThreadSkeleton />;
	} else {
		body = (
			<Conversation className="min-h-0 flex-1">
				<ConversationContent className="mx-auto w-full max-w-3xl" style={{ paddingBottom: dockHeight + 16 }}>
					{messages.map((m) => (
						<Message key={m.id} from={m.role}>
							<MessageContent>
								{renderItems(m.parts, m.id.startsWith("live-")).map((item) => {
									if (item.kind === "text") return <MessageResponse key={item.index}>{item.part.text ?? ""}</MessageResponse>;
									const tool = (t: ToolItem) => {
										const key = `${m.id}:${t.key}`;
										return <ToolRow key={key} entry={t.entry} open={runOpen(openRows, key)} onOpenChange={(o) => setRowOpen(key, o)} artifact={richArtifact(t.part)} />;
									};
									if (item.kind === "tool") return tool(item);
									if (item.kind === "group") {
										const key = `${m.id}:${item.key}`;
										return (
											<ToolGroup key={key} entries={item.entries} open={runOpen(openRows, key, `${m.id}:${item.items[0]!.key}`)} onOpenChange={(o) => setRowOpen(key, o)}>
												{item.items.map(tool)}
											</ToolGroup>
										);
									}
									return null; // TODO R2: reasoning, compaction; R5: objects and attachments.
								})}
							</MessageContent>
						</Message>
					))}
					{message && <p role="alert" className="text-sm text-destructive">{message}</p>}
					{view.error && <p role="alert" className="text-sm text-destructive">{view.error}</p>}
					<CardStack cards={view.cards /* TODO R5: answerable cards */} />
				</ConversationContent>
			</Conversation>
		);
	}

	return (
		<section data-testid="thread-page" style={style} className="flex h-full min-h-0 flex-col">
			<ThreadHeader title={view.thread?.title ?? "Thread"} {...(view.thread?.wolf ? { wolf: view.thread.wolf } : {})} hex={accent.hex} state={state} />
			{body}
			{/* TODO R4: the composer dock mounts here; its measured height pads the transcript. */}
			<div ref={dockRef} data-testid="thread-dock" className="shrink-0" />
		</section>
	);
}
