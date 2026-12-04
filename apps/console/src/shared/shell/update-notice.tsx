"use client";
// The sidebar's update notice: one card per machine that is behind a newer release or whose update failed. "my-hub: hubd 0.1.23 is
// available", several on one machine "my-hub: 2 updates available" with their names, a failed one "Update failed on my-hub". "Update now"
// opens Pack > Machines for that machine; "What's new" opens the release notes; the × hides the card until a newer version.
import { ArrowUpCircle, X } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { UpdateRow } from "../app/updates-model";
import { hashRoute } from "../manifest";
import { failedLine, stageLabel } from "@wolfpack/protocol/update-state";
import { useMachineCommand } from "../../systems/updates/hooks";
import { useAppBridge } from "./app-bridge";
import { useAppUpdateState } from "./app-update-state";
import { useFrameUpdates } from "./frame-data";
import { goTo } from "./route-seam";
import { ReleaseNotesDialog } from "./release-notes-dialog";

export const NOTICE_DISMISS_KEY = "wolfpack.update-notice.dismissed";

interface Card {
	machine: string | null;
	label: string;
	rows: UpdateRow[];
	failed: boolean;
	installing: boolean;
}

const keyOf = (r: UpdateRow) => `${r.name}@${r.available ?? "?"}`;

/** The cards to show: machines with a row that is behind (and not dismissed) or failed, in the hub's order. */
export function noticeCards(rows: readonly UpdateRow[], dismissed: ReadonlySet<string>): Card[] {
	const by = new Map<string, Card>();
	for (const r of rows) {
		const failed = r.state === "failed";
		const installing = r.state === "installing";
		if (r.available === null && !failed && !installing) continue;
		if (r.available !== null && dismissed.has(keyOf(r)) && !failed) continue;
		const id = r.machine ?? "\u0000hub";
		const card = by.get(id) ?? { machine: r.machine, label: r.machine ?? "Hub", rows: [], failed: false, installing: false };
		card.rows.push(r);
		card.failed ||= failed;
		card.installing ||= installing;
		by.set(id, card);
	}
	return [...by.values()];
}

const line = (c: Card): string => {
	if (c.failed) return `${c.label}: ${failedLine({})}`;
	if (c.installing) return `${c.label}: ${stageLabel({ state: "installing", progress: null })}`;
	const behind = c.rows.filter((r) => r.available !== null);
	if (behind.length > 1) return `${c.label}: ${behind.length} updates available`;
	const r = behind[0]!;
	return `${c.label}: ${r.name} ${r.available} is available`;
};

function readDismissed(): Set<string> {
	try {
		const v = JSON.parse(window.localStorage.getItem(NOTICE_DISMISS_KEY) ?? "[]") as unknown;
		return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
	} catch {
		return new Set();
	}
}

const pill = "inline-flex min-h-11 items-center whitespace-nowrap rounded-sm border border-teal-500/40 bg-teal-500/15 px-2 py-0.5 font-medium text-teal-300 hover:bg-teal-500/25 disabled:pointer-events-none disabled:opacity-50";

/** Nothing while loading, on an error or when nothing is behind. */
function AppRow(): ReactNode {
	const bridge = useAppBridge();
	const app = useAppUpdateState();
	if (!bridge || !app) return null;
	const label = stageLabel(app);
	// Idle, checking and updated stay quiet; a quiet background failure is hidden here (the Pack machine card still shows it).
	if (!label || app.state === "checking" || (app.state === "failed" && app.error?.quiet)) return null;
	const text = app.state === "failed" ? failedLine(app) : label;
	return (
		<div data-testid="app-update-row" className="rounded-md border border-teal-500/30 bg-teal-500/5 px-2.5 py-2 text-xs">
			<div className="flex items-start gap-1.5 text-foreground">
				<ArrowUpCircle aria-hidden="true" className={`mt-0.5 size-3 shrink-0 ${app.state === "failed" ? "text-red-400" : "text-teal-400"}`} />
				<span>{bridge.remote ? `This app: ${text}` : text}</span>
			</div>
			{app.state === "ready" ? <div className="mt-1.5 pl-[18px]"><button type="button" onClick={() => bridge.installUpdate?.()} className={pill}>Update now</button></div> : null}
			{app.state === "failed" && bridge.checkForUpdates ? <div className="mt-1.5 pl-[18px]"><button type="button" onClick={() => void bridge.checkForUpdates?.()} className={pill}>Retry</button></div> : null}
		</div>
	);
}

export function UpdateNotice(): ReactNode {
	return (
		<>
			<HubCards />
			<AppRow />
		</>
	);
}

function HubCards(): ReactNode {
	const { load } = useFrameUpdates();
	const command = useMachineCommand();
	const [retryError, setRetryError] = useState<string | null>(null);
	const [dismissed, setDismissed] = useState<ReadonlySet<string>>(readDismissed);
	const [notes, setNotes] = useState<{ component: string; version: string; title: string } | null>(null);
	if (load.status !== "ready") return null;
	const cards = noticeCards(load.data.components, dismissed);
	if (cards.length === 0) return null;
	const dismiss = (c: Card) => {
		const next = new Set([...dismissed, ...c.rows.map(keyOf)]);
		setDismissed(next);
		try {
			window.localStorage.setItem(NOTICE_DISMISS_KEY, JSON.stringify([...next]));
		} catch {
			/* private mode: hidden for this page only */
		}
	};
	// As the old notice did: open Pack > Machines with ?update=<machine>:<components> (the machine card reads it on arrival).
	const retry = (c: Card) => {
		setRetryError(null);
		for (const r of c.rows.filter((x) => x.state === "failed")) {
			void command.run({ machine: c.machine!, body: { kind: "update.run", args: { component: r.name, clearFailed: true } } }).then((o) => { if (!o.ok) setRetryError(`Update failed: ${o.error.message}`); });
		}
	};
	const update = (c: Card) => {
		if (c.machine === null) return;
		goTo(hashRoute("/pack", { section: "machines", update: `${c.machine}:${c.rows.filter((x) => x.available !== null || x.state === "failed").map((x) => x.name).join(",")}` }));
	};
	return (
		<div data-testid="update-notice" className="mb-1 flex flex-col gap-1.5">
			{cards.map((c) => {
				const first = c.rows.find((r) => r.available !== null);
				const can = c.machine !== null;
				return (
					<div key={c.label} data-testid="update-card" className="relative rounded-md border border-teal-500/30 bg-teal-500/5 px-2.5 py-2 text-xs">
						<button type="button" aria-label="Dismiss" onClick={() => dismiss(c)} className="absolute right-0 top-0 flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
							<X className="size-3" aria-hidden="true" />
						</button>
						<div className="flex items-start gap-1.5 pr-9 text-foreground">
							<ArrowUpCircle aria-hidden="true" className={`mt-0.5 size-3 shrink-0 ${c.failed ? "text-red-400" : "text-teal-400"}`} />
							<span>{line(c)}</span>
						</div>
						{c.rows.filter((r) => r.available !== null).length > 1 && !c.failed ? <div className="mt-0.5 pl-[18px] text-muted-foreground">{c.rows.filter((r) => r.available !== null).map((r) => `${r.name} ${r.available}`).join(", ")}</div> : null}
						<div className="mt-1.5 flex flex-wrap items-center gap-3 pl-[18px]">
							{can && c.failed ? <button type="button" data-testid="update-retry" disabled={command.busy} onClick={() => retry(c)} className={pill}>Retry</button> : null}
							{can && !c.failed ? <button type="button" data-testid="update-now" onClick={() => update(c)} className={pill}>Update now</button> : null}
							{first ? <button type="button" onClick={() => setNotes({ component: first.name, version: first.available!, title: `What's new: ${line(c)}` })} className="min-h-11 text-muted-foreground underline hover:text-foreground">What's new</button> : null}
						</div>
						{c.failed && retryError ? <p role="alert" className="mt-1 pl-[18px] text-red-400">{retryError}</p> : null}
					</div>
				);
			})}
			{notes ? <ReleaseNotesDialog component={notes.component} version={notes.version} title={notes.title} onClose={() => setNotes(null)} /> : null}
		</div>
	);
}
