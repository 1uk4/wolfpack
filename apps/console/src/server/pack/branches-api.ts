/**
 * GET /api/graph/branches?ws=a,b (work-wolfpack-WFCDu7S): the branch tree of each named workspace, read from the hub's
 * GET /v1/workspaces/:id/branches (relayed to the wolf that hosts it) with the caller's own bearer. A workspace the hub answers 404 for
 * (a folder workspace, no wolf online) is `null`: the graph draws no tree for it. No hub: 503. No bearer or a hub 401: 401 with the hub-auth header.
 */
import type { WorkspaceBranches } from "@wolfpack/protocol";
import { bearerOf, HUB_AUTH_HEADER } from "../../core/ui/hub-auth.ts";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_WORKSPACES = 12;

export interface BranchesDeps {
	env?: Record<string, string | undefined>;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

export function createBranchesApi(d: BranchesDeps = {}) {
	const env = d.env ?? process.env;
	const doFetch = d.fetch ?? fetch;
	const reply = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...NO_STORE, "Content-Type": "application/json", ...extra } });

	return {
		async get(req: Request): Promise<Response> {
			const base = env.WOLFPACK_HUB_URL?.trim().replace(/\/+$/, "");
			if (!base) return reply(503, { error: "no hub configured" });
			const token = bearerOf(req.headers.get("authorization"));
			if (!token) return reply(401, { error: "sign in on this device first" }, { [HUB_AUTH_HEADER]: "required" });
			const ids = [...new Set((new URL(req.url).searchParams.get("ws") ?? "").split(",").map((s) => s.trim()).filter((s) => /^[a-z0-9][a-z0-9_-]*$/i.test(s)))].slice(0, MAX_WORKSPACES);
			let unauthorized = false;
			let unreachable = false;
			const entries = await Promise.all(
				ids.map(async (id): Promise<[string, WorkspaceBranches | null]> => {
					try {
						const r = await doFetch(`${base}/v1/workspaces/${encodeURIComponent(id)}/branches`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(d.timeoutMs ?? 10_000) });
						if (r.status === 401) unauthorized = true;
						if (!r.ok) {
							void r.body?.cancel().catch(() => {});
							return [id, null];
						}
						return [id, (await r.json()) as WorkspaceBranches];
					} catch {
						unreachable = true;
						return [id, null];
					}
				}),
			);
			if (unauthorized) return reply(401, { error: "sign in on this device first" }, { [HUB_AUTH_HEADER]: "required" });
			if (unreachable && entries.every(([, v]) => v === null)) return reply(503, { error: "hub unreachable" });
			return reply(200, { workspaces: Object.fromEntries(entries) });
		},
	};
}

let shared: ReturnType<typeof createBranchesApi> | undefined;
export const branchesApi = () => (shared ??= createBranchesApi());
