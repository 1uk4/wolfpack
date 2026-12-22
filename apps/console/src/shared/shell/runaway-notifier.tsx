"use client";
// OS notification when the runaway watchdog kills agent processes: a fresh `runaway-killed` activity event. Same gates as the reply notifier:
// the desktop shell notifies itself; a browser needs granted permission, and claimOnce keeps several tabs to one notification.
import type { ReactNode } from "react";
import { parseActivityEvent } from "@wolfpack/protocol";
import { useTopic } from "../events";
import { linkFromFocused } from "../panes/pane-context";
import { desktopBridge } from "./electron-chrome";
import { claimOnce } from "./reply-notices";
import type { TabLocks } from "./reply-notices";
import { runawayNotice } from "./runaway-notice";

export function RunawayNotifier(): ReactNode {
	useTopic("pack.activity", (frame) => {
		const r = parseActivityEvent((frame as { event?: unknown }).event);
		if (!r.ok) return;
		const n = runawayNotice(r.event, Date.now());
		if (!n) return;
		const bridge = desktopBridge();
		if (bridge?.notify) {
			bridge.notify({ key: n.key, title: n.title, body: n.body, href: `#${n.route ?? "/threads"}`, always: true });
			return;
		}
		if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
		const deliver = () => {
			const note = new Notification(n.title, { body: n.body, tag: n.key });
			note.onclick = () => {
				window.focus();
				if (n.route && !linkFromFocused(n.route)) window.location.hash = `#${n.route}`;
			};
		};
		void claimOnce(typeof navigator === "undefined" ? undefined : (navigator.locks as TabLocks | undefined), n.key, deliver);
	});
	return null;
}
