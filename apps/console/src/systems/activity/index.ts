import { Activity } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { ActivityOverlay, ActivityPage, ActivityToggle } from "./views";

// TODO(F17a settings slot): this manifest has no `settings` field yet; when it lands, add the Activity section (live feed on/off, private view) to defineSystem below.

export default defineSystem({
	id: "activity",
	label: "Activity",
	required: false,
	routes: [{ id: "activity", path: "/activity", title: "Activity", view: ActivityPage }],
	links: {
		index: () => hashRoute("/activity"),
		/** The history filtered to one graph node (`ent:`, `work:`, ...). */
		target: (nodeId: string) => hashRoute("/activity", { target: nodeId }),
	},
	nav: [{ label: "Activity", icon: Activity, route: "activity" }],
	palette: [{ id: "open-activity", label: "Open Activity", route: "activity" }],
	topics: [],
	consumes: [{ system: "pack", topic: "pack.activity" }],
	// The live feed panel on the graph (decision 0101): the graph renders these through its slots and never imports this system.
	slots: { "graph.overlay": ActivityOverlay, "graph.toolbar": ActivityToggle },
});
