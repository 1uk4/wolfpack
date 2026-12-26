import { FolderGit2 } from "lucide-react";
import { defineSystem } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { WorkspacesPage } from "./views";
import { WorkspacePanelActions, WorkspacePanelPage } from "./views/panel-route";
import { ThreadWorkspacePanel } from "./views/thread-panel";

/** Workspaces (work-wolfpack-cowPGke): machine → workspace → base / threads / sub-agents, live change sets and diffs. Not the singular `workspace` system. */
export default defineSystem({
  id: "workspaces",
  label: "Workspaces",
  required: false,
  routes: [
    { id: "workspaces", path: "/workspaces", title: "Workspaces", view: WorkspacesPage, icon: FolderGit2, pane: WIDE },
    {
      id: "workspace-changes",
      path: "/workspace-changes",
      title: "Workspace",
      view: WorkspacePanelPage,
      icon: FolderGit2,
      pane: WIDE,
      header: { actions: WorkspacePanelActions },
    },
  ],
  links: {},
  slots: { "thread.workspace": ThreadWorkspacePanel },
  nav: [{ label: "Workspaces", icon: FolderGit2, route: "workspaces", phone: "bar", group: "work" }],
  palette: [{ id: "open-workspaces", label: "Open Workspaces", route: "workspaces" }],
  topics: [],
  consumes: [],
});
