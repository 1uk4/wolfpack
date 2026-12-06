import { Brain } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { NARROW } from "../../shared/panes/width";
import { MemoryAside, MemoryPage, MemoryTopicPage } from "./views";

export default defineSystem({
	id: "memory",
	label: "Memory",
	required: false,
	routes: [
		{ id: "memory", path: "/memory", title: "Memory", view: MemoryPage, pane: NARROW },
		{ id: "topic", path: "/memory/topic", title: "Topic", view: MemoryTopicPage, pane: NARROW },
	],
	links: {
		index: () => hashRoute("/memory"),
	},
	nav: [{ label: "Memory", icon: Brain, route: "memory", group: "knowledge" }],
	palette: [{ id: "open-memory", label: "Open Memory", route: "memory" }],
	// The thread's Status aside: the Thread page mounts it through the slot (decision 0101) and never imports this system.
	slots: { "thread.aside": MemoryAside },
	topics: ["memory.observations"],
	consumes: [],
});
