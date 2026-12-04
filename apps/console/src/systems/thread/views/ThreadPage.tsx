"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { ThreadApi } from "../api";
import { useThreadSession } from "../model/session";
import { runOpen, toolEntryOf } from "../model/tool-rows";
import { threadAccent, threadCssVars } from "../model/thread-color";
import { createDrafts, type DraftPort } from "../model/drafts";
import { createThreadSettings, type SettingsValues } from "../model/thread-settings";
import { CardStack } from "./CardStack";
import { Composer } from "./Composer";
import { ComposerControls } from "./ComposerControls";
import { ThreadHeader } from "./ThreadHeader";
import { ThreadSkeleton } from "./ThreadSkeleton";
import { ToolGroup, ToolRow } from "./ToolRow";
import { richArtifact } from "./tool-views";
import { Transcript, type ToolRenderItem } from "./Transcript";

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
/** What the composer needs from outside the thread system: where drafts are kept and how a settings change is written. */
export interface ComposerDeps {
	draftPort: DraftPort;
	updateSettings: (id: string, patch: Partial<SettingsValues>) => Promise<unknown>;
}

export function ThreadPage({ api, id, wolfColor, composer }: { api: ThreadApi; id: string; wolfColor?: string; composer?: ComposerDeps }): ReactNode {
	const restoreRef = useRef<((text: string) => void) | null>(null);
	const { session, snapshot } = useThreadSession(api, id, (text) => restoreRef.current?.(text));
	const drafts = useMemo(() => (composer ? createDrafts(composer.draftPort) : null), [composer]);
	const serverSettings = (snapshot.thread as { settings?: SettingsValues } | null)?.settings;
	const settings = useMemo(
		() => (composer ? createThreadSettings(serverSettings ?? { tier: "main", autoShip: false }, (patch) => composer.updateSettings(id, patch)) : null),
		// One controller per thread: later server values come in through `adopt`.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[composer, id],
	);
	useEffect(() => {
		if (settings && serverSettings) settings.adopt(serverSettings);
	}, [settings, serverSettings?.tier, serverSettings?.autoShip]); // eslint-disable-line react-hooks/exhaustive-deps
	// One map of expand state keyed by row key, so a row keeps its state when new rows arrive or it joins a group.
	const [openRows, setOpenRows] = useState<Record<string, boolean>>({});
	const setRowOpen = (key: string, open: boolean) => setOpenRows((o) => (o[key] === open ? o : { ...o, [key]: open }));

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

	const style = { "--thread-accent": vars["--thread-accent"], "--thread-accent-foreground": vars["--thread-accent-foreground"] } as CSSProperties;
	const loaded = snapshot.thread !== null;
	const { loadError } = snapshot;
	const message = loadError instanceof Error ? loadError.message : loadError ? "Could not read this thread" : null;

	// The page draws the tool rows: it owns their expand state (R3).
	const renderTool = (m: { id: string }, item: ToolRenderItem): ReactNode => {
		const tool = (t: { key: string; part: Parameters<typeof toolEntryOf>[0] }) => {
			const key = `${m.id}:${t.key}`;
			return <ToolRow key={key} entry={toolEntryOf(t.part)} open={runOpen(openRows, key)} onOpenChange={(o) => setRowOpen(key, o)} artifact={richArtifact(t.part)} />;
		};
		if (item.kind === "tool") return tool(item);
		const key = `${m.id}:${item.key}`;
		return (
			<ToolGroup key={key} entries={item.entries} open={runOpen(openRows, key, `${m.id}:${item.items[0]!.key}`)} onOpenChange={(o) => setRowOpen(key, o)}>
				{item.items.map(tool)}
			</ToolGroup>
		);
	};

	let body: ReactNode;
	if (!loaded && loadError) {
		body = isNotFound(loadError)
			? <p className="p-6 text-sm text-muted-foreground">Thread not found. It may have been removed.</p>
			: <p role="alert" className="p-6 text-sm text-destructive">{message}</p>;
	} else if (!loaded) {
		body = <ThreadSkeleton />;
	} else {
		body = (
			<Transcript
				messages={snapshot.messages}
				hasMore={snapshot.hasMore}
				loadingEarlier={snapshot.loadingEarlier}
				earlierCount={snapshot.earlierCount}
				loadEarlier={() => session.loadEarlier()}
				renderTool={renderTool}
				paddingBottom={dockHeight}
			>
				{snapshot.note && <p role="status" className="text-sm text-muted-foreground">{snapshot.note}</p>}
				{snapshot.error && <p role="alert" className="text-sm text-destructive">{snapshot.error.message}</p>}
				<CardStack cards={snapshot.cards /* TODO R5: answerable cards */} />
			</Transcript>
		);
	}

	return (
		<section data-testid="thread-page" style={style} className="flex h-[calc(var(--dvh)-4rem-var(--safe-bottom))] min-h-0 flex-col md:h-(--dvh)">
			<ThreadHeader title={snapshot.thread?.title ?? "Thread"} {...(snapshot.thread?.wolf ? { wolf: snapshot.thread.wolf } : {})} hex={accent.hex} state={snapshot.connection} />
			{body}
			<div ref={dockRef} data-testid="thread-dock" className="shrink-0">
				<div className="mx-auto w-full max-w-3xl">
					{loaded && drafts && settings && (
						<Composer session={session} status={snapshot.status} draftKey={id} drafts={drafts} restoreRef={restoreRef} controls={<ComposerControls settings={settings} />} />
					)}
				</div>
			</div>
		</section>
	);
}