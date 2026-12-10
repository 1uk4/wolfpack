"use client";
// Where the paged ask sheet is mounted: only in the floating bar (slot "chatbar.ask"); the Thread page has no dock sheet.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsWide } from "../../../../shared/ui/use-media";
import { OverlayHeader, OverlayShell } from "../OverlayShell";
import type { PendingCard } from "@wolfpack/protocol";
import { useMemo } from "react";
import { useComposerDeps, useDraftPort, useThreadApi } from "../../hooks";
import { createDrafts } from "../../model/drafts";
import { appendTranscript } from "../../model/dictation";
import { useSharedThreadSession } from "../../model/session";
import { AskSheet, type KeptAsk } from "./AskSheet";
import { useSupersededAsks } from "../../../../shared/chat-bar/ask-note";
import { dockIndex } from "../../model/ask-dock";

/** The oldest paged card waiting on the thread (wolfd order); the cursor is the call id, so a refetch never jumps to another card. */
export const firstPaged = (cards: readonly PendingCard[]): PendingCard | undefined => cards.find((c) => c.card.paged);

/**
 * The paged cards that can still be answered. The wolf asks one questionnaire at a time, so when it sends a new one on this thread
 * the older ones of the thread itself are replaced (the server only tells us later, and their answers would be refused as gone).
 * Cards of a subagent or another thread are separate queues and stay.
 */
export function livePaged(cards: readonly PendingCard[], threadId: string): PendingCard[] {
	const paged = cards.filter((c) => c.card.paged);
	const own = (c: PendingCard) => (!c.threadId || c.threadId === threadId) && c.source?.kind !== "subagent";
	const newest = paged.filter(own).at(-1);
	return paged.filter((c) => !own(c) || c === newest);
}

export function Sheet({ threadId, cards, onSkip, collapsed = false, inBar = false }: { threadId: string; cards: readonly PendingCard[]; onSkip(callId: string): void; /** Rendered by the floating or docked bar: on a wide screen the sheet opens expanded in the bar's own frame. */ inBar?: boolean; /** The bar dock: a card shows as a chip until the owner taps it, then the bar expands into the question. */ collapsed?: boolean }): ReactNode {
	const closed = useSupersededAsks();
	const paged = livePaged(cards, threadId).filter((c) => !closed.has(c.callId));
	// The cursor is the call id, so a refetch or a settle elsewhere never jumps to another card.
	const [cursor, setCursor] = useState<string | null>(null);
	// Cards the owner put away (TH-11.5, .17): a reopen strip stands in; a new card opens expanded.
	const [away, setAway] = useState<ReadonlySet<string>>(new Set());
	// Dock mode: cards the owner tapped open (everything else stays a chip).
	const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
	// TH-11.18: each card keeps its answers, page and note while another is shown; cards no longer queued lose theirs.
	const kept = useRef(new Map<string, KeptAsk>());
	for (const id of [...kept.current.keys()]) if (!paged.some((c) => c.callId === id)) kept.current.delete(id);
	const wide = useIsWide();
	const port = useDraftPort();
	const { dictationEnv } = useComposerDeps();
	const drafts = useMemo(() => createDrafts(port), [port]);
	// TH-11.17: the note goes to the thread's normal draft once, then leaves the card.
	const handOff = (note: string) => {
		if (note.trim() === "") return;
		void drafts.load(threadId).then((old) => { drafts.set(threadId, appendTranscript(old, note.trim())); return drafts.flush(); });
	};
	// TH-14.24: the composer taking focus (the page's field or the bar's) folds the open ask; the reopen strip stands in.
	const openId = useRef<string | null>(null);
	openId.current = paged.length === 0 ? null : paged[dockIndex(paged, cursor)]!.callId;
	useEffect(() => {
		const onFocus = (e: Event) => {
			const t = e.target as Element | null;
			const id = openId.current;
			// The bar's composer in note mode IS this ask's note box and Next/Submit: focusing it (a pointer press on Send) must not fold the ask.
			if (id && !t?.closest?.("[data-ask-note]") && t?.closest?.('[data-chat-composer], [data-testid="composer-field"]')) { setAway((a) => new Set(a).add(id)); setOpened((o) => { const n = new Set(o); n.delete(id); return n; }); }
		};
		document.addEventListener("focusin", onFocus);
		return () => document.removeEventListener("focusin", onFocus);
	}, []);
	if (paged.length === 0) return null;
	const at = dockIndex(paged, cursor);
	const p = paged[at]!;
	const go = (d: number) => setCursor(paged[(at + d + paged.length) % paged.length]!.callId);
	const own = !p.threadId || p.threadId === threadId;
	const putAway = () => { setAway((a) => new Set(a).add(p.callId)); setOpened((o) => { const n = new Set(o); n.delete(p.callId); return n; }); };
	const sheet = <AskSheet key={p.callId} drafts={drafts} {...(inBar && wide ? { bare: true } : {})} threadId={p.threadId || threadId} pending={p} {...(dictationEnv ? { dictationEnv } : {})} {...(kept.current.has(p.callId) ? { kept: kept.current.get(p.callId)! } : {})} onKeep={(k) => kept.current.set(p.callId, k)} onCollapse={(note) => { handOff(note); putAway(); }} {...(own ? { onSkip: () => onSkip(p.callId) } : { skipForeign: true })} queue={{ index: at, total: paged.length, who: own ? "you" : p.threadId, onPrev: () => go(-1), onNext: () => go(1) }} />;
	const chip = collapsed && !(inBar && wide);
	if (chip ? !opened.has(p.callId) : away.has(p.callId)) {
		return (
			<div className="mx-auto w-full max-w-3xl px-3 pb-2">
				<button type="button" data-testid="ask-reopen" onClick={() => { setAway((a) => { const n = new Set(a); n.delete(p.callId); return n; }); setOpened((o) => new Set(o).add(p.callId)); }} className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-(color:--wolf-accent,theme(colors.amber.500))/40 bg-card px-3 text-left font-ui text-sm"><span className="min-w-0 truncate">{p.card.title ?? "Questions waiting"}{paged.length > 1 ? ` · ${at + 1} of ${paged.length}` : ""}</span><span className="shrink-0 text-xs text-muted-foreground">Tap to answer</span></button>
			</div>
		);
	}
	// The bar hosts the questionnaire on a wide screen (old chat-bar look: ask on top, composer below, one wolf-colour frame).
	if (inBar && wide) {
		return <div data-testid="ask-sheet-host" className="flex min-h-0 flex-1 basis-auto flex-col overflow-hidden bg-card" style={{ maxHeight: "calc(var(--dvh) * 0.55)" }}>{sheet}</div>;
	}
	if (!wide && !collapsed) {
		return createPortal(
			<OverlayShell label="Questions waiting" testId="ask-sheet-modal" closeTestId="ask-sheet-modal-close" onClose={putAway}
				header={(close) => <OverlayHeader className="flex items-center gap-2 pb-3"><h2 className="min-w-0 flex-1 truncate text-sm font-medium">Questions waiting</h2>{close}</OverlayHeader>}>
				<div className="min-h-0 flex-1 overflow-y-auto">{sheet}</div>
			</OverlayShell>,
			document.body,
		);
	}
	return <div className="mx-auto w-full max-w-3xl px-3 pb-2">{sheet}</div>;
}

function BarInner({ threadId }: { threadId: string }): ReactNode {
	const api = useThreadApi();
	if (!api) return null;
	return <BarBound api={api} threadId={threadId} />;
}
function BarBound({ api, threadId }: { api: NonNullable<ReturnType<typeof useThreadApi>>; threadId: string }): ReactNode {
	const { session, snapshot } = useSharedThreadSession(api, threadId);
	return <Sheet collapsed inBar threadId={threadId} cards={snapshot.cards} onSkip={(c) => void session.skipCard(c)} />;
}

/** The floating bar's slot view ("chatbar.ask"): the sheet for the attached thread. */
export function AskBarSlot({ threadId }: { wolf: string; threadId: string }): ReactNode {
	return <BarInner threadId={threadId} />;
}
