"use client";
import { pinToComposer as pinToComposerBack, clearPins, getPins, subscribePins, unpin, withPins } from "../../core/workspaces/pin-bus";

/**
 * The expanded bar's input half (field, draft, attachments, send, stop). ChatBar mounts it only while the bar is open and not on the attached
 * thread's own page, so the draft never runs beside the page composer; on every mount it re-reads the draft, so text typed on the page shows here.
 *
 * Built over the thread system's pieces (attachments model, drafts, key rules, AttachmentChips) with the bar's own layout. It does not use the
 * thread page's Composer: that one owns its dictation run, and the bar's run must outlive this component (it unmounts when the bar shrinks).
 * `dictation` therefore comes from ChatBar (`useBarDictation`); this component shows its strip and registers where the transcript lands.
 *
 * The phone is voice-first: with nothing to send the send button is a large mic, the field is a "Tap to type, or talk" button until it is
 * opened or has text, and while a run is live the transcript heard so far stands where the field is (with the meter).
 * Space (hold to dictate and send on release) fires `wolfpack:dictation-autosend`, which this composer answers for its own thread.
 *
 * F17e: not carried over yet: the questionnaire note mode (the sheet's note box taking this field).
 */
import { ArrowUpIcon, Loader2Icon, MicIcon, PaperclipIcon, SquareIcon, XIcon } from "lucide-react";
import type { Attachment } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { bindingForAction, formatBinding } from "../../core/ui/keyboard";
import type { AttachedRef } from "../../core/thread/chat-bar";
import { appendTranscript } from "../../systems/thread/model/dictation";
import { createAttachments, PICKER_ACCEPT } from "../../systems/thread/model/attachments";
import { keyAction, mergeRestore, replaceHint } from "../../systems/thread/model/composer-rules";
import type { Drafts } from "../../systems/thread/model/drafts";
import type { ThreadSession } from "../../systems/thread/model/session";
import { AttachmentChips } from "../../systems/thread/views/AttachmentChips";
import { cn } from "../ui/cn";
import { useAttachedThread } from "./attached-thread";
import type { AskAction } from "./ask-note";
import { useRegisterBarDrop } from "./bar-drop";
import { DICTATION_KEYLESS, DictationBar, LiveMeter, openDeepgramKeyInPack, setDictationFocus, type BarDictation } from "./bar-dictation";
import { DICTATION_AUTOSEND_EVENT, setSpaceContext } from "./space-dictation";

const isTouch = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export interface ChatBarComposerProps {
	/** The bar is the thread page's composer (docked): the page hands its drops to this composer. */
	docked?: boolean;
	/** The phone dock. */
	phone?: boolean;
	target: AttachedRef;
	title: string;
	/** The attached thread's open cards (paged asks included): the hint says what a typed message does to them. */
	openCards?: readonly { card: { tool: string; paged?: boolean } }[];
	/** A card is open: the send button reads "Reply instead". */
	cardOpen?: boolean;
	/** True while a send is in flight (the swap pill waits, so a failed send still has this composer to restore into). */
	onSending?: (v: boolean) => void;
	/** A free-text send went out: any open card is superseded. */
	onReplied?: () => void;
	/** The bar's own dictation run. */
	dictation: BarDictation;
	/** Where the finished transcript lands while this composer is mounted (null on unmount; ChatBar then writes the draft). */
	registerAppend: (fn: ((t: string) => void) | null) => void;
	/** The attached thread's shared session. */
	session: Pick<ThreadSession, "send" | "steer" | "abort">;
	/** The session's own turn is running (streaming or submitted): the bar steers even when the thread list still reads idle. */
	running?: boolean;
	/** Where a send the wolf refused comes back to (the shared session's onSendFailed lands here; null on unmount). */
	registerRestore?: (fn: ((text: string, attachments?: readonly Attachment[]) => void) | null) => void;
	/** The shared session's own send error (a refused send, "A turn is already running"): shown above the field. */
	sendError?: string | null;
	/** Uploads one image to the attached thread. Absent: attaching is off. */
	upload?: (file: File) => Promise<Attachment>;
	drafts: Drafts;
	/** A paged ask waits (TH-14.25, .49, .112): the field writes the ask's note instead of the draft, and nothing is sent from here. */
	noteMode?: { note: string; onNote(v: string): void; /** The open sheet's Next / Submit: the send button turns into it (old chat bar). */ action?: AskAction };
}

export default function ChatBarComposer({ docked = false, phone = false, target, title, cardOpen = false, openCards = [], sendError = null, running = false, registerRestore, onSending, onReplied, dictation, registerAppend, session, upload, drafts, noteMode }: ChatBarComposerProps) {
	const api = useAttachedThread()!;
	const busy = api.working || running;
	const key = target.threadId;
	const hint = noteMode ? null : replaceHint(openCards);
	const [draftValue, setValue] = useState("");
	const value = noteMode ? noteMode.note : draftValue;
	const pins = useSyncExternalStore(subscribePins, getPins, getPins);
	const valueRef = useRef("");
	const noteRef = useRef(noteMode);
	noteRef.current = noteMode;
	const fieldRef = useRef<HTMLTextAreaElement | null>(null);
	const picker = useRef<HTMLInputElement | null>(null);
	const sending = useRef(false);
	const [error, setError] = useState<string | null>(null);
	// The phone's voice-first field: opened by a tap on the "Tap to type, or talk" button.
	const [typing, setTyping] = useState(false);
	const chips = useMemo(() => createAttachments((f) => (upload ? upload(f) : Promise.reject(new Error("Attaching is not available.")))), [upload]);
	useEffect(() => () => chips.clear(), [chips, key]);
	const items = useSyncExternalStore(chips.subscribe, chips.items, chips.items);
	const waiting = api.pageAttachments?.threadId === target.threadId && items.length === 0 ? api.pageAttachments.count : 0;
	const text = value.trim();
	// The count of images held (error chips excluded) is the thread's pending attachments, as the page composer published it (TH-01.35).
	const pending = items.filter((c) => c.status !== "error").length;
	const { setPageAttachments } = api;
	useEffect(() => {
		setPageAttachments(key, pending);
		return () => setPageAttachments(key, 0);
	}, [setPageAttachments, key, pending]);
	const canSend = !noteMode && (text !== "" || items.length > 0 || pins.length > 0);
	const held = canSend && chips.take() === null;

	const put = useCallback((next: string) => {
		valueRef.current = next;
		setValue(next);
		drafts.set(key, next);
	}, [drafts, key]);

	// Every mount re-reads the saved draft; what was typed before it loaded wins.
	useEffect(() => {
		let gone = false;
		valueRef.current = "";
		setValue("");
		void drafts.load(key).then((saved) => {
			if (!gone && saved !== "" && valueRef.current === "") {
				valueRef.current = saved;
				setValue(saved);
			}
		});
		return () => {
			gone = true;
			void drafts.flush();
		};
	}, [drafts, key]);

	// Dictation: the transcript lands here while mounted; starting a run moves the caret into the field.
	useEffect(() => {
		registerAppend((words) => { const n = noteRef.current; if (n) n.onNote(appendTranscript(n.note, words)); else put(appendTranscript(valueRef.current, words)); });
		return () => registerAppend(null);
	}, [registerAppend, put]);
	useEffect(() => {
		setDictationFocus(() => {
			const el = fieldRef.current;
			if (!el) return;
			el.focus();
			el.setSelectionRange(el.value.length, el.value.length);
		});
		return () => setDictationFocus(null);
	}, []);

	// A drop on the bar (or, docked, anywhere on the page) attaches here.
	const addFiles = useCallback((files: File[]) => chips.add(files), [chips]);
	useRegisterBarDrop(addFiles, docked);

	// A send the wolf refused (busy, offline): the text and images come back, then whatever was typed since.
	useEffect(() => {
		registerRestore?.((failed, attachments) => {
			put(mergeRestore(failed, valueRef.current));
			if (attachments?.length) chips.restore(attachments);
		});
		return () => registerRestore?.(null);
	}, [registerRestore, put, chips]);

	const send = useCallback(async () => {
		if (sending.current) return;
		const pinned = getPins();
		const out = withPins(valueRef.current.trim(), pinned);
		const refs = chips.take();
		if (refs === null || (out === "" && refs.length === 0)) return;
		sending.current = true;
		put("");
		clearPins();
		chips.clear();
		setError(null);
		api.markSent();
		onSending?.(true);
		try {
			if (busy) await session.steer(out, refs.length ? refs : undefined);
			else await session.send({ text: out, ...(refs.length ? { attachments: refs } : {}) });
			onReplied?.();
		} catch {
			api.clearSent();
			setError("Could not send.");
			pinned.forEach((x) => pinToComposerBack(x));
			put(mergeRestore(out, valueRef.current));
			if (refs.length) chips.restore(refs);
		} finally {
			sending.current = false;
			onSending?.(false);
		}
	}, [api, busy, chips, onReplied, onSending, put, session]);

	// Space-hold dictation: the press names this thread and the draft (typed text means Space is typing); the release fires the autosend for it.
	const sendRef = useRef<() => Promise<void>>(async () => {});
	sendRef.current = send;
	useEffect(() => {
		setSpaceContext(() => ({ thread: { wolf: target.wolf, threadId: target.threadId }, draft: valueRef.current }));
		return () => setSpaceContext(null);
	}, [target.wolf, target.threadId]);
	useEffect(() => {
		const onAutosend = (e: Event) => {
			const k = (e as CustomEvent<{ wolf?: string; threadId?: string } | null>).detail;
			if (!k || k.wolf !== target.wolf || k.threadId !== target.threadId) return;
			void sendRef.current();
		};
		window.addEventListener(DICTATION_AUTOSEND_EVENT, onAutosend);
		return () => window.removeEventListener(DICTATION_AUTOSEND_EVENT, onAutosend);
	}, [target.wolf, target.threadId]);

	// Send while dictating only finishes the run (its last words land in the field); the next press sends.
	const act = (a: "send" | "stop" | "none") => {
		if (a === "none" || noteMode) return;
		if (dictation.active) return void dictation.finish();
		if (a === "stop") return void session.abort();
		void send();
	};

	const placeholder = noteMode ? "Add a note to your answers…" : phone ? `Message ${target.wolf}…` : `Message ${title}…  (${formatBinding(bindingForAction("focus-chat-bar"))} to focus)`;
	const stopMode = busy && !canSend && !dictation.active;
	// Phone: what stands where the field is, and the button that is the mic while there is nothing to send.
	const voiceField = dictation.active ? "transcript" : typing || value !== "" ? "text" : "voice";
	const micMode = phone && !canSend && !busy && !dictation.active;
	const keyless = dictation.error === DICTATION_KEYLESS || dictation.keyMissing;
	const dictate = () => {
		if (keyless) {
			dictation.clearError();
			openDeepgramKeyInPack();
		} else dictation.toggle();
	};
	const openField = () => {
		setTyping(true);
		requestAnimationFrame(() => fieldRef.current?.focus());
	};
	return (
		<>
			{(error ?? sendError) && <p role="alert" className="px-3 pt-1 font-ui text-xs text-destructive">{error ?? sendError}</p>}
			{hint && <p data-testid="replace-hint" className="px-3 pt-1 font-ui text-xs text-muted-foreground">{hint}</p>}
			{waiting > 0 && (
				<p data-testid="chat-bar-attachments-waiting" className="px-3 pt-1 font-ui text-xs text-muted-foreground">
					{waiting} attachment{waiting === 1 ? "" : "s"} waiting in the thread
				</p>
			)}
			{/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- container handles bubbled keys/clicks for its focusable children */}
			<form
				data-chat-composer=""
				data-ask-note={noteMode ? "" : undefined}
				data-field={phone ? voiceField : undefined}
				onSubmit={(e) => e.preventDefault()}
				onKeyDown={(e) => {
					// Esc while the transcript shows (focus anywhere in the form) cancels the run, like Esc in the field.
					if (e.key === "Escape" && phone && dictation.active) {
						e.preventDefault();
						e.stopPropagation();
						dictation.cancel();
					}
				}}
				className="flex flex-col gap-1.5 p-2"
			>
				<AttachmentChips items={items} onRemove={chips.remove} />
				{pins.length > 0 && (
					<ul aria-label="Pinned changes" className="flex flex-wrap gap-1.5">
						{pins.map((p) => (
							<li key={p.text} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-secondary/60 py-0.5 pl-3 pr-0.5 text-xs">
								<span className="truncate font-mono" title={p.label}>{p.label}</span>
								<button type="button" aria-label={`Remove pin ${p.text}`} onClick={() => unpin(p.text)} className="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent"><XIcon aria-hidden className="size-3.5" /></button>
							</li>
						))}
					</ul>
				)}
				<div className={cn("flex items-end gap-1.5", phone && "items-center", phone && voiceField === "transcript" && "flex-wrap")}>
					{phone && voiceField === "voice" && (
						<button type="button" data-testid="voice-field" onClick={openField} className="flex min-h-11 min-w-0 flex-1 items-center truncate rounded-xl border bg-secondary/50 px-3 text-left text-sm text-muted-foreground transition-colors hover:bg-secondary">
							<span className="truncate">{dictation.error ?? "Tap to type, or talk"}</span>
						</button>
					)}
					{phone && voiceField === "transcript" && (
						<div className="order-first flex w-full basis-full flex-col gap-1.5 rounded-xl border bg-secondary/50 px-3 py-2">
							{value !== "" && <div data-testid="dictation-draft" aria-readonly="true" className="max-h-16 overflow-y-auto whitespace-pre-wrap text-sm text-muted-foreground/60">{value}</div>}
							<div data-testid="dictation-transcript" role="log" aria-atomic="false" className="max-h-32 min-h-8 overflow-y-auto text-sm">{dictation.transcript}</div>
							<LiveMeter dictation={dictation} />
						</div>
					)}
					<textarea
						ref={fieldRef}
						data-testid="chat-bar-field"
						rows={1}
						value={value}
						aria-label="Message"
						placeholder={placeholder}
						className={cn("field-sizing-content max-h-48 min-h-11 min-w-0 flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus:border-ring md:min-h-10 md:text-sm", dictation.active && "ring-2 ring-ring", phone && voiceField !== "text" && "hidden")}
						onChange={(e) => (noteMode ? noteMode.onNote(e.target.value) : put(e.target.value))}
						onPaste={(e) => {
							if (!upload) return;
							const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
							if (files.length === 0) return;
							e.preventDefault();
							chips.add(files);
						}}
						onKeyDown={(e) => {
							if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
								e.preventDefault();
								dictate();
								return;
							}
							if (e.key === "Escape" && dictation.active) {
								e.preventDefault();
								dictation.cancel();
								return;
							}
							const a = keyAction({ key: e.key, shift: e.shiftKey, mod: e.metaKey || e.ctrlKey, busy, canSend: canSend || dictation.active, touch: isTouch(), composing: e.nativeEvent.isComposing === true });
							if (a === "newline") return;
							e.preventDefault();
							act(a);
						}}
					/>
					{upload && (
						<>
							<input ref={picker} type="file" multiple accept={PICKER_ACCEPT} data-testid="attachment-picker" className="hidden" tabIndex={-1} onChange={(e) => { chips.add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
							<button type="button" aria-label="Attach images" data-testid="attach-button" onClick={() => picker.current?.click()} className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:size-10">
								<PaperclipIcon className="size-5" />
							</button>
						</>
					)}
					{noteMode?.action ? (
						<button type="button" data-testid="chat-bar-send" data-mode="ask" aria-label={noteMode.action.ariaLabel} disabled={noteMode.action.disabled} onClick={noteMode.action.press} className="flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-[var(--thread-accent,var(--primary))] px-5 font-medium text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90 disabled:opacity-40 md:min-h-10">{noteMode.action.busy ? <Loader2Icon data-testid="busy-spinner" aria-hidden className="size-4 animate-spin" /> : null}{noteMode.action.label}</button>
					) : (
					<button
						type="button"
						data-testid="chat-bar-send"
						data-mode={micMode ? "dictate" : stopMode ? "stop" : busy ? "steer" : "send"}
						aria-label={dictation.phase === "stopping" ? "Finishing dictation" : dictation.active && phone ? "Stop dictation" : micMode ? "Start dictation" : stopMode ? "Stop" : busy ? "Steer" : cardOpen && canSend ? "Reply instead" : "Send"}
						disabled={dictation.phase === "stopping" || (!dictation.active && !micMode && (held || (!busy && !canSend)))}
						onClick={() => (micMode ? dictate() : act(dictation.active || canSend ? "send" : busy ? "stop" : "none"))}
						className={cn("flex size-11 shrink-0 items-center justify-center rounded-md md:size-10", stopMode ? "bg-secondary text-foreground hover:bg-accent" : "bg-[var(--thread-accent,var(--primary))] text-[var(--thread-accent-foreground,var(--primary-foreground))] hover:opacity-90 disabled:opacity-40")}
					>
						{dictation.phase === "stopping" ? <Loader2Icon className="size-5 animate-spin" /> : micMode ? <MicIcon className="size-6" /> : dictation.active && phone ? <MicIcon className="size-6 motion-safe:animate-pulse" /> : stopMode ? <SquareIcon className="size-4" /> : <ArrowUpIcon className="size-5" />}
					</button>
					)}
				</div>
			</form>
			{!phone && (
				<div className="px-3 pb-2" data-testid="dictation-slot">
					<DictationBar dictation={dictation} />
				</div>
			)}
		</>
	);
}
