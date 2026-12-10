"use client";
// Answering one question from inside the sheet: the free-text or Other field turns into this composer in place (paperclip, text area, Send).
// Unsent text and queued images stay with the sheet per question, so closing it (×, Esc, a click outside) loses nothing.
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { PaperclipIcon, SendIcon, XIcon } from "lucide-react";
import { PICKER_ACCEPT, type Attachments } from "../../model/attachments";
import { AttachmentChips } from "../AttachmentChips";

const NO_CHIPS: ReturnType<Attachments["items"]> = [];

export function AskInlineComposer({ label, text, files, error, busy, mic, onText, onSend, onClose }: {
	/** The dictation row: the mic toggle and its hint. Absent: no mic. */
	mic?: ReactNode;
	label: string;
	text: string;
	files: Attachments | undefined;
	error?: string | undefined;
	busy: boolean;
	onText(v: string): void;
	onSend(): void;
	onClose(): void;
}): ReactNode {
	const chips = useSyncExternalStore((fn) => files?.subscribe(fn) ?? (() => {}), () => files?.items() ?? NO_CHIPS, () => NO_CHIPS);
	const input = useRef<HTMLTextAreaElement | null>(null);
	const pick = useRef<HTMLInputElement | null>(null);
	useEffect(() => { const id = requestAnimationFrame(() => input.current?.focus()); return () => cancelAnimationFrame(id); }, []);
	const canSend = !busy && (text.trim() !== "" || chips.some((c) => c.status === "ready")) && !chips.some((c) => c.status === "uploading");
	return (
		<div data-testid="ask-inline-composer" className="overflow-hidden rounded-xl bg-background/60 transition-colors focus-within:bg-background/80">
			<div className="flex items-center justify-between gap-2 px-3 pt-1.5 font-ui text-xs text-muted-foreground">
				<span className="min-w-0 truncate">Replying to: {label}</span>
				<button type="button" aria-label="Close the answer box" onClick={onClose} className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent max-md:size-11"><XIcon aria-hidden className="size-3.5" /></button>
			</div>
			{error && <p role="alert" className="px-3 pt-1 font-ui text-xs text-destructive">{error}</p>}
			<div className="px-3 pt-1"><AttachmentChips items={chips} onRemove={(k) => files?.remove(k)} /></div>
			<textarea ref={input} aria-label="Your answer" placeholder="Your answer…" value={text} onChange={(e) => onText(e.target.value)} className="block min-h-20 w-full resize-none bg-transparent px-3 py-2 text-sm outline-none"
				onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canSend) { e.preventDefault(); onSend(); } }}
				onPaste={(e) => { const fs = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/")); if (fs.length && files) { e.preventDefault(); files.add(fs); } }} />
			{mic && <div className="flex flex-col gap-1 px-2 pb-1">{mic}</div>}
			<div className="flex items-center justify-between px-2 pb-1.5">
				{files ? (
					<>
						<input ref={pick} type="file" accept={PICKER_ACCEPT} multiple hidden onChange={(e) => { files.add([...(e.target.files ?? [])]); e.target.value = ""; }} />
						<button type="button" aria-label="Attach an image" data-testid="ask-attach" onClick={() => pick.current?.click()} className="flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-11"><PaperclipIcon aria-hidden className="size-4" /></button>
					</>
				) : <span />}
				<button type="button" aria-label="Send answer" data-testid="ask-inline-send" disabled={!canSend} onClick={onSend} className="flex size-9 items-center justify-center rounded-full bg-(color:--wolf-accent,var(--primary)) text-primary-foreground disabled:opacity-40 max-md:size-11"><SendIcon aria-hidden className="size-4" /></button>
			</div>
		</div>
	);
}
