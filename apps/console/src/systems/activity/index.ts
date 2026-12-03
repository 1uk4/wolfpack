import { Activity } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "activity",
	label: "Activity",
	required: false,
	routes: [{ id: "activity", path: "/activity", title: "Activity" }],
	links: {
		index: () => hashRoute("/activity"),
	},
	nav: [{ label: "Activity", icon: Activity, route: "activity" }],
	palette: [{ id: "open-activity", label: "Open Activity", route: "activity" }],
	topics: [],
	consumes: [{"system":"pack","topic":"pack.activity"}],
});
