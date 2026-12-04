"use client";
// The Settings control kit: a row (label and hint left, control right), a field that commits on blur or Enter, a switch, a select and the offline note.
// TODO(F17b form): swap these for F17b's Field, Input, Select and Switch (ui/form.tsx) once that branch merges.
import { AlertTriangle, Loader2 } from "lucide-react";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { refusalText } from "../../../shared/app/refusal";

export const OFFLINE_NOTE = "Offline: settings can only be changed when the hub is reachable.";

export function OfflineNote({ offline }: { offline: boolean }): ReactNode {
	if (!offline) return null;
	return <p role="status" className="mx-4 mt-3 rounded-md bg-amber-500/15 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">{OFFLINE_NOTE}</p>;
}

export function SectionTitle({ children }: { children: ReactNode }): ReactNode {
	return <h2 className="px-4 pt-4 text-sm font-medium">{children}</h2>;
}

/** Label and hint on the left, the control on the right; under 360px the control wraps below. A pending save shows a spinner, a failure shows under the row. */
export function SettingsRow({ label, hint, pending, error, dimmed, children }: { dimmed?: boolean; label: string; hint?: ReactNode; pending?: boolean; error?: string | null; children: ReactNode }): ReactNode {
	return (
		<div data-row={label} className={`flex flex-col gap-1 border-b border-border px-4 py-3 ${dimmed ? "opacity-40" : ""}`}>
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
				<div className="min-w-[10rem] flex-1">
					<div className="text-sm">{label}</div>
					{hint ? <div className="text-xs text-muted-foreground">{hint}</div> : null}
				</div>
				<div className="flex items-center gap-2">
					{pending ? <Loader2 aria-label="Saving" className="size-4 animate-spin text-muted-foreground" /> : null}
					{children}
				</div>
			</div>
			{error ? <p role="alert" className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400"><AlertTriangle className="size-3.5" aria-hidden="true" />{error}</p> : null}
		</div>
	);
}

const FIELD = "min-h-11 rounded-md border border-input bg-transparent px-3 text-sm disabled:opacity-50";

/** Commits on blur or Enter when the trimmed text differs from the saved one; Escape abandons the edit. It shows the saved value again after the commit settles. */
export function CommitInput({ saved, placeholder, disabled, label, onCommit, inputMode }: { saved: string; placeholder?: string; disabled?: boolean; label: string; onCommit: (value: string) => Promise<void> | void; inputMode?: "numeric" | "text" }): ReactNode {
	const [rev, setRev] = useState(0);
	const el = useRef<HTMLInputElement | null>(null);
	const settle = () => setRev((n) => n + 1);
	const commit = () => {
		const v = (el.current?.value ?? "").trim();
		if (v === saved) { settle(); return; }
		Promise.resolve(onCommit(v)).then(settle, settle);
	};
	return (
		<input
			key={`${saved}|${rev}`}
			ref={el}
			aria-label={label}
			defaultValue={saved}
			placeholder={placeholder}
			disabled={disabled}
			inputMode={inputMode}
			onBlur={commit}
			onKeyDown={(e) => {
				if (e.key === "Enter") { e.preventDefault(); commit(); }
				else if (e.key === "Escape") { e.preventDefault(); if (el.current) el.current.value = saved; el.current?.blur(); }
			}}
			className={`${FIELD} w-40`}
		/>
	);
}

export function Toggle({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (next: boolean) => void }): ReactNode {
	return (
		<button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className="inline-flex min-h-11 min-w-11 items-center justify-center disabled:opacity-50">
			<span className={`flex h-5 w-9 items-center rounded-full px-0.5 ${on ? "bg-muted-foreground justify-end" : "bg-muted justify-start"}`}>
				<span className="size-4 rounded-full bg-foreground" />
			</span>
		</button>
	);
}

export function SelectBox({ label, value, options, disabled, onChange }: { label: string; value: string; options: readonly { value: string; label: string }[]; disabled?: boolean; onChange: (v: string) => void }): ReactNode {
	return (
		<select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.currentTarget.value)} className="h-7 rounded-md border border-input bg-transparent px-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 max-md:h-11">
			{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
		</select>
	);
}

/** Per-row save state: `run(row, fn)` marks the row pending, and a failure shows its text under that row. */
export function useRowSaves(): { pending: (row: string) => boolean; error: (row: string) => string | null; run: (row: string, fn: () => Promise<unknown>) => Promise<void>; fail: (row: string, text: string) => void } {
	const [state, setState] = useState<Record<string, { pending: boolean; error: string | null }>>({});
	const set = useCallback((row: string, v: { pending: boolean; error: string | null }) => setState((s) => ({ ...s, [row]: v })), []);
	const run = useCallback(async (row: string, fn: () => Promise<unknown>) => {
		set(row, { pending: true, error: null });
		try { await fn(); set(row, { pending: false, error: null }); } catch (e) { set(row, { pending: false, error: refusalText(e) }); }
	}, [set]);
	return { pending: (r) => state[r]?.pending === true, error: (r) => state[r]?.error ?? null, run, fail: (r, text) => set(r, { pending: false, error: text }) };
}
