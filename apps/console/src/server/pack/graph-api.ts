/**
 * THE PACK STRUCTURE GRAPH (work-wolfpack-Bl5y0M6). GET /api/graph/pack is the hub's GET /v1/graph with the caller's own bearer
 * (never the console's env token), plus live thread nodes: the hub snapshot carries threads: [], so the console adds one `thr:` node per
 * thread in the hub's /v1/presence, with a `runs` edge from its wolf. Presence is decoration: when it fails the hub graph is returned as is.
 * No hub: 503. No bearer or a hub 401: 401 with the hub-auth header. Other hub failures: 502; unreachable: 503.
 */
import type { PackGraph } from "@wolfpack/protocol";
import { bearerOf, HUB_AUTH_HEADER } from "../../core/ui/hub-auth.ts";

const NO_STORE = { "Cache-Control": "no-store" };

export interface PackGraphDeps {
	env?: Record<string, string | undefined>;
	fetch?: typeof fetch;
	timeoutMs?: number;
}

/** Add a thread node (and its wolf's `runs` edge) for each live thread whose wolf is in the graph and that the graph does not already have. */
export function mergeLiveThreads(graph: PackGraph, wolves: { name: string; threads?: { id: string; title?: string }[] }[]): PackGraph {
	const have = new Set(graph.nodes.map((n) => n.id));
	const nodes = [...graph.nodes];
	const edges = [...graph.edges];
	for (const w of wolves) {
		if (!have.has(`wolf:${w.name}`)) continue;
		for (const t of w.threads ?? []) {
			const id = `thr:${t.id}`;
			if (have.has(id)) continue;
			have.add(id);
			nodes.push({ id, kind: "thread", label: (t.title ?? t.id).slice(0, 120) });
			edges.push({ from: `wolf:${w.name}`, to: id, kind: "runs" });
		}
	}
	return { ...graph, nodes: nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), edges };
}

export function createPackGraphApi(d: PackGraphDeps = {}) {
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
			const init = () => ({ headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(d.timeoutMs ?? 10_000) });
			let r: Response;
			try {
				r = await doFetch(`${base}/v1/graph`, init());
			} catch {
				return err(503, "hub unreachable");
			}
			if (r.status === 401) {
				void r.body?.cancel().catch(() => {});
				return unauthorized();
			}
			if (!r.ok) {
				void r.body?.cancel().catch(() => {});
				return err(r.status === 404 ? 404 : 502, r.status === 404 ? "this hub has no graph" : "hub error");
			}
			let graph: PackGraph;
			try {
				graph = (await r.json()) as PackGraph;
			} catch {
				return err(502, "hub error");
			}
			try {
				const p = await doFetch(`${base}/v1/presence`, init());
				if (p.ok) {
					const wolves = ((await p.json()) as { wolves?: unknown }).wolves;
					if (Array.isArray(wolves)) graph = mergeLiveThreads(graph, wolves);
				} else void p.body?.cancel().catch(() => {});
			} catch {
				/* presence is decoration */
			}
			return new Response(JSON.stringify(graph), { status: 200, headers: { ...NO_STORE, "Content-Type": "application/json" } });
		},
	};
}

let shared: ReturnType<typeof createPackGraphApi> | undefined;
export const packGraphApi = () => (shared ??= createPackGraphApi());
