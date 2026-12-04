// OS notice when a wolf has answered: a thread of the owner's that was working and is now idle. A thread that stops because it needs the
// owner is NOT a reply here: the needs-you bell notifies that one, so the owner is never told twice.
import type { AnyThreadSummary } from "@wolfpack/protocol";

export interface ReplyNotice {
	id: string;
	wolf: string;
	title: string;
}

/** The threads that went from busy to idle between two reads. Sub-agents, closed threads and a thread seen for the first time never count. */
export function finishedReplies(before: readonly AnyThreadSummary[] | null, after: readonly AnyThreadSummary[]): ReplyNotice[] {
	if (!before) return [];
	const was = new Map(before.map((t) => [t.id, t.status] as const));
	return after
		.filter((t) => was.get(t.id) === "busy" && t.status === "idle" && t.parentThreadId === undefined && t.kind !== "subagent" && !t.closed)
		.map((t) => ({ id: t.id, wolf: t.wolf, title: t.title }));
}
