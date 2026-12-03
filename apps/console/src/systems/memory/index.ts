import { Brain } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "memory",
	label: "Memory",
	required: false,
	routes: [{ id: "memory", path: "/memory", title: "Memory" }],
	links: {
		index: () => hashRoute("/memory"),
	},
	nav: [{ label: "Memory", icon: Brain, route: "memory" }],
	palette: [{ id: "open-memory", label: "Open Memory", route: "memory" }],
	topics: ["memory.observations"],
	consumes: [],
});
