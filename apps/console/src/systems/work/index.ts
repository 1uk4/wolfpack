import { ListChecks } from "lucide-react";
import { defineSystem } from "../../shared/manifest";
import { workLinks } from "./links";
import { WorkPage } from "./views";

export default defineSystem({
	id: "work",
	label: "Work",
	required: true,
	routes: [{ id: "work", path: "/work", title: "Work", view: WorkPage }],
	/** Other systems link to work through these: `item(id)` is `#/work?id=<full id>`, `list(workspace)`, `approvals()`. */
	links: workLinks,
	nav: [{ label: "Work", icon: ListChecks, route: "work", phone: "bar" }],
	palette: [{ id: "open-work", label: "Open Work", route: "work" }],
	topics: ["work.items"],
	consumes: [],
});
