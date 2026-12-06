import { Server } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { PackPage } from "./views";

export default defineSystem({
	id: "pack",
	label: "Pack",
	required: true,
	routes: [{ id: "pack", path: "/pack", title: "Pack", view: PackPage, pane: WIDE }],
	links: {
		index: () => hashRoute("/pack"),
		/** A section: machines, wolves, devices, keys or health. */
		section: (section: string) => hashRoute("/pack", { section }),
	},
	nav: [{ label: "Pack", icon: Server, route: "pack", group: "settings" }],
	palette: [{ id: "open-pack", label: "Open Pack", route: "pack" }],
	topics: ["pack.activity","pack.machines"],
	consumes: [],
});
