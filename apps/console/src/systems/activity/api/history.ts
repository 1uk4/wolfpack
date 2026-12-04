import type { ActivityHistoryQuery } from "@wolfpack/protocol";
import type { BrowserClient } from "@wolfpack/client/browser";
import type { HistoryRow } from "../model/history-state";
import { classifyFailure } from "../../../shared/activity-feed/classify-failure";

export { classifyFailure };

export type HistoryLoad =
	| { kind: "page"; rows: readonly HistoryRow[]; nextCursor?: string }
	/** The hub refused (403) or does not have the route (404): nothing to show, and not an error. */
	| { kind: "empty" }
	/** A 401: the browser client already dropped the token and the shell shows the sign-in path; the page shows nothing of its own. */
	| { kind: "signed-out" };


/** One page of GET /v1/activity/history through the SDK (`query` is the hub query from historyQueryFromParams, plus `cursor`). */
export async function loadHistory(client: Pick<BrowserClient, "api">, query: Record<string, string>): Promise<HistoryLoad> {
	try {
		const page = await client.api.activity.history({ query: query as unknown as ActivityHistoryQuery });
		return { kind: "page", rows: page.items, nextCursor: page.next ?? undefined };
	} catch (e) {
		const c = classifyFailure(e);
		if (c === "error") throw e;
		return { kind: c };
	}
}
