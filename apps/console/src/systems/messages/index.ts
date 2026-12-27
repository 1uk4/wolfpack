import { Mail } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { MessagesPage } from "./views";

/** The read-only log of messages between wolves. It sits in the Threads group: the Threads · Messages switch leads to it. */
export default defineSystem({
  id: "messages",
  label: "Messages",
  required: false,
  routes: [{ id: "messages", path: "/messages", title: "Messages", view: MessagesPage, pane: WIDE }],
  links: {
    index: () => hashRoute("/messages"),
  },
  nav: [{ label: "Messages", icon: Mail, route: "messages", group: "threads" }],
  palette: [{ id: "open-messages", label: "Open Messages", route: "messages" }],
  topics: ["messages"],
  consumes: [],
});
