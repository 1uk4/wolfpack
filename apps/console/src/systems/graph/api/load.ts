import type { BrowserClient } from "@wolfpack/client/browser";
import type { PackGraph } from "@wolfpack/protocol";

/** One read of the graph (GET /v1/graph). Step 2 of the port adds the work rows, prefs and positions the renderer needs. */
export async function loadGraph(client: Pick<BrowserClient, "api">): Promise<{ graph: PackGraph }> {
	return { graph: await client.api.graph.get() };
}
