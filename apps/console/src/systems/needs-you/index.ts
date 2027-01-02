import { Inbox } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { NeedsYouPage } from "./views";

export default defineSystem({
  id: "needs-you",
  label: "Needs you",
  required: true,
  routes: [{ id: "needs-you", path: "/needs-you", title: "Needs you", view: NeedsYouPage, pane: WIDE }],
  links: {
    index: () => hashRoute("/needs-you"),
  },
  nav: [{ label: "Needs you", icon: Inbox, route: "needs-you", group: "needs-you", phone: "bar" }],
  palette: [{ id: "open-needs-you", label: "Open Needs you", route: "needs-you" }],
  topics: [],
  consumes: [],
});
