import { ListChecks } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "work",
	label: "Work",
	required: true,
	routes: [{ id: "work", path: "/work", title: "Work" }],
	links: {
		index: () => hashRoute("/work"),
		item: (id: string) => hashRoute("/work", { id }),
	},
	nav: [{ label: "Work", icon: ListChecks, route: "work", phone: "bar" }],
	palette: [{ id: "open-work", label: "Open Work", route: "work" }],
	topics: ["work.items"],
	consumes: [],
});
