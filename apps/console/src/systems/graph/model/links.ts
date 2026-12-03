import { hashRoute } from "../../../shared/manifest";
import { entryIdOfNode, workFullId } from "./kb-graph-model";
import type { KbGraphNode } from "./kb-types";

/**
 * Where a click on a map node goes in the shell, or null when the node opens nothing yet (domains, sections: the node card is step 3).
 * The paths are the work and knowledge systems' own routes (their `links` helpers); a graph system may not import those systems, so the
 * two paths are pinned against their manifests in tests/systems/graph/links.test.ts.
 */
export function nodeHref(node: Pick<KbGraphNode, "id" | "domain">): string | null {
	const full = workFullId(node);
	if (full) return hashRoute("/work", { id: full });
	const entry = entryIdOfNode(node.id);
	if (entry) return hashRoute("/kb/entry", { id: entry });
	return null;
}
