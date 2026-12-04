"use client";
// The frame's one data seam (F17e-4). Everything the shell chrome reads (the thread list, which wolves are online, what needs the owner)
// comes through the hooks below, and nothing else in the sidebar or the bell imports a loader or an api. F17f's switch to React Query
// changes this file only; the return shapes (Load<T>) stay.
import type { AnyThreadSummary } from "@wolfpack/protocol";
import { useRuntime } from "../app/app";
import { useLoad, type Load } from "../app/use-load";
import type { Api } from "../sdk";
import { createSdkThreadApi } from "../../systems/thread/api";

/** The topic the hub maps to needs-you.changed (shared/events/hub.ts). */
export const NEEDS_YOU_TOPIC = "needs-you";

export interface FrameWolf {
	name: string;
	online: boolean;
}

type Reload = () => Promise<void>;

/** Every thread, newest data on a thread event. */
export function useFrameThreads(): { load: Load<AnyThreadSummary[]>; reload: Reload } {
	const rt = useRuntime();
	return useLoad("frame.threads", () => createSdkThreadApi(rt.client.api).listThreads(), { topic: "thread.events" });
}

/** The wolves and whether each is online, for the dots beside the thread groups. */
export function useFramePresence(): { load: Load<FrameWolf[]>; reload: Reload } {
	const rt = useRuntime();
	return useLoad(
		"frame.presence",
		async () => (await rt.client.api.wolves.list()).items.map((w) => ({ name: w.name, online: w.state === "online" })),
		{ topic: "pack.machines" },
	);
}

/** What waits for the owner (cards, approvals, conflicts). */
export function useFrameNeedsYou(): { load: Load<Awaited<ReturnType<Api["needsYou"]["list"]>>>; reload: Reload } {
	const rt = useRuntime();
	return useLoad("needs-you", () => rt.client.api.needsYou.list({}), { topic: NEEDS_YOU_TOPIC });
}

/** The thread's git line for the pane header (repo · base → branch). Null until the workspace service is on the new plumbing (F17f): the old header read it from /workspace. */
export function useFrameThreadGit(_threadId: string): { label: string } | null {
	return null;
}
