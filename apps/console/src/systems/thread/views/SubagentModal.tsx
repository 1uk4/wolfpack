"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";
import { useThreadSession } from "../model/session";
import { runOpen, toolEntryOf } from "../model/tool-rows";
import { stateLabel } from "../model/children";
import { cn } from "../../../shared/ui/cn";
import { backdropDismiss, pushEscLayer } from "../../../shared/ui/dismiss";
import { hitArea } from "../../../shared/ui/hit-area";
import { Sheet } from "../../../shared/ui/sheet";
import { useIsWide } from "../../../shared/ui/use-media";
import { zClass } from "../../../shared/ui/z-layers";
import { ToolGroup, ToolRow } from "./ToolRow";
import { richArtifact } from "./tool-views";
import { Transcript, type ToolRenderItem } from "./Transcript";

/** The child's transcript, read only: the same transcript the thread page draws, with no composer. */
function ChildTranscript({ api, id }: { api: ThreadApi; id: string }): ReactNode {
	const { session, snapshot, retry } = useThreadSession(api, id, undefined, 0); // read-only: show the detail at once, a snapshot replaces it
	const [open, setOpen] = useState<Record<string, boolean>>({});
	const setRowOpen = (key: string, o: boolean) => setOpen((s) => (s[key] === o ? s : { ...s, [key]: o }));
	if (snapshot.thread === null) {
		return snapshot.loadError
			? <p role="alert" className="p-4 text-sm text-muted-foreground">Could not load this sub-agent. <button type="button" onClick={retry} className="min-h-11 underline">Retry</button></p>
			: <p role="status" className="p-4 text-sm text-muted-foreground">Loading…</p>;
	}
	const renderTool = (m: { id: string }, item: ToolRenderItem): ReactNode => {
		const tool = (t: { key: string; part: Parameters<typeof toolEntryOf>[0] }) => {
			const key = `${m.id}:${t.key}`;
			return <ToolRow key={key} entry={toolEntryOf(t.part)} open={runOpen(open, key)} onOpenChange={(o) => setRowOpen(key, o)} artifact={richArtifact(t.part)} />;
		};
		if (item.kind === "tool") return tool(item);
		const key = `${m.id}:${item.key}`;
		return <ToolGroup key={key} entries={item.entries} open={runOpen(open, key, `${m.id}:${item.items[0]!.key}`)} onOpenChange={(o) => setRowOpen(key, o)}>{item.items.map(tool)}</ToolGroup>;
	};
	return (
		<div className="flex h-[calc(var(--dvh)*0.6)] min-h-0 flex-col" data-testid="subagent-transcript">
			<Transcript messages={snapshot.messages} hasMore={snapshot.hasMore} loadingEarlier={snapshot.loadingEarlier} earlierCount={snapshot.earlierCount} loadEarlier={() => session.loadEarlier()} renderTool={renderTool} />
		</div>
	);
}

/** A centred dialog for wide screens (the shared sheet is a bottom sheet on a phone and a side panel, not a dialog). */
function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }): ReactNode {
	const titleId = useId();
	const panel = useRef<HTMLDivElement | null>(null);
	const latest = useRef(onClose);
	latest.current = onClose;
	const scrim = useRef<ReturnType<typeof backdropDismiss> | null>(null);
	scrim.current ??= backdropDismiss(() => latest.current());
	useEffect(() => {
		const opener = document.activeElement as HTMLElement | null;
		panel.current?.focus();
		const pop = pushEscLayer(() => latest.current());
		return () => { pop(); opener?.focus?.(); };
	}, []);
	return createPortal(
		<div data-sheet-scrim="" {...scrim.current} className={cn("fixed inset-0 flex items-center justify-center bg-black/40 p-4", zClass.modal)}>
			<div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="flex max-h-[calc(var(--dvh)*0.85)] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-border bg-popover text-foreground outline-none">
				<div className="flex shrink-0 items-center justify-between gap-2 p-4 pb-3">
					<h2 id={titleId} className="text-base font-medium">{title}</h2>
					<button type="button" aria-label="Close" onClick={onClose} className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent", hitArea)}><X aria-hidden="true" className="size-5" /></button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
			</div>
		</div>,
		document.body,
	);
}

/** One child's transcript, read only. A sheet on a phone, a dialog from md up. Esc and the scrim close it. */
export function SubagentModal({ api, child, onClose }: { api: ThreadApi; child: SubagentSummary; onClose: () => void }): ReactNode {
	const wide = useIsWide();
	const title = `${child.title ?? child.agent ?? "Sub-agent"} · ${stateLabel(child)}`;
	const body = <ChildTranscript api={api} id={child.id} />;
	if (wide) return <Dialog title={title} onClose={onClose}>{body}</Dialog>;
	return <Sheet open onClose={onClose} title={title}>{body}</Sheet>;
}
