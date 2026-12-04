import { Share2 } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { GraphPage, GraphSettingsSection } from "./views";

/** The graph's Settings page section, in F17a's `{ id, title, order?, view }` shape. */
// TODO(F17a settings slot): this manifest has no `settings` field yet; add `settings: [graphSettingsSection]` to defineSystem below when it lands.
export const graphSettingsSection = { id: "render", title: "Graph", order: 100, view: GraphSettingsSection };

export default defineSystem({
	id: "graph",
	label: "Graph",
	required: false,
	routes: [{ id: "graph", path: "/graph", title: "Graph", view: GraphPage }],
	links: {
		index: () => hashRoute("/graph"),
		/** The map opened on one node (`ent:`, `work:`, ... as the Activity history names it). */
		focus: (nodeId: string) => hashRoute("/graph", { focus: nodeId }),
	},
	nav: [{ label: "Graph", icon: Share2, route: "graph", phone: "bar" }],
	palette: [{ id: "open-graph", label: "Open Graph", route: "graph" }],
	topics: ["graph.changed"],
	consumes: [{"system":"pack","topic":"pack.activity"}],
});
