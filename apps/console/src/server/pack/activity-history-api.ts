/**
 * THE ACTIVITY PAGE'S HISTORY FEED (work-wolfpack-vIPcNeB). GET /api/activity/history is the hub's GET /v1/activity/history (answer {items, next}, mapped back to {rows, nextCursor}) with the
 * caller's own bearer (never the console's env token). The page's query is mapped by core/activity/history-query.ts (`?target=<graph node id>`
 * becomes targetKind/targetId); unknown params are dropped. The hub does the filtering, scoping and paging.
 * No hub configured: 503. No bearer or a hub 401: 401 with the hub-auth header (the browser signs itself out). Hub 403/404 pass through
 * (a token kind with no history, an older hub); any other hub failure: 502; hub unreachable: 503.
 */
import { bearerOf, HUB_AUTH_HEADER } from "../../core/ui/hub-auth.ts";
import { historyQueryFromParams } from "../../core/activity/history-query.ts";

const NO_STORE = { "Cache-Control": "no-store" };

export interface ActivityHistoryDeps {
	env?: Record<string, string | undefined>;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

export function createActivityHistoryApi(d: ActivityHistoryDeps = {}) {
	const env = d.env ?? process.env;
	const doFetch = d.fetch ?? fetch;
	const err = (status: number, error: string, extra: Record<string, string> = {}) =>
		new Response(JSON.stringify({ error }), { status, headers: { ...NO_STORE, "Content-Type": "application/json", ...extra } });
	const unauthorized = () => err(401, "sign in on this device first", { [HUB_AUTH_HEADER]: "required" });

	return {
		async get(req: Request): Promise<Response> {
			const base = env.WOLFPACK_HUB_URL?.trim().replace(/\/+$/, "");
			if (!base) return err(503, "no hub configured");
			const token = bearerOf(req.headers.get("authorization"));
			if (!token) return unauthorized();
			const q = new URLSearchParams(historyQueryFromParams(new URL(req.url).searchParams));
			let r: Response;
			try {
				r = await doFetch(`${base}/v1/activity/history${q.size ? `?${q}` : ""}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(d.timeoutMs ?? 10_000) });
			} catch {
				return err(503, "hub unreachable");
			}
			if (r.status === 401) {
				void r.body?.cancel().catch(() => {});
				return unauthorized();
			}
			if (r.status === 403 || r.status === 404) {
				void r.body?.cancel().catch(() => {});
				return err(r.status, r.status === 403 ? "this token cannot read activity history" : "this hub has no activity history");
			}
			if (!r.ok) {
				void r.body?.cancel().catch(() => {});
				return err(502, "hub error");
			}
			// The hub answers the v1 page {items, next}; the console's activity page still reads {rows, nextCursor} until B3 moves it onto the page.
			let page: { items?: unknown; next?: unknown; rows?: unknown };
			try {
				page = await r.json();
			} catch {
				return err(502, "hub error");
			}
			const body = Array.isArray(page.items) ? { rows: page.items, ...(typeof page.next === "string" ? { nextCursor: page.next } : {}) } : page; // an older hub already answers {rows, nextCursor}
			return new Response(JSON.stringify(body), { status: 200, headers: { ...NO_STORE, "Content-Type": "application/json" } });
		},
	};
}

let shared: ReturnType<typeof createActivityHistoryApi> | undefined;
export const activityHistoryApi = () => (shared ??= createActivityHistoryApi());
