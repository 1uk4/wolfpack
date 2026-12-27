import { Gauge } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { UsageView } from "./views";

export default defineSystem({
  id: "usage",
  label: "Usage",
  required: false,
  routes: [{ id: "usage", path: "/usage", title: "Usage", view: UsageView, pane: WIDE }],
  links: {
    index: () => hashRoute("/usage"),
  },
  // No phone: "bar": Usage sits in the More sheet.
  nav: [{ label: "Usage", icon: Gauge, route: "usage", group: "settings" }],
  settingsTabs: [{ id: "usage", label: "Usage", order: 30, view: UsageView }],
  palette: [{ id: "open-usage", label: "Open Usage", route: "usage" }],
  topics: [],
  consumes: [],
});
