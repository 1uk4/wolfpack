import { Server } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "pack",
	label: "Pack",
	required: true,
	routes: [{ id: "pack", path: "/pack", title: "Pack" }],
	links: {
		index: () => hashRoute("/pack"),
	},
	nav: [{ label: "Pack", icon: Server, route: "pack" }],
	palette: [{ id: "open-pack", label: "Open Pack", route: "pack" }],
	topics: ["pack.activity","pack.machines"],
	consumes: [],
});
