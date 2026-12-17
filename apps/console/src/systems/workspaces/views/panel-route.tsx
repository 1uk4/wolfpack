"use client";
import type { ReactNode } from "react";
import { DEMO_THREADS } from "../../../core/workspaces/fixtures";
import { StateBlock } from "../../../shared/ui/page";
import { ThreadWorkspacePanel } from "./thread-panel";

/** The phone's full-screen Workspace panel: `#/workspace-changes?wolf=&thread=` (demo: `?demo=1&thread=t-kb`, the wolf is found from the fixtures). */
export function WorkspacePanelPage(): ReactNode {
	const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
	const thread = q.get("thread");
	const demoWolf = Object.entries(DEMO_THREADS).find(([, ts]) => ts.some((t) => t.id === thread))?.[0];
	const wolf = q.get("wolf") ?? (q.get("demo") === "1" ? demoWolf : undefined);
	if (!thread || !wolf) return <StateBlock kind="empty" text="Open the Workspace panel from a thread." />;
	return <ThreadWorkspacePanel wolf={wolf} threadId={thread} sheet onClose={() => (window.history.length > 1 ? window.history.back() : (window.location.hash = `#/threads?id=${encodeURIComponent(thread)}`))} />;
}
