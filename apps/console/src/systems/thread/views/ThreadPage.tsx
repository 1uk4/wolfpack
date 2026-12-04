"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { ThreadApi } from "../api";
import { useSharedThreadSession } from "../model/session";
import { runOpen, toolEntryOf } from "../model/tool-rows";
import { threadAccent, threadCssVars } from "../model/thread-color";
import { createDrafts, type DraftPort } from "../model/drafts";
import { sharedThreadSettings, type SettingsValues } from "../model/thread-settings";
import type { Attachment, ModelRow, ThreadColor } from "@wolfpack/protocol";
import { toggleAllReasoning } from "../../../shared/ui/reasoning";
import { ErrorState } from "../../../shared/ui/states";
import { goTo } from "../../../shared/shell/route-seam";
import { CardDock } from "./CardDock";
import type { DictationEnv } from "../model/dictation";
import { Composer } from "./Composer";
import { ComposerControls } from "./ComposerControls";
import { FindBar } from "./FindBar";
import { useAnchor } from "./useAnchor";
import { useThreadFind } from "./useThreadFind";
import { SubagentStrip } from "./SubagentStrip";
import { SubagentModal } from "./SubagentModal";
import { useSubagentChildren } from "../model/use-subagent-children";
import { PinnedStrip } from "./PinnedStrip";
import { FeatureProgressPanel } from "./FeatureProgress";
import { objectBlocks } from "../model/pins";
import { recordFrame } from "../../../shared/chat-bar/frame-badges";
import { parseFrameDescriptor } from "../model/view-descriptor";
import { shouldOpenOnArrival, viewArrivals } from "../model/view-arrivals";
import { openView, refreshView } from "../model/viewer-store";
import { pin, pinView, syncObjectPins, unpin, unpinView } from "../model/pin-store";
import { applyAgentTaskPin, hideTask, isTaskHidden, lastAgentTaskPin, showTask } from "../model/pin-persist";
import { useFeatureRecords } from "../hooks";
import { featureGraphOf, featureStrip } from "../model/feature-progress";
import { viewRoute } from "./ViewCard";
import { openPanel } from "../model/panel-host";
import { hostAllows, threadHost } from "../model/viewer-host";
import { viewerLinkTarget } from "../model/viewer-links";
import { useViz } from "./useViz";
import { hashRoute } from "../../../shared/manifest";
import { ClosedNotice, OWNER_CLOSED } from "./ClosedNotice";
import { ThreadActionsMenu } from "./ThreadActionsMenu";
import { RemoveThreadDialog } from "./RemoveThreadDialog";
import { ContextChip } from "./ContextChip";
import { turnState } from "../model/thread-context";
import { useThreadContext } from "./useThreadContext";
import { useWrite } from "./useWrite";
import { Search, X } from "lucide-react";
import { usePaneHeader, useHasPaneHeader } from "../../../shared/panes/pane-header";
import { useLayoutOptional, usePaneIndex } from "../../../shared/panes/pane-context";
import { setDockSlot } from "../../../shared/chat-bar/dock-slot";
import { getDockedBarSink } from "../../../shared/chat-bar/bar-drop";
import { askDropState, refuseAskDrop, useAskSheetOpen } from "../../../shared/chat-bar/ask-note";
import { composerStepsAside, dropTarget, replaceHint } from "../model/composer-rules";
import { useBarHidden } from "../../../shared/chat-bar/bar-visibility";
import { ThreadHeader } from "./ThreadHeader";
import { ThreadStatus } from "./ThreadStatus";
import { ThreadSkeleton } from "./ThreadSkeleton";
import { ToolGroup, ToolRow } from "./ToolRow";
import { richArtifact } from "./tool-views";
import { Transcript, type ToolRenderItem } from "./Transcript";
import { SettledAsk } from "./ask/SettledAsk";
import { setPagePendingAsk } from "../../../shared/chat-bar/page-pending";
import { useAttachedThread } from "../../../shared/chat-bar/attached-thread";
import { DiagramProvider } from "./cards/diagram-context";
import { Aside, DockStack, HeaderExtras, Overlay, Strips, type ThreadPageCtx } from "./extension-points";

const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Image files dropped anywhere on the page go to the composer. While the page is open, a file drag is always taken (dragover
 * cancelled), so a miss never makes the browser navigate to the file. Returns whether a file is being dragged over the page.
 */
function usePageDrop(onFiles: (files: File[]) => void): boolean {
	const [over, setOver] = useState(false);
	const sink = useRef(onFiles);
	sink.current = onFiles;
	useEffect(() => {
		let depth = 0;
		const enter = (e: DragEvent) => { if (hasFiles(e) && depth++ === 0) setOver(true); };
		const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setOver(false); } };
		const overFn = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
		const drop = (e: DragEvent) => {
			if (!hasFiles(e)) return;
			e.preventDefault();
			depth = 0;
			setOver(false);
			sink.current(Array.from(e.dataTransfer?.files ?? []));
		};
		document.addEventListener("dragenter", enter);
		document.addEventListener("dragleave", leave);
		document.addEventListener("dragover", overFn);
		document.addEventListener("drop", drop);
		return () => {
			document.removeEventListener("dragenter", enter);
			document.removeEventListener("dragleave", leave);
			document.removeEventListener("dragover", overFn);
			document.removeEventListener("drop", drop);
		};
	}, []);
	return over;
}

const leaveToList = (): void => goTo("#/threads");

const isNotFound = (e: unknown): boolean => {
	const x = e as { status?: unknown; code?: unknown } | null;
	return x?.status === 404 || x?.code === "not_found";
};

/**
 * How far the page root sits below the top of the document: a banner the shell shows above the page ("Reconnecting to the hub…")
 * pushes it down, and a height of the whole viewport would then overflow behind the phone tab bar. Measured, not assumed,
 * because the shell is not ours to read; re-measured when the body resizes (a banner appears or goes) and on window resize.
 */
function useTopOffset(): [(el: HTMLElement | null) => void, number] {
	const [top, setTop] = useState(0);
	const [el, setEl] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (!el) return;
		// The shell's top banner appears and goes away without resizing body, so no observer reliably sees it.
		// Read the root's top once per frame (one rect read); setState bails out when the value is unchanged.
		const measure = () => setTop(Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY)));
		measure();
		const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 16) as unknown as number;
		const caf = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : (h: number) => clearTimeout(h);
		let handle = 0;
		const loop = () => { measure(); handle = raf(loop); };
		handle = raf(loop);
		return () => caf(handle);
	}, [el]);
	return [setEl, top];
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
	/** The mic, audio and socket for dictation. Absent: no mic. */
	dictationEnv?: DictationEnv;
	/** The hub model catalog (GET /v1/models); the tier picker hints the default model from it. */
	models?: readonly ModelRow[];
}

export function ThreadPage({ api, id, wolfColor, composer, hash = "", onRemoved = leaveToList }: { api: ThreadApi; id: string; wolfColor?: string; composer?: ComposerDeps; hash?: string; /** Called once the thread is removed; the default goes back to the thread list. */ onRemoved?: () => void }): ReactNode {
	const restoreRef = useRef<((text: string, attachments?: readonly Attachment[]) => void) | null>(null);
	const filesRef = useRef<((files: File[]) => void) | null>(null);
	const { session, snapshot, retry } = useSharedThreadSession(api, id, (text, attachments) => restoreRef.current?.(text, attachments));
	// TH-01.31: no fade above the dock while an ask sheet covers it.
	const askCovers = useAskSheetOpen(id);
	const dragging = usePageDrop((files) => {
		// TH-01.29: inline answer, else the docked bar, else the questionnaire note, else the composer. The sheet can't bind images yet: it says so.
		const bar = getDockedBarSink();
		const t = dropTarget({ ...askDropState(id), bar: bar !== null });
		if (t === "bar") bar?.(files);
		else if (t === "inline" || t === "note") refuseAskDrop(id);
		else filesRef.current?.(files);
	});
	const readAttachment = useMemo(() => (api.readAttachment ? (attId: string) => api.readAttachment!(id, attId) : undefined), [api, id]);
	const upload = useMemo(() => (api.uploadAttachment ? (f: File) => api.uploadAttachment!(id, f) : undefined), [api, id]);
	const drafts = useMemo(() => (composer ? createDrafts(composer.draftPort) : null), [composer]);
	const serverSettings = (snapshot.thread as { settings?: SettingsValues } | null)?.settings;
	const settings = useMemo(
		() => (composer ? sharedThreadSettings(id, serverSettings ?? { tier: "main", autoShip: false }, (patch) => composer.updateSettings(id, patch)) : null),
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

	const find = useThreadFind(snapshot.messages, (key) => setRowOpen(key, true));
	const anchor = useAnchor(session, snapshot.thread !== null, hash);

	// The colour set on the thread wins; the wolf's colour is the fallback, then the one derived from the id.
	const setColor = (serverSettings as { color?: ThreadColor } | undefined)?.color;
	const accent = useMemo(() => threadAccent(id, setColor ?? wolfColor), [id, setColor, wolfColor]);
	const vars = useMemo(() => threadCssVars(accent), [accent]);
	// The accent lives on the page root. The canvas tint must reach the document (it paints the strip behind the page),
	// so it goes on <html> and is removed on unmount: leaving the page must not leave its tint behind.
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--wp-canvas-bg", vars["--wp-canvas-bg"]);
		return () => { root.style.removeProperty("--wp-canvas-bg"); };
	}, [vars]);

	const blocks = useMemo(() => objectBlocks(snapshot.messages), [snapshot.messages]);
	const boundTask = (snapshot.thread as { boundItem?: string; boundWorkItem?: string } | null)?.boundItem ?? (snapshot.thread as { boundWorkItem?: string } | null)?.boundWorkItem;
	// The hidden-task mark is stored per thread and item (wp.task-pin.hidden.v1), so it survives a reload; the agent's pin({objectId: "task"}) calls share it.
	const [hiddenTick, setHiddenTick] = useState(0);
	const taskHidden = useMemo(() => isTaskHidden(id, boundTask), [id, boundTask, hiddenTick]); // eslint-disable-line react-hooks/exhaustive-deps
	const setTaskHidden = useCallback((hide: boolean) => { if (hide) hideTask(id, boundTask); else showTask(id); setHiddenTick((n) => n + 1); }, [id, boundTask]);
	useEffect(() => {
		applyAgentTaskPin(id, boundTask, lastAgentTaskPin(snapshot.messages as never));
		setHiddenTick((n) => n + 1);
	}, [id, boundTask, snapshot.messages]);
	const taskRecords = useFeatureRecords(boundTask, snapshot.status);
	const taskModel = taskRecords.bound ? featureGraphOf(taskRecords.bound, taskRecords.feature ?? null) : null;
	const openTask = (taskId: string) => { window.location.hash = hashRoute("/work", { id: taskId }); };
	// The transcript's checklist / decision / graph objects feed the pin store (newest of each type auto-pins; the agent's pinned:false removes; an owner dismissal holds).
	useEffect(() => {
		syncObjectPins(id, blocks.filter((o) => o.type !== "view").map((o) => ({ type: o.type, id: o.objectId, rev: o.rev, pinRev: o.pinRev, ...(o.pinned !== undefined ? { pinned: o.pinned } : {}), ...(o.data && typeof (o.data as { title?: unknown }).title === "string" ? { title: (o.data as { title: string }).title } : {}) })));
	}, [id, blocks]);
	// The agent's pin on show_view objects (work, kb, frame): pinned false removes the chip, true adds it. Only while streaming, so a reload never overrides the owner's own pin state; each objectId:rev once.
	const viewsApplied = useRef(new Set<string>());
	useEffect(() => {
		if (snapshot.status !== "streaming" && snapshot.status !== "submitted") return;
		for (const o of blocks) {
			if (o.type !== "view" || o.pinned === undefined) continue;
			const k = `${o.objectId}:${o.rev}`;
			if (viewsApplied.current.has(k)) continue;
			viewsApplied.current.add(k);
			if (o.pinned) pinView(id, { kind: o.data.kind, id: o.data.id, ...(o.data.title ? { title: o.data.title } : {}) });
			else unpinView(id, { kind: o.data.kind, id: o.data.id });
		}
	}, [id, blocks, snapshot.status]);
	const arrivalsWolf = snapshot.thread?.wolf ?? "";
	// Every frame the wolf showed (history too) becomes a badge in the bar; recording needs no frame read (TH-20.6).
	useEffect(() => {
		if (!arrivalsWolf) return;
		for (const b of blocks) {
			if (b.type !== "view") continue;
			const f = parseFrameDescriptor({ ...(b.data as object), rev: b.rev }, arrivalsWolf);
			if (f) recordFrame(id, { objectId: b.objectId, path: f.id, title: f.title, rev: f.rev });
		}
	}, [id, blocks, arrivalsWolf]);
	// show_view arrivals (TH-20.8): a view that streams in while this thread is on screen opens the viewer on a wide window; history replay never does.
	const arrivalsSeen = useRef(new Set<string>());
	const arrivalsPrimed = useRef(false);
	useEffect(() => {
		if (!arrivalsWolf) return;
		const live = arrivalsPrimed.current && (snapshot.status === "streaming" || snapshot.status === "submitted");
		arrivalsPrimed.current = true;
		for (const d of viewArrivals(blocks, arrivalsSeen.current, live, arrivalsWolf, threadHost(arrivalsWolf, id))) {
			if (d.kind === "frame") refreshView(arrivalsWolf, id, d);
			const onScreen = typeof document === "undefined" || document.visibilityState !== "hidden";
			const viewportWide = typeof window !== "undefined" && window.innerWidth >= 768;
			if (shouldOpenOnArrival({ isNew: true, onScreen, viewportWide })) openView(arrivalsWolf, id, d);
		}
	}, [id, blocks, snapshot.status, arrivalsWolf]);
	// The bound item pins the task chip; the owner's x hides it for that item without unbinding.
	useEffect(() => {
		if (boundTask && !taskHidden) pin(id, { kind: "task", id: "task", title: boundTask, pinnedBy: "agent" });
		else unpin(id, { kind: "task", id: "task" });
	}, [id, boundTask, taskHidden]);

	// Viz mode (TH-01.36): the transcript, composer and pinned strip hide while the viewer fills the width. The Aside publishes the mode for the bar.
	const { viz } = useViz(snapshot.thread?.wolf ?? "", id, false);
	const [rootRef, top] = useTopOffset();
	// The pinned column's measured height pads the transcript top on desktop (TH-01.32).
	const pinnedEl = useRef<HTMLDivElement | null>(null);
	const [pinnedH, setPinnedH] = useState(0);
	const pinnedRef = useCallback((el: HTMLDivElement | null) => {
		pinnedEl.current = el;
		if (!el) return setPinnedH(0);
		const measure = () => setPinnedH(Math.ceil(el.getBoundingClientRect().height));
		measure();
		if (typeof ResizeObserver !== "undefined") new ResizeObserver(measure).observe(el);
	}, []);

	// ⌘T / Ctrl+T opens or closes every reasoning block, while this page is mounted.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "t") {
				e.preventDefault();
				toggleAllReasoning();
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, []);

	// Close and reopen. The stream has no closed event: the detail is read again after each write.
	const write = useWrite();
	const closeInfo = snapshot.thread as { closed?: boolean; closedReason?: string } | null;
	const closed = closeInfo?.closed === true;
	const setClosed = (next: boolean) => write.run(async () => {
		await api.update!(id, { closed: next });
		await session.reload();
	}, next ? "Could not close the thread." : "Could not reopen the thread.");
	const setThreadColor = (color: ThreadColor | null) => write.run(async () => {
		await api.update!(id, { color });
		await session.reload();
	}, "Could not change the colour.");
	const canWrite = typeof api.update === "function";
	const [removing, setRemoving] = useState(false);

	// The context chip. No stream event covers it: it is read again when a turn ends or the stream reconnects, and after Compact.
	const turnRunning = snapshot.status === "streaming" || snapshot.status === "submitted";
	const listChildren = useMemo(() => (api.listChildren ? (cid: string) => api.listChildren!(cid) : undefined), [api]);
	const { children: kids } = useSubagentChildren(listChildren, id, snapshot.status, turnRunning);
	const [openChildId, setOpenChildId] = useState<string | null>(null);
	const openChild = openChildId ? kids.find((c) => c.id === openChildId) : undefined;
	const { context, refresh: refreshContext } = useThreadContext(api, id, `${turnRunning ? "run" : "idle"}:${snapshot.connection}`);
	const compactWrite = useWrite();
	const compact = () => compactWrite.run(async () => {
		await api.compact!(id);
		await refreshContext();
	}, "Could not start the compaction.");

	const hint = replaceHint(snapshot.cards.map((c) => ({ card: c.card })));
	// TH-01.35: the bar cannot send the page composer's pending images; it shows "attachments waiting" from this count.
	const attachedApi = useAttachedThread();
	const setPageAttachments = attachedApi?.setPageAttachments;
	// TH-01.37: another thread's bar floating over this page: the page's composer (and its hint) step aside.
	const stepsAside = composerStepsAside({ attachedThreadId: attachedApi?.attached?.threadId ?? null, threadId: id, barHidden: useBarHidden() });
	const publishAttachments = useCallback((n: number) => setPageAttachments?.(id, n), [setPageAttachments, id]);
	useEffect(() => () => setPageAttachments?.(id, 0), [setPageAttachments, id]);
	// TH-01.10: tell the bar's switcher a paged ask waits here before the list row says needs-you; withdrawn when it clears or the page closes.
	const pagedPending = snapshot.cards.some((c) => (c.card as { paged?: boolean }).paged === true);
	const pendingWolf = snapshot.thread?.wolf;
	useEffect(() => {
		if (!pendingWolf || !pagedPending) return;
		setPagePendingAsk(pendingWolf, id, true);
		return () => setPagePendingAsk(pendingWolf, id, false);
	}, [pendingWolf, id, pagedPending]);
	const ctx: ThreadPageCtx = { api, id, session, snapshot, loaded: snapshot.thread !== null, children: kids, boundTask, taskHidden, setTaskHidden };
	const style = { "--thread-top": `${top}px`, "--thread-accent": vars["--thread-accent"], "--thread-accent-foreground": vars["--thread-accent-foreground"] } as CSSProperties;
	const loaded = snapshot.thread !== null;
	const { loadError } = snapshot;

	// In a pane the standard header carries the thread: status (wolf, model, working/idle, git), actions (find, menu) and the pinned strip as its second row.
	// A phone header hides the second row, so there the strip stays in the page body, above the transcript, where the old phone layout had it.
	const inPane = useHasPaneHeader();
	// The empty box the floating chat bar docks into (it becomes this page's composer while this pane is focused and shows its thread).
	const layoutNow = useLayoutOptional();
	const paneIndex = usePaneIndex();
	const paneId = layoutNow && paneIndex !== null ? (layoutNow.layout.panes[paneIndex]?.id ?? null) : null;
	const dockRef = useCallback((el: HTMLElement | null) => { if (paneId) setDockSlot(paneId, el); }, [paneId]);
	// SH-11.7 / SH-11.15: a plain click on a KB or work link (or a work-id chip) in the transcript opens the viewer; the capture phase runs before the chip's own tap handler.
	const openLinkInViewer = (e: React.MouseEvent<HTMLElement>) => {
		const a = (e.target as HTMLElement | null)?.closest?.("a[href]");
		const wolfName = snapshot.thread?.wolf;
		if (!a || !wolfName) return;
		const target = viewerLinkTarget(a.getAttribute("href"), e, threadHost(wolfName, id));
		if (target && openPanel("viewer", target)) { e.preventDefault(); e.stopPropagation(); }
	};
	const pinStrip = loaded ? <PinnedStrip threadId={id} objects={blocks} {...(taskModel ? { taskLabel: featureStrip(taskModel), taskPanel: <FeatureProgressPanel model={taskModel} /> } : {})} onOpenWork={openTask} onOpenView={(kind, vid) => { if (!hostAllows(threadHost(snapshot.thread?.wolf ?? "", id), kind)) return; if (openPanel("viewer", { kind, id: vid })) return; const r = viewRoute({ kind, id: vid }); if (r) window.location.hash = r; }} onDismissTask={() => setTaskHidden(true)} /> : null;
	const menu = loaded && canWrite ? <ThreadActionsMenu closed={closed} canReopen={closeInfo?.closedReason === OWNER_CLOSED} disabled={write.busy} onClose={() => void setClosed(true)} onReopen={() => void setClosed(false)} {...(api.remove ? { onRemove: () => setRemoving(true) } : {})} onColor={(c) => void setThreadColor(c)} color={setColor} /> : null;
	usePaneHeader(
		inPane
			? {
					title: snapshot.thread?.title ?? "Thread",
					status: <ThreadStatus threadId={id} wolf={snapshot.thread?.wolf} tier={serverSettings?.tier} working={turnRunning} hex={accent.hex} state={snapshot.connection} />,
					actions: (
						<>
							{loaded && (
								<button type="button" aria-label="Find in thread" aria-pressed={find.open} onClick={find.open ? find.close : find.openFind} className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted">
									<Search className="size-5" aria-hidden="true" />
								</button>
							)}
							<HeaderExtras ctx={ctx} />
							{menu}
						</>
					),
				}
			: {},
	);

	// The page draws the tool rows: it owns their expand state (R3).
	const renderTool = (m: { id: string }, item: ToolRenderItem): ReactNode => {
		const tool = (t: { key: string; part: Parameters<typeof toolEntryOf>[0] }) => {
			const key = `${m.id}:${t.key}`;
			// A closed ask is a record of what was said, not a tool row (TH-01.25, TH-12.8).
			const settled = t.part.toolCallId ? snapshot.settled[t.part.toolCallId] : undefined;
			if (settled) return <SettledAsk key={key} call={settled} {...(api.diagramUrl ? { diagramUrl: (d: string) => api.diagramUrl!(id, d) } : {})} />;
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
			: <ErrorState message="Could not load this thread." onRetry={retry} />;
	} else if (!loaded) {
		body = <ThreadSkeleton />;
	} else {
		body = (
			<Transcript
				topPad={pinnedH}
				messages={snapshot.messages}
				hasMore={snapshot.hasMore}
				loadingEarlier={snapshot.loadingEarlier}
				earlierCount={snapshot.earlierCount}
				loadEarlier={() => session.loadEarlier()}
				renderTool={renderTool}
				readAttachment={readAttachment}
				revealed={find.revealed}
				flashId={anchor.flashId}
				subagents={kids}
				onOpenChild={setOpenChildId}
			>
				{anchor.notice && <p role="status" className="text-sm text-muted-foreground">{anchor.notice}</p>}
				{snapshot.note && <p role="status" className="text-sm text-muted-foreground">{snapshot.note}</p>}
				{snapshot.error && <p role="alert" className="flex items-center gap-2 text-sm text-destructive"><span className="min-w-0 flex-1">{snapshot.error.message}</span><button type="button" aria-label="Dismiss error" data-testid="error-dismiss" onClick={session.dismissError} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded hover:bg-muted"><X className="size-4" aria-hidden /></button></p>}
			</Transcript>
		);
	}

	return (
		<DiagramProvider>
		<section ref={rootRef} data-testid="thread-page" style={style} data-dragging={dragging || undefined} className={`relative flex h-[calc(var(--dvh)-var(--thread-top)-4rem-var(--safe-bottom))] min-h-0 flex-col md:h-[calc(var(--dvh)-var(--thread-top))] ${dragging ? "ring-2 ring-inset ring-(color:--thread-accent)" : ""}`}>
			{!inPane && <ThreadHeader title={snapshot.thread?.title ?? "Thread"} {...(snapshot.thread?.wolf ? { wolf: snapshot.thread.wolf } : {})} hex={accent.hex} state={snapshot.connection} {...(loaded ? { onFind: find.open ? find.close : find.openFind, findOpen: find.open } : {})} {...(loaded ? { actions: <><HeaderExtras ctx={ctx} />{menu}</> } : {})} />}
			{api.remove && <RemoveThreadDialog open={removing} wolf={snapshot.thread?.wolf} title={snapshot.thread?.title ?? ""} remove={() => api.remove!(id)} onCancel={() => setRemoving(false)} onRemoved={() => { setRemoving(false); onRemoved(); }} />}
			{loaded && context && api.compact && <ContextChip context={context} state={turnState({ running: turnRunning, serverStatus: snapshot.thread?.status, pendingCards: snapshot.cards.length > 0 })} turnRunning={turnRunning} busy={compactWrite.busy} error={compactWrite.error} onCompact={() => void compact()} />}
			{write.error && <p role="alert" className="px-4 py-1 text-sm text-destructive">{write.error}</p>}
			{find.open && <FindBar query={find.query} onQuery={find.setQuery} count={find.count} index={find.index} onStep={find.step} onClose={find.close} inputRef={find.inputRef} />}
			<Strips ctx={ctx} />
			<div className="flex min-h-0 flex-1">
				<div data-testid="thread-column" onClickCapture={openLinkInViewer} hidden={viz} className={viz ? "hidden" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
			{/* Phone: the strip is a flow element above the transcript, capped at 40%. From md up it overlays the transcript's top, which is padded by its measured height. */}
			<div className="relative flex min-h-0 flex-1 flex-col">
				{pinStrip && <div ref={pinnedRef} data-testid="pinned-column" className="pointer-events-none z-10 flex min-h-0 flex-col overflow-y-auto max-md:max-h-[40%] md:absolute md:inset-x-0 md:top-0 md:max-h-full">{pinStrip}</div>}
				{body}
			</div>
			<div data-testid="thread-dock" data-fade={askCovers ? "none" : "4rem"} className={`relative shrink-0${askCovers ? "" : " before:pointer-events-none before:absolute before:inset-x-0 before:-top-16 before:h-16 before:bg-linear-to-t before:from-background before:to-transparent"}`}>
				{openChild && <SubagentModal api={api} child={openChild} onClose={() => setOpenChildId(null)} />}
			{loaded && <SubagentStrip api={api} kids={kids} />}
				<CardDock cards={snapshot.cards} onAnswer={session.answerCard} onSkip={session.skipCard} />
				<DockStack ctx={ctx} />
				<div className="mx-auto w-full max-w-3xl">
					{loaded && closed && (
						<ClosedNotice reason={closeInfo?.closedReason} running={snapshot.status === "streaming" || snapshot.status === "submitted"} disabled={write.busy} onReopen={() => void setClosed(false)} onStop={() => void session.abort()} />
					)}
					{loaded && !closed && !stepsAside && hint && <p data-testid="replace-hint" className="px-3 pb-1 text-xs text-muted-foreground">{hint}</p>}
					{loaded && !closed && !stepsAside && drafts && settings && (
						<Composer session={session} {...(upload ? { upload } : {})} filesRef={filesRef} status={snapshot.status} draftKey={id} drafts={drafts} restoreRef={restoreRef} onAttachmentCount={publishAttachments} controls={<ComposerControls settings={settings} {...(composer?.models ? { models: composer.models } : {})} />} {...(composer?.dictationEnv ? { dictationEnv: composer.dictationEnv } : {})} />
					)}
				</div>
				<div ref={dockRef} data-testid="thread-dock-slot" />
			</div>
				</div>
				<Aside ctx={ctx} />
			</div>
			<Overlay ctx={ctx} />
		</section>
		</DiagramProvider>
	);
}