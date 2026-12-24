import { Repeat } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { LoopsView, MakeLoopAction } from "./views";

export default defineSystem({
  id: "loops",
  label: "Loops",
  required: false,
  routes: [
    {
      id: "loops",
      path: "/loops",
      title: "Loops",
      view: LoopsView,
      pane: WIDE,
    },
  ],
  links: {
    index: () => hashRoute("/loops"),
  },
  nav: [{ label: "Loops", icon: Repeat, route: "loops", group: "loops" }],
  palette: [{ id: "open-loops", label: "Open Loops", route: "loops" }],
  slots: { "work.actions": MakeLoopAction },
  topics: [],
  consumes: [],
});
