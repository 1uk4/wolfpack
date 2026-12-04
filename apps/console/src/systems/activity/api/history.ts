import type { ActivityHistoryQuery } from "@wolfpack/protocol";
import type { BrowserClient } from "@wolfpack/client/browser";
import type { HistoryRow } from "../model/history-state";

export type HistoryLoad =
	| { kind: "page"; rows: readonly HistoryRow[]; nextCursor?: string }
	/** The hub refused (403) or does not have the route (404): nothing to show, and not an error. */
	| { kind: "empty" }
	/** A 401: the browser client already dropped the token and the shell shows the sign-in path; the page shows nothing of its own. */
	| { kind: "signed-out" };

const statusOf = (e: unknown): number | undefined => (e && typeof e === "object" && typeof (e as { status?: unknown }).status === "number" ? (e as { status: number }).status : undefined);

/** How a failed read is shown: 401 signed out, 403/404 an empty state, anything else an error with retry. */
export function classifyFailure(e: unknown): "signed-out" | "empty" | "error" {
	const s = statusOf(e);
	if (s === 401) return "signed-out";
	if (s === 403 || s === 404) return "empty";
	return "error";
}

/** One page of GET /v1/activity/history through the SDK (`query` is the hub query from historyQueryFromParams, plus `cursor`). */
export async function loadHistory(client: Pick<BrowserClient, "api">, query: Record<string, string>): Promise<HistoryLoad> {
	try {
		const page = await client.api.activity.history({ query: query as unknown as ActivityHistoryQuery });
		return { kind: "page", rows: page.rows, nextCursor: page.nextCursor };
	} catch (e) {
		const c = classifyFailure(e);
		if (c === "error") throw e;
		return { kind: c };
	}
}
