"use client";
// The shell's needs-you bell (F17-5): what waits for the owner, from GET /v1/needs-you (the hub gathers the cards, approvals and conflict cards).
// It lives in the shell, not in a system, so it works with any system switched off: a link to a hidden system is dropped, never broken.
// Desktop: a popover under the bell. Phone: a bottom sheet over the bottom bar.
import { Bell, MessageCircleQuestion, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { useRuntime, useWritesEnabled } from "../app/app";
import { useAction } from "../app/use-action";
import { useLoad } from "../app/use-load";
import { useSystems } from "./systems-context";
import { Button, StateBlock } from "../ui/page";
import { ageText, badgeText, itemHref, notifyFresh } from "./needs-you-model";

/** The topic the hub maps to needs-you.changed and request.* (shared/events/hub.ts). */
export const NEEDS_YOU_TOPIC = "needs-you";

// TODO(F17b sheet): replace this plain panel with F17b's shared sheet (focus trap, drag to close) when it lands.
function Panel({ onClose, children }: { onClose: () => void; children: ReactNode }): ReactNode {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		ref.current?.focus();
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onClose]);
	return (
		<>
			<div aria-hidden="true" className="fixed inset-0 z-40" onClick={onClose} />
			<div
				ref={ref}
				role="dialog"
				aria-label="Needs you"
				tabIndex={-1}
				style={{ paddingBottom: "var(--safe-bottom)" }}
				className="fixed inset-x-0 bottom-0 z-50 flex max-h-[80vh] flex-col overflow-y-auto rounded-t-lg border border-neutral-500/20 bg-white shadow-lg outline-none md:absolute md:inset-x-auto md:bottom-auto md:right-0 md:top-full md:mt-1 md:max-h-[70vh] md:w-96 md:rounded-lg dark:bg-neutral-900"
			>
				{children}
			</div>
		</>
	);
}

function Item({ item, href, canAct, reload, now }: { item: NeedsYouItem; href: string | null; canAct: boolean; reload: () => void; now: number }): ReactNode {
	const { client } = useRuntime();
	const act = useAction(reload);
	const [rejecting, setRejecting] = useState(false);
	const [reason, setReason] = useState("");
	const Icon = item.kind === "card" ? MessageCircleQuestion : ShieldCheck;
	const where = item.kind === "card" ? [item.wolf, item.hostTitle ?? item.threadTitle].filter(Boolean).join(" · ") : item.workId;
	const body = (
		<>
			<span className="truncate text-sm font-medium">{item.headline}</span>
			<span className="truncate text-xs text-neutral-500">{where}{where ? " · " : ""}{ageText(item.raisedAt, now)}</span>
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

/** OS notifications for new cards: only while the page is hidden, and only once the owner has allowed them (asked on a click). */
function useOsNotifications(items: readonly NeedsYouItem[] | null, stale: readonly string[]): void {
	const seen = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!items) return;
		const { fresh, seen: next } = notifyFresh(seen.current, { items, stale });
		seen.current = next;
		if (typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState !== "hidden") return;
		for (const c of fresh) {
			const field = (c.card as { fields?: Array<{ label?: string }> } | undefined)?.fields?.[0]?.label;
			const n = new Notification([c.wolf, c.hostTitle ?? c.threadTitle].filter(Boolean).join(" · ") || "Needs you", { body: field ?? c.headline, tag: c.key });
			n.onclick = () => { window.focus(); const t = c.hostThreadId ?? c.threadId; if (t) window.location.hash = `#/threads?id=${encodeURIComponent(t)}`; };
		}
	}, [items, stale]);
}

export function NeedsYouBell(): ReactNode {
	const rt = useRuntime();
	const { systems, hidden } = useSystems();
	const canAct = useWritesEnabled();
	const [open, setOpen] = useState(false);
	const { load, reload } = useLoad("needs-you", () => rt.client.api.needsYou.list({}), { topic: NEEDS_YOU_TOPIC });
	const data = load.status === "ready" ? load.data : null;
	useOsNotifications(data && load.status === "ready" && load.asOf === null ? data.items : null, data?.stale ?? []);
	const [perm, setPerm] = useState<NotificationPermission | "none">(() => (typeof Notification === "undefined" ? "none" : Notification.permission));
	const close = useCallback(() => setOpen(false), []);
	const count = data?.counts.total ?? 0;
	const now = Date.now();
	return (
		<div className="relative">
			<button type="button" aria-label={count > 0 ? `Needs you, ${count} waiting` : "Needs you"} aria-expanded={open} onClick={() => setOpen((o) => !o)} className="relative flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-neutral-500/10">
				<Bell className="size-5" />
				{count > 0 ? <span className="absolute right-1 top-1 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-medium leading-4 text-white">{badgeText(count)}</span> : null}
			</button>
			{open ? (
				<Panel onClose={close}>
					<h2 className="px-4 pt-3 text-sm font-medium">Needs you</h2>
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
							{data.nextCursor ? <p className="px-4 pb-2 text-xs text-neutral-500">Showing the oldest {data.items.length} of {data.counts.total}.</p> : null}
						</>
					) : null}
					{perm === "default" ? (
						<div className="border-t border-neutral-500/15 px-4 py-2">
							<Button onClick={() => void Notification.requestPermission().then(setPerm, () => undefined)}>Notify me</Button>
						</div>
					) : null}
				</Panel>
			) : null}
		</div>
	);
}
