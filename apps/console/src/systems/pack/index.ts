import { Server } from "lucide-react";
import { defineSystem, hashRoute } from "../../shared/manifest";
import { WIDE } from "../../shared/panes/width";
import { PackPage, WorkspaceTab, SectionTabs } from "./views";
import { SidebarFooter } from "./views/sidebar-footer";
import { MachineMeters, MachinesSource, WolfSlot } from "./views/sidebar-machines";
import { FirstRunGate } from "./views/first-run-key";
import { PendingBadge, UpdateEverything } from "./views/update-all";

export default defineSystem({
  id: "pack",
  label: "Pack",
  required: true,
  routes: [{ id: "pack", path: "/pack", title: "Pack", view: PackPage, pane: WIDE }],
  links: {
    index: () => hashRoute("/pack"),
    /** A section: machines, wolves, devices, keys or health. */
    section: (section: string) => hashRoute("/pack", { section }),
  },
  nav: [{ label: "Pack", icon: Server, route: "pack", group: "settings" }],
  settingsTabs: [
    { id: "pack", label: "Machines", order: 10, view: SectionTabs.machines },
    { id: "pack-wolves", label: "Wolves", order: 11, view: SectionTabs.wolves },
    { id: "pack-devices", label: "Devices", order: 12, view: SectionTabs.devices },
    { id: "pack-keys", label: "Keys", order: 13, view: SectionTabs.keys },
    { id: "pack-send-keys", label: "Send keys", order: 13.5, view: SectionTabs.sendKeys },
    { id: "pack-this-device", label: "This device", order: 14, view: SectionTabs.thisDevice },
    { id: "pack-health", label: "Health", order: 15, view: SectionTabs.health },
    { id: "pack-update-all", label: "Update everything", order: 90, view: UpdateEverything },
    { id: "pack-pending-badge", label: "Pending updates", order: 91, view: PendingBadge },
    { id: "workspace", label: "Workspace", order: 40, view: WorkspaceTab },
  ],
  palette: [{ id: "open-pack", label: "Open Pack", route: "pack" }],
  topics: ["pack.activity", "pack.machines", "pack.load", "workspace.instructions"],
  consumes: [],
  slots: { "sidebar.machines": MachinesSource, "sidebar.machine": MachineMeters, "sidebar.wolf": WolfSlot, "sidebar.footer": SidebarFooter },
  host: FirstRunGate,
});
