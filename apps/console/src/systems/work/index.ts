import { ListChecks } from "lucide-react";
import { defineSystem } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { workLinks } from "./links";
import { WorkPage } from "./views";
import { WorkViewerReader } from "./views/viewer-reader";

export default defineSystem({
  id: "work",
  label: "Work",
  required: true,
  routes: [{ id: "work", path: "/work", title: "Work", view: WorkPage, pane: WIDE }],
  /** Other systems link to work through these: `item(id)` is `#/work?id=<full id>`, `list(workspace)`, `approvals()`. */
  links: workLinks,
  nav: [{ label: "Work", icon: ListChecks, route: "work", phone: "bar", group: "work" }],
  palette: [{ id: "open-work", label: "Open Work", route: "work" }],
  topics: ["work.items"],
  consumes: [],
  slots: { "viewer.reader": WorkViewerReader },
});
