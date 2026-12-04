"use client";
// The paged ask sheet (TH-11, TH-14.91): one page at a time, Next saves the page as a draft, Submit sends the page on screen with the note.
// Data goes through the thread hooks only (useSaveCardPage, useCardNote, useSubmitCard). Image bind has no control yet: gap listed in the report.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { stepsKey } from "@wolfpack/protocol";
import { Field } from "../../../../shared/ui/form";
import { useCardNote, useSaveCardPage, useSubmitCard } from "../../hooks";
import { actionLabel, missingHint, missingNames, progressPercent } from "../../model/ask-flow";
import { draftAnswers, initialDraft, visibleSteps, type CardDraft } from "../../model/thread-cards";
import { FieldInput } from "../AskCardSimple";

const NOTE_DEBOUNCE_MS = 400;
const errorText = (e: unknown, fallback: string): string => {
	const x = e as { status?: number; message?: string } | null;
	if (x?.status === 409) return "The questions changed, check your answers.";
	if (x?.status === 404) return "This question set is gone.";
	return x?.message || fallback;
};

export interface AskSheetProps {
	threadId: string;
	pending: PendingCard;
	/** Called when the owner puts the questions away; the note typed so far is handed back to be kept as a draft. */
	onCollapse?(note: string): void;
	onSkip?(): void;
}

export function AskSheet({ threadId, pending, onCollapse, onSkip }: AskSheetProps): ReactNode {
	const { card, callId } = pending;
	const save = useSaveCardPage(threadId, callId);
	const noteSave = useCardNote(threadId, callId);
	const submit = useSubmitCard(threadId, callId);
	const [draft, setDraft] = useState<CardDraft>(() => initialDraft(card, pending.pageAnswers ?? pending.draft));
	const [page, setPage] = useState(pending.pageIndex ?? 0);
	const [note, setNote] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [armed, setArmed] = useState(false);
	const sending = useRef(false);
	const steps = visibleSteps(card, draft);
	const cur = Math.min(page, Math.max(0, steps.length - 1));
	const missing = missingNames(card, draft, cur);
	const last = cur >= steps.length - 1;
	const key = stepsKey(card);
	const busy = save.busy || submit.busy;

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
		setPage(to);
		const r = await save.run({ page: from, body: { answers: draftAnswers({ ...card, fields: steps[from]?.fields ?? [] }, draft), goto: to, stepsKey: key } });
		if (!r.ok) { setPage(from); setError(errorText(r.error, `Could not save the page (${(r.error as { status?: number }).status ?? "error"}).`)); } else setError(null);
	};
	const send = async () => {
		if (sending.current) return; // one Send posts once
		if (missing.length > 0) {
			if (note.trim() === "") return;
			if (!armed) { setArmed(true); return; }
		}
		sending.current = true;
		try {
			const r = await submit.run({ answers: draftAnswers(card, draft), stepsKey: key, ...(note.trim() ? { note: { text: note.trim() } } : {}) });
			if (r.ok) { setNote(""); setError(null); } else setError(errorText(r.error, "Could not send. Your note and answers are kept."));
		} finally { sending.current = false; }
	};
	const label = armed ? "Send anyway?" : actionLabel(cur, steps.length);
	return (
		<section role="group" aria-label={card.title ?? "Questions waiting"} className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
			<header className="flex items-center justify-between gap-2">
				<p className="min-w-0 truncate font-medium">{steps[cur]?.title ?? card.title ?? "Questions waiting"}</p>
				<span className="shrink-0 text-xs text-muted-foreground">{cur + 1} of {steps.length} · {progressPercent(card, draft)}%</span>
				{onCollapse && <button type="button" onClick={() => onCollapse(note)} className="min-h-11 shrink-0 rounded-md px-2 text-xs underline md:min-h-9">Put the questions away</button>}
			</header>
			{(steps[cur]?.fields ?? []).map((f) => (
				<Field key={f.id} label={f.label} {...(f.description ? { hint: f.description } : {})}>
					<FieldInput field={f} draft={draft} setDraft={setDraft} disabled={busy} />
				</Field>
			))}
			<textarea aria-label="Add a note to your answers…" placeholder="Add a note to your answers…" value={note} onChange={(e) => setNote(e.target.value)} className="min-h-11 rounded-md border border-input bg-background p-2 text-sm" />
			{missing.length > 0 && <p role="status" className="text-xs text-muted-foreground">{missingHint(missing, armed)}</p>}
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
			<div className="flex gap-2">
				{cur > 0 && <button type="button" disabled={busy} onClick={() => void move(cur - 1)} className="min-h-11 rounded-md border border-input px-4 md:min-h-9">Back</button>}
				<button type="button" aria-label={armed ? `Send anyway? ${missingHint(missing, true)}` : label} disabled={busy || (missing.length > 0 && note.trim() === "")} onClick={() => (last ? void send() : void move(cur + 1))} className="min-h-11 rounded-md bg-primary px-4 font-medium text-primary-foreground disabled:opacity-50 md:min-h-9">{label}</button>
				{onSkip && <button type="button" disabled={busy} onClick={onSkip} className="min-h-11 rounded-md border border-input px-4 md:min-h-9">Skip</button>}
			</div>
		</section>
	);
}
