import { BookOpen, Share2 } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { GraphPage } from "./views";
import { KbReplayer } from "./views/kb-replayer";

export default defineSystem({
  id: "graph",
  label: "Graph",
  required: false,
  routes: [{ id: "graph", path: "/kb", title: "Knowledge", view: GraphPage, pane: WIDE }],
  links: {
    index: () => hashRoute("/kb"),
    /** The map opened on one node (`ent:`, `work:`, ... as the Activity history names it). */
    focus: (nodeId: string) => hashRoute("/kb", { focus: nodeId }),
  },
  nav: [{ label: "Graph", icon: Share2, route: "graph", phone: "bar", group: "knowledge" }],
  palette: [{ id: "open-graph", label: "Open Graph", route: "graph" }],
  topics: ["graph.changed"],
  /** The dock's Knowledge tab: the 24h KB replayer. */
  panel: { id: "kb", label: "Knowledge", icon: BookOpen, view: KbReplayer, order: 30 },
  consumes: [{ system: "pack", topic: "pack.activity" }],
});
