"use client";
// Where the paged ask sheet is mounted: above the composer on the Thread page (dockStack) and in the floating bar (slot "chatbar.ask").
import { useState, type ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { useThreadApi } from "../../hooks";
import { useSharedThreadSession } from "../../model/session";
import type { ThreadMount } from "../extension-points";
import { AskSheet } from "./AskSheet";

/** The oldest paged card waiting on the thread (wolfd order); the cursor is the call id, so a refetch never jumps to another card. */
export const firstPaged = (cards: readonly PendingCard[]): PendingCard | undefined => cards.find((c) => c.card.paged);

function Sheet({ threadId, cards, onSkip }: { threadId: string; cards: readonly PendingCard[]; onSkip(callId: string): void }): ReactNode {
	const paged = cards.filter((c) => c.card.paged);
	// The cursor is the call id, so a refetch or a settle elsewhere never jumps to another card.
	const [cursor, setCursor] = useState<string | null>(null);
	if (paged.length === 0) return null;
	const at = Math.max(0, paged.findIndex((c) => c.callId === cursor));
	const p = paged[at]!;
	const go = (d: number) => setCursor(paged[(at + d + paged.length) % paged.length]!.callId);
	const own = !p.threadId || p.threadId === threadId;
	return (
		<div className="mx-auto w-full max-w-3xl px-3 pb-2">
			<AskSheet key={p.callId} threadId={p.threadId || threadId} pending={p} {...(own ? { onSkip: () => onSkip(p.callId) } : {})} queue={{ index: at, total: paged.length, who: own ? "you" : p.threadId, onPrev: () => go(-1), onNext: () => go(1) }} />
		</div>
	);
}

/** The Thread page mount: one line in `dockStack`. */
export const AskDock: ThreadMount = ({ ctx }) => <Sheet threadId={ctx.id} cards={ctx.snapshot.cards} onSkip={(c) => void ctx.session.skipCard(c)} />;

function BarInner({ threadId }: { threadId: string }): ReactNode {
	const api = useThreadApi();
	if (!api) return null;
	return <BarBound api={api} threadId={threadId} />;
}
function BarBound({ api, threadId }: { api: NonNullable<ReturnType<typeof useThreadApi>>; threadId: string }): ReactNode {
	const { session, snapshot } = useSharedThreadSession(api, threadId);
	return <Sheet threadId={threadId} cards={snapshot.cards} onSkip={(c) => void session.skipCard(c)} />;
}

/** The floating bar's slot view ("chatbar.ask"): the sheet for the attached thread. */
export function AskBarSlot({ threadId }: { wolf: string; threadId: string }): ReactNode {
	return <BarInner threadId={threadId} />;
}
