"use client";
// OS notification when a wolf answers: a thread that was working and is now idle, while the owner is away from it (the tab is hidden, or
// another thread is open). Needs permission already granted (the sidebar's "Notify me"). A thread that stops to ask the owner something is
// the needs-you bell's notification, not this one.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { linkFromFocused, useLayout } from "../panes/pane-context";
import { useFrameThreads } from "./frame-data";
import { desktopBridge } from "./electron-chrome";
import { claimOnce, finishedReplies } from "./reply-notices";
import type { TabLocks } from "./reply-notices";

export function ReplyNotifier(): ReactNode {
	const { load } = useFrameThreads();
	const { layout } = useLayout();
	const focused = layout.panes[layout.focus]?.route ?? "/";
	const focusedRef = useRef(focused);
	focusedRef.current = focused;
	const last = useRef<AnyThreadSummary[] | null>(null);
	const data = load.status === "ready" && load.asOf === null ? load.data : null;
	useEffect(() => {
		if (!data) return;
		const notices = finishedReplies(last.current, data);
		last.current = data;
		const bridge = desktopBridge();
		// The desktop shell shows the OS notification itself (one window, no tab claim); a browser needs the granted permission.
		if (!bridge?.notify && (typeof Notification === "undefined" || Notification.permission !== "granted")) return;
		for (const n of notices) {
			const route = `/threads?id=${encodeURIComponent(n.id)}`;
			const watching = document.visibilityState === "visible" && focusedRef.current === route;
			if (watching) continue;
			const key = `reply:${n.id}:${n.turn}`;
			if (bridge?.notify) {
				bridge.notify({ key, title: `${n.wolf} replied`, body: n.title, href: `#${route}`, always: true });
				continue;
			}
			const deliver = () => {
				const note = new Notification(`${n.wolf} replied`, { body: n.title, tag: key });
				note.onclick = () => {
					window.focus();
					if (!linkFromFocused(route)) window.location.hash = `#${route}`;
				};
			};
			void claimOnce(typeof navigator === "undefined" ? undefined : (navigator.locks as TabLocks | undefined), key, deliver);
		}
	}, [data]);
	// A click on the desktop notification: main focused the window and sends the href back; open it like a click on the thread.
	useEffect(() => desktopBridge()?.onNavigate?.((href) => { if (href.startsWith("#/")) window.location.hash = href; }), []);
	return null;
}
