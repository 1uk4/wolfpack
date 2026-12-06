import { MessagesSquare } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { ThreadsPage } from "./views";
import { AskBarSlot } from "./views/ask/AskMounts";
import { ChatBarControls } from "./views/ChatBarControls";

export default defineSystem({
	id: "thread",
	label: "Threads",
	required: true,
	routes: [{ id: "threads", path: "/threads", title: "Threads", view: ThreadsPage, pane: WIDE }],
	links: {
		index: () => hashRoute("/threads"),
		item: (id: string) => hashRoute("/threads", { id }),
	},
	nav: [{ label: "Threads", icon: MessagesSquare, route: "threads", phone: "bar", group: "threads" }],
	palette: [
		{ id: "open-thread", label: "Open Threads", route: "threads" },
	],
	topics: ["thread.events"],
	consumes: [],
	slots: { "chatbar.ask": AskBarSlot, "chatbar.controls": ChatBarControls },
});
