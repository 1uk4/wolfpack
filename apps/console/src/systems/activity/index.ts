import { Activity } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { ActivityOverlay, ActivityPage, ActivityToggle } from "./views";

// No `settings` section: the live feed switches (Live, Memory, private view) are the graph render settings, so they are the Graph section on the Settings page; Activity keeps no settings of its own.

export default defineSystem({
	id: "activity",
	label: "Activity",
	required: false,
	routes: [{ id: "activity", path: "/activity", title: "Activity", view: ActivityPage, pane: WIDE }],
	links: {
		index: () => hashRoute("/activity"),
		/** The history filtered to one graph node (`ent:`, `work:`, ...). */
		target: (nodeId: string) => hashRoute("/activity", { target: nodeId }),
	},
	nav: [{ label: "Activity", icon: Activity, route: "activity", group: "knowledge" }],
	palette: [{ id: "open-activity", label: "Open Activity", route: "activity" }],
	panel: { id: "activity", label: "Activity", icon: Activity, view: ActivityPage, order: 30 },
	topics: [],
	consumes: [{ system: "pack", topic: "pack.activity" }],
	// The live feed panel on the graph (decision 0101): the graph renders these through its slots and never imports this system.
	slots: { "graph.overlay": ActivityOverlay, "graph.toolbar": ActivityToggle },
});
