import { Gauge } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "usage",
	label: "Usage",
	required: false,
	routes: [{ id: "usage", path: "/usage", title: "Usage" }],
	links: {
		index: () => hashRoute("/usage"),
	},
	nav: [{ label: "Usage", icon: Gauge, route: "usage" }],
	palette: [{ id: "open-usage", label: "Open Usage", route: "usage" }],
	topics: [],
	consumes: [],
});
