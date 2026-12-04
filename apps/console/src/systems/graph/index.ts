import { Share2 } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { GraphPage } from "./views";

export default defineSystem({
	id: "graph",
	label: "Graph",
	required: false,
	routes: [{ id: "graph", path: "/graph", title: "Graph", view: GraphPage }],
	// TODO(F17a settings slot): register as settings: [{ id: "render", title: "Graph", view }] once the manifest has the slot. The view is a standalone component (render settings: dependency arrows, physics, live tuning; step 3 builds it).
	links: {
		index: () => hashRoute("/graph"),
	},
	nav: [{ label: "Graph", icon: Share2, route: "graph", phone: "bar" }],
	palette: [{ id: "open-graph", label: "Open Graph", route: "graph" }],
	topics: ["graph.changed"],
	consumes: [{"system":"pack","topic":"pack.activity"}],
});
