import { BookOpen } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { EntryPage, KnowledgePage, KnowledgePanel } from "./views";
import { KbViewerReader } from "./views/viewer-reader";

// What other systems may use of Knowledge (the barrel): the pure model. Work's detail page lists the entries a item mentions with `kbRefs` and `links.entry`.
export * from "./model";

export default defineSystem({
	id: "knowledge",
	label: "Knowledge",
	required: false,
	routes: [
		// `/kb` is the Knowledge page (the graph with the docked panel, Graph system); the plain list stays here.
		{ id: "knowledge", path: "/kb/list", title: "Knowledge", view: KnowledgePage, pane: WIDE },
		{ id: "entry", path: "/kb/entry", title: "Entry", view: EntryPage, pane: WIDE },
	],
	links: {
		index: () => hashRoute("/kb"),
		entry: (id: string) => hashRoute("/kb/entry", { id }),
	},
	nav: [{ label: "Knowledge", icon: BookOpen, route: "knowledge", group: "knowledge" }],
	palette: [{ id: "open-knowledge", label: "Open Knowledge", route: "knowledge" }],
	topics: ["kb.changed"],
	consumes: [],
	slots: { "viewer.reader": KbViewerReader },
	panel: { id: "kb", label: "Knowledge", icon: BookOpen, view: KnowledgePanel, order: 10 },
});
