import { Layers } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";

export default defineSystem({
	id: "workspace",
	label: "Workspace",
	required: false,
	routes: [{ id: "workspace", path: "/workspace", title: "Workspace", pane: WIDE }],
	links: {
		index: () => hashRoute("/workspace"),
	},
	nav: [{ label: "Workspace", icon: Layers, route: "workspace" }],
	palette: [{ id: "open-workspace", label: "Open Workspace", route: "workspace" }],
	topics: [],
	consumes: [],
});
