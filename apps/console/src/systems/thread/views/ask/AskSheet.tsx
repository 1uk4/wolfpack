"use client";
// The paged ask sheet (TH-11, TH-14.91): one page at a time, Next saves the page as a draft, Submit sends the page on screen with the note.
// Data goes through the thread hooks only (useSaveCardPage, useCardNote, useSubmitCard). Image bind has no control yet: gap listed in the report.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { PendingCard } from "@wolfpack/protocol";
import { Field } from "../../../../shared/ui/form";
import { useBindCardText, useCardNote, useSkipCard, useSaveCardPage, useSubmitCard } from "../../hooks";
import { actionLabel, missingHint, missingNames, progressPercent, stepsKeyOf } from "../../model/ask-flow";
import { clampPage } from "../../model/ask-dock";
import { draftAnswers, initialDraft, visibleSteps, type CardDraft } from "../../model/thread-cards";
import { appendTranscript, type DictationEnv } from "../../model/dictation";
import { MicButton } from "../MicButton";
import { useDictation } from "../useDictation";
import { FieldInput } from "../AskCardSimple";
import { closeAskNote, openAskNote, setAskInline, setAskNote, useAskDropRefusals, useAskNote } from "../../../../shared/chat-bar/ask-note";

const NOTE_DEBOUNCE_MS = 400;
const errorText = (e: unknown, fallback: string): string => {
	const x = e as { status?: number; message?: string } | null;
	if (x?.status === 409) return "The questions changed, check your answers.";
	if (x?.status === 404) return "This question set is gone.";
	return x?.message || fallback;
};

/** What one card keeps while the owner looks at another (TH-11.18). */
export interface KeptAsk { draft: CardDraft; page: number; note: string }

export interface AskSheetProps {
	/** The card belongs to another thread: Skip goes to that thread through the v1 skip op. */
	skipForeign?: boolean;
	/** The dictation environment; with it the note gets a mic (TH-11.20). */
	dictationEnv?: DictationEnv;
	/** State kept from an earlier visit; fields the server answered meanwhile win over it. */
	kept?: KeptAsk;
	/** Called on leaving the card (unmount) with the latest state. */
	onKeep?(k: KeptAsk): void;
	threadId: string;
	pending: PendingCard;
	/** Called when the owner puts the questions away; the note typed so far is handed back to be kept as a draft. */
	onCollapse?(note: string): void;
	onSkip?(): void;
	/** Several paged asks wait (oldest first): the cursor is held by call id in the host; prev/next wrap around. */
	queue?: { index: number; total: number; who: string; onPrev(): void; onNext(): void };
}

export function AskSheet({ threadId, pending, onCollapse, onSkip, queue, kept, onKeep, dictationEnv, skipForeign }: AskSheetProps): ReactNode {
	const { card, callId } = pending;
	const save = useSaveCardPage(threadId, callId);
	const noteSave = useCardNote(threadId, callId);
	const submit = useSubmitCard(threadId, callId);
	const skipOther = useSkipCard(threadId, callId);
	const bind = useBindCardText(threadId, callId);
	const [picked, setDraft] = useState<CardDraft>(() => { const server = initialDraft(card, pending.pageAnswers ?? pending.draft); if (!kept) return server; const served = pending.pageAnswers ?? pending.draft ?? {}; const own = Object.fromEntries(Object.entries(kept.draft).filter(([id]) => !(id in served))); return { ...server, ...own }; });
	// TH-11.6 / .19: text in the inline answer composer is held for one question and counts as its answer at once.
	const [replyTo, setReplyTo] = useState<string | null>(null);
	const [reply, setReply] = useState("");
	const draft: CardDraft = replyTo && reply.trim() !== "" ? { ...picked, [replyTo]: { value: reply } } : picked;
	const [page, setPage] = useState(kept?.page ?? pending.pageIndex ?? 0);
	// TH-11.21: a page the server moved (another tab, a reload) is followed; an unchanged value leaves the local page alone.
	const serverPage = useRef(pending.pageIndex ?? 0);
	useEffect(() => { const now = pending.pageIndex ?? 0; if (now !== serverPage.current) { serverPage.current = now; setPage(now); } }, [pending.pageIndex]);
	const [note, setNote] = useState(kept?.note ?? "");
	const [error, setError] = useState<string | null>(null);
	const [armed, setArmed] = useState(false);
	const [held, setHeld] = useState<string | null>(null);
	const sending = useRef(false);
	// TH-11.18: the latest state is handed to the host when this card is left.
	const latest = useRef<KeptAsk>({ draft: picked, page, note });
	latest.current = { draft: picked, page, note };
	useEffect(() => () => onKeep?.(latest.current), []); // eslint-disable-line react-hooks/exhaustive-deps
	// Dictated words join the latest note (read through a ref so a flush right after a keystroke loses nothing).
	const noteRef = useRef(note);
	noteRef.current = note;
	// TH-14.49/.91: the bar's composer is this note while the sheet is open (shared store, keyed by thread and call id); an edit in either place shows in the other.
	const shared = useAskNote(threadId, callId);
	useEffect(() => { openAskNote(threadId, callId, noteRef.current); return () => closeAskNote(threadId, callId); }, [threadId, callId]);
	// TH-01.29: the page routes a file drop to the inline answer or the note when they are open; the sheet can't bind images yet, so it shows the attach button's label.
	useEffect(() => { setAskInline(threadId, callId, replyTo !== null); }, [replyTo]); // eslint-disable-line react-hooks/exhaustive-deps
	const refusals = useAskDropRefusals(threadId);
	useEffect(() => { setAskNote(threadId, callId, note); }, [note]); // eslint-disable-line react-hooks/exhaustive-deps
	useEffect(() => { if (shared !== undefined && shared !== noteRef.current) { noteRef.current = shared; setNote(shared); } }, [shared]);
	const dictation = useDictation(dictationEnv, (words) => { const next = appendTranscript(noteRef.current, words); noteRef.current = next; setNote(next); });
	const steps = visibleSteps(card, draft);
	const cur = clampPage(page, steps.length);
	const missing = missingNames(card, draft, cur);
	const last = cur >= steps.length - 1;
	const key = stepsKeyOf(card);
	const busy = save.busy || submit.busy;
	// TH-14.102/.104: a brief has no questions (OK acknowledges it); one required confirm (task_done) cannot be skipped or waved through with a note.
	const brief = card.fields.length === 0 ? card.brief : undefined;
	const onlyField = card.fields.length === 1 ? card.fields[0] : undefined;
	const required = onlyField?.kind === "confirm" && !onlyField.optional;

	// The note is saved 400 ms after the last keystroke; never while a submit is in flight (wolfd has claimed the card).
	useEffect(() => {
		if (submit.busy) return;
		const t = setTimeout(() => { void noteSave.run(note === "" ? {} : { text: note }).then((r) => { if (!r.ok) setError("Could not save the note."); }); }, NOTE_DEBOUNCE_MS);
		return () => clearTimeout(t);
	}, [note]); // eslint-disable-line react-hooks/exhaustive-deps
	const missingKey = missing.join(",");
	useEffect(() => setArmed(false), [note, cur, missingKey]);

	const move = async (to: number) => {
		const from = cur;
		holdReply();
		if (picked !== draft) { setDraft(draft); setReply(""); setReplyTo(null); }
		setPage(to);
		const r = await save.run({ page: from, body: { answers: draftAnswers({ ...card, fields: steps[from]?.fields ?? [] }, draft), goto: to, stepsKey: key } });
		if (!r.ok) { setPage(from); setError(errorText(r.error, `Could not save the page (${(r.error as { status?: number }).status ?? "error"}).`)); } else setError(null);
	};
	const holdReply = () => { if (replyTo && reply.trim() !== "") void bind.run({ qid: replyTo, body: { text: reply.trim(), stepsKey: key } }); };
	const send = async () => {
		if (sending.current) return; // one Send posts once
		if (missing.length > 0) {
			if (required || note.trim() === "") return;
			if (!armed) { setArmed(true); return; }
		}
		sending.current = true;
		holdReply();
		try {
			const r = await submit.run({ answers: draftAnswers(card, draft), stepsKey: key, ...(note.trim() ? { note: { text: note.trim() } } : {}) });
			if (r.ok) { setNote(""); setError(null); { const d = (r.data as { disposition?: string } | null)?.disposition; setHeld(d === "queued" ? "Held until the other cards are answered. You can still change it." : d === "steered" ? "Sent into the running turn." : null); } } else setError(errorText(r.error, "Could not send. Your note and answers are kept."));
		} finally { sending.current = false; }
	};
	const label = armed ? "Send anyway?" : brief ? "OK" : actionLabel(cur, steps.length);
	return (
		<section role="group" aria-label={card.title ?? "Questions waiting"} data-testid="ask-sheet" data-call-id={callId} data-page={cur} className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-card text-sm text-card-foreground">
			<div role="progressbar" aria-label="Progress through the questions" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent(card, draft)} data-testid="ask-progress" className="h-0.5 w-full shrink-0 bg-border">
				<div className="h-full bg-(color:--wolf-accent,var(--primary)) transition-[width]" style={{ width: `${progressPercent(card, draft)}%` }} />
			</div>
			<header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 pb-2.5 pt-3">
				<span className="flex min-w-0 items-center gap-1">
					{cur > 0 && <button type="button" data-testid="ask-back" disabled={busy} onClick={() => void move(cur - 1)} className="-ml-1.5 flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 font-ui text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40 max-md:min-h-11 max-md:min-w-11 max-md:justify-center"><ChevronLeftIcon aria-hidden className="size-3.5" />Back</button>}
					<span data-testid="ask-page-title" className="truncate text-sm font-semibold">{steps[cur]?.title ?? card.title ?? "Questions waiting"}</span>
				</span>
				<span className="flex shrink-0 items-center gap-1">
					{queue && queue.total > 1 && (
						<span data-testid="ask-queue" className="flex items-center gap-0.5 font-ui text-xs text-muted-foreground">
							<button type="button" aria-label="Previous question set" onClick={queue.onPrev} className="flex size-6 items-center justify-center rounded-md hover:bg-accent max-md:min-h-11 max-md:min-w-11"><ChevronLeftIcon aria-hidden className="size-3.5" /></button>
							<span className="max-w-[40vw] truncate">{queue.index + 1} of {queue.total} · {queue.who}</span>
							<button type="button" aria-label="Next question set" onClick={queue.onNext} className="flex size-6 items-center justify-center rounded-md hover:bg-accent max-md:min-h-11 max-md:min-w-11"><ChevronRightIcon aria-hidden className="size-3.5" /></button>
						</span>
					)}
					{!brief && <span data-testid="ask-page-count" className="font-ui text-xs text-muted-foreground">{cur + 1} of {steps.length}</span>}
					{onCollapse && <button type="button" data-testid="ask-collapse" aria-label="Collapse the questions" onClick={() => { onCollapse(note); setNote(""); void noteSave.run({}); }} className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:min-h-11 max-md:min-w-11"><ChevronDownIcon aria-hidden className="size-4" /></button>}
				</span>
			</header>
			<div data-testid="ask-body" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
			{brief && <p className="font-medium">{brief.headline}</p>}
			{(steps[cur]?.fields ?? []).map((f) => (
				<Field key={f.id} label={f.label} {...(f.description ? { hint: f.description } : {})}>
					<FieldInput field={f} draft={picked} setDraft={setDraft} disabled={busy} />
					<button type="button" aria-label={`Reply to ${f.label}`} onClick={() => { setReplyTo(f.id); setReply(""); }} className="min-h-11 self-start px-1 text-xs underline md:min-h-9">Reply here</button>
				</Field>
			))}
			</div>
			<div className="flex shrink-0 flex-col gap-2 border-t p-3">
			{replyTo && <p className="flex items-center gap-1 text-xs">Replying to: {card.fields.find((f) => f.id === replyTo)?.label}<button type="button" aria-label="Remove reply target" onClick={() => { setReplyTo(null); setReply(""); }} className="min-h-11 min-w-11 md:min-h-9 md:min-w-9">×</button></p>}
			<textarea aria-label={replyTo ? "Your answer" : "Add a note to your answers…"} placeholder={replyTo ? "Type your answer…" : "Add a note to your answers…"} value={replyTo ? reply : note} onChange={(e) => (replyTo ? setReply(e.target.value) : setNote(e.target.value))} className="min-h-11 rounded-md border border-input bg-background p-2 text-sm" />
			{dictationEnv && !replyTo && <div className="flex items-center gap-2"><MicButton phase={dictation.phase} keyMissing={dictation.keyMissing} onToggle={dictation.toggle} /></div>}
			{missing.length > 0 && <p role="status" className="text-xs text-muted-foreground">{missingHint(missing, armed)}</p>}
			{held && <p role="status" className="text-xs text-muted-foreground">{held}</p>}
			<button type="button" disabled title="Needs the bindCardText op with attachments" aria-label="Attach an image (needs the bindCardText image op)" className="min-h-11 self-start rounded-md border border-input px-3 text-xs opacity-50 md:min-h-9">Attach image</button>
			{refusals > 0 && <p role="status" data-testid="ask-drop-refused" className="text-xs text-muted-foreground">Attach an image (needs the bindCardText image op)</p>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex gap-2">
				<button type="button" aria-label={armed ? `Send anyway? ${missingHint(missing, true)}` : label} disabled={busy || (missing.length > 0 && (required || note.trim() === ""))} onClick={() => (last ? void send() : void move(cur + 1))} data-testid="ask-next" className="ml-auto min-h-11 rounded-md bg-(color:--wolf-accent,var(--primary)) px-4 font-medium text-primary-foreground disabled:opacity-50 md:min-h-9">{label}</button>
				{skipForeign && !onSkip && !required && <button type="button" disabled={busy || skipOther.busy} onClick={() => void skipOther.run().then((r) => { if (!r.ok) setError(errorText(r.error, "Could not skip.")); })} className="min-h-11 rounded-md border border-input px-4 md:min-h-9">Skip</button>}
				{onSkip && !required && <button type="button" disabled={busy} onClick={onSkip} className="min-h-11 rounded-md border border-input px-4 md:min-h-9">Skip</button>}
			</div>
			</div>
		</section>
	);
}
