import { MessagesSquare } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { ThreadsPage } from "./views";

export default defineSystem({
	id: "thread",
	label: "Threads",
	required: true,
	routes: [{ id: "threads", path: "/threads", title: "Threads", view: ThreadsPage }],
	links: {
		index: () => hashRoute("/threads"),
		item: (id: string) => hashRoute("/threads", { id }),
	},
	nav: [{ label: "Threads", icon: MessagesSquare, route: "threads", phone: "bar" }],
	palette: [
		{ id: "open-thread", label: "Open Threads", route: "threads" },
		{ id: "thread-activity", label: "Threads: opened, closed and waiting for you", route: "threads" },
	],
	topics: ["thread.events"],
	consumes: [],
});
