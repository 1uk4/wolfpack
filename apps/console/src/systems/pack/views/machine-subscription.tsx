"use client";
// A machine's update channel and auto switch (work-wolfpack-j5cXJoQ), ported from the old console's own-machine card: one subscription state,
// one save of channel and mode together. The machine's workerd reads and writes the file its updater reads (subscription.get / .set).
import { useState, type ReactNode } from "react";
import { useNoticed } from "../../../shared/query/hooks";
import { useSetSubscription, useSubscription } from "../hooks";
import { Notice } from "./notice";

type Sub = { channel: "stable" | "main"; mode: "off" | "button" | "auto" };

const modeText = (m: Sub["mode"]): string => (m === "auto" ? "update automatically" : m === "off" ? "updates off" : "update on request");

/** `canAsk`: the machine is online and advertised the subscription commands. Without them the channel it reports is shown read-only. */
export function SubscriptionControl({ machine, canAsk, writes, reported }: { machine: string; canAsk: boolean; writes: boolean; reported: string }): ReactNode {
	const q = useSubscription(canAsk ? machine : null);
	const save = useNoticed(useSetSubscription());
	// What this card saved last wins over the read, so a second change builds on the first.
	const [saved, setSaved] = useState<Sub | null>(null);
	const row = "flex min-h-9 flex-1 items-center justify-between gap-2";
	if (!canAsk) return <span className={`${row} text-muted-foreground`}>Update channel: {reported}</span>;
	const d = q.data;
	if (!d) return <span role={q.error ? "alert" : "status"} className={`${row} ${q.error ? "text-destructive" : "text-muted-foreground"}`}>{q.error ? "Could not read the update channel" : "Reading the update channel…"}</span>;
	if (!d.managed) return <span className={`${row} text-muted-foreground`}>Updates are not managed on this machine.</span>;
	const cur: Sub = saved ?? { channel: d.channel, mode: d.mode };
	const run = (next: Sub) => void save.run({ machine, ...next }, `Saved: ${next.channel}, ${modeText(next.mode)}.`, (r) => setSaved({ channel: r.channel, mode: r.mode }));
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
			{!saved && !d.exists ? <span className="text-xs text-muted-foreground">not set (defaults)</span> : null}
			{save.notice ? <div className="order-last basis-full"><Notice notice={save.notice} /></div> : null}
		</>
	);
}
