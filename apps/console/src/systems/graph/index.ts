import { Share2 } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "graph",
	label: "Graph",
	required: false,
	routes: [{ id: "graph", path: "/graph", title: "Graph" }],
	links: {
		index: () => hashRoute("/graph"),
	},
	nav: [{ label: "Graph", icon: Share2, route: "graph", phone: "bar" }],
	palette: [{ id: "open-graph", label: "Open Graph", route: "graph" }],
	topics: [],
	consumes: [{"system":"pack","topic":"pack.activity"}],
});
