"use client";
// The thread composer: an auto-growing field, Send when idle, Steer and Stop while a turn runs, a per-thread draft.
// R5 scope. Attachments (R6) and dictation (R7) have named slots in the row; cards (R4) answer elsewhere.
import { ArrowUpIcon, Loader2Icon, PaperclipIcon, SquareIcon } from "lucide-react";
import type { Attachment } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MutableRefObject, ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { mergeRestore, keyAction, sendBlocked } from "../model/composer-rules";
import { createAttachments, PICKER_ACCEPT } from "../model/attachments";
import type { Drafts } from "../model/drafts";
import type { SessionStatus, ThreadSession } from "../model/session";
import { appendTranscript, type DictationEnv } from "../model/dictation";
import { AttachmentChips } from "./AttachmentChips";
import { DictationBar } from "./DictationBar";
import { MicButton } from "./MicButton";
import { useDictation } from "./useDictation";

export { enterAction } from "../model/composer-rules";

export interface ComposerProps {
	session: Pick<ThreadSession, "send" | "steer" | "abort">;
	/** Uploads one image to the wolf. Absent: attaching is off. */
	upload?: (file: File) => Promise<Attachment>;
	/** The composer fills this with its file intake: the page hands it the files dropped on the thread. */
	filesRef?: MutableRefObject<((files: File[]) => void) | null>;
	status: SessionStatus;
	/** The thread id: one draft per thread. */
	draftKey: string;
	drafts: Drafts;
	/** The composer fills this with its restore: the page hands it to the session's `onSendFailed`. */
	restoreRef: MutableRefObject<((text: string, attachments?: readonly Attachment[]) => void) | null>;
	/** Per-thread controls (model tier, Auto-ship) beside the send button. */
	controls?: ReactNode;
	/** The browser's mic, audio and socket. Absent: no mic button. */
	dictationEnv?: DictationEnv;
	/** The bound feature is graduating (its thread is about to close): send is disabled (TH-01.33). */
	graduating?: boolean;
	/** Called with the number of pending attachments (error chips excluded) whenever it changes (TH-01.35). */
	onAttachmentCount?: (count: number) => void;
}

const isTouch = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export function Composer({ session, upload, filesRef, status, draftKey, drafts, restoreRef, controls, dictationEnv, graduating = false, onAttachmentCount }: ComposerProps): ReactNode {
	const blocked = sendBlocked({ graduating });
	const [value, setValue] = useState("");
	const valueRef = useRef("");
	const fieldRef = useRef<HTMLTextAreaElement | null>(null);
	/** True from a press until its send settles: a second press sends nothing. */
	const sending = useRef(false);
	const [sendingUi, setSendingUi] = useState(false);
	const busy = status === "streaming" || status === "submitted";
	const text = value.trim();
	const chips = useMemo(() => createAttachments((f) => (upload ? upload(f) : Promise.reject(new Error("Attaching is not available.")))), [upload]);
	// Another thread: the pending images belong to the one they were added in.
	useEffect(() => () => chips.clear(), [chips, draftKey]);
	const items = useSyncExternalStore(chips.subscribe, chips.items, chips.items);
	const pendingCount = items.filter((c) => c.status !== "error").length;
	useEffect(() => { onAttachmentCount?.(pendingCount); }, [onAttachmentCount, pendingCount]);
	const picker = useRef<HTMLInputElement | null>(null);
	// Something to send: text or images. A chip still uploading or failed holds the send (see `held`).
	const canSend = text !== "" || items.length > 0;
	const held = canSend && chips.take() === null;

	const put = useCallback((next: string) => {
		valueRef.current = next;
		setValue(next);
		drafts.set(draftKey, next);
	}, [drafts, draftKey]);

	// The saved draft comes back without taking focus; what was typed before it loaded wins.
	useEffect(() => {
		let gone = false;
		valueRef.current = "";
		setValue("");
		void drafts.load(draftKey).then((saved) => {
			if (!gone && saved !== "" && valueRef.current === "") {
				valueRef.current = saved;
				setValue(saved);
			}
		});
		return () => {
			gone = true;
			void drafts.flush();
		};
	}, [drafts, draftKey]);

	// A refused send: its text returns first, then whatever was typed since.
	useEffect(() => {
		restoreRef.current = (failed, attachments) => {
			put(mergeRestore(failed, valueRef.current));
			if (attachments?.length) chips.restore(attachments);
		};
		return () => { restoreRef.current = null; };
	}, [restoreRef, put, chips]);

	useEffect(() => {
		if (!filesRef || !upload) return;
		filesRef.current = (files) => chips.add(files);
		return () => { filesRef.current = null; };
	}, [filesRef, upload, chips]);

	// Autofocus on open, except on touch devices (it would raise the keyboard).
	useEffect(() => {
		if (!isTouch()) fieldRef.current?.focus();
	}, [draftKey]);

	// The finished transcript joins what is in the field (also after an unmount, into the draft).
	const dictation = useDictation(dictationEnv, (words) => put(appendTranscript(valueRef.current, words)));
	const dictating = dictation.phase !== "idle";
	// TH-01.34: starting a run and ending one both leave the cursor at the end of the field.
	const dictatingSeen = useRef(false);
	useEffect(() => {
		if (dictating === dictatingSeen.current) return;
		dictatingSeen.current = dictating;
		const el = fieldRef.current;
		if (!el) return;
		el.focus();
		el.setSelectionRange?.(valueRef.current.length, valueRef.current.length);
	}, [dictating]);

	const act = async (action: "send" | "stop" | "none"): Promise<void> => {
		// Send while dictating only finishes the run: the transcript lands in the field and the next press sends.
		if (dictating && action !== "none") return dictation.finish();
		if (action === "stop") return void (await session.abort());
		if (action !== "send" || sending.current || blocked) return;
		const out = valueRef.current.trim();
		const refs = chips.take();
		if (refs === null || (out === "" && refs.length === 0)) return;
		sending.current = true;
		setSendingUi(true);
		put("");
		chips.clear();
		try {
			if (busy) await session.steer(out, refs.length ? refs : undefined);
			else await session.send({ text: out, ...(refs.length ? { attachments: refs } : {}) });
		} finally {
			sending.current = false;
			setSendingUi(false);
		}
	};
	const submitAction = (): "send" | "stop" | "none" => (canSend || dictating ? "send" : busy ? "stop" : "none");

	return (
		<form
			data-testid="composer"
			data-dictating={dictating || undefined}
			className={cn("flex flex-col gap-1.5 border-t bg-background p-2")}
			onSubmit={(e) => e.preventDefault()}
		>
			<AttachmentChips items={items} onRemove={chips.remove} />
			<DictationBar phase={dictation.phase} level={dictation.level} error={dictation.error} onStop={dictation.finish} />
			<textarea
				ref={fieldRef}
				data-testid="composer-field"
				rows={1}
				value={value}
				aria-label="Message"
				placeholder={busy ? "Steer the running turn…" : "Message the wolf…"}
				className={cn("field-sizing-content max-h-48 min-h-11 w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus:border-ring md:min-h-10 md:text-sm", dictating && "ring-2 ring-(--thread-accent)")}
				onChange={(e) => put(e.target.value)}
				onFocus={(e) => {
					const t = e.currentTarget;
					t.setSelectionRange(t.value.length, t.value.length);
				}}
				onPaste={(e) => {
					if (!upload) return;
					const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
					if (files.length === 0) return;
					e.preventDefault();
					chips.add(files);
				}}
				onKeyDown={(e) => {
					if (dictationEnv && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") { e.preventDefault(); dictation.toggle(); return; }
					if (e.key === "Escape" && dictating) { e.preventDefault(); dictation.cancel(); return; }
					const a = keyAction({ key: e.key, shift: e.shiftKey, mod: e.metaKey || e.ctrlKey, busy, canSend, touch: isTouch(), composing: e.nativeEvent.isComposing === true });
					if (a === "newline") return;
					e.preventDefault();
					void act(a);
				}}
			/>
			<div className="flex items-center gap-1.5">
				{controls}
				{upload && (
					<>
						<input
							ref={picker}
							type="file"
							multiple
							accept={PICKER_ACCEPT}
							data-testid="attachment-picker"
							className="hidden"
							tabIndex={-1}
							onChange={(e) => {
								chips.add(Array.from(e.target.files ?? []));
								e.target.value = "";
							}}
						/>
						<button type="button" aria-label="Attach images" data-testid="attach-button" onClick={() => picker.current?.click()} className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:size-10">
							<PaperclipIcon className="size-5" />
						</button>
					</>
				)}
				{dictationEnv && <MicButton phase={dictation.phase} keyMissing={dictation.keyMissing} onToggle={dictation.toggle} />}
				<span className="flex-1" />
				{busy && canSend && <span className="text-xs text-muted-foreground">Steer</span>}
				<button
					type="button"
					onClick={() => void act(submitAction())}
					data-testid="composer-main"
					data-mode={busy && !canSend ? "stop" : busy ? "steer" : "send"}
					aria-label={busy && !canSend ? "Stop" : busy ? "Steer" : "Send"}
					aria-busy={sendingUi || undefined}
					disabled={sendingUi || (blocked && !(busy && !canSend)) || (!dictating && (held || (!busy && !canSend)))}
					className={cn(
						"flex size-11 shrink-0 items-center justify-center rounded-md transition-colors md:size-10",
						busy && !canSend ? "bg-secondary text-foreground hover:bg-accent" : "bg-(color:--thread-accent) text-(color:--thread-accent-foreground) hover:opacity-90 disabled:opacity-40",
					)}
				>
					{sendingUi || dictation.phase === "stopping" ? <Loader2Icon className="size-5 animate-spin" /> : busy && !canSend ? <SquareIcon className="size-4" /> : <ArrowUpIcon className="size-5" />}
				</button>
			</div>
		</form>
	);
}
