import type { SubagentState, SubagentSummary } from "@wolfpack/protocol";
import { isSettled } from "./children";

/** A strip row's height, for the composer reserve. */
export const STRIP_ROW_PX = 28;
/** How long a settled child keeps its strip row (core's fold: it leaves at once). */
export const DEFAULT_LINGER_MS = 0;

/**
 * The rows the strip draws: active children, and settled ones still inside the linger. A settled child with no finishedAt,
 * an unparsable one, or one in the future (clock skew) counts as expired and folds at once.
 */
export const visibleStripRows = <T extends Pick<SubagentSummary, "state" | "finishedAt">>(items: readonly T[], now: number, lingerMs = DEFAULT_LINGER_MS): T[] =>
	items.filter((c) => {
		if (!isSettled(c)) return true;
		const age = c.finishedAt ? now - Date.parse(c.finishedAt) : NaN;
		return age >= 0 && age < lingerMs;
	});

/** The bottom room a thread reserves so its tail scrolls clear of the strip: exactly what the strip draws, 0 for none. */
export function stripReservePx(items: readonly Pick<SubagentSummary, "state" | "finishedAt">[], now: number, lingerMs = DEFAULT_LINGER_MS): number {
	const rows = visibleStripRows(items, now, lingerMs).length;
	return rows ? rows * STRIP_ROW_PX + 8 : 0;
}

/** The hint under the message field: what sending does right now. */
export const messageHint = (state: SubagentState | undefined): { mode: "steer" | "resume"; text: string } =>
	state === "running" || state === "queued"
		? { mode: "steer", text: "The subagent is running: your message steers it." }
		: { mode: "resume", text: "The subagent is not running: your message resumes it." };

/**
 * Sends the owner's message: steering when `mode` is "steer", else starting a turn. Only a real 409 (the guess about the child's
 * state was stale) is retried, once, the other way; any other error is thrown as it is.
 */
export async function sendMessage(post: (whenBusy: "steer" | "reject") => Promise<unknown>, mode: "steer" | "resume"): Promise<void> {
	const first = mode === "steer" ? "steer" : "reject";
	try { await post(first); } catch (e) {
		const x = e as { status?: number; code?: string };
		if (x.status !== 409 && x.code !== "conflict") throw e;
		await post(first === "steer" ? "reject" : "steer");
	}
}
