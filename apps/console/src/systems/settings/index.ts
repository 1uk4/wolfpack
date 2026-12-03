import { Settings } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "settings",
	label: "Settings",
	required: true,
	routes: [{ id: "settings", path: "/settings", title: "Settings" }],
	links: {
		index: () => hashRoute("/settings"),
	},
	nav: [{ label: "Settings", icon: Settings, route: "settings" }],
	palette: [{ id: "open-settings", label: "Open Settings", route: "settings" }],
	topics: [],
	consumes: [],
});
