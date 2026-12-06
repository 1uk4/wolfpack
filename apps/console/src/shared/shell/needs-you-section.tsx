"use client";
// The pinned "Needs you" section at the top of the Threads list (sidebar and Threads page): heading, count and the same rows the bell had.
// Hidden when nothing waits. Desktop notifications stay in needs-you-bell.tsx.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useWritesEnabled } from "../app/app";
import { Item, AGE_TICK_MS } from "./needs-you-bell";
import { useFrameNeedsYou } from "./frame-data";
import { itemHref } from "./needs-you-model";
import { useSystems } from "./systems-context";

export function NeedsYouSection(): ReactNode {
	const { systems, hidden } = useSystems();
	const canAct = useWritesEnabled();
	const { load } = useFrameNeedsYou();
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
		return () => clearInterval(t);
	}, []);
	const data = load.status === "ready" ? load.data : null;
	if (!data || data.items.length === 0) return null;
	const live = load.status === "ready" && load.asOf === null;
	return (
		<section data-testid="needs-you-section" aria-label="Needs you" className="mb-2 rounded-xl border border-border/60">
			<h2 className="flex items-center gap-2 px-3 pt-2 text-xs uppercase tracking-widest text-muted-foreground/70">
				Needs you
				<span data-testid="needs-you-count" className="rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground">{data.counts.total}</span>
			</h2>
			<ul aria-label="Waiting for you" className="flex flex-col divide-y divide-border/40 py-1">
				{data.items.map((i) => <Item key={i.key} item={i} href={itemHref(i, systems, hidden)} canAct={canAct && live} now={now} />)}
			</ul>
		</section>
	);
}
