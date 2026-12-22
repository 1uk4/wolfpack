"use client";
// A machine's update channel and auto switch (work-wolfpack-j5cXJoQ), ported from the old console's own-machine card: one subscription state,
// one save of channel and mode together. The machine's workerd reads and writes the file its updater reads (subscription.get / .set).
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useNoticed } from "../../../shared/query/hooks";
import { useSetSubscription, useSubscription } from "../hooks";
import { Notice } from "./notice";

type Mode = "off" | "button" | "auto";
type Sub = { channel: "stable" | "main"; mode: Mode; components?: Record<string, Mode> };
const MODE_LABELS: [Mode, string][] = [["off", "Off"], ["button", "Ask"], ["auto", "Auto"]];
/** wolfd restarts running wolves, so it is never auto: its Auto tab is not offered. */
const WOLFD_NOTE = "Never auto-updated: restarts running wolves";

const modeText = (m: Sub["mode"]): string => (m === "auto" ? "update automatically" : m === "off" ? "updates off" : "update on request");

/** `canAsk`: the machine is online and advertised the subscription commands. Without them the channel it reports is shown read-only. */
export function SubscriptionControl({ machine, canAsk, writes, reported, components = [] }: { machine: string; canAsk: boolean; writes: boolean; reported: string; components?: string[] }): ReactNode {
	const q = useSubscription(canAsk ? machine : null);
	const save = useNoticed(useSetSubscription());
	// What this card saved last wins over the read, so a second change builds on the first.
	const [saved, setSaved] = useState<Sub | null>(null);
	const row = "flex min-h-9 flex-1 items-center justify-between gap-2";
	if (!canAsk) return <span className={`${row} text-muted-foreground`}>Update channel: {reported}</span>;
	const d = q.data;
	if (!d) return <span role={q.error ? "alert" : "status"} className={`${row} ${q.error ? "text-destructive" : "text-muted-foreground"}`}>{q.error ? "Could not read the update channel" : "Reading the update channel…"}</span>;
	if (!d.managed) return <span className={`${row} text-muted-foreground`}>Updates are not managed on this machine.</span>;
	const cur: Sub = saved ?? { channel: d.channel, mode: d.mode, components: d.components };
	const modeOf = (c: string): Mode => { const m = cur.components?.[c] ?? cur.mode; return c === "wolfd" && m === "auto" ? "button" : m; };
	const setAll = (m: Mode) => run({ ...cur, components: Object.fromEntries(components.map((c) => [c, c === "wolfd" && m === "auto" ? "button" : m])) as Record<string, Mode> });
	const setOne = (c: string, m: Mode) => run({ ...cur, components: { ...cur.components, [c]: m } });
	const run = (next: Sub) => void save.run({ machine, ...next }, `Saved: ${next.channel}, ${modeText(next.mode)}.`, (r) => setSaved({ channel: r.channel, mode: r.mode, components: r.components }));
	const off = !writes || save.busy;
	return (
		<>
			<label className={row}>
				Update channel
				<select aria-label={`Update channel for ${machine}`} className="min-h-11 rounded-md border border-border bg-transparent px-2 sm:min-h-9" value={cur.channel} disabled={off} onChange={(e) => run({ ...cur, channel: e.target.value === "main" ? "main" : "stable" })}>
					<option value="stable">stable</option>
					<option value="main">main (testing)</option>
				</select>
			</label>
			<label className="flex min-h-11 items-center gap-2">
				<input type="checkbox" aria-label={`Update ${machine} automatically`} className="size-5" checked={cur.mode === "auto"} disabled={off} onChange={(e) => run({ ...cur, mode: e.target.checked ? "auto" : "button" })} />
				Update automatically
			</label>
			{components.length ? (
				<div className="flex basis-full flex-col gap-1" data-testid="update-modes">
					<ModeRow label="Set all" value={null} disabled={off} onPick={setAll} />
					{components.map((c) => <ModeRow key={c} label={c} value={modeOf(c)} disabled={off} noAuto={c === "wolfd"} note={c === "wolfd" ? WOLFD_NOTE : undefined} onPick={(m) => setOne(c, m)} />)}
				</div>
			) : null}
			{!saved && !d.exists ? <span className="text-xs text-muted-foreground">not set (defaults)</span> : null}
			{save.notice ? <div className="order-last basis-full"><Notice notice={save.notice} /></div> : null}
		</>
	);
}

/** Off / Ask / Auto for one component: one tab stop per group (roving), arrow keys move and pick, 44px tabs on the phone. */
function ModeRow({ label, value, disabled, noAuto, note, onPick }: { label: string; value: Mode | null; disabled: boolean; noAuto?: boolean; note?: string; onPick: (m: Mode) => void }): ReactNode {
	const tabs = MODE_LABELS.filter(([m]) => !(noAuto && m === "auto"));
	const key = (e: KeyboardEvent<HTMLDivElement>) => {
		const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
		if (!dir || disabled) return;
		e.preventDefault();
		const i = Math.max(0, tabs.findIndex(([m]) => m === value));
		const next = tabs[(i + dir + tabs.length) % tabs.length]![0];
		onPick(next);
		(e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
	};
	return (
		<div className="flex flex-wrap items-center gap-2">
			<span className="min-w-24 text-sm">{label}</span>
			<div role="radiogroup" tabIndex={-1} aria-label={`Update mode for ${label}`} onKeyDown={key} className="grid grid-flow-col rounded-lg bg-muted/70 p-0.5 ring-1 ring-border/60">
				{tabs.map(([m, text]) => (
					<button key={m} type="button" role="radio" data-mode={m} aria-checked={value === m} tabIndex={m === value || (value === null && m === tabs[0]![0]) ? 0 : -1} disabled={disabled} onClick={() => onPick(m)} className={`min-h-11 rounded-md px-3 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8 ${value === m ? "bg-background text-foreground shadow-sm ring-1 ring-border/60" : "text-muted-foreground hover:text-foreground"}`}>{text}</button>
				))}
			</div>
			{note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
		</div>
	);
}
