"use client";
// The shell's needs-you bell (F17-5): what waits for the owner, from GET /v1/needs-you (the hub gathers the cards, approvals and conflict cards).
// It lives in the shell, not in a system, so it works with any system switched off: a link to a hidden system is dropped, never broken.
// Where it sits: a bottom-bar item on a phone and a row at the top of the sidebar on desktop (shell.tsx), so it costs no page height anywhere.
// The panel is a modal dialog in a portal on document.body (so no sticky or z-index parent caps it): a bottom sheet above the tab bar on a phone,
// a popover beside the sidebar on desktop.
import { Bell, MessageCircleQuestion, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { useRuntime, useWritesEnabled } from "../app/app";
import { useAction } from "../app/use-action";
import { WorkIdChip } from "../ui/work-id-chip";
import { linkFromFocused } from "../panes/pane-context";
import { NEEDS_YOU_TOPIC, useFrameNeedsYou } from "./frame-data";
import { useSystems } from "./systems-context";
import { Button, StateBlock } from "../ui/page";
import { ageText, badgeText, itemHref, notifyFresh } from "./needs-you-model";

export { NEEDS_YOU_TOPIC };
/** How often the ages on an open panel are refreshed. */
export const AGE_TICK_MS = 30_000;

// TODO(F17b sheet): replace this plain panel with F17b's shared sheet (focus trap, drag to close) when it lands.
function Panel({ onClose, children }: { onClose: () => void; children: ReactNode }): ReactNode {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		ref.current?.focus();
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);
	return createPortal(
		<>
			<div aria-hidden="true" data-needs-you-backdrop className="fixed inset-0 z-40 bg-black/30" onClick={onClose} />
			<div
				ref={ref}
				role="dialog"
				aria-modal="true"
				aria-label="Needs you"
				tabIndex={-1}
				className="fixed inset-x-0 bottom-[calc(3.5rem+var(--safe-bottom))] z-50 flex max-h-[calc(var(--dvh)-5rem-var(--safe-bottom)-var(--safe-top))] flex-col overflow-y-auto rounded-t-lg border border-neutral-500/20 bg-white shadow-lg outline-none md:inset-x-auto md:bottom-auto md:left-60 md:top-2 md:max-h-[calc(var(--dvh)-1rem)] md:w-96 md:rounded-lg dark:bg-neutral-900"
			>
				<div className="flex items-center justify-between pl-4">
					<h2 className="text-sm font-medium">Needs you</h2>
					<button type="button" aria-label="Close" onClick={onClose} className="flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-neutral-500/10">
						<X className="size-5" aria-hidden="true" />
					</button>
				</div>
				{children}
			</div>
		</>,
		document.body,
	);
}

const KIND_LABEL: Record<string, string> = { archive: "Archive", graduate: "Graduate", reassign: "Reassign", conflict: "Conflict" };

function Item({ item, href, canAct, reload, now }: { item: NeedsYouItem; href: string | null; canAct: boolean; reload: () => void; now: number }): ReactNode {
	const { client } = useRuntime();
	const act = useAction(reload);
	const [rejecting, setRejecting] = useState(false);
	const [reason, setReason] = useState("");
	const Icon = item.kind === "card" ? MessageCircleQuestion : ShieldCheck;
	const where = item.kind === "card" ? [item.wolf, item.hostTitle ?? item.threadTitle].filter(Boolean).join(" · ") : "";
	// An approval or conflict row names the work item: "Archive: <title>" and its id chip; with no title, "Archive approval" and the chip.
	const label = item.approvalKind ? (KIND_LABEL[item.approvalKind] ?? item.approvalKind) : "";
	const headline = item.kind === "card" ? item.headline : item.title ? `${label}: ${item.title}` : item.kind === "conflict" ? "Conflict" : `${label} approval`;
	const body = (
		<>
			<span className="truncate text-sm font-medium">{headline}</span>
			<span className="flex min-w-0 items-center gap-1 truncate text-xs text-neutral-500">
				{item.kind !== "card" && item.workId ? <WorkIdChip id={item.workId} inert /> : null}
				<span className="truncate">{where}{where ? " · " : ""}{ageText(item.raisedAt, now)}</span>
			</span>
		</>
	);
	const askable = item.kind === "approval" && item.requestId;
	return (
		<li className="flex flex-col gap-1 px-4 py-2">
			<div className="flex items-start gap-2">
				<Icon className="mt-1 size-4 shrink-0 text-neutral-500" aria-hidden="true" />
				{href ? (
					<a href={href} className="flex min-h-11 min-w-0 flex-1 flex-col justify-center">{body}</a>
				) : (
					<div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center">{body}</div>
				)}
			</div>
			{askable ? (
				<div className="flex flex-wrap items-center gap-2 pl-6">
					{rejecting ? (
						<>
							<input aria-label="Reason (optional)" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-md border border-neutral-500/30 bg-transparent px-2 text-sm" />
							<Button danger disabled={!canAct || act.busy} onClick={() => act.run("Rejected", () => client.api.work.rejectRequest({ path: { rid: item.requestId! }, body: reason.trim() ? { reason: reason.trim() } : {} }))}>Reject</Button>
							<Button onClick={() => setRejecting(false)}>Cancel</Button>
						</>
					) : (
						<>
							<Button disabled={!canAct || act.busy} onClick={() => act.run("Approved", () => client.api.work.approveRequest({ path: { rid: item.requestId! } }))}>Approve</Button>
							<Button danger disabled={!canAct || act.busy} onClick={() => setRejecting(true)}>Reject</Button>
						</>
					)}
				</div>
			) : null}
			{act.notice && !act.notice.ok ? <p role="alert" className="pl-6 text-xs text-red-600 dark:text-red-400">{act.notice.text}</p> : null}
		</li>
	);
}

/**
 * OS notifications for new cards: only while the page is hidden, and only once the owner has allowed them (asked on a click). The text is
 * "Needs you" and the wolf's name: a card's own words stay off the lock screen.
 */
function useOsNotifications(items: readonly NeedsYouItem[] | null, stale: readonly string[]): void {
	const seen = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!items) return;
		const { fresh, seen: next } = notifyFresh(seen.current, { items, stale });
		seen.current = next;
		if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState !== "hidden") return;
		for (const c of fresh) {
			const n = new Notification("Needs you", { body: c.wolf ?? "", tag: c.key });
			n.onclick = () => { window.focus(); const t = c.hostThreadId ?? c.threadId; if (t) { const route = `/threads?id=${encodeURIComponent(t)}`; if (!linkFromFocused(route)) window.location.hash = `#${route}`; } };
		}
	}, [items, stale]);
}

/** `bar`: a phone bottom-bar item (icon over a label). `side`: a sidebar row. */
export function NeedsYouBell({ variant = "bar" }: { variant?: "bar" | "side" }): ReactNode {
	const { systems, hidden } = useSystems();
	const canAct = useWritesEnabled();
	const [open, setOpen] = useState(false);
	const bellRef = useRef<HTMLButtonElement>(null);
	const { load, reload } = useFrameNeedsYou();
	const data = load.status === "ready" ? load.data : null;
	useOsNotifications(data && load.status === "ready" && load.asOf === null ? data.items : null, data?.stale ?? []);
	const [perm, setPerm] = useState<NotificationPermission | "none">(() => (typeof Notification === "undefined" ? "none" : Notification.permission));
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!open) return;
		setNow(Date.now());
		const t = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
		return () => clearInterval(t);
	}, [open]);
	const wasOpen = useRef(false);
	useEffect(() => {
		if (wasOpen.current && !open) bellRef.current?.focus();
		wasOpen.current = open;
	}, [open]);
	const close = useCallback(() => setOpen(false), []);
	const count = data?.counts.total ?? 0;
	const cls = variant === "bar"
		? "relative flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0 text-xs hover:bg-neutral-500/10"
		: "relative flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"; // the sidebar's nav-row look (old console: text-xs uppercase tracking-wider)
	return (
		<>
			<button ref={bellRef} type="button" aria-label={count > 0 ? `Needs you, ${count} waiting` : "Needs you"} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={cls}>
				<span className="relative">
					<Bell className={variant === "bar" ? "size-5" : "size-3"} aria-hidden="true" />
					{count > 0 ? <span className="absolute -right-2 -top-1.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-medium leading-4 text-white">{badgeText(count)}</span> : null}
				</span>
				<span>Needs you</span>
			</button>
			{open ? (
				<Panel onClose={close}>
					{load.status === "loading" || load.status === "idle" ? <StateBlock kind="loading" text="Loading…" /> : null}
					{load.status === "error" ? <StateBlock kind="error" text={load.message} onRetry={() => void reload()} /> : null}
					{data ? (
						<>
							{load.status === "ready" && load.asOf ? <p className="px-4 pt-1 text-xs text-neutral-500">Saved copy from {load.asOf}. Actions are off until the hub answers.</p> : null}
							{data.stale.length > 0 ? <p className="px-4 pt-1 text-xs text-neutral-500">Not reachable just now: {data.stale.join(", ")}. Their last known items are shown.</p> : null}
							{data.items.length === 0 ? <StateBlock kind="empty" text="Nothing is waiting for you." /> : (
								<ul aria-label="Waiting for you" className="flex flex-col divide-y divide-neutral-500/15 py-1">
									{data.items.map((i) => <Item key={i.key} item={i} href={itemHref(i, systems, hidden)} canAct={canAct && load.status === "ready" && load.asOf === null} reload={() => void reload()} now={now} />)}
								</ul>
							)}
							{data.next ? <p className="px-4 pb-2 text-xs text-neutral-500">Showing the oldest {data.items.length} of {data.counts.total}.</p> : null}
						</>
					) : null}
					{perm === "default" ? (
						<div className="border-t border-neutral-500/15 px-4 py-2">
							<Button onClick={() => void Notification.requestPermission().then(setPerm, () => undefined)}>Notify me</Button>
						</div>
					) : null}
				</Panel>
			) : null}
		</>
	);
}
