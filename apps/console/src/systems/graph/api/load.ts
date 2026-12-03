import type { BrowserClient } from "@wolfpack/client/browser";
import { adaptGraph, type GraphData } from "./adapter";

/**
 * One read of the map: the KB graph (what is drawn) and the pack graph (who is there). The KB graph is required; a failed pack read leaves the
 * map without wolves instead of failing it.
 */
export async function loadGraph(client: Pick<BrowserClient, "api">): Promise<GraphData> {
	const [kb, pack] = await Promise.all([client.api.kb.graph(), client.api.graph.get().catch(() => null)]);
	return adaptGraph(kb, pack);
}
