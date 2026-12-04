import { Download } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { UpdatesPage } from "./views";

export default defineSystem({
	id: "updates",
	label: "Updates",
	required: true,
	routes: [{ id: "updates", path: "/pack/updates", title: "Updates", view: UpdatesPage }],
	links: {
		index: () => hashRoute("/pack/updates"),
	},
	nav: [{ label: "Updates", icon: Download, route: "updates" }],
	palette: [{ id: "open-updates", label: "Open Updates", route: "updates" }],
	topics: ["updates.status"],
	consumes: [],
});
