"use client";

/**
 * The expanded bar's input half (field, draft, attachments, send, stop). ChatBar mounts it only while the bar is open and not on the attached
 * thread's own page, so the draft never runs beside the page composer; on every mount it re-reads the draft, so text typed on the page shows here.
 *
 * Built over the thread system's pieces (attachments model, drafts, key rules, AttachmentChips) with the bar's own layout. It does not use the
 * thread page's Composer: that one owns its dictation run, and the bar's run must outlive this component (it unmounts when the bar shrinks).
 * `dictation` therefore comes from ChatBar (`useBarDictation`); this component shows its strip and registers where the transcript lands.
 *
 * F17e: not carried over yet: the questionnaire note mode (the sheet's note box taking this field) and the phone's voice-first field
 * (large mic, transcript in place of the field). The phone gets the compact mic beside the field instead.
 */
import { ArrowUpIcon, Loader2Icon, PaperclipIcon, SquareIcon } from "lucide-react";
import type { Attachment } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { bindingForAction, formatBinding, type AttachedRef } from "../../core";
import { appendTranscript } from "../../systems/thread/model/dictation";
import { createAttachments, PICKER_ACCEPT } from "../../systems/thread/model/attachments";
import { keyAction, mergeRestore } from "../../systems/thread/model/composer-rules";
import type { Drafts } from "../../systems/thread/model/drafts";
import type { ThreadSession } from "../../systems/thread/model/session";
import { AttachmentChips } from "../../systems/thread/views/AttachmentChips";
import { cn } from "../ui/cn";
import { useAttachedThread } from "./attached-thread";
import { useRegisterBarDrop } from "./bar-drop";
import { DictationBar, DictationMicButton, setDictationFocus, type BarDictation } from "./bar-dictation";

const isTouch = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export interface ChatBarComposerProps {
	/** The bar is the thread page's composer (docked): the page hands its drops to this composer. */
	docked?: boolean;
	/** The phone dock. */
	phone?: boolean;
	target: AttachedRef;
	title: string;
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
	/** Uploads one image to the attached thread. Absent: attaching is off. */
	upload?: (file: File) => Promise<Attachment>;
	drafts: Drafts;
}

export default function ChatBarComposer({ docked = false, phone = false, target, title, cardOpen = false, onSending, onReplied, dictation, registerAppend, session, upload, drafts }: ChatBarComposerProps) {
	const api = useAttachedThread()!;
	const busy = api.working;
	const waiting = api.pageAttachments?.threadId === target.threadId ? api.pageAttachments.count : 0;
	const key = target.threadId;
	const [value, setValue] = useState("");
	const valueRef = useRef("");
	const fieldRef = useRef<HTMLTextAreaElement | null>(null);
	const picker = useRef<HTMLInputElement | null>(null);
	const sending = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const chips = useMemo(() => createAttachments((f) => (upload ? upload(f) : Promise.reject(new Error("Attaching is not available.")))), [upload]);
	useEffect(() => () => chips.clear(), [chips, key]);
	const items = useSyncExternalStore(chips.subscribe, chips.items, chips.items);
	const text = value.trim();
	const canSend = text !== "" || items.length > 0;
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
		registerAppend((words) => put(appendTranscript(valueRef.current, words)));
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

	const send = useCallback(async () => {
		if (sending.current) return;
		const out = valueRef.current.trim();
		const refs = chips.take();
		if (refs === null || (out === "" && refs.length === 0)) return;
		sending.current = true;
		put("");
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
			put(mergeRestore(out, valueRef.current));
			if (refs.length) chips.restore(refs);
		} finally {
			sending.current = false;
			onSending?.(false);
		}
	}, [api, busy, chips, onReplied, onSending, put, session]);

	// Send while dictating only finishes the run (its last words land in the field); the next press sends.
	const act = (a: "send" | "stop" | "none") => {
		if (a === "none") return;
		if (dictation.active) return void dictation.finish();
		if (a === "stop") return void session.abort();
		void send();
	};

	const placeholder = phone ? `Message ${target.wolf}…` : `Message ${title}…  (${formatBinding(bindingForAction("focus-chat-bar"))} to focus)`;
	const stopMode = busy && !canSend && !dictation.active;
	return (
		<>
			{error && <p role="alert" className="px-3 pt-1 font-ui text-xs text-destructive">{error}</p>}
			{waiting > 0 && (
				<p data-testid="chat-bar-attachments-waiting" className="px-3 pt-1 font-ui text-xs text-muted-foreground">
					{waiting} attachment{waiting === 1 ? "" : "s"} waiting in the thread
				</p>
			)}
			<form data-chat-composer="" onSubmit={(e) => e.preventDefault()} className="flex flex-col gap-1.5 p-2">
				<AttachmentChips items={items} onRemove={chips.remove} />
				<div className="flex items-end gap-1.5">
					<textarea
						ref={fieldRef}
						data-testid="chat-bar-field"
						rows={1}
						value={value}
						aria-label="Message"
						placeholder={placeholder}
						className={cn("field-sizing-content max-h-48 min-h-11 min-w-0 flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus:border-ring md:min-h-10 md:text-sm", dictation.active && "ring-2 ring-ring")}
						onChange={(e) => put(e.target.value)}
						onPaste={(e) => {
							if (!upload) return;
							const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
							if (files.length === 0) return;
							e.preventDefault();
							chips.add(files);
						}}
						onKeyDown={(e) => {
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
					{phone && <DictationMicButton dictation={dictation} />}
					<button
						type="button"
						data-testid="chat-bar-send"
						data-mode={stopMode ? "stop" : busy ? "steer" : "send"}
						aria-label={stopMode ? "Stop" : busy ? "Steer" : cardOpen && canSend ? "Reply instead" : "Send"}
						disabled={!dictation.active && (held || (!busy && !canSend))}
						onClick={() => act(dictation.active || canSend ? "send" : busy ? "stop" : "none")}
						className={cn("flex size-11 shrink-0 items-center justify-center rounded-md md:size-10", stopMode ? "bg-secondary text-foreground hover:bg-accent" : "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40")}
					>
						{dictation.phase === "stopping" ? <Loader2Icon className="size-5 animate-spin" /> : stopMode ? <SquareIcon className="size-4" /> : <ArrowUpIcon className="size-5" />}
					</button>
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
