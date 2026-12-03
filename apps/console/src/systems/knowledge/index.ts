import { BookOpen } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";

export default defineSystem({
	id: "knowledge",
	label: "Knowledge",
	required: false,
	routes: [
		{ id: "knowledge", path: "/kb", title: "Knowledge" },
		{ id: "entry", path: "/kb/entry", title: "Entry" },
	],
	links: {
		index: () => hashRoute("/kb"),
		entry: (id: string) => hashRoute("/kb/entry", { id }),
	},
	nav: [{ label: "Knowledge", icon: BookOpen, route: "knowledge" }],
	palette: [{ id: "open-knowledge", label: "Open Knowledge", route: "knowledge" }],
	topics: ["kb.changed"],
	consumes: [],
});
