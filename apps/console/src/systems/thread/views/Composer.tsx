"use client";
// The thread composer: an auto-growing field, Send when idle, Steer and Stop while a turn runs, a per-thread draft.
// R5 scope. Attachments (R6) and dictation (R7) have named slots in the row; cards (R4) answer elsewhere.
import { ArrowUpIcon, Loader2Icon, SquareIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject, ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { mergeRestore, keyAction } from "../model/composer-rules";
import type { Drafts } from "../model/drafts";
import type { SessionStatus, ThreadSession } from "../model/session";

export { enterAction } from "../model/composer-rules";

export interface ComposerProps {
	session: Pick<ThreadSession, "send" | "steer" | "abort">;
	status: SessionStatus;
	/** The thread id: one draft per thread. */
	draftKey: string;
	drafts: Drafts;
	/** The composer fills this with its restore: the page hands it to the session's `onSendFailed`. */
	restoreRef: MutableRefObject<((text: string) => void) | null>;
	/** Per-thread controls (model tier, Auto-ship) beside the send button. */
	controls?: ReactNode;
}

const isTouch = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export function Composer({ session, status, draftKey, drafts, restoreRef, controls }: ComposerProps): ReactNode {
	const [value, setValue] = useState("");
	const valueRef = useRef("");
	const fieldRef = useRef<HTMLTextAreaElement | null>(null);
	/** True from a press until its send settles: a second press sends nothing. */
	const sending = useRef(false);
	const [sendingUi, setSendingUi] = useState(false);
	const busy = status === "streaming" || status === "submitted";
	const text = value.trim();
	const canSend = text !== "";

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
		restoreRef.current = (failed) => put(mergeRestore(failed, valueRef.current));
		return () => { restoreRef.current = null; };
	}, [restoreRef, put]);

	// Autofocus on open, except on touch devices (it would raise the keyboard).
	useEffect(() => {
		if (!isTouch()) fieldRef.current?.focus();
	}, [draftKey]);

	const act = async (action: "send" | "stop" | "none"): Promise<void> => {
		if (action === "stop") return void (await session.abort());
		if (action !== "send" || sending.current) return;
		const out = valueRef.current.trim();
		if (out === "") return;
		sending.current = true;
		setSendingUi(true);
		put("");
		try {
			if (busy) await session.steer(out);
			else await session.send({ text: out });
		} finally {
			sending.current = false;
			setSendingUi(false);
		}
	};
	const submitAction = (): "send" | "stop" | "none" => (canSend ? "send" : busy ? "stop" : "none");

	return (
		<form
			data-testid="composer"
			className="flex flex-col gap-1.5 border-t bg-background p-2"
			onSubmit={(e) => e.preventDefault()}
		>
			{/* TODO R6: attachment chips */}
			<textarea
				ref={fieldRef}
				data-testid="composer-field"
				rows={1}
				value={value}
				aria-label="Message"
				placeholder={busy ? "Steer the running turn…" : "Message the wolf…"}
				className="field-sizing-content max-h-48 min-h-11 w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus:border-ring md:min-h-10 md:text-sm"
				onChange={(e) => put(e.target.value)}
				onFocus={(e) => {
					const t = e.currentTarget;
					t.setSelectionRange(t.value.length, t.value.length);
				}}
				onKeyDown={(e) => {
					const a = keyAction({ key: e.key, shift: e.shiftKey, mod: e.metaKey || e.ctrlKey, busy, canSend, touch: isTouch(), composing: e.nativeEvent.isComposing === true });
					if (a === "newline") return;
					e.preventDefault();
					void act(a);
				}}
			/>
			<div className="flex items-center gap-1.5">
				{controls}
				{/* TODO R6: attach button. TODO R7: mic button. */}
				<span className="flex-1" />
				{busy && canSend && <span className="text-xs text-muted-foreground">Steer</span>}
				<button
					type="button"
					onClick={() => void act(submitAction())}
					data-testid="composer-main"
					data-mode={busy && !canSend ? "stop" : busy ? "steer" : "send"}
					aria-label={busy && !canSend ? "Stop" : busy ? "Steer" : "Send"}
					aria-busy={sendingUi || undefined}
					disabled={sendingUi || (!busy && !canSend)}
					className={cn(
						"flex size-11 shrink-0 items-center justify-center rounded-md transition-colors md:size-10",
						busy && !canSend ? "bg-secondary text-foreground hover:bg-accent" : "bg-(color:--thread-accent) text-(color:--thread-accent-foreground) hover:opacity-90 disabled:opacity-40",
					)}
				>
					{sendingUi ? <Loader2Icon className="size-5 animate-spin" /> : busy && !canSend ? <SquareIcon className="size-4" /> : <ArrowUpIcon className="size-5" />}
				</button>
			</div>
		</form>
	);
}
