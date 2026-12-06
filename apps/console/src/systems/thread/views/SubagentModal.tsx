"use client";
import { LoadingState } from "../../../shared/ui/states";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";
import { useThreadSession } from "../model/session";
import { runOpen, toolEntryOf } from "../model/tool-rows";
import { stateLabel } from "../model/children";
import { OverlayHeader, OverlayShell } from "./OverlayShell";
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
			: <LoadingState label="Loading…" />;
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

/** One child's transcript, read only, in the overlay shell: a full page with the title and a close button; Esc closes it. */
export function SubagentModal({ api, child, onClose }: { api: ThreadApi; child: SubagentSummary; onClose: () => void }): ReactNode {
	const titleId = useId();
	const title = `${child.title ?? child.agent ?? "Sub-agent"} · ${stateLabel(child)}`;
	return (
		<OverlayShell labelledBy={titleId} testId="subagent-modal" closeTestId="subagent-modal-close" onClose={onClose} header={(close) => (
			<OverlayHeader className="flex shrink-0 items-center gap-2 pb-3">
				<h2 id={titleId} className="min-w-0 truncate text-base font-medium">{title}</h2>
				{close}
			</OverlayHeader>
		)}>
			<div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-y-auto"><ChildTranscript api={api} id={child.id} /></div>
		</OverlayShell>
	);
}
