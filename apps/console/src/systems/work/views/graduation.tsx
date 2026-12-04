"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { LoadView } from "../../../shared/app/load-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { Button, Chip, StateBlock } from "../../../shared/ui/page";
import type { GraduationView } from "../../../shared/sdk";
import { explainWorkError, useConfirmGraduation, useGraduation, usePreviewGraduation } from "../api";
import { graduateHint } from "../model";
import { Notice } from "./notice";

const POLL_MS = 2000;
const POLL_MAX_MS = 10_000;
/** A job that runs longer than this stops being polled; the owner can reload. */
const POLL_GIVE_UP_MS = 10 * 60_000;

/** The timers the poll uses; a test passes its own. */
export interface PollClock { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void; now: () => number }
const REAL_CLOCK: PollClock = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>), now: () => Date.now() };

/**
 * Graduation: preview, then confirm (the hub's two-step flow). A preview is a background job: while it runs the panel polls its status.
 * Graduating is owner-gated on the hub; a refusal shows as a notice. Offline, the buttons are off.
 */
export function GraduationPanel({ id, item, onDone, clock = REAL_CLOCK }: { id: string; item: { kind: string; stage: string; archived?: boolean; graduated?: string; container?: boolean }; onDone: () => void; clock?: PollClock }): ReactNode {
	const writes = useWritesEnabled();
	const q = useGraduation(id);
	const load = loadOf(q);
	const reload = q.refresh;
	const previewM = useNoticed(usePreviewGraduation(), explainWorkError);
	const confirmM = useNoticed(useConfirmGraduation(), explainWorkError);
	const busy = previewM.busy || confirmM.busy;
	const notice = confirmM.notice ?? previewM.notice;
	// The item behind this panel changed (a confirmed graduation archives it): the page reads it again.
	const done = (ok: boolean): void => { if (ok) onDone(); };
	const hint = graduateHint(item);
	const running = load.status === "ready" && load.data.state === "running";
	// Self-scheduling: the next check waits for the previous answer, backs off, and gives up after a while. The last data stays on screen meanwhile.
	const reloadRef = useRef(reload);
	reloadRef.current = reload;
	const [gaveUp, setGaveUp] = useState(false);
	useEffect(() => {
		setGaveUp(false);
		if (!running) return;
		let live = true;
		let timer: unknown;
		const started = clock.now();
		let delay = POLL_MS;
		const tick = (): void => {
			timer = clock.setTimeout(() => {
				void reloadRef.current().then(() => {
					if (!live) return;
					if (clock.now() - started > POLL_GIVE_UP_MS) { setGaveUp(true); return; }
					delay = Math.min(POLL_MAX_MS, Math.round(delay * 1.5));
					tick();
				});
			}, delay);
		};
		tick();
		return () => { live = false; clock.clearTimeout(timer); };
	}, [running, clock]);
	const preview = (label: string): ReactNode => (
		<Button disabled={!writes || busy || hint !== ""} title={hint || undefined} onClick={() => { void previewM.run({ id }, "Preview started.").then(done); }}>{label}</Button>
	);
	return (
		<section aria-label="Graduation" className="flex flex-col gap-2 px-4 pt-4">
			<h2 className="text-sm font-medium">Graduation</h2>
			<Notice notice={notice} />
			<LoadView load={load} loadingText="Checking graduation…" onRetry={reload}>
				{(g) => <State g={g} gaveUp={gaveUp} hint={hint} preview={preview} confirm={(token) => { void confirmM.run({ id, token }, "Graduation confirmed.").then(done); }} disabled={!writes || busy} />}
			</LoadView>
		</section>
	);
}

const lines = (s: string): number => s.split("\n").filter((l) => l.trim() !== "").length;

/** The Record graduation will carry (after the duplicate-removal tidy), so the owner sees it before Confirm. Nothing is written until then. */
function TidiedRecord({ record }: { record: { before: string; after: string; status: "tidied" | "unchanged" | "skipped" | "already"; reason?: string } | undefined }): ReactNode {
	if (!record) return null;
	const tidied = record.status === "tidied";
	const removed = lines(record.before) - lines(record.after);
	return (
		<>
		<section aria-label="Tidied Record" className="flex flex-col gap-1">
			<h3 className="text-xs font-medium">{`Record to carry (${tidied ? "tidied" : "as written"})`}</h3>
			{tidied && removed > 0 ? <p className="text-xs text-muted-foreground">Tidy removed {removed} {removed === 1 ? "line" : "lines"}.</p> : null}
			{record.status === "skipped" ? <p className="text-xs text-amber-700 dark:text-amber-400">Tidy skipped{record.reason ? `: ${record.reason}` : ""}.</p> : null}
			{/* TODO(F17b markdown): render with the shared markdown renderer. */}
			<pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 p-2 font-sans text-xs">{record.after}</pre>
		</section>
		{/* Only when the tidy changed something: there is nothing to compare otherwise. */}
		{tidied ? (
			<details aria-label="Record before the tidy" className="text-xs">
				<summary className="flex min-h-11 cursor-pointer items-center text-muted-foreground">Show the Record before the tidy</summary>
				<pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 p-2 font-sans text-xs">{record.before}</pre>
			</details>
		) : null}
		</>
	);
}

function State({ g, gaveUp, hint, preview, confirm, disabled }: { g: GraduationView; gaveUp: boolean; hint: string; preview: (label: string) => ReactNode; confirm: (token: string) => void; disabled: boolean }): ReactNode {
	if (g.state === "none") {
		return <div className="flex flex-col items-start gap-2">{hint ? <p className="text-sm text-muted-foreground">{hint}</p> : <p className="text-sm text-muted-foreground">Preview what graduating this item puts in the KB.</p>}{preview("Preview graduation")}</div>;
	}
	if (g.state === "running") {
		return (
			<>
				<StateBlock kind="loading" text={g.kind === "confirm" ? "Graduating…" : "Building the preview…"} />
				{gaveUp ? <p role="status" className="text-xs text-amber-700 dark:text-amber-400">Still running; reload to check.</p> : null}
			</>
		);
	}
	if (g.state === "error") {
		return <div className="flex flex-col items-start gap-2"><p role="alert" className="text-sm text-red-600 dark:text-red-400">The last {g.kind} failed: {g.message}</p>{preview("Preview again")}</div>;
	}
	if (g.state === "graduated") {
		const r = g.result;
		return (
			<p role="status" className="text-sm">
				{r.graduated ? `Graduated: ${r.entries.length} KB ${r.entries.length === 1 ? "entry" : "entries"}, ${r.archived.length} archived.` : "Graduation sent for the owner's approval."}
			</p>
		);
	}
	const p = g.preview;
	return (
		<div className="flex flex-col gap-2">
			{g.lastError ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">The last {g.lastError.kind} failed: {g.lastError.message}</p> : null}
			<p className="text-sm">{p.summary ?? `Graduating "${p.title}" writes ${p.contributions.length} KB ${p.contributions.length === 1 ? "entry" : "entries"}.`}</p>
			<ul aria-label="Entries to write" className="flex flex-col gap-1">
				{p.contributions.map((c) => (
					<li key={c.id} className="rounded-md border border-border/60 p-2 text-sm">
						<div className="flex items-center gap-2 font-medium">{c.title}{c.initiative ? <Chip>initiative</Chip> : null}</div>
						<div className="text-xs text-muted-foreground">{c.summary}</div>
					</li>
				))}
			</ul>
			<TidiedRecord record={p.record} />
			{p.archive.length > 0 ? <p className="text-xs text-muted-foreground">Archives {p.archive.length} {p.archive.length === 1 ? "item" : "items"}.</p> : null}
			{p.cost ? <p aria-label="Preview cost" className="text-xs text-muted-foreground">{`Tidy cost $${p.cost.tidyUsd.toFixed(2)} (already spent${p.cost.tokens ? `; ${p.cost.tokens.tidy} tokens` : ""}). Model cost so far $${p.cost.totalUsd.toFixed(2)} of cap $${p.cost.capUsd.toFixed(2)}${p.cost.tokens ? ` (${p.cost.tokens.total} tokens in all)` : ""}.`}</p> : null}
			{p.warnings.map((w) => <p key={w} className="text-xs text-amber-700 dark:text-amber-400">{w}</p>)}
			{p.blocked ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">Cannot be sent: {p.blocked}</p> : null}
			<div className="flex flex-wrap gap-2">
				<Button disabled={disabled || Boolean(p.blocked)} onClick={() => confirm(p.token)}>Confirm graduation</Button>
				{preview("Preview again")}
			</div>
		</div>
	);
}
